import { randomUUID } from 'node:crypto';
import type { Domain, JobDescriptionSnapshot, Prisma, Project, ProjectDemographicFilter, ProjectStudioBindingEvent, StudioTemplateRelease, Template, User } from '@prisma/client';
import {
  ENABLED_REVIEW_ROUTES,
  REVIEW_ROUTE_LABELS,
  type ReviewRoute,
  CANCELLABLE_STATUSES,
  computeProjectFigures,
  CoverageQuotas,
  CreateProjectRequest,
  StudioProjectPin,
  studioProjectPinFromFields,
  DEFAULT_MAX_TASK_COUNT,
  ProjectDto,
  ProjectDemographicsView,
  ProjectJdProposal,
  SaveProjectDemographics,
  submitProblems,
  jdProblems,
  JobDescriptionDto,
  UpdateProjectRequest,
  type DemographicFilterInput,
  type ProjectStatus,
} from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Actor } from '../auth/actor';
import { delegatedApprovalProof, delegatedPilotProjectReservation, readDelegatedApprovalProof } from '../auth/delegated-pilot';
import type { Db, Tx } from '../db';
import { caseSelectorOf, ensureSlots, ensureSlotTasks } from '../tasks/task-service';
import { forgeSettings } from '../forge/settings';
import { raisePlacesToTaskCount } from '../forge/sourcing';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { runCommandPrepared, runCommand } from '../platform/command';
import { PageInfoFields, PagedQuery, pageArgs, type IdSearch } from '../lib/paging';
import { toJdDto } from './job-descriptions';
import { canEditProjectDemographics, demographicProfileLines, projectDemographics } from '../projects/demographics';
import { jdSource, ProjectJdProposalRequest, proposeJd, type ProjectJdWriter } from '../projects/jd-proposal';
import { lockSetup } from '../benchmark-v3/v4-project-setup';
import { sha256, stableStringify } from '../lib/crypto';
import { syncGeneratedJds } from '../projects/generated-jd';
import { requireUnarchived } from '../benchmark-v3/archive';
import { validateDelegatedPilotProject } from '../benchmark-v3/delegated-pilot-project';
import { projectValuesStatus, type ProjectValuesVersion } from '../benchmark-v3/project-values';
import { isStudioTemplateV3 } from '../benchmark-v3/studio-template';
import { ensureStudioReleasePin, verifyStudioRelease } from '../benchmark-v3/studio-release';
import { bindingView, recordReviewOnlyBinding } from '../benchmark-v3/project-review-binding';
import { consumeTaskReservation, prepareTaskReservation, requirePilotTaskReservation, reservePilotTask } from '../benchmark-v3/task-reservation';
import { TaskReservationRequest, TaskReservationResult } from '../benchmark-v3/task-reservation-contract';
import type { StudioClient } from '../anvil/studio-client';
import { anvilReadiness } from './anvil-templates';

type ProjectFull = Project & {
  template: Template & { domain: Domain; studioRelease: StudioTemplateRelease | null; studioV4Release?: { publication: { templateId: string } | null } | null };
  jdSnapshot: JobDescriptionSnapshot | null;
  owner: User;
  demographicFilters: ProjectDemographicFilter[];
  demographicRevisions?: { revision: number; criteria: Prisma.JsonValue }[];
  valuesRevisions: ProjectValuesVersion[];
  studioBindingEvents: ProjectStudioBindingEvent[];
};

const DELEGATED_PROJECT_CREATE_SCOPE = 'authoring.project.create';

const INCLUDE = {
  template: { include: { domain: true, studioRelease: true, studioV4Release: { select: { publication: { select: { templateId: true } } } } } },
  owner: true,
  jdSnapshot: true,
  demographicFilters: { orderBy: { createdAt: 'asc' } },
  demographicRevisions: { take: 1, orderBy: { revision: 'desc' }, select: { criteria: true, revision: true } },
  valuesRevisions: { take: 1, orderBy: { revision: 'desc' }, include: { approval: true } },
  studioBindingEvents: { take: 1, orderBy: { sequence: 'desc' } },
} as const;

const isoDate = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const toDate = (s: string | null | undefined) => (s === undefined ? undefined : s === null ? null : new Date(`${s}T00:00:00Z`));

const toFilter = (f: ProjectDemographicFilter): DemographicFilterInput => ({
  attributeKey: f.attributeKey,
  operator: f.operator,
  values: f.values,
  required: f.required,
});

export function toProjectDto(p: ProjectFull): ProjectDto {
  const revision = p.valuesRevisions[0];
  const provenance = readDelegatedApprovalProof(p.delegatedApprovalProvenance, DELEGATED_PROJECT_CREATE_SCOPE);
  return {
    id: p.id,
    status: p.status,
    name: p.name,
    description: p.description,
    ownerId: p.ownerId,
    ownerName: provenance?.reason ?? p.owner.name,
    ...(provenance ? { approval_provenance: provenance } : {}),
    templateId: p.templateId,
    templateVersion: p.templateVersion,
    ...(p.template.studioV4Release?.publication ? { studioV4: true as const } : {}),
    ...(p.template.studioRelease ? {
      template: releaseProjectPin(p.template.studioRelease),
      benchmark_binding: p.studioBindingEvents[0] ? bindingView(p.studioBindingEvents[0]) : {
        state: 'qualified', bundle_sha256: p.template.studioRelease.bundleSha256,
      },
      values: projectValuesStatus(revision?.templateId === p.templateId ? revision : null),
    } : {}),
    workflowName: p.template.workflowName,
    domainName: p.template.domain.name,
    authoringExperience: p.authoringExperience,
    reviewRoute: p.reviewRoute,
    agentMode: p.template.agentMode,
    taskMode: p.taskMode,
    taskCount: p.taskCount,
    distinctTarget: p.distinctTarget,
    maxPerExpert: p.maxPerExpert,
    coverageQuotas: CoverageQuotas.nullable().safeParse(p.coverageQuotas).data ?? null,
    tptMinutes: p.tptMinutes,
    hoursPerWorkerDay: Number(p.hoursPerWorkerDay),
    startDate: isoDate(p.startDate),
    endDate: isoDate(p.endDate),
    requiredWorkers: p.requiredWorkers,
    demographicFilters: p.demographicFilters.map(toFilter),
    projectDemographics: projectDemographics(p.demographicRevisions?.[0]),
    demographicsRevision: p.demographicRevisions?.[0]?.revision ?? 0,
    jobDescriptionId: p.jobDescriptionId,
    reviewerJobDescriptionId: p.reviewerJobDescriptionId,
    jdGenerated: p.jdGenerated,
    reviewerJdSnapshot: p.reviewerJdSnapshot ?? null,
    jdSnapshotId: p.jdSnapshotId,
    jdSnapshot: p.jdSnapshot?.data ?? null,
    demographicsSnapshot: p.demographicsSnapshot,
    autoLaunchCampaign: p.autoLaunchCampaign,
    testOnly: p.testOnly,
    submittedAt: p.submittedAt?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

const isAdmin = (actor: Actor) => actor.roles.includes('ADMIN');

/** Only the owning PM and Admins can see or change a project; anyone else gets 404 (no existence leak). */
export async function loadProject(tx: Db | Tx, id: string, actor: Actor): Promise<ProjectFull> {
  const p = await tx.project.findFirst({ where: { id, clientId: actor.clientId }, include: INCLUDE });
  if (!p || (!isAdmin(actor) && p.ownerId !== actor.userId)) throw notFound('Project not found');
  return p;
}

/** A template is offerable when it is the newest PUBLISHED version of its workflow in an active domain. */
async function isOfferable(tx: Db | Tx, t: Template & { domain: Domain }) {
  if (t.status !== 'PUBLISHED' || t.domain.status !== 'ACTIVE') return false;
  const newer = await tx.template.count({ where: { lineageId: t.lineageId, status: 'PUBLISHED', version: { gt: t.version } } });
  return newer === 0;
}

async function offerableTemplate(tx: Tx, id: string, clientId: string) {
  const t = await tx.template.findFirst({ where: { id, clientId }, include: { domain: true } });
  if (t) requireUnarchived(t);
  if (t && isStudioTemplateV3(t)) throw new AppError(409, 'STUDIO_TEMPLATE_PIN_REQUIRED', 'Choose a qualified Studio template version by key, version and bundle hash.');
  if (!t || !(await isOfferable(tx, t))) throw badRequest('Choose a published template (only the latest version of each workflow can be used)');
  return t;
}

export function releaseProjectPin(pin: StudioTemplateRelease): StudioProjectPin {
  return { key: pin.templateKey, version: pin.templateVersion, bundle_sha256: pin.bundleSha256 };
}

export async function qualifiedStudioProjectTemplate(tx: Db | Tx, clientId: string, pin: StudioProjectPin) {
  const release = await tx.studioTemplateRelease.findUnique({
    where: { clientId_templateKey_templateVersion: { clientId, templateKey: pin.key, templateVersion: String(pin.version) } },
    include: { template: { include: { domain: true } } },
  });
  if (!release || release.bundleSha256 !== pin.bundle_sha256) {
    throw new AppError(409, 'STUDIO_TEMPLATE_PIN_MISMATCH', 'Choose an exact Studio release by template key, version and bundle hash.');
  }
  const template = release.template;
  requireUnarchived(template);
  const ready = await anvilReadiness(tx, template);
  if (template.domain.status !== 'ACTIVE' || !ready.anvilReady || ready.versionHash !== release.templateSha256) {
    throw new AppError(409, 'STUDIO_TEMPLATE_NOT_QUALIFIED', 'The Studio release needs a current qualification for its exact hash.');
  }
  return release;
}

async function assertJd(tx: Tx, id: string | null | undefined, clientId: string) {
  if (!id) return;
  const jd = await tx.jobDescription.findFirst({ where: { id, clientId } });
  if (!jd) throw badRequest('Job description not found');
}

async function assertUniqueName(tx: Tx, clientId: string, name: string, exceptId?: string) {
  const clash = await tx.project.findFirst({
    where: { clientId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
  });
  if (clash) throw conflict(`A project named "${clash.name}" already exists`);
}

async function replaceFilters(tx: Tx, project: { id: string; clientId: string }, filters: DemographicFilterInput[]) {
  await tx.projectDemographicFilter.deleteMany({ where: { projectId: project.id } });
  if (filters.length === 0) return;
  await tx.projectDemographicFilter.createMany({
    data: filters.map((f) => ({
      clientId: project.clientId,
      projectId: project.id,
      attributeKey: f.attributeKey,
      operator: f.operator,
      values: f.values as Prisma.InputJsonValue,
      required: f.required,
    })),
  });
}

/** SME -> Expert -> PM is accepted once its stage engine ships (authoring v2.1 Wave 2). */
function assertReviewRouteEnabled(route: ReviewRoute | undefined) {
  if (route && !ENABLED_REVIEW_ROUTES.includes(route)) {
    throw new AppError(409, 'REVIEW_ROUTE_NOT_AVAILABLE', `${REVIEW_ROUTE_LABELS[route]} is not available yet; use ${REVIEW_ROUTE_LABELS.SME_PM}.`);
  }
}

/** D1 (owner, 15 Nov 2026): a case-selector template makes one task per value, so a higher target is refused. */
export function assertTargetWithinCases(cases: { field: string; values: string[] } | null, target: number | null | undefined) {
  if (!cases || target === undefined || target === null || target <= cases.values.length) return;
  const what = cases.field.replace(/_/g, ' ');
  throw new AppError(422, 'TARGET_ABOVE_CASES', `This template makes one task per ${what}: ${cases.values.length} in all. Set the distinct-task target to ${cases.values.length} or fewer (you asked for ${target}).`, { max: cases.values.length });
}

function scalarData(body: z.infer<typeof UpdateProjectRequest>): Prisma.ProjectUncheckedUpdateInput {
  const d: Prisma.ProjectUncheckedUpdateInput = {};
  if (body.authoringExperience !== undefined) d.authoringExperience = body.authoringExperience;
  if (body.reviewRoute !== undefined) d.reviewRoute = body.reviewRoute;
  if (body.name !== undefined) d.name = body.name;
  if (body.description !== undefined) d.description = body.description;
  if (body.startDate !== undefined) d.startDate = toDate(body.startDate);
  if (body.endDate !== undefined) d.endDate = toDate(body.endDate);
  if (body.taskMode !== undefined) d.taskMode = body.taskMode;
  if (body.taskCount !== undefined) d.taskCount = body.taskCount;
  if (body.distinctTarget !== undefined) d.distinctTarget = body.distinctTarget;
  if (body.maxPerExpert !== undefined) d.maxPerExpert = body.maxPerExpert;
  if (body.coverageQuotas !== undefined) d.coverageQuotas = (body.coverageQuotas ?? null) as Prisma.InputJsonValue;
  if (body.tptMinutes !== undefined) d.tptMinutes = body.tptMinutes;
  if (body.hoursPerWorkerDay !== undefined) d.hoursPerWorkerDay = body.hoursPerWorkerDay;
  if (body.jobDescriptionId !== undefined) d.jobDescriptionId = body.jobDescriptionId;
  // Picking a JD by hand switches generation off unless the request says otherwise.
  if (body.jdGenerated !== undefined) d.jdGenerated = body.jdGenerated;
  else if (body.jobDescriptionId) d.jdGenerated = false;
  if (body.autoLaunchCampaign !== undefined) d.autoLaunchCampaign = body.autoLaunchCampaign;
  return d;
}

const IdParams = z.object({ id: z.string().uuid() });
const ListQuery = PagedQuery.extend({ status: z.enum(['DRAFT', 'READY_FOR_STAFFING', 'STAFFING', 'STAFFED', 'IN_PROGRESS', 'PAUSED', 'COMPLETED', 'CANCELLED', 'ARCHIVED']).optional() });
const ACCESS = ['PM', 'ADMIN'] as const;

/** FLOW 1: project creation (SPEC). */
export const projectRoutes: FastifyPluginAsyncZod<{ db: Db; search?: IdSearch; studio?: StudioClient | null; jdWriter: ProjectJdWriter }> = async (app, { db, search, studio = null, jdWriter }) => {
  // D24: optional `page` / `pageSize` (10 a page by default) and `q` (the console search); every row without `page`.
  app.get(
    '/projects',
    { config: { access: ACCESS }, schema: { tags: ['projects'], querystring: ListQuery, response: { 200: z.object({ items: z.array(ProjectDto), ...PageInfoFields }) } } },
    async (req) => {
      const actor = req.actor!;
      const q = req.query.q?.trim();
      const ids = q && search ? await search(actor, 'projects', q) : null;
      const where: Prisma.ProjectWhereInput = {
        clientId: actor.clientId,
        ...(isAdmin(actor) ? {} : { ownerId: actor.userId }),
        status: req.query.status ?? { not: 'ARCHIVED' },
        ...(ids ? { id: { in: ids } } : {}),
      };
      const { skip, take, info } = pageArgs(req.query, req.query.page ? await db.project.count({ where }) : 0);
      const items = await db.project.findMany({ where, include: INCLUDE, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], skip, take });
      return { items: items.map(toProjectDto), ...info };
    },
  );

  app.get(
    '/projects/:id',
    { config: { access: ACCESS, delegatedPilot: 'GET /projects/:id' }, schema: { tags: ['projects'], params: IdParams, response: { 200: ProjectDto } } },
    async (req) => {
      const actor = req.actor!;
      const project = await loadProject(db, req.params.id, actor);
      if (req.pilotGrant) await validateDelegatedPilotProject(db, req.pilotGrant.config, actor, project);
      return toProjectDto(project);
    },
  );

  app.post('/projects/job-description/propose', {
    config: { access: ACCESS },
    schema: { tags: ['projects'], body: ProjectJdProposalRequest, response: { 200: ProjectJdProposal } },
  }, async (req, reply) => {
    await runCommandPrepared(db, req, reply, async (actor) => {
      const template = await db.template.findFirst({
        where: { id: req.body.templateId, clientId: actor.clientId, status: 'PUBLISHED', domain: { status: 'ACTIVE' } },
      });
      if (!template) throw notFound('Published template not found');
      requireUnarchived(template);
      const source = await jdSource(db, template, req.body);
      return { templateId: template.id, text: await proposeJd(jdWriter, source) };
    }, async ({ audit }, proposal) => {
      const proposalId = randomUUID();
      await audit({ entityType: 'ProjectJdProposal', entityId: proposalId, action: 'project.jd_proposed', after: {
        templateId: proposal.templateId, model: jdWriter.model, textHash: sha256(stableStringify(proposal.text)),
      } });
      return { status: 200, body: { ...proposal.text, proposalId } };
    });
    return reply;
  });

  app.get('/projects/:id/demographics', {
    config: { access: ACCESS },
    schema: { tags: ['projects'], params: IdParams, response: { 200: ProjectDemographicsView } },
  }, async (req) => {
    const p = await loadProject(db, req.params.id, req.actor!);
    const revision = p.demographicRevisions?.[0];
    return { revision: revision?.revision ?? 0, criteria: projectDemographics(revision), editable: await canEditProjectDemographics(db, p) };
  });

  app.put('/projects/:id/demographics', {
    config: { access: ACCESS },
    schema: { tags: ['projects'], params: IdParams, body: SaveProjectDemographics, response: { 200: ProjectDemographicsView } },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await loadProject(tx, req.params.id, actor);
      await lockSetup(tx, req.params.id);
      const p = await loadProject(tx, req.params.id, actor);
      if (!(await canEditProjectDemographics(tx, p))) throw conflict('Project demographics are fixed once tasks are assigned.');
      const before = p.demographicRevisions?.[0];
      const previousRevision = before?.revision ?? 0;
      if (req.body.expectedRevision !== previousRevision) throw conflict('Project demographics changed. Reload the project before saving.');
      if (p.submittedAt && !p.demographicFilters.length && !req.body.criteria.length) throw badRequest('Keep at least one demographic criterion.');
      const revision = previousRevision + 1;
      await tx.projectDemographicsRevision.create({ data: { projectId: p.id, revision, criteria: req.body.criteria, actorId: actor.userId } });
      if (p.status === 'DRAFT') await syncGeneratedJds(tx, p.id, audit);
      await audit({ entityType: 'Project', entityId: p.id, action: 'project.demographics_revised', before: { revision: previousRevision }, after: { revision } });
      return { status: 200, body: { revision, criteria: req.body.criteria, editable: true } };
    });
    return reply;
  });

  app.post(
    '/projects',
    { config: { access: ['PM', 'ADMIN'], delegatedPilot: 'POST /projects' }, schema: {
      tags: ['projects'], body: z.union([z.object({ task_reservation: TaskReservationRequest }).strict(), CreateProjectRequest]),
      response: { 200: TaskReservationResult, 201: z.union([ProjectDto, TaskReservationResult]) },
    } },
    async (req, reply) => {
      const pilot = req.pilotGrant;
      const input = req.body;
      if ('task_reservation' in input) {
        if (!pilot) throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'A scoped delegated pilot session is required.');
        const key = req.headers['idempotency-key'];
        if (typeof key !== 'string' || !key || key.length > 200) throw badRequest('A single Idempotency-Key header is required.');
        requirePilotTaskReservation(pilot, input.task_reservation);
        await runCommand(db, req, reply, (ctx) => reservePilotTask(ctx, pilot, input.task_reservation, key));
        return reply;
      }
      const pin = 'template' in input ? input.template : 'template_key' in input ? studioProjectPinFromFields(input) : null;
      if (pilot && ((!pin && !('review_only' in input)) || input.testOnly)) {
        throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'Choose an exact ordinary pilot project or its pre-release review.');
      }
      if ('review_only' in input) {
        const { bundle_sha256, task_reservation_sha256 } = input.review_only;
        const target = pilot?.config.targets.find((row) => row.stage === 'review_only' && row.bundle_sha256 === bundle_sha256);
        if (task_reservation_sha256 !== target?.task_reservation_sha256) {
          throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'Choose the exact task reservation for this pilot target.');
        }
      }
      if (pilot && (input.projectDemographics?.length || input.projectJd)) {
        throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'Project recruiting inputs require a staff session.');
      }
      const benchmarkOnly = !!pilot && !!pin;
      if (benchmarkOnly && (input.jobDescriptionId || input.jdGenerated || input.startDate || input.endDate ||
          input.demographicFilters?.length || input.taskCount || input.distinctTarget || input.maxPerExpert ||
          input.tptMinutes || input.coverageQuotas)) {
        throw new AppError(422, 'BENCHMARK_STAFFING_FIELDS_UNUSED', 'Benchmark projects do not use SME staffing fields.');
      }
      await runCommandPrepared(db, req, reply, async (actor) => {
        if (!('review_only' in input)) {
          if (pilot && pin) delegatedPilotProjectReservation(pilot.config, { family: pin.key, bundleSha256: pin.bundle_sha256, stage: 'ordinary' });
          return null;
        }
        if (!isAdmin(actor)) throw new AppError(403, 'FORBIDDEN', 'Only Admins can approve a review-only SME scope.');
        const { template_version_id, bundle_sha256, metric_protocol_ref, sme_user_ids, task_reservation_sha256 } = input.review_only;
        const reservation = pilot && task_reservation_sha256
          ? await prepareTaskReservation(db, actor.clientId, actor.userId, pilot, task_reservation_sha256, sme_user_ids)
          : undefined;
        const identity = await verifyStudioRelease(
          studio, { template_version_id, bundle_sha256, metric_protocol_ref }, true, reservation,
        );
        if (pilot) delegatedPilotProjectReservation(pilot.config, { family: identity.key, bundleSha256: bundle_sha256, stage: 'review_only', smeUserIds: sme_user_ids });
        return { identity, reservation };
      }, async (ctx, prepared) => {
        const { tx, actor, audit } = ctx;
        const identity = prepared?.identity;
        if ('client' in input && input.client && input.client !== actor.clientId) {
          const client = await tx.client.findUniqueOrThrow({ where: { id: actor.clientId }, select: { name: true } });
          if (input.client !== client.name) throw notFound('Project client not found');
        }
        const pending = 'review_only' in input && identity ? await ensureStudioReleasePin(tx, actor.clientId, input.review_only, identity) : null;
        const qualified = pin ? await qualifiedStudioProjectTemplate(tx, actor.clientId, pin) : null;
        const release = qualified ?? pending;
        const stage = 'review_only' in input ? 'review_only' : 'ordinary';
        const provenance = pilot ? delegatedApprovalProof(pilot.proof, DELEGATED_PROJECT_CREATE_SCOPE) : undefined;
        const pilotRelease = qualified ?? pending?.release;
        const reservedId = pilot && pilotRelease ? delegatedPilotProjectReservation(pilot.config, {
          family: pilotRelease.templateKey, bundleSha256: pilotRelease.bundleSha256, stage,
          smeUserIds: 'review_only' in input ? input.review_only.sme_user_ids : undefined,
        }) : undefined;
        if (reservedId) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${reservedId}))`;
          if (await tx.project.findUnique({ where: { id: reservedId }, select: { id: true } })) {
            throw new AppError(409, 'DELEGATED_PILOT_PROJECT_EXISTS', 'The reserved pilot project already exists.');
          }
        }
        const t = 'templateId' in input ? await offerableTemplate(tx, input.templateId, actor.clientId) : release!.template;
        await assertUniqueName(tx, actor.clientId, input.name);
        await assertJd(tx, input.jobDescriptionId, actor.clientId);
        const taskMode = input.taskMode ?? (t.taskModes.includes('AUTHORING') ? 'AUTHORING' : t.taskModes[0]!);
        const authoringExperience = input.authoringExperience ?? (release ? 'CLASSIC' : undefined);
        if (taskMode === 'AUTHORING' && !authoringExperience) throw new AppError(400, 'AUTHORING_EXPERIENCE_REQUIRED', 'Choose Classic, Chatbot or Both before creating an authoring project.');
        assertReviewRouteEnabled(input.reviewRoute);
        if (!t.taskModes.includes(taskMode)) throw badRequest(`This template does not allow ${taskMode.toLowerCase()} projects`);

        // D1: a case-selector template makes one task per value; the target can't be higher than that.
        const cases = caseSelectorOf(t.caseSelector);
        assertTargetWithinCases(cases, input.distinctTarget);
        // Defaults come from the template; the PM's values override them.
        const created = await tx.project.create({
          data: {
            distinctTarget: cases ? Math.min(t.defaultDistinctTarget, cases.values.length) : t.defaultDistinctTarget,
            maxPerExpert: t.defaultMaxPerExpert,
            openSlotShare: t.openSlotShare,
            tptMinutes: t.defaultTptMinutes,
            jobDescriptionId: t.defaultJdId,
            // New projects generate their JDs from the template unless the PM picks one.
            jdGenerated: input.jdGenerated ?? !input.jobDescriptionId,
            ...(scalarData(input) as Omit<Prisma.ProjectUncheckedCreateInput, 'clientId' | 'ownerId' | 'templateId' | 'templateVersion' | 'name'>),
            ...(input.projectJd ? { jdGenerated: true } : {}),
            ...(reservedId ? { id: reservedId } : {}),
            ...(provenance ? { delegatedApprovalProvenance: provenance } : {}),
            ...(benchmarkOnly ? {
              taskCount: null, distinctTarget: null, maxPerExpert: null, openSlotShare: null, tptMinutes: null,
              jobDescriptionId: null, jdGenerated: false,
            } : {}),
            taskMode,
            authoringExperience,
            clientId: actor.clientId,
            ownerId: actor.userId,
            templateId: t.id,
            templateVersion: t.version,
            name: input.name,
            // D-161: chosen once, here. An edit may resend it but never change it.
            testOnly: input.testOnly ?? false,
          },
        });
        if (pending && 'review_only' in input) {
          const reservation = prepared?.reservation;
          const digest = input.review_only.task_reservation_sha256;
          if (pilot && reservation && digest) {
            await consumeTaskReservation(ctx, pilot.proof, digest, reservation, created.id, pending.release);
          }
          await recordReviewOnlyBinding(tx, actor, created, pending.release, {
            ...input.review_only,
            ...(reservation && digest ? { reserved_task: { id: reservation.task_id, reservation_sha256: digest } } : {}),
          }, audit);
        }
        if (input.demographicFilters?.length) await replaceFilters(tx, created, input.demographicFilters);
        if (input.projectDemographics?.length) {
          await tx.projectDemographicsRevision.create({ data: { projectId: created.id, revision: 1, criteria: input.projectDemographics, actorId: actor.userId } });
          await audit({ entityType: 'Project', entityId: created.id, action: 'project.demographics_revised', after: { revision: 1 } });
        }
        if (!benchmarkOnly) await syncGeneratedJds(tx, created.id, audit, { entry: input.projectJd, actorId: actor.userId });
        const p = await loadProject(tx, created.id, actor);
        const body = toProjectDto(p);
        await audit({ entityType: 'Project', entityId: p.id, action: 'project.created', after: { status: 'DRAFT', name: p.name, templateId: t.id, templateVersion: t.version, template: body.template, authoringExperience: p.authoringExperience, reviewRoute: p.reviewRoute, testOnly: p.testOnly, ...(provenance ? { approval_provenance: provenance, stage } : {}) } });
        return { status: 201, body };
      });
      return reply;
    },
  );

  app.patch(
    '/projects/:id',
    { config: { access: ACCESS }, schema: { tags: ['projects'], params: IdParams, body: UpdateProjectRequest, response: { 200: ProjectDto } } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        await loadProject(tx, req.params.id, actor);
        await lockSetup(tx, req.params.id);
        const before = await loadProject(tx, req.params.id, actor);
        if (before.status !== 'DRAFT') {
          throw new AppError(409, 'PROJECT_NOT_EDITABLE', 'Only draft projects can be edited; submitted projects keep their snapshot.');
        }
        // D-161: a test project is chosen once, at creation; an edit may resend the same value but never change it.
        if (req.body.testOnly !== undefined && req.body.testOnly !== before.testOnly) {
          throw new AppError(409, 'TEST_PROJECT_FIXED', before.testOnly
            ? 'This is a test project, and that can’t be changed after the project is created. Create a new project for real work.'
            : 'This project isn’t a test project, and that can’t be changed after it is created. Create a new test project instead.');
        }
        assertReviewRouteEnabled(req.body.reviewRoute);
        if (req.body.reviewRoute && req.body.reviewRoute !== before.reviewRoute && await tx.taskInstance.count({ where: { projectId: before.id } })) throw new AppError(409, 'REVIEW_ROUTE_FROZEN', 'The review route cannot change after tasks are assigned.');
        if (req.body.authoringExperience && req.body.authoringExperience !== before.authoringExperience && await tx.taskInstance.count({where:{projectId:before.id}})) throw new AppError(409,'AUTHORING_CONFIGURATION_FROZEN','Authoring experience cannot change after tasks are assigned.');
        if (req.body.projectDemographics) {
          if (!(await canEditProjectDemographics(tx, before))) throw conflict('Project demographics are fixed once tasks are assigned.');
          const revision = before.demographicRevisions?.[0]?.revision ?? 0;
          if (req.body.expectedDemographicsRevision !== revision) throw conflict('Project demographics changed. Reload the project before saving.');
          await tx.projectDemographicsRevision.create({ data: {
            projectId: before.id, revision: revision + 1, criteria: req.body.projectDemographics, actorId: actor.userId,
          } });
          await audit({ entityType: 'Project', entityId: before.id, action: 'project.demographics_revised', before: { revision }, after: { revision: revision + 1 } });
        }
        const data = scalarData(req.body);
        if (req.body.projectJd) data.jdGenerated = true;
        if (req.body.templateId !== undefined && req.body.templateId !== before.templateId) {
          if (before.template.studioRelease || before.template.studioV4Release?.publication) throw new AppError(409, 'USE_PROJECT_REBIND', 'Rebind this project from its Setup page to change the Studio release.');
          const t = await offerableTemplate(tx, req.body.templateId, actor.clientId);
          data.templateId = t.id;
          data.templateVersion = t.version;
          if (req.body.taskMode === undefined && !t.taskModes.includes(before.taskMode)) data.taskMode = t.taskModes[0];
        }
        if (req.body.name !== undefined) await assertUniqueName(tx, actor.clientId, req.body.name, before.id);
        await assertJd(tx, req.body.jobDescriptionId, actor.clientId);
        // D1: the target never goes above the template's number of cases (checked against the template after the edit).
        const cases = caseSelectorOf((await tx.template.findUniqueOrThrow({ where: { id: (data.templateId as string | undefined) ?? before.templateId } })).caseSelector);
        assertTargetWithinCases(cases, req.body.distinctTarget ?? (data.templateId !== undefined ? before.distinctTarget : undefined));

        // Always touch updatedAt: an edit may change only the filters, and an empty update would match no row.
        const { count } = await tx.project.updateMany({ where: { id: before.id, status: 'DRAFT' }, data: { ...data, updatedAt: new Date() } });
        if (count === 0) throw new AppError(409, 'PROJECT_NOT_EDITABLE', 'This project was submitted or cancelled meanwhile.');
        if (req.body.demographicFilters) await replaceFilters(tx, before, req.body.demographicFilters);
        await syncGeneratedJds(tx, before.id, audit, { templateChanged: data.templateId !== undefined || (req.body.jdGenerated === true && !before.jdGenerated), entry: req.body.projectJd, actorId: actor.userId });

        const after = await loadProject(tx, before.id, actor);
        const changed = Object.keys(req.body) as (keyof ProjectDto)[];
        const pick = (d: ProjectDto) => Object.fromEntries(changed.map((k) => [k, d[k]]));
        await audit({ entityType: 'Project', entityId: before.id, action: 'project.updated', before: pick(toProjectDto(before)), after: pick(toProjectDto(after)) });
        return { status: 200, body: toProjectDto(after) };
      });
      return reply;
    },
  );

  app.get(
    '/projects/:id/job-descriptions',
    {
      config: { access: ACCESS },
      schema: { tags: ['projects'], params: IdParams, response: { 200: z.object({ author: JobDescriptionDto.nullable(), reviewer: JobDescriptionDto.nullable() }) } },
    },
    async (req) => {
      const p = await loadProject(db, req.params.id, req.actor!);
      const [author, reviewer] = await Promise.all([
        p.jobDescriptionId ? db.jobDescription.findUnique({ where: { id: p.jobDescriptionId } }) : null,
        p.reviewerJobDescriptionId ? db.jobDescription.findUnique({ where: { id: p.reviewerJobDescriptionId } }) : null,
      ]);
      return { author: author ? toJdDto(author) : null, reviewer: reviewer ? toJdDto(reviewer) : null };
    },
  );

  app.post(
    '/projects/:id/submit',
    { config: { access: ACCESS }, schema: { tags: ['projects'], params: IdParams, response: { 200: ProjectDto } } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
        await loadProject(tx, req.params.id, actor);
        await lockSetup(tx, req.params.id);
        const p = await loadProject(tx, req.params.id, actor);
        if (p.studioBindingEvents[0]?.state === 'review_only') {
          throw new AppError(409, 'STUDIO_REVIEW_ONLY', 'The project is restricted to SME review until Studio qualifies the signed bundle.');
        }
        if (p.status !== 'DRAFT') throw new AppError(409, 'NOT_A_DRAFT', `Only drafts can be submitted (this project is ${p.status}).`);

        const [attributes, jd, reviewerJd, client] = await Promise.all([
          tx.demographicAttribute.findMany({ where: { clientId: actor.clientId } }),
          p.jobDescriptionId ? tx.jobDescription.findFirst({ where: { id: p.jobDescriptionId, clientId: actor.clientId } }) : null,
          p.reviewerJobDescriptionId ? tx.jobDescription.findFirst({ where: { id: p.reviewerJobDescriptionId, clientId: actor.clientId } }) : null,
          tx.client.findUniqueOrThrow({ where: { id: actor.clientId } }),
        ]);
        const maxTaskCount = Number((client.settings as { maxTaskCount?: number }).maxTaskCount ?? DEFAULT_MAX_TASK_COUNT);
        const dto = toProjectDto(p);
        const input = { ...dto, taskMode: p.taskMode };
        const { problems, warnings } = submitProblems(input, {
          template: { ...p.template, offerable: await isOfferable(tx, p.template) },
          attributes,
          jobDescription: jd ? { wagePerTask: Number(jd.wagePerTask) } : null,
          maxTaskCount,
          jdProblems: [
            ...jdProblems(p.template.skills, p, jd, reviewerJd),
            ...(reviewerJd && !(Number(reviewerJd.wagePerTask) > 0) ? ['Set the wage per task on the reviewer job description'] : []),
          ],
        });
        if (problems.length > 0) {
          throw new AppError(422, 'PROJECT_INCOMPLETE', `Cannot submit yet: ${problems.join('; ')}.`, { problems, warnings });
        }

        // Freeze what FLOW 2 and the dataset rely on: the JD, the demographics and the computed figures.
        const snapshotJd = (row: Parameters<typeof toJdDto>[0]) => {
          const value = toJdDto(row);
          return { ...value, demographicProfile: [
            ...value.demographicProfile.filter((line) => !line.manualReview),
            ...demographicProfileLines(dto.projectDemographics ?? []),
          ] };
        };
        const jdSnapshot = await tx.jobDescriptionSnapshot.create({
          data: { clientId: actor.clientId, jobDescriptionId: jd!.id, data: snapshotJd(jd!) as unknown as Prisma.InputJsonValue },
        });
        const usedKeys = new Set(dto.demographicFilters.map((f) => f.attributeKey));
        const demographicsSnapshot = {
          filters: dto.demographicFilters,
          projectCriteria: dto.projectDemographics,
          revision: dto.demographicsRevision,
          attributes: attributes.filter((a) => usedKeys.has(a.key)).map((a) => ({ key: a.key, label: a.label, type: a.type })),
        };
        const figures = computeProjectFigures({ ...input, wagePerTask: Number(jd!.wagePerTask) });
        const now = new Date();

        const { count } = await tx.project.updateMany({
          where: { id: p.id, status: 'DRAFT' },
          data: {
            status: 'READY_FOR_STAFFING',
            submittedAt: now,
            jdSnapshotId: jdSnapshot.id,
            reviewerJdSnapshot: reviewerJd ? (snapshotJd(reviewerJd) as unknown as Prisma.InputJsonValue) : undefined,
            demographicsSnapshot: demographicsSnapshot as unknown as Prisma.InputJsonValue,
            requiredWorkers: figures.requiredWorkers,
            figures: figures as unknown as Prisma.InputJsonValue,
          },
        });
        if (count === 0) throw new AppError(409, 'NOT_A_DRAFT', 'This project was submitted or cancelled meanwhile.');

        // SPEC: coverage slots are generated on submit (authoring projects).
        const slots = await ensureSlots(tx, p.id);
        // MVP1 new flow: one task row per slot up front, so the PM or Admin assigns each task (none in the earlier flow).
        const tasks = (await forgeSettings(tx, p.clientId)).newFlow ? await ensureSlotTasks(tx, p.id) : null;
        // D19: one SME place per task at least, so every task can get its own author (audited when raised).
        if (tasks !== null) await raisePlacesToTaskCount(tx, p.id, audit);
        await audit({
          entityType: 'Project',
          entityId: p.id,
          action: 'project.submitted',
          before: { status: 'DRAFT' },
          after: { status: 'READY_FOR_STAFFING', templateId: p.templateId, templateVersion: p.templateVersion, jdSnapshotId: jdSnapshot.id, requiredWorkers: figures.requiredWorkers, slots, ...(tasks === null ? {} : { tasks }) },
        });
        await emit({
          name: 'project.ready_for_staffing',
          aggregateType: 'Project',
          aggregateId: p.id,
          payload: {
            projectId: p.id,
            templateId: p.templateId,
            templateVersion: p.templateVersion,
            jdSnapshotId: jdSnapshot.id,
            requiredWorkers: figures.requiredWorkers,
            taskMode: p.taskMode,
          },
        });
        return { status: 200, body: toProjectDto(await loadProject(tx, p.id, actor)) };
      });
      return reply;
    },
  );

  const transition = (path: string, action: string, from: ProjectStatus[], to: ProjectStatus) =>
    app.post(
      `/projects/:id/${path}`,
      { config: { access: ACCESS }, schema: { tags: ['projects'], params: IdParams, response: { 200: ProjectDto } } },
      async (req, reply) => {
        await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
          const p = await loadProject(tx, req.params.id, actor);
          if (!from.includes(p.status)) {
            throw new AppError(409, 'INVALID_TRANSITION', `A ${p.status} project cannot be ${action.split('.')[1]}.`);
          }
          const { count } = await tx.project.updateMany({ where: { id: p.id, status: p.status }, data: { status: to } });
          if (count === 0) throw new AppError(409, 'INVALID_TRANSITION', 'The project changed meanwhile; reload and try again.');
          await audit({ entityType: 'Project', entityId: p.id, action, before: { status: p.status }, after: { status: to } });
          return { status: 200, body: toProjectDto(await loadProject(tx, p.id, actor)) };
        });
        return reply;
      },
    );

  transition('cancel', 'project.cancelled', CANCELLABLE_STATUSES, 'CANCELLED');
  transition('pause', 'project.paused', ['IN_PROGRESS'], 'PAUSED');
  transition('resume', 'project.resumed', ['PAUSED'], 'IN_PROGRESS');

  app.delete(
    '/projects/:id',
    { config: { access: ['ADMIN'] }, schema: { tags: ['projects'], params: IdParams, response: { 200: z.object({ deleted: z.literal(true) }) } } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
        await tx.$queryRaw`SELECT id FROM "Project"
          WHERE id = ${req.params.id}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
        const project = await tx.project.findFirst({
          where: { id: req.params.id, clientId: actor.clientId },
          select: { name: true, template: { select: { studioRelease: true, studioV4Release: true } } },
        });
        if (!project) throw notFound('Project not found.');
        let outcome: string | undefined;
        try {
          const [row] = await tx.$queryRaw<{ outcome: string }[]>`
            SELECT public.delete_cancelled_project(${actor.clientId}::uuid, ${req.params.id}::uuid, ${actor.userId}::uuid) AS outcome`;
          outcome = row?.outcome;
        } catch (error) {
          const dbError = error as { code?: string; meta?: { code?: string } };
          if (dbError.code === 'P2010' && dbError.meta?.code === '23503') {
            throw conflict('A kept record still uses this project or one of its records.');
          }
          throw error;
        }
        if (outcome === 'missing') throw notFound('Project not found.');
        if (outcome === 'active') throw conflict('Cancel this project before deleting it.');
        if (outcome === 'exported') throw conflict('RL Gym has not released every recorded export pin, or a delegated review still uses this project.');
        if (outcome === 'in_use') throw conflict('A kept rule set or earning entry still references this project.');
        if (outcome !== 'deleted') throw new AppError(500, 'DELETE_FAILED', 'The project could not be deleted.');
        const { studioV4Release: v4, studioRelease: legacy } = project.template;
        if (v4 || legacy) {
          await emit({
            name: 'project.studio_pins_released', aggregateType: 'Project', aggregateId: req.params.id,
            payload: {
              schema: 'adi.project-pins-released.v1', source: 'authoring', project_id: req.params.id,
              templates: v4 ? [{ key: v4.templateKey, version: v4.version, release_id: v4.releaseId }] : [{
                key: legacy!.templateKey, version: legacy!.templateVersion, version_id: legacy!.studioTemplateVersionId,
              }],
            },
          });
        }
        await audit({ entityType: 'Project', entityId: req.params.id, action: 'project.deleted', before: { name: project.name, status: 'CANCELLED' } });
        return { status: 200, body: { deleted: true as const } };
      });
      return reply;
    },
  );
};
