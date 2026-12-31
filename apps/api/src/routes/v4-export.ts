import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcs, jcsSha256, sha256Hex } from '../anvil/jcs';
import { rlgymProjectId } from '../anvil/rlgym-export';
import type { RlGymClient } from '../anvil/rlgym-client';
import { v4ExportBody, v4ExportReadiness, v4ReleaseOf, v4SignedSheet } from '../benchmark-v3/v4-review-export';
import type { ObjectStorage } from '../candidate/storage';
import type { Db } from '../db';
import { sourcingProject } from '../forge/sourcing';
import { AppError, conflict, notFound } from '../lib/errors';
import { runCommand } from '../platform/command';
import { projectWorkspace } from '../projects/export-target';
import { EXPERT_TASK_TYPES } from '../tasks/task-service';
import { asJson } from '../benchmark-v3/v4-screen-store';
import { requireNoPendingCorrection } from '../policy/library-publication';

const Params = z.object({ id: z.string().uuid() });
const ACCESS = ['ADMIN', 'PM'] as const;
const LINK_MISSING = 'RL Gym delivery requires RLGYM_API_URL, RLGYM_WORKSPACE and RLGYM_FORGE_CLIENT_KEY.';

/**
 * I8: export of a project on a published Studio V4 template (F7.2). The Admin, or the PM who owns the project, exports
 * it when setup is confirmed, the project has a published rule library, and its tasks are approved. The export is kept
 * once by SHA-256. Delivery starts after the command commits, and the saved row is also available for catch-up.
 */
export const v4ExportRoutes: FastifyPluginAsyncZod<{ db: Db; storage: ObjectStorage; defaultWorkspace: string | null; rlgym: RlGymClient | null }> = async (app, { db, storage, defaultWorkspace, rlgym }) => {
  /** The RL Gym's reason when the latest receipt for an export refuses it, else null. */
  const refusalOf = async (exportId: string) => {
    const receipt = await db.benchmarkV3ExportReceipt.findFirst({ where: { exportId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    const body = receipt?.body as { state?: string; message?: string } | undefined;
    return body?.state === 'refused' ? body.message ?? 'No reason was given.' : null;
  };
  const workspaceOf = async (projectId: string) => (await projectWorkspace(db, projectId)) ?? defaultWorkspace ?? '';

  app.get('/projects/:id/v4-export', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Params } }, async (req) => {
    const p = await sourcingProject(db, req.actor!, req.params.id);
    if (!(await v4ReleaseOf(db, p))) throw conflict('This project is not on a published Studio template.');
    const ready = await v4ExportReadiness(db, req.actor!, p);
    const fit = await db.studioV4FitStatus.findFirst({
      where: { templateId: ready.pin.templateId },
      orderBy: { seq: 'desc' },
    });
    const fitted = fit?.fitted as { covered: boolean; frozen: boolean }[] | undefined;
    const laterCovered = fit?.laterCovered as unknown[] | undefined;
    const fitWarning = !fit ? 'Studio has not sent environment fit status yet.'
      : fitted?.some((item) => item.covered && item.frozen) || laterCovered?.length
        ? null : 'Studio reports no fully covered environment for this release.';
    const exports = await db.benchmarkV3Export.findMany({
      where: { clientId: p.clientId, projectId: p.id, body: { path: ['schema_version'], equals: 'adi.forge.project-export.v4' } },
      orderBy: { createdAt: 'desc' }, take: 20, include: { receipts: { take: 1, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] } },
    });
    const people = await db.user.findMany({ where: { id: { in: [...new Set(exports.map((e) => e.requestedById))] } }, select: { id: true, name: true } });
    const workspace = await workspaceOf(p.id);
    const gymReadiness = rlgym && workspace
      ? await rlgym.readExportReadiness(p.id, ready.pin.releaseId, workspace)
      : null;
    return {
      canExport: !ready.reasons.length,
      reasons: ready.reasons,
      // 20 Dec 2026: what the export goes without (e.g. no fact map serves the template's case kinds). Not blocking.
      notices: ready.notices,
      factMap: ready.factMap ? { version: ready.factMap.version, sha256: ready.factMap.sha256, caseKinds: ready.factMap.caseKinds } : null,
      template: { key: ready.pin.templateKey, version: ready.pin.version },
      // 20 Dec 2026: the new Setup's confirmation counts as well as the old one; the named library is shown with it.
      setup: ready.brief
        ? { revision: ready.brief.revision, confirmed: { by: ready.brief.by, at: ready.brief.at, templateVersion: ready.pin.version }, brief: true,
          answersSendBacks: await db.setupSendBack.count({ where: { projectId: p.id, status: 'ADDRESSED', addressedRevision: { lte: ready.brief.revision } } }),
          library: ready.library && typeof ready.libraryDocument?.library_id === 'string'
            ? { libraryId: ready.libraryDocument.library_id, revision: ready.library.revision } : null }
        : { revision: ready.setup.revision, confirmed: ready.setup.confirmed },
      workspace,
      fitWarning,
      gymReadiness,
      linkError: rlgym ? null : LINK_MISSING,
      tasks: ready.rows.map(({ t, held }) => ({ taskId: t.id, status: t.status, approved: Boolean(held), version: held?.submission.version ?? t.submissions.at(-1)?.version ?? null })),
      exports: exports.map((e, i) => {
        const receipt = e.receipts[0];
        const body = receipt?.body as { state?: string; message?: string } | undefined;
        return {
          number: exports.length - i, sha256: e.sha256, at: e.createdAt.toISOString(),
          by: people.find((u) => u.id === e.requestedById)?.name ?? null,
          tasks: Array.isArray((e.body as { tasks?: unknown }).tasks) ? (e.body as { tasks: unknown[] }).tasks.length : 0,
          received: body?.state === 'refused' ? 'refused' : receipt?.state ?? null,
          receiptId: receipt?.receiptId ?? null,
          refusal: body?.state === 'refused' ? body.message ?? null : null,
        };
      }),
    };
  });

  app.post('/projects/:id/v4-exports', {
    config: { access: ACCESS },
    schema: { tags: ['projects'], params: Params, body: z.object({}).strict() },
    preSerialization: async (req, reply, payload) => {
      if (reply.statusCode >= 300) return payload;
      const result = payload as { export_sha256: string };
      const saved = await db.benchmarkV3Export.findFirst({
        where: { clientId: req.actor!.clientId, projectId: req.params.id, sha256: result.export_sha256 },
      });
      if (!saved) return { ...result, delivery_error: 'The saved export is unavailable.', refusal: null };
      // A command replay can reach delivery without running today's readiness check.
      const savedBody = saved.body as { rule_library?: { source_project_id?: string } };
      if (savedBody.rule_library?.source_project_id !== saved.projectId) {
        throw new AppError(409, 'NOT_EXPORTABLE', 'Create a fresh export with this project’s own published rule library.');
      }
      if (!rlgym || !saved.workspace) return { ...result, delivery_error: LINK_MISSING, refusal: null };
      const bytes = jcs(saved.body);
      if (sha256Hex(Buffer.from(bytes)) !== saved.sha256) {
        return { ...result, delivery_error: 'The saved export did not match its SHA-256.', refusal: null };
      }
      const delivery = await rlgym.pushV4Export(saved.projectId, bytes, saved.sha256, saved.workspace);
      // 20 Dec 2026: the RL Gym's refusal is said as a refusal: its answer to the push, else the export's latest receipt.
      if (!delivery.ok && delivery.kind === 'rejected') return { ...result, delivery_error: null, refusal: delivery.message };
      return { ...result, delivery_error: delivery.ok ? null : delivery.message, refusal: await refusalOf(saved.id) };
    },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-library:' + req.params.id}))`;
      await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const p = await sourcingProject(tx, actor, req.params.id);
      await requireNoPendingCorrection(tx, p.id);
      const ready = await v4ExportReadiness(tx, actor, p);
      if (ready.reasons.length) throw new AppError(409, 'NOT_EXPORTABLE', ready.reasons.join(' '), { reasons: ready.reasons });
      const workspace = (await projectWorkspace(tx, p.id)) ?? defaultWorkspace ?? '';
      // 20 Dec 2026 (agreed with the RL Gym's intake): who pressed Export, with their Authoring role, and when. The
      // name is the person's name, else their sign-in email, so the RL Gym can record the arrival under them.
      const me = await tx.user.findFirst({ where: { id: actor.userId, clientId: actor.clientId }, select: { name: true, email: true } });
      const role = actor.roles.includes('ADMIN') ? 'ADMIN' : actor.roles.includes('PM') ? 'PM' : (actor.roles[0] ?? '');
      const content = await v4ExportBody(tx, ready, p, workspace, { id: actor.userId, name: me?.name.trim() || me?.email || actor.userId, role });
      // The same export pressed again is the same export: an earlier one of this project with the same content (all
      // but its exported_at) is reused, with its own time.
      const contentSha = jcsSha256(content);
      const recent = await tx.benchmarkV3Export.findMany({ where: { clientId: actor.clientId, projectId: p.id }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, sha256: true, body: true } });
      const prior = recent.find((r) => { const { exported_at: _at, ...rest } = r.body as Record<string, unknown>; return jcsSha256(rest) === contentSha; }) ?? null;
      const body = prior ? prior.body as typeof content & { exported_at: string } : { ...content, exported_at: new Date().toISOString() };
      const sha256 = prior ? prior.sha256 : jcsSha256(body);
      const row = prior ?? await tx.benchmarkV3Export.create({
        data: { clientId: actor.clientId, projectId: p.id, gymProjectId: rlgymProjectId(p.id), workspace, sha256, body: asJson(body), requestedById: actor.userId },
      });
      await audit({ entityType: 'BenchmarkV3Export', entityId: row.id, action: prior ? 'project.v4_export_reused' : 'project.v4_exported',
        after: { projectId: p.id, sha256, tasks: body.tasks.length, setupRevision: body.setup.revision, templateVersion: body.template.version } });
      return { status: prior ? 200 : 201, body: { export_sha256: sha256, tasks: body.tasks.length, unchanged: Boolean(prior) } };
    });
    return reply;
  });

  // The signed judgement sheet of a submitted V4 task, for the Admin or PM reviewing it.
  app.get('/projects/:id/tasks/:taskId/v4/signed-sheet', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Params.extend({ taskId: z.string().uuid() }) } }, async (req, reply) => {
    const p = await sourcingProject(db, req.actor!, req.params.id);
    const t = await db.taskInstance.findFirst({
      where: { id: req.params.taskId, projectId: p.id, taskType: EXPERT_TASK_TYPES },
      include: { submissions: { orderBy: { version: 'asc' } }, reviews: { orderBy: { createdAt: 'asc' } } },
    });
    if (!t) throw notFound('Task not found');
    const sheet = await v4SignedSheet(db, storage, t);
    return reply.header('cache-control', 'no-store').header('content-type', sheet.contentType)
      .header('content-disposition', `inline; filename="${sheet.fileName.replace(/[^\w.\- ]+/g, '_')}"`).send(sheet.bytes);
  });
};
