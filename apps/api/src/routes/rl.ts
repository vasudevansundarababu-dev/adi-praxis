import type { Prisma } from '@prisma/client';
import { RLReviewRequestInput } from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db';
import { AppError, notFound } from '../lib/errors';
import { runStaffOrServiceCommand } from '../platform/command';
import { rlResultPayload } from '../rl/rl-records';

const IdParams = z.object({ id: z.string().uuid() });
const REVIEW = ['REVIEWER', 'ADMIN'] as const;
const RL_GYM = { roles: ['ADMIN'] as const, apiClient: 'RL_GYM' as const };

export const rlRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  // Inbound request: exactly one RL_REVIEW task per (rl_run_id, rl_task_id); a duplicate creates nothing.
  app.post('/integrations/rl-gym/review-requests', { config: { access: RL_GYM, rateLimit: { max: 600, timeWindow: '1 minute' } }, schema: { tags: ['rl'], body: RLReviewRequestInput } }, async (req, reply) => {
    await runStaffOrServiceCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
      const b = req.body;
      const existing = await tx.rLReviewRequest.findUnique({ where: { rlRunId_rlTaskId: { rlRunId: b.rl_run_id, rlTaskId: b.rl_task_id } }, include: { task: true } });
      if (existing) {
        if (existing.clientId !== actor.clientId) throw new AppError(409, 'CONFLICT', 'This review request id is already in use.');
        await audit({ entityType: 'RLReviewRequest', entityId: existing.id, action: 'rl_review.duplicate_ignored', after: { rlRunId: b.rl_run_id, rlTaskId: b.rl_task_id } });
        return { status: 200, body: { id: existing.id, taskId: existing.task?.id ?? null, duplicate: true } };
      }
      const sources = await tx.approvedTaskRecord.findMany({ where: { id: { in: b.source_record_ids }, clientId: actor.clientId }, select: { id: true, projectId: true } });
      const missing = b.source_record_ids.filter((id) => !sources.some((s) => s.id === id));
      if (missing.length) throw new AppError(422, 'UNKNOWN_SOURCE_RECORDS', 'Some source records are not in the Approved Task Dataset.', { problems: missing });
      const request = await tx.rLReviewRequest.create({
        data: {
          clientId: actor.clientId,
          rlRunId: b.rl_run_id,
          rlTaskId: b.rl_task_id,
          sourceRecordIds: b.source_record_ids,
          evalResults: b.eval_results as Prisma.InputJsonValue,
          trajectories: b.trajectories as Prisma.InputJsonValue,
          rubricId: b.rubric_id ?? null,
          finalOutput: (b.final_output ?? undefined) as Prisma.InputJsonValue | undefined,
          priority: b.priority,
          dueBy: b.due_by ? new Date(b.due_by) : null,
        },
      });
      const task = await tx.taskInstance.create({ data: { clientId: actor.clientId, projectId: sources.find((s) => s.id === b.source_record_ids[0])!.projectId, taskType: 'RL_REVIEW', rlReviewRequestId: request.id, input: { rlRunId: b.rl_run_id, rlTaskId: b.rl_task_id } } });
      await audit({ entityType: 'RLReviewRequest', entityId: request.id, action: 'rl_review.requested', after: { rlRunId: b.rl_run_id, rlTaskId: b.rl_task_id, taskId: task.id, sources: b.source_record_ids.length } });
      await emit({ name: 'rl_review.requested', aggregateType: 'RLReviewRequest', aggregateId: request.id, payload: { requestId: request.id, taskId: task.id } });
      return { status: 201, body: { id: request.id, taskId: task.id, duplicate: false } };
    });
    return reply;
  });

  // Pull fallback: results in chain order after a sequence number.
  app.get('/integrations/rl-gym/results', { config: { access: RL_GYM }, schema: { tags: ['rl'], querystring: z.object({ after: z.coerce.bigint().optional(), limit: z.coerce.number().int().min(1).max(500).default(100) }) } }, async (req) => {
    const clientId = (req.actor ?? req.apiClient)!.clientId;
    const rows = await db.rLReviewRecord.findMany({ where: { clientId, ...(req.query.after !== undefined ? { seq: { gt: req.query.after } } : {}) }, orderBy: { seq: 'asc' }, take: req.query.limit });
    return { items: rows.map(rlResultPayload), next: rows.length === req.query.limit ? String(rows.at(-1)!.seq) : null };
  });

  app.get('/benchmark/failure-reason-codes', { config: { access: REVIEW }, schema: { tags: ['rl'] } }, async () => ({
    items: await db.failureReasonCode.findMany({
      where: { clientId: null, active: true },
      orderBy: { category: 'asc' },
      select: { code: true, category: true, label: true },
    }),
  }));

  // Archived tenant codes remain readable with their legacy review records.
  app.get('/failure-reason-codes', { config: { access: REVIEW }, schema: { tags: ['rl'] } }, async (req) => ({
    items: (await db.failureReasonCode.findMany({ where: { clientId: req.actor!.clientId }, orderBy: { code: 'asc' } })).map((c) => ({ id: c.id, code: c.code, label: c.label, active: c.active })),
  }));
  app.post('/failure-reason-codes', { config: { access: ['ADMIN'] }, schema: { tags: ['rl'] } }, async () => {
    throw new AppError(409, 'ARCHIVED_SCHEMA', 'Archived failure reason codes can only be viewed.');
  });
  app.patch('/failure-reason-codes/:id', { config: { access: ['ADMIN'] }, schema: { tags: ['rl'], params: IdParams } }, async (req) => {
    const code = await db.failureReasonCode.findFirst({
      where: { id: req.params.id, clientId: req.actor!.clientId },
      select: { id: true },
    });
    if (!code) throw notFound('Code not found');
    throw new AppError(409, 'ARCHIVED_SCHEMA', 'Archived failure reason codes can only be viewed.');
  });
};
