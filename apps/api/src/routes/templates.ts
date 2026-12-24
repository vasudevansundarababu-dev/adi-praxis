import { asJson, readScreenPreview, screens, storeDefaultScreens } from '../benchmark-v3/v4-screen-store';
import { screenFit, type ScreenRevision } from '../benchmark-v3/v4-screens';
import { latestRetirement } from '../benchmark-v3/v4-selection';
import { jcsSha256 } from '../anvil/jcs';
import type { StudioPublicationClient } from '../anvil/studio-client';
import { isHandoff, isReceipt, type Receipt } from '../benchmark-v3/v4-release-contract';
import { caseSelectorOf } from '../tasks/task-service';
import { Prisma, type Domain, type Template } from '@prisma/client';
import {
  CoverageDimensions,
  CreateDomainRequest,
  CreateTemplateRequest,
  DomainDto,
  EdgeCaseCatalog,
  profileForTemplate,
  profileV2ForTemplate,
  profileForWorkflow,
  publishProblems,
  SetTutorialRequest,
  TemplateDto,
  UpdateTemplateRequest,
} from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Actor } from '../auth/actor';
import type { Db, Tx } from '../db';
import { AppError, conflict, notFound } from '../lib/errors';
import { runCommand } from '../platform/command';
import { loadUploadedProfiles } from '../templates/uploaded-profiles';
import { tutorialOf } from '../forge/tutorial';
import { requestTutorialRun, type TutorialSettings } from '../forge/tutorial-video/service';

type TemplateWithDomain = Template & {
  domain: Domain;
  studioV4Release?: { publication: { receipt: Prisma.JsonValue; deliveries: { message: string }[] } | null } | null;
};
const includePublication = {
  domain: true,
  studioV4Release: { include: { publication: {
    include: { deliveries: { take: 1, orderBy: [{ attemptedAt: 'desc' }, { id: 'desc' }] } },
  } } },
} satisfies Prisma.TemplateInclude;

/** A chosen authoring form must be a registered profile of the same workflow (owner, 11 Nov 2026). */
function assertProfile(workflowName: string, profileId: string | null | undefined) {
  if (!profileId) return;
  // E-021: a v2 form (sections by kind) of the same workflow is a valid choice too.
  if (profileV2ForTemplate({ workflowName, profileId })) return;
  const r = profileForTemplate({ workflowName, profileId });
  if (r.status !== 'ok') throw new AppError(400, 'UNKNOWN_PROFILE', r.status === 'unsupported' ? r.problems.join('; ') : `Unknown template profile ${profileId}`);
}

/**
 * A template version's agent mode follows the form it chooses (owner, 12 Nov 2026, Marketing Task2): a multi-agent form
 * makes the version multi-agent; clearing the form returns to the workflow's default form. Set only when the form is.
 */
function agentModeFor(workflowName: string, profileId: string | null): 'SINGLE' | 'MULTI' {
  const v2 = profileId ? profileV2ForTemplate({ workflowName, profileId }) : null;
  if (v2) return v2.agentMode;
  const r = profileId ? profileForTemplate({ workflowName, profileId }) : profileForWorkflow(workflowName);
  return r.status === 'ok' ? r.profile.agentMode : 'SINGLE';
}

export function toTemplateDto(t: TemplateWithDomain): TemplateDto {
  return {
    id: t.id,
    lineageId: t.lineageId,
    version: t.version,
    status: t.status,
    domainId: t.domainId,
    domainName: t.domain.name,
    workflowName: t.workflowName,
    primaryWork: t.primaryWork,
    verificationCriteria: t.verificationCriteria,
    humanGate: t.humanGate,
    taskDefinitionSchema: t.taskDefinitionSchema as Record<string, unknown>,
    collectionSchema: t.collectionSchema as Record<string, unknown>,
    defaultTptMinutes: t.defaultTptMinutes,
    skills: t.skills,
    taskModes: t.taskModes,
    coverageDimensions: CoverageDimensions.safeParse(t.coverageDimensions).data ?? { dimensions: [], cells: [] },
    edgeCaseCatalog: EdgeCaseCatalog.safeParse(t.edgeCaseCatalog).data ?? [],
    defaultDistinctTarget: t.defaultDistinctTarget,
    defaultMaxPerExpert: t.defaultMaxPerExpert,
    openSlotShare: Number(t.openSlotShare),
    similarityThreshold: Number(t.similarityThreshold),
    profileId: t.profileId,
    caseCount: caseSelectorOf(t.caseSelector)?.values.length ?? null,
    caseLabel: caseSelectorOf(t.caseSelector)?.field.replace(/_/g, ' ') ?? null,
    tutorial: tutorialOf(t),
    publishedAt: t.publishedAt?.toISOString() ?? null,
    studioDelivery: t.studioV4Release?.publication?.deliveries[0]?.message,
    publishedBy: (t.studioV4Release?.publication?.receipt as Receipt | undefined)?.published.by.name ?? null,
    retiredAt: t.retiredAt?.toISOString() ?? null,
    createdAt: t.createdAt.toISOString(),
    updatedAt: t.updatedAt.toISOString(),
  };
}

/**
 * Which templates a list returns:
 * - offerable: the newest PUBLISHED version of each workflow (what FLOW 1 offers PMs);
 * - latest: the newest version of each workflow, any status (the Admin catalog view);
 * - all: every version.
 */
export function selectView<T extends Pick<Template, 'lineageId' | 'version' | 'status'>>(
  rows: T[],
  view: 'offerable' | 'latest' | 'all',
): T[] {
  if (view === 'all') return rows;
  const best = new Map<string, T>();
  for (const r of rows) {
    if (view === 'offerable' && r.status !== 'PUBLISHED') continue;
    const cur = best.get(r.lineageId);
    if (!cur || r.version > cur.version) best.set(r.lineageId, r);
  }
  return rows.filter((r) => best.get(r.lineageId) === r);
}

const isAdmin = (actor: Actor | null) => !!actor?.roles.includes('ADMIN');

const IdParams = z.object({ id: z.string().uuid() });
const ListQuery = z.object({
  domainId: z.string().uuid().optional(),
  view: z.enum(['offerable', 'latest', 'all', 'archived']).optional(),
});
const ADMIN = ['ADMIN'] as const;
const ADMIN_OR_PM = ['ADMIN', 'PM'] as const;

/** Serialises changes to one workflow's versions (e.g. two Admins creating a new draft at once). */
async function lockLineage(tx: Tx, lineageId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`template:${lineageId}`}))`;
}

async function assertUniqueWorkflowName(tx: Tx, clientId: string, domainId: string, name: string, lineageId?: string) {
  const clash = await tx.template.findFirst({
    where: {
      clientId,
      domainId,
      workflowName: { equals: name, mode: 'insensitive' },
      ...(lineageId ? { lineageId: { not: lineageId } } : {}),
    },
  });
  if (clash) throw conflict(`A workflow named "${clash.workflowName}" already exists in this domain`);
}

/** Maps request fields onto Prisma data. JSON fields are stored already validated and normalised. */
function fieldData(body: z.infer<typeof UpdateTemplateRequest>): Prisma.TemplateUncheckedUpdateInput {
  const data: Prisma.TemplateUncheckedUpdateInput = {};
  const json = (v: unknown) => v as Prisma.InputJsonValue;
  if (body.workflowName !== undefined) data.workflowName = body.workflowName;
  if (body.primaryWork !== undefined) data.primaryWork = body.primaryWork;
  if (body.verificationCriteria !== undefined) data.verificationCriteria = body.verificationCriteria;
  if (body.humanGate !== undefined) data.humanGate = body.humanGate;
  if (body.taskDefinitionSchema !== undefined) data.taskDefinitionSchema = json(body.taskDefinitionSchema);
  if (body.collectionSchema !== undefined) data.collectionSchema = json(body.collectionSchema);
  if (body.defaultTptMinutes !== undefined) data.defaultTptMinutes = body.defaultTptMinutes;
  if (body.skills !== undefined) data.skills = [...new Set(body.skills)];
  if (body.taskModes !== undefined) data.taskModes = [...new Set(body.taskModes)];
  if (body.coverageDimensions !== undefined) data.coverageDimensions = json(body.coverageDimensions);
  if (body.edgeCaseCatalog !== undefined) data.edgeCaseCatalog = json(body.edgeCaseCatalog);
  if (body.defaultDistinctTarget !== undefined) data.defaultDistinctTarget = body.defaultDistinctTarget;
  if (body.defaultMaxPerExpert !== undefined) data.defaultMaxPerExpert = body.defaultMaxPerExpert;
  if (body.openSlotShare !== undefined) data.openSlotShare = body.openSlotShare;
  if (body.similarityThreshold !== undefined) data.similarityThreshold = body.similarityThreshold;
  if (body.profileId !== undefined) data.profileId = body.profileId;
  return data;
}

/** Admin template catalog: Domain -> Workflow templates, versioning, publish and retire (SPEC M1). */
export const templateRoutes: FastifyPluginAsyncZod<{ db: Db; tutorial?: TutorialSettings; studio?: StudioPublicationClient }> = async (app, { db, tutorial, studio }) => {
  const findTemplate = async (tx: Db | Tx, id: string, clientId: string) =>
    tx.template.findFirst({ where: { id, clientId }, include: includePublication });

  // ── Domains ──

  app.get(
    '/domains',
    { config: { access: ADMIN_OR_PM }, schema: { tags: ['templates'], response: { 200: z.object({ items: z.array(DomainDto) }) } } },
    async (req) => {
      const items = await db.domain.findMany({ where: { clientId: req.actor!.clientId }, orderBy: { name: 'asc' } });
      return { items: items.map((d) => ({ id: d.id, name: d.name, status: d.status })) };
    },
  );

  app.post(
    '/domains',
    { config: { access: ADMIN }, schema: { tags: ['templates'], body: CreateDomainRequest, response: { 201: DomainDto } } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const clash = await tx.domain.findFirst({
          where: { clientId: actor.clientId, name: { equals: req.body.name, mode: 'insensitive' } },
        });
        if (clash) throw conflict(`Domain "${clash.name}" already exists`);
        const d = await tx.domain.create({ data: { clientId: actor.clientId, name: req.body.name } });
        const body = { id: d.id, name: d.name, status: d.status };
        await audit({ entityType: 'Domain', entityId: d.id, action: 'domain.created', after: body });
        return { status: 201, body };
      });
      return reply;
    },
  );

  // ── Templates: reads ──

  app.get(
    '/templates',
    {
      config: { access: ADMIN_OR_PM },
      schema: { tags: ['templates'], querystring: ListQuery, response: { 200: z.object({ items: z.array(TemplateDto) }) } },
    },
    async (req) => {
      // PMs only ever see what FLOW 1 may offer; Admins default to one row per workflow.
      const view = req.query.view === 'archived' ? 'archived' : isAdmin(req.actor) ? (req.query.view ?? 'latest') : req.query.view === 'offerable' ? 'offerable' : 'latest';
      const rows = await db.template.findMany({
        where: {
          clientId: req.actor!.clientId,
          ...(req.query.domainId ? { domainId: req.query.domainId } : {}),
          ...(view === 'offerable' ? { status: 'PUBLISHED', domain: { status: 'ACTIVE' }, studioV4Release: { publication: { isNot: null } } } : { status: view === 'archived' ? 'ARCHIVED' : { not: 'ARCHIVED' } }),
        },
        include: {
          ...includePublication,
          studioV4Release: { include: { ...includePublication.studioV4Release.include, fitStatuses: latestRetirement } },
        },
        orderBy: [{ domain: { name: 'asc' } }, { workflowName: 'asc' }, { version: 'desc' }],
      });
      const visible = view === 'offerable'
        ? rows.filter((row) => !row.studioV4Release?.fitStatuses[0]?.retired)
        : view === 'latest' && !isAdmin(req.actor) ? rows.filter((row) => row.status === 'PUBLISHED' && row.domain.status === 'ACTIVE') : rows;
      // The project picker offers each eligible V4 release, including a restored version.
      return { items: (view === 'offerable' || view === 'archived' ? visible : selectView(visible, view)).map(toTemplateDto) };
    },
  );

  app.get(
    '/templates/:id',
    { config: { access: ADMIN_OR_PM }, schema: { tags: ['templates'], params: IdParams, response: { 200: TemplateDto } } },
    async (req) => {
      const t = await findTemplate(db, req.params.id, req.actor!.clientId);
      // PMs may read any PUBLISHED or RETIRED version (projects keep theirs), never drafts.
      if (!t || (!isAdmin(req.actor) && t.status === 'DRAFT')) throw notFound('Template not found');
      return toTemplateDto(t);
    },
  );

  app.get(
    '/templates/:id/versions',
    {
      config: { access: ADMIN },
      schema: { tags: ['templates'], params: IdParams, response: { 200: z.object({ items: z.array(TemplateDto) }) } },
    },
    async (req) => {
      const t = await findTemplate(db, req.params.id, req.actor!.clientId);
      if (!t) throw notFound('Template not found');
      const rows = await db.template.findMany({
        where: { lineageId: t.lineageId, clientId: req.actor!.clientId },
        include: includePublication,
        orderBy: { version: 'desc' },
      });
      return { items: rows.map(toTemplateDto) };
    },
  );

  // ── Templates: commands ──

  app.post(
    '/templates',
    { config: { access: ADMIN }, schema: { tags: ['templates'], body: CreateTemplateRequest, response: { 201: TemplateDto } } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const domain = await tx.domain.findFirst({ where: { id: req.body.domainId, clientId: actor.clientId } });
        if (!domain) throw notFound('Domain not found');
        await assertUniqueWorkflowName(tx, actor.clientId, domain.id, req.body.workflowName);
        await loadUploadedProfiles(tx as unknown as Db);
        assertProfile(req.body.workflowName, req.body.profileId);
        const { domainId, ...fields } = req.body;
        const t = await tx.template.create({
          data: {
            ...(fieldData(fields) as Prisma.TemplateUncheckedCreateInput),
            ...(req.body.profileId !== undefined ? { agentMode: agentModeFor(req.body.workflowName, req.body.profileId ?? null) } : {}),
            clientId: actor.clientId,
            domainId,
            workflowName: req.body.workflowName,
            lineageId: randomUUID(),
            version: 1,
            status: 'DRAFT',
          },
          include: { domain: true },
        });
        const body = toTemplateDto(t);
        await audit({ entityType: 'Template', entityId: t.id, action: 'template.created', after: body });
        return { status: 201, body };
      });
      return reply;
    },
  );

  app.patch(
    '/templates/:id',
    {
      config: { access: ADMIN },
      schema: { tags: ['templates'], params: IdParams, body: UpdateTemplateRequest, response: { 200: TemplateDto } },
    },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const before = await findTemplate(tx, req.params.id, actor.clientId);
        if (!before) throw notFound('Template not found');
        if (before.status !== 'DRAFT') {
          throw new AppError(409, 'TEMPLATE_NOT_EDITABLE', 'Only drafts can be edited. Create a new version to change a published template.');
        }
        if (req.body.workflowName !== undefined) {
          await assertUniqueWorkflowName(tx, actor.clientId, before.domainId, req.body.workflowName, before.lineageId);
        }
        await loadUploadedProfiles(tx as unknown as Db);
        assertProfile(req.body.workflowName ?? before.workflowName, req.body.profileId === undefined ? before.profileId : req.body.profileId);
        // Guard against a concurrent publish: only update while still DRAFT.
        const mode = req.body.profileId !== undefined ? agentModeFor(req.body.workflowName ?? before.workflowName, req.body.profileId ?? null) : before.agentMode;
        const { count } = await tx.template.updateMany({ where: { id: before.id, status: 'DRAFT' }, data: { ...fieldData(req.body), agentMode: mode } });
        if (count === 0) throw new AppError(409, 'TEMPLATE_NOT_EDITABLE', 'This draft was published or retired meanwhile.');
        const after = (await findTemplate(tx, before.id, actor.clientId))!;
        const changed = Object.keys(req.body) as (keyof TemplateDto)[];
        const pick = (dto: TemplateDto) => Object.fromEntries(changed.map((k) => [k, dto[k]]));
        await audit({
          entityType: 'Template',
          entityId: before.id,
          action: 'template.updated',
          before: { ...pick(toTemplateDto(before)), ...(mode !== before.agentMode ? { agentMode: before.agentMode } : {}) },
          after: { ...pick(toTemplateDto(after)), ...(mode !== before.agentMode ? { agentMode: after.agentMode } : {}) },
        });
        return { status: 200, body: toTemplateDto(after) };
      });
      return reply;
    },
  );

  app.post(
    '/templates/:id/versions',
    { config: { access: ADMIN }, schema: { tags: ['templates'], params: IdParams, response: { 201: TemplateDto } } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const source = await findTemplate(tx, req.params.id, actor.clientId);
        if (!source) throw notFound('Template not found');
        if (source.status === 'DRAFT') {
          throw new AppError(409, 'TEMPLATE_IS_DRAFT', 'This version is still a draft; edit it directly.');
        }
        await lockLineage(tx, source.lineageId);
        const versions = await tx.template.findMany({ where: { lineageId: source.lineageId }, orderBy: { version: 'desc' } });
        const draft = versions.find((v) => v.status === 'DRAFT');
        if (draft) {
          throw new AppError(409, 'DRAFT_EXISTS', `Version ${draft.version} of this workflow is already a draft (${draft.id}).`);
        }
        const { id: _id, createdAt: _c, updatedAt: _u, publishedAt: _p, retiredAt: _r, ...copy } = source;
        const t = await tx.template.create({
          data: {
            ...copy,
            domain: undefined,
            taskDefinitionSchema: copy.taskDefinitionSchema as Prisma.InputJsonValue,
            collectionSchema: copy.collectionSchema as Prisma.InputJsonValue,
            coverageDimensions: copy.coverageDimensions as Prisma.InputJsonValue,
            edgeCaseCatalog: copy.edgeCaseCatalog as Prisma.InputJsonValue,
            // Same form, same case selector (null stays null).
            caseSelector: copy.caseSelector === null ? Prisma.DbNull : (copy.caseSelector as Prisma.InputJsonValue),
            tutorialChapters: copy.tutorialChapters === null ? Prisma.DbNull : (copy.tutorialChapters as Prisma.InputJsonValue),
            version: versions[0]!.version + 1,
            status: 'DRAFT',
          } as Prisma.TemplateUncheckedCreateInput,
          include: { domain: true },
        });
        const body = toTemplateDto(t);
        await audit({
          entityType: 'Template',
          entityId: t.id,
          action: 'template.version_created',
          before: { sourceId: source.id, sourceVersion: source.version },
          after: body,
        });
        return { status: 201, body };
      });
      return reply;
    },
  );

  // MVP1 step 7: the tutorial video every task of this template shows. Display metadata, not part of the authored
  // contract: it is set on every version of the workflow (projects keep the version they use), with no new version.
  app.put(
    '/templates/:id/tutorial',
    { config: { access: ADMIN }, schema: { tags: ['templates'], params: IdParams, body: SetTutorialRequest, response: { 200: TemplateDto } } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const t = await findTemplate(tx, req.params.id, actor.clientId);
        if (!t) throw notFound('Template not found');
        await lockLineage(tx, t.lineageId);
        const videoUrl = req.body.videoUrl;
        const chapters = videoUrl ? [...(req.body.chapters ?? [])].sort((a, b) => a.at - b.at) : [];
        const { count } = await tx.template.updateMany({
          where: { lineageId: t.lineageId, clientId: actor.clientId },
          data: { tutorialVideoUrl: videoUrl, tutorialChapters: videoUrl ? (chapters as Prisma.InputJsonValue) : Prisma.DbNull },
        });
        const after = (await findTemplate(tx, t.id, actor.clientId))!;
        await audit({
          entityType: 'Template',
          entityId: t.id,
          action: 'template.tutorial_set',
          before: { tutorial: tutorialOf(t) },
          after: { tutorial: tutorialOf(after), lineageId: t.lineageId, versions: count },
        });
        return { status: 200, body: toTemplateDto(after) };
      });
      return reply;
    },
  );

  const ScreenParams = IdParams.extend({ screen: z.enum(screens) });
  const PreviewVersion = z.object({
    expectedVersion: z.number().int().positive(),
    expectedDraft: z.number().int().positive().nullable(),
  }).strict();
  const screenAccess = { access: ADMIN };
  const screenPin = async (tx: Db | Tx, id: string, clientId: string) => {
    const template = await findTemplate(tx, id, clientId);
    const pin = template?.studioV4Release?.publication ? template.studioV4Release : null;
    if (!template || !pin) throw notFound('Published Studio template not found');
    return { ...pin, lineageId: template.lineageId };
  };
  const assertPreview = (
    preview: Awaited<ReturnType<typeof readScreenPreview>>,
    expected: z.infer<typeof PreviewVersion>,
  ) => {
    if (!preview.current) throw notFound('This template has no setup needs');
    if (preview.current.definition.version !== expected.expectedVersion ||
        (preview.draft?.revision ?? null) !== expected.expectedDraft) {
      throw conflict('The screen preview changed. Reload it before continuing.');
    }
    return preview.current;
  };

  app.get('/templates/:id/screens/:screen', {
    config: screenAccess, schema: { tags: ['templates'], params: ScreenParams },
  }, async (req) => {
    const pin = await screenPin(db, req.params.id, req.actor!.clientId);
    return readScreenPreview(db, pin, req.params.screen);
  });

  app.put('/templates/:id/screens/:screen/draft', {
    config: screenAccess,
    schema: {
      tags: ['templates'], params: ScreenParams,
      body: PreviewVersion.extend({ tabs: z.array(z.unknown()).min(1), fields: z.array(z.unknown()) }),
    },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const pin = await screenPin(tx, req.params.id, actor.clientId);
      await lockLineage(tx, pin.lineageId);
      const preview = await readScreenPreview(tx, pin, req.params.screen);
      const active = assertPreview(preview, req.body);
      const { approved: _approved, ...base } = active.definition;
      const definition = { ...base, default: true, tabs: req.body.tabs, fields: req.body.fields };
      const fit = screenFit(definition, preview.template);
      if (fit.length) throw new AppError(422, 'SCREEN_DOES_NOT_FIT', 'The layout does not fit this template.', { fit });
      const last = await tx.studioV4ScreenDraft.findFirst({
        where: { templateId: pin.templateId, screen: req.params.screen }, orderBy: { revision: 'desc' },
      });
      const revision = (last?.revision ?? 0) + 1;
      const baseVersion = active.definition.version;
      await tx.studioV4ScreenDraft.create({
        data: { templateId: pin.templateId, screen: req.params.screen, revision, baseVersion, definition: asJson(definition) },
      });
      await audit({ entityType: 'Template', entityId: pin.templateId, action: 'template.screen_draft_saved', after: { screen: req.params.screen, baseVersion, revision } });
      return { status: 200, body: { revision, definition } };
    });
    return reply;
  });

  app.post('/templates/:id/screens/:screen/approve', {
    config: screenAccess, schema: { tags: ['templates'], params: ScreenParams, body: PreviewVersion },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const pin = await screenPin(tx, req.params.id, actor.clientId);
      await lockLineage(tx, pin.lineageId);
      const preview = await readScreenPreview(tx, pin, req.params.screen);
      const active = assertPreview(preview, req.body);
      const approver = await tx.user.findFirst({
        where: { id: actor.userId, clientId: actor.clientId }, select: { name: true, email: true },
      });
      if (!approver?.name || !approver.email) throw conflict('The approver has no recorded name or email.');
      const selected = preview.draft?.definition ?? active.definition;
      const edit = jcsSha256({ tabs: selected.tabs, fields: selected.fields }) !==
        jcsSha256({ tabs: active.definition.tabs, fields: active.definition.fields });
      const definition = {
        ...selected,
        version: active.definition.version + 1,
        default: active.definition.default && !edit,
        approved: { by: approver, at: new Date().toISOString() },
      };
      const fit = screenFit(definition, preview.template);
      if (fit.length) throw new AppError(422, 'SCREEN_DOES_NOT_FIT', 'The layout does not fit this template.', { fit });
      const content: ScreenRevision = {
        definition,
        review: definition.fields.map(({ field }) => ({ field, changed: false })),
      };
      await tx.studioV4ScreenRevision.create({
        data: { templateId: pin.templateId, screen: req.params.screen, version: definition.version, content: asJson(content) },
      });
      await audit({
        entityType: 'Template', entityId: pin.templateId, action: 'template.screen_approved',
        before: { screen: req.params.screen, version: active.definition.version, draft: req.body.expectedDraft },
        after: { screen: req.params.screen, version: definition.version, approval: definition.approved },
      });
      return { status: 200, body: content };
    });
    return reply;
  });

  app.post(
    '/templates/:id/publish',
    {
      config: { access: ADMIN },
      schema: { tags: ['templates'], params: IdParams, response: { 200: TemplateDto } },
      preSerialization: async (req, reply, payload) => {
        if (reply.statusCode >= 300) return payload;
        const published = await db.studioV4Publication.findFirst({
          where: { templateId: req.params.id, release: { clientId: req.actor!.clientId } },
        });
        if (!published) return payload;
        const message = studio
          ? await studio.send(published.receipt)
          : 'Run C4 setup to enable the Authoring to Studio link.';
        try {
          await db.studioV4PublicationDelivery.create({ data: { templateId: published.templateId, message } });
        } catch (error) {
          req.log.warn({ err: error, templateId: published.templateId }, 'Publication delivery status could not be saved');
        }
        return { ...payload as object, studioDelivery: message };
      },
    },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
        const t = await findTemplate(tx, req.params.id, actor.clientId);
        if (!t) throw notFound('Template not found');
        if (t.status !== 'DRAFT') throw new AppError(409, 'NOT_A_DRAFT', `Only drafts can be published (this one is ${t.status}).`);
        if (t.studioV4Release) {
          await lockLineage(tx, t.lineageId);
          const pin = t.studioV4Release;
          const handoff = pin.handoff;
          if (!isHandoff(handoff) || handoff.release.id !== pin.releaseId ||
              handoff.release.tenant !== pin.studioTenant || handoff.digest !== pin.digest ||
              handoff.template.key !== pin.templateKey || handoff.template.version !== t.version ||
              pin.version !== t.version || pin.clientId !== actor.clientId || !actor.name) {
            throw conflict('The draft does not match its Studio release or the publisher has no recorded name.');
          }
          const now = new Date();
          const receipt: Receipt = {
            schema_version: 'adi.utility.publish-receipt.v1',
            release: { id: pin.releaseId, digest: pin.digest },
            authoring: { template_version_id: t.id },
            published: { by: { id: actor.userId, name: actor.name }, at: now.toISOString() },
          };
          if (!isReceipt(receipt, handoff)) throw conflict('The publication receipt could not be validated.');
          const { count } = await tx.template.updateMany({
            where: { id: t.id, clientId: actor.clientId, status: 'DRAFT' },
            data: { status: 'PUBLISHED', publishedAt: now },
          });
          if (count !== 1) throw conflict('This draft was published or retired meanwhile.');
          await tx.studioV4Publication.create({ data: { templateId: t.id, receipt } });
          await storeDefaultScreens(tx, pin);
          await audit({
            entityType: 'Template', entityId: t.id, action: 'template.published',
            before: { status: 'DRAFT' }, after: { status: 'PUBLISHED', version: t.version, receipt },
          });
          const after = (await findTemplate(tx, t.id, actor.clientId))!;
          return { status: 200, body: toTemplateDto(after) };
        }
        if (t.domain.status !== 'ACTIVE') throw conflict('The domain is retired');
        await loadUploadedProfiles(tx as unknown as Db);
        assertProfile(t.workflowName, t.profileId);
        const problems = publishProblems(t);
        if (problems.length > 0) {
          throw new AppError(422, 'TEMPLATE_INCOMPLETE', `Cannot publish yet: ${problems.join('; ')}.`);
        }
        await lockLineage(tx, t.lineageId);
        const { count } = await tx.template.updateMany({
          where: { id: t.id, status: 'DRAFT' },
          data: { status: 'PUBLISHED', publishedAt: new Date() },
        });
        if (count === 0) throw new AppError(409, 'NOT_A_DRAFT', 'This draft was published or retired meanwhile.');
        const after = (await findTemplate(tx, t.id, actor.clientId))!;
        await audit({
          entityType: 'Template',
          entityId: t.id,
          action: 'template.published',
          before: { status: 'DRAFT' },
          after: { status: 'PUBLISHED', version: after.version },
        });
        // D2: in staging and production the tutorial video is part of publish, but it never blocks it: a refusal (caps,
        // no sections form, generation off) is audited and the publish still succeeds. QA and local never generate here.
        // A savepoint keeps even an unexpected error in the tutorial request from rolling back the publish.
        if (tutorial?.tutorial.onPublish) {
          await tx.$executeRawUnsafe('SAVEPOINT tutorial_on_publish');
          try {
            await requestTutorialRun(tx, { clientId: actor.clientId, audit, emit }, tutorial, { template: after, trigger: 'PUBLISH', requestedBy: actor.userId });
            await tx.$executeRawUnsafe('RELEASE SAVEPOINT tutorial_on_publish');
          } catch (err) {
            await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT tutorial_on_publish');
            req.log.warn({ err, templateId: after.id }, 'tutorial video request failed; the template is published without it');
          }
        }
        return { status: 200, body: toTemplateDto(after) };
      });
      return reply;
    },
  );

  app.post(
    '/templates/:id/retire',
    { config: { access: ADMIN }, schema: { tags: ['templates'], params: IdParams, response: { 200: TemplateDto } } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const t = await findTemplate(tx, req.params.id, actor.clientId);
        if (!t) throw notFound('Template not found');
        if (t.status !== 'PUBLISHED') throw new AppError(409, 'NOT_PUBLISHED', `Only published templates can be retired (this one is ${t.status}).`);
        await lockLineage(tx, t.lineageId);
        // Retiring hides the workflow from new projects: every published version of it is retired, so an older
        // version never resurfaces in FLOW 1. Projects keep the version row they reference, so nothing breaks.
        const published = await tx.template.findMany({ where: { lineageId: t.lineageId, status: 'PUBLISHED' } });
        const now = new Date();
        await tx.template.updateMany({
          where: { id: { in: published.map((p) => p.id) } },
          data: { status: 'RETIRED', retiredAt: now },
        });
        for (const p of published) {
          await audit({
            entityType: 'Template',
            entityId: p.id,
            action: 'template.retired',
            before: { status: 'PUBLISHED' },
            after: { status: 'RETIRED', version: p.version },
          });
        }
        return { status: 200, body: toTemplateDto((await findTemplate(tx, t.id, actor.clientId))!) };
      });
      return reply;
    },
  );
};
