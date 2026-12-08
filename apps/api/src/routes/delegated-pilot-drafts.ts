import { randomUUID } from 'node:crypto';
import type { Candidate, ProjectStudioBindingEvent, SmeUser, StudioTemplateRelease, TaskInstance } from '@prisma/client';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import type { Actor } from '../auth/actor';
import { delegatedApprovalProof, delegatedPilotProjectPin, type DelegatedPilotContext } from '../auth/delegated-pilot';
import { validateDelegatedPilotProject } from '../benchmark-v3/delegated-pilot-project';
import { DelegatedTaskDraftRequest, persistedDelegatedTaskDraft } from '../benchmark-v3/delegated-task-draft';
import { submittedCoverageSubject } from '../benchmark-v3/coverage-signoff';
import { checkedDelegatedTaskSignoff, delegatedTaskSignoff, DELEGATED_SME_SIGNOFF_SCOPE, readDelegatedTaskEvidence } from '../benchmark-v3/delegated-task-signoff';
import { checkStudioDraft } from '../benchmark-v3/studio-draft-check';
import type { StudioTaskAuthoring } from '../benchmark-v3/task-draft';
import { projectBindingOf } from '../benchmark-v3/project-review-binding';
import { verifiedConsumedTaskReservation } from '../benchmark-v3/task-reservation';
import { AdministrativeAssignment } from '../benchmark-v3/task-reservation-contract';
import type { Db, Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import { runCommand, runCommandPrepared } from '../platform/command';
import { policyProject } from '../policy/access';
import { conversationInputProblems } from '../tasks/conversation/guards';

const Project = z.object({ id: z.string().uuid() });
const SignParams = Project.extend({ taskId: z.string().uuid() });
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Sign = z.object({ expected_revision: z.number().int().positive(), bundle_sha256: Hash, output_sha256: Hash }).strict();
const DRAFT_SCOPE = 'authoring.task_draft.save';
const ACCESS = ['ADMIN'] as const;
const refuse = () => new AppError(403, 'DELEGATED_PILOT_REFUSED', 'A scoped delegated pilot session is required.');

type BoundTask = Pick<TaskInstance, 'id' | 'projectId' | 'input' | 'assignedToId'> & {
  assignedTo: (Candidate & { smeUser: SmeUser }) | null;
};

function administrativeAssignment(input: TaskInstance['input']) {
  const pin = input as { studio_administrative_assignment?: unknown } | null;
  return AdministrativeAssignment.safeParse(pin?.studio_administrative_assignment).data;
}

async function reviewTaskAssignment(
  db: Db | Tx, actor: Actor, pilot: DelegatedPilotContext, release: StudioTemplateRelease,
  binding: ProjectStudioBindingEvent | null, task: BoundTask,
) {
  const pin = task.input as { studio_review_binding_id?: unknown; studio_review_bundle_sha256?: unknown; studio_task_reservation_sha256?: unknown } | null;
  const refused = () => new AppError(409, 'DELEGATED_PILOT_SME_SCOPE_REQUIRED', 'The draft needs the exact scoped assignee and review binding.');
  if (binding?.state !== 'review_only' || pin?.studio_review_binding_id !== binding.id ||
      pin.studio_review_bundle_sha256 !== release.bundleSha256) throw refused();
  const target = delegatedPilotProjectPin(pilot.config, {
    projectId: task.projectId, family: release.templateKey, bundleSha256: release.bundleSha256,
  });
  const assignment = administrativeAssignment(task.input);
  if (target?.administrative_actor_id) {
    if (!assignment || assignment.actor_id !== actor.userId || assignment.actor_id !== target.administrative_actor_id ||
        task.assignedToId !== null || binding.smeUserIds.length || !target.task_reservation_sha256 ||
        pin.studio_task_reservation_sha256 !== target.task_reservation_sha256) throw refused();
    await verifiedConsumedTaskReservation(
      db, actor.clientId, task.projectId, release, task.id, 1, pin.studio_task_reservation_sha256, assignment,
    );
    return assignment;
  }
  const assignee = task.assignedTo;
  if (assignment || !assignee || assignee.deletedAt || assignee.clientId !== actor.clientId ||
      assignee.smeUser.accountStatus !== 'ACTIVE' || !binding.smeUserIds.includes(assignee.smeUserId)) throw refused();
  return undefined;
}

async function signedDraftSubject(
  db: Db | Tx, actor: Actor, pilot: DelegatedPilotContext, projectId: string, taskId: string, pin: z.infer<typeof Sign>,
) {
  const project = await policyProject(db, actor, projectId);
  const release = await validateDelegatedPilotProject(db, pilot.config, actor, project);
  const binding = await projectBindingOf(db, projectId, actor.clientId);
  const task = await db.taskInstance.findFirst({
    where: { id: taskId, clientId: actor.clientId, projectId, taskType: 'AUTHORING' },
    include: { assignedTo: { include: { smeUser: true } } },
  });
  if (!task) throw notFound('Task not found');
  const assignment = await reviewTaskAssignment(db, actor, pilot, release, binding, task);
  const draft = persistedDelegatedTaskDraft(task.drafting);
  if (!draft || task.status !== 'ASSIGNED' || task.revision !== pin.expected_revision || pin.bundle_sha256 !== release.bundleSha256 ||
      draft.actor_id !== actor.userId || draft.revision !== task.revision || draft.bundle_sha256 !== release.bundleSha256 ||
      draft.output_sha256 !== pin.output_sha256 || jcsSha256(task.output) !== pin.output_sha256) {
    throw new AppError(409, 'DELEGATED_PILOT_DRAFT_PINS_CHANGED', 'The delegated draft, revision or bundle changed before sign-off.');
  }
  return { task, assignment };
}

export const delegatedPilotDraftRoutes: FastifyPluginAsyncZod<{ db: Db; authoring?: StudioTaskAuthoring }> = async (app, { db, authoring }) => {
  app.get('/projects/:id/automation-task-drafts', {
    config: { access: ACCESS, delegatedPilot: 'GET /projects/:id/automation-task-drafts' }, schema: { tags: ['projects'], params: Project },
  }, async (req) => {
    const project = await policyProject(db, req.actor!, req.params.id);
    const pilot = req.pilotGrant;
    if (pilot) await validateDelegatedPilotProject(db, pilot.config, req.actor!, project);
    const reviewBinding = pilot ? await projectBindingOf(db, project.id, project.clientId) : null;
    const tasks = await db.taskInstance.findMany({
      where: { clientId: project.clientId, projectId: project.id, taskType: 'AUTHORING' },
      select: { id: true, revision: true, drafting: true, input: true },
      orderBy: { id: 'asc' }, take: 50,
    });
    const review = reviewBinding?.state === 'review_only';
    const evidence = review ? await db.benchmarkDelegatedTaskEvidence.findMany({
      where: { clientId: project.clientId, projectId: project.id, bundleSha256: reviewBinding.bundleSha256,
        taskId: { in: tasks.map((task) => task.id) } },
    }) : [];
    const signoffs = evidence.filter((row) => tasks.some((task) => task.id === row.taskId && task.revision === row.draftRevision)).map((row) => {
      const { procedure, coverage } = readDelegatedTaskEvidence(row);
      return { task_id: row.taskId, revision: row.draftRevision, evidence_id: row.id, bundle_sha256: row.bundleSha256,
        procedure_sha256: procedure.sha256, coverage_attestation_sha256: coverage.sha256 };
    });
    return {
      ...(review ? {
        project_id: project.id, bundle_sha256: reviewBinding.bundleSha256,
        tasks: tasks.map((task) => {
          const assignment = administrativeAssignment(task.input);
          return { task_id: task.id, revision: task.revision, ...(assignment ? { administrative_assignment: assignment } : {}) };
        }), signoffs,
      } : {}),
      items: tasks.flatMap((task) => {
        const provenance = persistedDelegatedTaskDraft(task.drafting);
        return provenance ? [{ task_id: task.id, ...provenance, current_revision: task.revision, current: provenance.revision === task.revision }] : [];
      }),
    };
  });

  app.post('/projects/:id/automation-task-drafts', {
    config: { access: ACCESS, delegatedPilot: 'POST /projects/:id/automation-task-drafts' }, schema: { tags: ['projects'], params: Project, body: DelegatedTaskDraftRequest },
  }, async (req, reply) => {
    const pilot = req.pilotGrant;
    if (!pilot) throw refuse();
    const project = await policyProject(db, req.actor!, req.params.id);
    await validateDelegatedPilotProject(db, pilot.config, req.actor!, project);
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const { task_id, expected_revision, bundle_sha256, output, sources } = req.body;
      await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${project.id}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      const currentProject = await policyProject(tx, actor, project.id);
      const release = await validateDelegatedPilotProject(tx, pilot.config, actor, currentProject);
      const granted = delegatedPilotProjectPin(pilot.config, { projectId: project.id, family: release.templateKey, bundleSha256: release.bundleSha256 });
      if (!granted?.task_draft_sha256 || granted.task_draft_sha256 !== jcsSha256({ output, sources })) {
        throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The grant does not cover this source-pinned task draft.');
      }
      const binding = await projectBindingOf(tx, project.id, actor.clientId);
      if (binding?.state !== 'review_only' || bundle_sha256 !== release.bundleSha256) {
        throw new AppError(409, 'DELEGATED_PILOT_REVIEW_BINDING_REQUIRED', 'Save only against the exact pre-release review binding.');
      }
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${task_id}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      const task = await tx.taskInstance.findFirst({
        where: { id: task_id, clientId: actor.clientId, projectId: project.id, taskType: 'AUTHORING' },
        include: { assignedTo: { include: { smeUser: true } } },
      });
      if (!task) throw notFound('Task not found');
      const assignment = await reviewTaskAssignment(tx, actor, pilot, release, binding, task);
      if (task.revision !== expected_revision) throw new AppError(409, 'STALE_REVISION', 'Reload the exact draft revision before editing.');
      const signed = await tx.benchmarkDelegatedTaskEvidence.findFirst({
        where: { clientId: actor.clientId, taskId: task.id, draftRevision: task.revision, bundleSha256: bundle_sha256 },
        select: { id: true },
      });
      if (signed) throw new AppError(409, 'DELEGATED_PILOT_DRAFT_READ_ONLY', 'The signed delegated draft is immutable.');
      const prior = persistedDelegatedTaskDraft(task.drafting);
      if (task.status !== 'ASSIGNED' || (task.output !== null && (!prior || prior.revision !== task.revision || prior.output_sha256 !== jcsSha256(task.output)))) {
        throw new AppError(409, 'DELEGATED_PILOT_DRAFT_READ_ONLY', 'This action cannot replace existing human work.');
      }
      if (conversationInputProblems(JSON.stringify(output)).length) throw new AppError(422, 'UNSAFE_INPUT', 'Remove sensitive data or instruction override attempts before saving.');
      const provenance = {
        actor_id: actor.userId, bundle_sha256, output_sha256: jcsSha256(output), revision: task.revision + 1,
        sources, approval_provenance: delegatedApprovalProof(pilot.proof, DRAFT_SCOPE),
      };
      await tx.taskInstance.update({
        where: { id: task.id },
        data: {
          output, revision: provenance.revision, lastSavedAt: new Date(),
          drafting: { ...(task.drafting as object ?? {}), delegatedPilotDraft: provenance },
        },
      });
      await audit({
        entityType: 'TaskInstance', entityId: task.id, action: 'task.delegated_pilot_draft_saved',
        after: { projectId: project.id, taskId: task.id, ...provenance, ...(assignment ? { administrative_assignment: assignment } : {}) },
      });
      return { status: 201, body: { task_id: task.id, ...provenance, ...(assignment ? { administrative_assignment: assignment } : {}) } };
    });
    return reply;
  });

  app.post('/projects/:id/automation-task-drafts/:taskId/signoffs', {
    config: { access: ACCESS, delegatedPilot: 'POST /projects/:id/automation-task-drafts/:taskId/signoffs' }, schema: { tags: ['projects'], params: SignParams, body: Sign },
  }, async (req, reply) => {
    const pilot = req.pilotGrant;
    if (!pilot) throw refuse();
    const { id: projectId, taskId } = req.params;
    const pin = req.body;
    await signedDraftSubject(db, req.actor!, pilot, projectId, taskId, pin);
    await runCommandPrepared(db, req, reply, async (actor) => {
      const { task } = await signedDraftSubject(db, actor, pilot, projectId, taskId, pin);
      const result = await checkStudioDraft(authoring, task.output, pin.bundle_sha256);
      if (!result.authored || !result.receipt || !result.coverageSha256 || !result.authored.procedure_rows.length ||
          result.issues.some((issue) => issue.blocking)) {
        throw new AppError(422, 'STUDIO_COMPILE_BLOCKED', 'Resolve the procedure issues and verify approved coverage before signing.', { issues: result.issues });
      }
      return { authored: result.authored, receipt: result.receipt, coverageSha256: result.coverageSha256 };
    }, async ({ tx, actor, audit }, result) => {
      await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${projectId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${taskId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      const { assignment } = await signedDraftSubject(tx, actor, pilot, projectId, taskId, pin);
      const assignmentMetadata = assignment ? { administrative_assignment: assignment } : {};
      const prior = await tx.benchmarkDelegatedTaskEvidence.findFirst({
        where: { clientId: actor.clientId, projectId, taskId, draftRevision: pin.expected_revision, bundleSha256: pin.bundle_sha256 },
      });
      if (prior) {
        await audit({
          entityType: 'BenchmarkDelegatedTaskEvidence', entityId: prior.id, action: 'benchmark.delegated_signoffs_reused',
          after: { projectId, taskId, bundle_sha256: pin.bundle_sha256,
            approval_provenance: delegatedApprovalProof(pilot.proof, DELEGATED_SME_SIGNOFF_SCOPE), ...assignmentMetadata },
        });
        return { status: 200, body: { procedure: checkedDelegatedTaskSignoff(prior.procedureSignoff),
          coverage_attestation: checkedDelegatedTaskSignoff(prior.coverageSignoff), ...assignmentMetadata } };
      }
      const { authored, receipt, coverageSha256 } = result;
      const submission = { bundle_sha256: pin.bundle_sha256, authored, coverage_rows_sha256: coverageSha256 };
      const coverage = submittedCoverageSubject(submission);
      if (!coverage) throw new AppError(409, 'DELEGATED_PILOT_COVERAGE_REQUIRED', 'The draft needs approved coverage for this bundle.');
      const id = randomUUID();
      const actorEvidence = {
        project_id: projectId, task_id: taskId, submission_id: id, submission_version: pin.expected_revision,
        bundle_sha256: pin.bundle_sha256, actor_id: actor.userId, signed_at: new Date().toISOString(),
        authored_sha256: jcsSha256(authored), coverage_rows_sha256: coverageSha256,
        approval_provenance: delegatedApprovalProof(pilot.proof, DELEGATED_SME_SIGNOFF_SCOPE),
      };
      const procedure = delegatedTaskSignoff({
        ...actorEvidence, signoff_id: randomUUID(), scope: 'procedure',
        subject_sha256: jcsSha256({ type_sections: authored.type_sections, procedure_rows: authored.procedure_rows, human_reviews: authored.human_reviews }),
      });
      const coverageAttestation = delegatedTaskSignoff({
        ...actorEvidence, signoff_id: randomUUID(), scope: 'coverage_attestation', subject_sha256: jcsSha256(coverage),
      });
      await tx.benchmarkDelegatedTaskEvidence.create({
        data: {
          id, clientId: actor.clientId, projectId, taskId, draftRevision: pin.expected_revision, bundleSha256: pin.bundle_sha256,
          output: submission, validation: receipt, procedureSignoff: procedure, procedureSha256: procedure.sha256,
          coverageSignoff: coverageAttestation, coverageSha256: coverageAttestation.sha256,
        },
      });
      await audit({
        entityType: 'BenchmarkDelegatedTaskEvidence', entityId: id, action: 'benchmark.delegated_signoffs_recorded',
        after: { ...actorEvidence, procedure_sha256: procedure.sha256, coverage_sha256: coverageAttestation.sha256, ...assignmentMetadata },
      });
      return { status: 201, body: { procedure, coverage_attestation: coverageAttestation, ...assignmentMetadata } };
    });
    return reply;
  });
};
