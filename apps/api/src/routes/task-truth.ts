import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { StudioCaseTruthRef, type StudioTruthClient } from '../anvil/studio-truth-client';
import type { Db } from '../db';
import { AppError, notFound } from '../lib/errors';
import { writeAudit } from '../platform/audit';
import { anvilReadiness } from './anvil-templates';

const TaskId = z.object({ taskId: z.string().uuid() });
const Query = z.object({
  case_id: z.string().min(1).max(200).optional(),
  offset: z.coerce.number().int().nonnegative().default(0),
}).strict();
const PinnedTaskTruth = z.object({
  studio_case_truth: z.object({
    bundle_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    environment_sha256: z.string().regex(/^[0-9a-f]{64}$/),
    cases: z.array(StudioCaseTruthRef).min(1).max(1000).refine((refs) => new Set(refs.map((ref) => ref.case_id)).size === refs.length),
  }).strict(),
});

export const taskTruthRoutes: FastifyPluginAsyncZod<{ db: Db; truth: StudioTruthClient | null }> = async (app, { db, truth }) => {
  app.get('/tasks/:taskId/truth', {
    config: { access: ['ADMIN'] },
    schema: { tags: ['tasks'], params: TaskId, querystring: Query },
  }, async (req, reply) => {
    const actor = req.actor!;
    const task = await db.taskInstance.findFirst({
      where: { id: req.params.taskId, clientId: actor.clientId },
      select: {
        id: true, projectId: true, input: true, project: {
          select: {
            template: { include: { studioRelease: true } },
            studioBindingEvents: { take: 1, orderBy: { sequence: 'desc' }, select: { bundleSha256: true } },
          },
        },
      },
    });
    const release = task?.project.template.studioRelease;
    if (!task || !release) throw notFound('Task truth not found');
    const event = task.project.studioBindingEvents[0];
    const activeDigest = event?.bundleSha256 ?? ((await anvilReadiness(db, task.project.template)).anvilReady ? release.bundleSha256 : null);
    const binding = PinnedTaskTruth.safeParse(task.input);
    if (!binding.success || activeDigest !== release.bundleSha256 || binding.data.studio_case_truth.bundle_sha256 !== activeDigest) {
      throw new AppError(409, 'STUDIO_TRUTH_REFERENCE_REQUIRED', 'This task has no verified case truth and environment references for its bound Studio bundle.');
    }
    const { bundle_sha256, environment_sha256, cases } = binding.data.studio_case_truth;
    const candidates = cases.filter((ref) => !req.query.case_id || req.query.case_id === ref.case_id);
    if (!candidates.length) throw notFound('Task case truth not found');
    const limit = 25;
    const refs = candidates.slice(req.query.offset, req.query.offset + limit);
    if (!truth) throw new AppError(503, 'STUDIO_TRUTH_NOT_CONFIGURED', 'Protected Studio truth access is unavailable.');

    await writeAudit(db, { actorType: 'USER', actorId: actor.userId, clientId: actor.clientId, requestId: req.id }, {
      entityType: 'TaskInstance', entityId: task.id, action: 'benchmark.truth_read_requested',
      after: { projectId: task.projectId, bundleSha256: bundle_sha256, environmentSha256: environment_sha256, caseRefs: refs },
    });
    const scope = { projectId: task.projectId, bundleSha256: bundle_sha256, environmentSha256: environment_sha256 };
    const items = await Promise.all(refs.map(async (ref) => ({ ...ref, truth: await truth.read(scope, ref) })));
    const nextOffset = req.query.offset + limit;
    return reply.header('Cache-Control', 'no-store').send({ items, next_offset: nextOffset < candidates.length ? nextOffset : null });
  });
};
