import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db';
import { AppError, notFound } from '../lib/errors';
import { packageContent } from '../anvil/task-package-store';
import { approvedTaskExport } from '../anvil/approved-task-export';

/** Only an ANVIL key (the RL Gym's key for ADI Forge) may read packages. */
const ANVIL = { roles: [] as const, apiClient: 'ANVIL' as const };

/**
 * New RL Gym part 1 (docs/design/FORGE-RLGYM-V2-DESIGN.md; snapshot §3.1 a): the RL Gym fetches each exported task's
 * authored package by its hash. The reply is the stored canonical JSON, byte for byte, so its SHA-256 is the hash in
 * the path. Read-only: nothing is written or audited as a state change.
 */
export const taskPackageRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.get('/packages/:sha', { config: { access: ANVIL }, schema: { tags: ['anvil'], params: z.object({ sha: z.string() }) } }, async (req, reply) => {
    const client = req.apiClient;
    if (!client) throw new AppError(401, 'UNAUTHENTICATED', 'An RL Gym key is required.');
    if (!/^[a-f0-9]{64}$/.test(req.params.sha)) throw notFound('Package not found');
    const content = await packageContent(db, client.clientId, req.params.sha);
    if (content === null) throw notFound('Package not found');
    return reply.header('Content-Type', 'application/json').header('Cache-Control', 'no-store').send(content);
  });

  // Owner, 27 Nov 2026 (the KYC Judgment run path): Studio's run coordinator reads one approved task revision,
  // approved-task-export.v1, bare (no envelope). Same key and scoping as the packages; read only, nothing audited.
  app.get('/integrations/anvil/exports/tasks/:taskId/revisions/:revision', { config: { access: ANVIL }, schema: { tags: ['anvil'], params: z.object({ taskId: z.string(), revision: z.coerce.number().int() }) } }, async (req, reply) => {
    const client = req.apiClient;
    if (!client) throw new AppError(401, 'UNAUTHENTICATED', 'An RL Gym key is required.');
    if (!/^[0-9a-f-]{36}$/.test(req.params.taskId) || req.params.revision < 1) throw notFound('Approved task revision not found');
    const body = await approvedTaskExport(db, client.clientId, req.params.taskId, req.params.revision);
    if (!body) throw notFound('Approved task revision not found');
    return reply.header('Content-Type', 'application/json').header('Cache-Control', 'no-store').send(body);
  });
};
