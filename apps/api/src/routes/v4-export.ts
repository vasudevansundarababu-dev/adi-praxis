import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { rlgymProjectId } from '../anvil/rlgym-export';
import { v4ExportBody, v4ExportReadiness, v4ReleaseOf, v4SignedSheet } from '../benchmark-v3/v4-review-export';
import type { ObjectStorage } from '../candidate/storage';
import type { Db } from '../db';
import { sourcingProject } from '../forge/sourcing';
import { AppError, conflict, notFound } from '../lib/errors';
import { runCommand } from '../platform/command';
import { projectWorkspace } from '../projects/export-target';
import { EXPERT_TASK_TYPES } from '../tasks/task-service';
import { asJson } from '../benchmark-v3/v4-screen-store';

const Params = z.object({ id: z.string().uuid() });
const ACCESS = ['ADMIN', 'PM'] as const;

/**
 * I8: export of a project on a published Studio V4 template (F7.2). The Admin, or the PM who owns the project, exports
 * it when its setup is confirmed for the current template version and its tasks are approved. The export is kept
 * once, by its SHA-256, and served at the address the RL Gym already pulls from; each export is listed with its receipt.
 */
export const v4ExportRoutes: FastifyPluginAsyncZod<{ db: Db; storage: ObjectStorage; defaultWorkspace: string | null }> = async (app, { db, storage, defaultWorkspace }) => {
  const workspaceOf = async (projectId: string) => (await projectWorkspace(db, projectId)) ?? defaultWorkspace ?? '';

  app.get('/projects/:id/v4-export', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Params } }, async (req) => {
    const p = await sourcingProject(db, req.actor!, req.params.id);
    if (!(await v4ReleaseOf(db, p))) throw conflict('This project is not on a published Studio template.');
    const ready = await v4ExportReadiness(db, req.actor!, p);
    const exports = await db.benchmarkV3Export.findMany({
      where: { clientId: p.clientId, projectId: p.id, body: { path: ['schema_version'], equals: 'adi.forge.project-export.v4' } },
      orderBy: { createdAt: 'desc' }, take: 20, include: { receipts: { take: 1, orderBy: { createdAt: 'desc' } } },
    });
    const people = await db.user.findMany({ where: { id: { in: [...new Set(exports.map((e) => e.requestedById))] } }, select: { id: true, name: true } });
    return {
      canExport: !ready.reasons.length,
      reasons: ready.reasons,
      template: { key: ready.pin.templateKey, version: ready.pin.version },
      setup: { revision: ready.setup.revision, confirmed: ready.setup.confirmed },
      workspace: await workspaceOf(p.id),
      tasks: ready.rows.map(({ t, held }) => ({ taskId: t.id, status: t.status, approved: Boolean(held), version: held?.submission.version ?? t.submissions.at(-1)?.version ?? null })),
      exports: exports.map((e, i) => ({
        number: exports.length - i, sha256: e.sha256, at: e.createdAt.toISOString(),
        by: people.find((u) => u.id === e.requestedById)?.name ?? null,
        tasks: Array.isArray((e.body as { tasks?: unknown }).tasks) ? (e.body as { tasks: unknown[] }).tasks.length : 0,
        received: e.receipts[0]?.state ?? null,
      })),
    };
  });

  app.post('/projects/:id/v4-exports', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Params, body: z.object({}).strict() } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const p = await sourcingProject(tx, actor, req.params.id);
      const ready = await v4ExportReadiness(tx, actor, p);
      if (ready.reasons.length) throw new AppError(409, 'NOT_EXPORTABLE', ready.reasons.join(' '), { reasons: ready.reasons });
      const workspace = (await projectWorkspace(tx, p.id)) ?? defaultWorkspace ?? '';
      const body = await v4ExportBody(tx, ready, p, workspace);
      const sha256 = jcsSha256(body);
      const prior = await tx.benchmarkV3Export.findUnique({ where: { clientId_sha256: { clientId: actor.clientId, sha256 } } });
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
