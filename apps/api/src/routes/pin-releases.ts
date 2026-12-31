import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcs } from '../anvil/jcs';
import { projectIdFromRlGym } from '../anvil/project-ids';
import type { Db } from '../db';
import { conflict, forbidden, unauthorized } from '../lib/errors';
import { runStaffOrServiceCommand } from '../platform/command';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const notice = z.object({
  schema: z.literal('adi.project-pins-released.v1'),
  source: z.literal('rlgym'),
  workspace: z.string().min(1),
  project_id: z.string().regex(/^prj_[a-z0-9]{4,40}$/),
  export_sha256s: z.array(digest),
  tasks: z.array(z.object({ id: z.string().min(1), revision: z.number().int().positive() }).strict()),
}).strict();

export const pinReleaseRoutes: FastifyPluginAsyncZod<{ db: Db; secret: string; workspace: string }> =
async (app, { db, secret, workspace }) => {
  app.post('/integrations/rl-gym/pins-released', {
    config: { access: { roles: [], apiClient: 'ANVIL' } },
    schema: { body: notice },
  }, async (req, reply) => {
    const timestamp = req.headers['x-adi-timestamp'];
    const signature = req.headers['x-adi-signature'];
    if (!secret || typeof timestamp !== 'string' || !/^\d{1,12}$/.test(timestamp) ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      typeof signature !== 'string' || !/^[a-f0-9]{64}$/.test(signature)) throw unauthorized();
    const signed = createHmac('sha256', secret).update(`${timestamp}.${jcs(req.body)}`).digest();
    if (!timingSafeEqual(signed, Buffer.from(signature, 'hex'))) throw unauthorized();
    const peer = req.apiClient;
    if (!peer || !workspace || req.body.workspace !== workspace ||
      (peer.exportWorkspace && peer.exportWorkspace !== workspace)) throw forbidden();

    const projectId = projectIdFromRlGym(req.body.project_id);
    await runStaffOrServiceCommand(db, req, reply, async ({ tx, audit }) => {
      if (projectId) {
        const document = JSON.stringify(req.body);
        await tx.$executeRaw`
          INSERT INTO public.rlgym_project_pin_releases (client_id, project_id, workspace, notice)
          VALUES (${peer.clientId}::uuid, ${projectId}::uuid, ${workspace}, ${document}::jsonb)
          ON CONFLICT (client_id, project_id, workspace) DO NOTHING`;
        const [saved] = await tx.$queryRaw<{ matches: boolean }[]>`
          SELECT notice = ${document}::jsonb AS matches FROM public.rlgym_project_pin_releases
          WHERE client_id = ${peer.clientId}::uuid AND project_id = ${projectId}::uuid AND workspace = ${workspace}`;
        if (!saved?.matches) throw conflict('RL Gym already released different pins for this project and workspace.');
      }
      await audit({
        entityType: 'Project', entityId: projectId ?? req.body.project_id, action: 'project.rlgym_pins_released',
        after: { workspace },
      });
      return { status: 200, body: { recorded: true } };
    });
  });
};
