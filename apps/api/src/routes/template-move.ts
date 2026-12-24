import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db';
import { isStudioTemplateV3 } from '../benchmark-v3/studio-template';
import { AppError, notFound } from '../lib/errors';
import { runCommand } from '../platform/command';
import { moveToSuccessor, templateMoveState } from '../projects/template-move';

const ADMIN = ['ADMIN'] as const;
const Id = z.object({ id: z.string().uuid() });

/** Move to the newer version of the same use case (D-131): Admin only. */
export const templateMoveRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const load = async (tx: Pick<Db, 'project'>, id: string, clientId: string) => {
    const p = await tx.project.findFirst({
      where: { id, clientId },
      include: { template: true },
    });
    if (!p) throw notFound('Project not found');
    if (isStudioTemplateV3(p.template)) throw new AppError(409, 'USE_PROJECT_REBIND', 'Choose the exact qualified Studio bundle in Setup.');
    return p;
  };

  app.get('/projects/:id/template-move', { config: { access: ADMIN }, schema: { tags: ['projects'], params: Id } }, async (req) => {
    const p = await load(db, req.params.id, req.actor!.clientId);
    return templateMoveState(db, p);
  });

  app.post(
    '/projects/:id/template-move',
    {
      config: { access: ADMIN },
      schema: {
        tags: ['projects'],
        params: Id,
        body: z.object({ toTemplateId: z.string().uuid() }).strict(),
      },
    },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
        const p = await load(tx, req.params.id, actor.clientId);
        const result = await moveToSuccessor(tx, p, {
          toTemplateId: req.body.toTemplateId,
          actorUserId: actor.userId,
          audit,
          emit,
        });
        return { status: result.outcome === 'moved' ? 201 : 200, body: result };
      });
      return reply;
    },
  );
};
