import { BenchmarkCoverageProtocolInput, ForgeCorrectRequest, ForgeDecisionRequest, ForgeSendBackRequest, ReviewerDecisionRequest, storedCaseKeysOf, taskSectionsOf } from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db';
import { forgeCorrect, forgeDecide, forgeSendBack, forgeTaskRows, forgeTaskView, requireNewFlow, reviewerDecide, reviewerTaskList, reviewerTaskView } from '../forge/review';
import { requireForgeTerms } from '../forge/candidate';
import { forgeSettings } from '../forge/settings';
import { raisePlacesToTaskCount, sourcingProject } from '../forge/sourcing';
import { writeAudit, type AuditInput } from '../platform/audit';
import { runCandidateCommand, runCommand } from '../platform/command';
import { decisionReply } from '../tasks/revalidation';
import { ensureSlotTasks } from '../tasks/task-service';
import { caseKeysSummary, KEYS_EDITABLE, loadCaseKeys } from '../tasks/case-keys';
import { caseScriptsPanel, clearCaseScriptOverride, setCaseScriptOverride } from '../tasks/case-scripts';
import { notFound } from '../lib/errors';
import { formV2Of } from '../projects/setup';
import { approvedBenchmarkProtocol, benchmarkCoverageView, saveBenchmarkCoverage } from '../tasks/benchmark-coverage';
import { jcs } from '../anvil/jcs';
import { isArchived } from '../benchmark-v3/archive';
import { isStudioTemplateV3 } from '../benchmark-v3/studio-template';

const ACCESS = ['ADMIN', 'PM'] as const;
const IdParams = z.object({ id: z.string().uuid() });
const TaskParams = IdParams.extend({ taskId: z.string().uuid() });
/** D-198: a task case's id (the shared content id rule). */
const CaseParams = TaskParams.extend({ caseId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/) });
/** D-194: a keys file as the console reads it (its name and its text, JSON). */
const CaseKeysUpload = z.object({ fileName: z.string().trim().min(1).max(200), content: z.string().min(2).max(15_000_000) });

/** MVP1 step 2: the project's Tasks tab (review page and decision box) and the external Reviewer in the candidate app. */
export const forgeReviewRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get('/projects/:id/forge-tasks', { config: { access: ACCESS }, schema: { tags: ['tasks'], params: IdParams } }, async (req) => {
    const actor = req.actor!;
    const p = await sourcingProject(db, actor, req.params.id);
    await requireNewFlow(db, p.clientId);
    // One row per task the project defines: rows are made on first need (audited when any are made).
    // A draft has no task rows yet: Submit makes them from the saved target, so opening the tab must not fix the count early.
    if (!isArchived(p) && p.status !== 'DRAFT') await db.$transaction(async (tx) => {
      if (!(await forgeSettings(tx, p.clientId)).newFlow) return;
      const made = await ensureSlotTasks(tx, p.id);
      const audit = (i: AuditInput) => writeAudit(tx, { clientId: actor.clientId, actorType: 'USER', actorId: actor.userId, requestId: String(req.id) }, i);
      if (made) await audit({ entityType: 'Project', entityId: p.id, action: 'project.task_rows_created', after: { tasks: made } });
      await raisePlacesToTaskCount(tx, p.id, audit);
    });
    return { reviewRoute: p.reviewRoute, items: await forgeTaskRows(db, actor, p.id) };
  });

  app.get('/projects/:id/forge-tasks/:taskId', { config: { access: ACCESS }, schema: { tags: ['tasks'], params: TaskParams } }, async (req) => {
    await requireNewFlow(db, req.actor!.clientId);
    return forgeTaskView(db, req.actor!, req.params.id, req.params.taskId);
  });

  app.post('/projects/:id/tasks/:taskId/decision', { config: { access: ACCESS }, schema: { tags: ['tasks'], params: TaskParams, body: ForgeDecisionRequest } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit, emit }) => decisionReply(await forgeDecide(tx, actor, req.params.id, req.params.taskId, req.body, audit, emit)));
    return reply;
  });

  // PM/Admin: send an approved task back to its author for a new revision; the approved record is kept.
  app.post('/projects/:id/tasks/:taskId/send-back', { config: { access: ACCESS }, schema: { tags: ['tasks'], params: TaskParams, body: ForgeSendBackRequest } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => ({ status: 200, body: await forgeSendBack(tx, actor, req.params.id, req.params.taskId, req.body, audit) }));
    return reply;
  });

  // Owner, 24 Nov 2026: PM/Admin correct a small mistake in an approved task themselves (no SME); the record is kept.
  app.post('/projects/:id/tasks/:taskId/correct', { config: { access: ACCESS }, schema: { tags: ['tasks'], params: TaskParams, body: ForgeCorrectRequest } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => ({ status: 200, body: await forgeCorrect(tx, actor, req.params.id, req.params.taskId, req.body, audit) }));
    return reply;
  });

  // Shared staff workflow for both the template-driven form and the legacy S1–S8 form.
  app.get('/projects/:id/tasks/:taskId/benchmark-coverage', { config: { access: ACCESS }, schema: { tags: ['tasks'], params: TaskParams } }, async (req, reply) => {
    const { id, taskId } = req.params;
    const actor = req.actor!;
    await sourcingProject(db, actor, id);
    return reply.header('Cache-Control', 'no-store').send(await benchmarkCoverageView(db, { projectId: id, taskId, clientId: actor.clientId }));
  });

  app.get('/projects/:id/tasks/:taskId/benchmark-coverage/approved', { config: { access: ACCESS }, schema: { tags: ['tasks'], params: TaskParams } }, async (req, reply) => {
    const { id, taskId } = req.params;
    const actor = req.actor!;
    await sourcingProject(db, actor, id);
    const view = await benchmarkCoverageView(db, { projectId: id, taskId, clientId: actor.clientId });
    if (!view.approved) throw notFound('Approved benchmark coverage not found');
    return reply.header('Cache-Control', 'no-store')
      .header('Content-Disposition', 'attachment; filename="reporting-coverage.json"')
      .header('X-Content-SHA256', view.approved.sha256)
      .type('application/json')
      .send(jcs(view.approved.content));
  });

  app.put('/projects/:id/tasks/:taskId/benchmark-coverage', {
    config: { access: ACCESS },
    bodyLimit: 5_000_000,
    schema: { tags: ['tasks'], params: TaskParams, body: z.object({ expectedVersion: z.number().int().min(0), coverage: z.unknown() }).strict() },
  }, async (req, reply) => {
    const { id, taskId } = req.params;
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await sourcingProject(tx, actor, id);
      const body = await saveBenchmarkCoverage(tx, { projectId: id, taskId, clientId: actor.clientId }, actor, req.body.expectedVersion, req.body.coverage, audit);
      return { status: 200, body };
    });
    return reply;
  });

  app.post('/projects/:id/tasks/:taskId/benchmark-coverage/protocol', {
    config: { access: ACCESS },
    schema: { tags: ['tasks'], params: TaskParams, body: BenchmarkCoverageProtocolInput },
  }, async (req, reply) => {
    const { id, taskId } = req.params;
    const actor = req.actor!;
    await sourcingProject(db, actor, id);
    const body = await approvedBenchmarkProtocol(db, { projectId: id, taskId, clientId: actor.clientId }, req.body);
    return reply.header('Cache-Control', 'no-store').send(body);
  });

  // D-194 (a task is the job, its cases the queue): a job task's case keys (keys-grader.json, grader-only). PMs and
  // Admins see the summary, never a row's values; only an Admin loads a file.
  app.get('/projects/:id/tasks/:taskId/case-keys', { config: { access: ACCESS }, schema: { tags: ['tasks'], params: TaskParams } }, async (req) => {
    const actor = req.actor!;
    await sourcingProject(db, actor, req.params.id);
    const t = await db.taskInstance.findFirst({ where: { id: req.params.taskId, projectId: req.params.id, clientId: actor.clientId }, select: { caseKeys: true, status: true, taskType: true, project: { select: { template: { select: { workflowName: true, profileId: true, anvilSpec: true } } } } } });
    if (!t) throw notFound('Task not found');
    if (isStudioTemplateV3(t.project.template)) return { applies: false, keys: null, canLoad: false };
    // Keys apply to a task whose template has a Cases section (sections by kind).
    const form = t.taskType === 'AUTHORING' ? await formV2Of(db, t.project.template) : null;
    const applies = !!form && taskSectionsOf(form).some((x) => x.kind === 'cases');
    return { applies, keys: caseKeysSummary(storedCaseKeysOf(t.caseKeys)), canLoad: applies && actor.roles.includes('ADMIN') && KEYS_EDITABLE.includes(t.status) };
  });

  app.post('/projects/:id/tasks/:taskId/case-keys', { config: { access: ['ADMIN'] }, bodyLimit: 20_000_000, schema: { tags: ['tasks'], params: TaskParams, body: CaseKeysUpload } }, async (req, reply) => {
    await sourcingProject(db, req.actor!, req.params.id);
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => ({ status: 200, body: await loadCaseKeys(tx, actor, req.params.id, req.params.taskId, req.body, audit) }));
    return reply;
  });

  // D-198 (owner answer 5(a): one source, a PM may override one task): a task's case scripts (Studio's v6 time layer), and
  // a PM's or Admin's script for one of its cases, set or cleared before the task is submitted (audited).
  app.get('/projects/:id/tasks/:taskId/case-scripts', { config: { access: ACCESS }, schema: { tags: ['tasks'], params: TaskParams } }, async (req) => {
    await sourcingProject(db, req.actor!, req.params.id);
    return caseScriptsPanel(db, req.actor!, req.params.id, req.params.taskId);
  });

  app.put('/projects/:id/tasks/:taskId/case-scripts/:caseId', { config: { access: ACCESS }, bodyLimit: 1_000_000, schema: { tags: ['tasks'], params: CaseParams, body: z.object({ script: z.record(z.string(), z.unknown()) }).strict() } }, async (req, reply) => {
    await sourcingProject(db, req.actor!, req.params.id);
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => ({ status: 200, body: await setCaseScriptOverride(tx, actor, req.params.id, req.params.taskId, req.params.caseId, req.body.script, audit) }));
    return reply;
  });

  app.delete('/projects/:id/tasks/:taskId/case-scripts/:caseId', { config: { access: ACCESS }, schema: { tags: ['tasks'], params: CaseParams } }, async (req, reply) => {
    await sourcingProject(db, req.actor!, req.params.id);
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => ({ status: 200, body: await clearCaseScriptOverride(tx, actor, req.params.id, req.params.taskId, req.params.caseId, audit) }));
    return reply;
  });

  app.get('/me/reviews', { config: { access: 'candidate' }, schema: { tags: ['work'] } }, async (req) => {
    await requireNewFlow(db, req.candidate!.clientId);
    return { items: await reviewerTaskList(db, req.candidate!) };
  });

  app.get('/me/reviews/:taskId', { config: { access: 'candidate' }, schema: { tags: ['work'], params: z.object({ taskId: z.string().uuid() }) } }, async (req) => {
    await requireNewFlow(db, req.candidate!.clientId);
    await requireForgeTerms(db, req.candidate!);
    return reviewerTaskView(db, req.candidate!, req.params.taskId);
  });

  app.post('/me/reviews/:taskId/decision', { config: { access: 'candidate' }, schema: { tags: ['work'], params: z.object({ taskId: z.string().uuid() }), body: ReviewerDecisionRequest } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
      await requireForgeTerms(tx, actor);
      return decisionReply(await reviewerDecide(tx, actor, req.params.taskId, req.body, audit, emit));
    });
    return reply;
  });
};
