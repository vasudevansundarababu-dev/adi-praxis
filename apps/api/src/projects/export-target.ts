import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import { runCommand } from '../platform/command';
import { POLICY_ACCESS, policyProject } from '../policy/access';

/**
 * E-021 §3.5 step 6: each project's own RL Gym workspace target, set by its PM or an Admin (it replaces the one setting
 * every project shared). The newest row is the target; earlier exports keep the workspace they went to. A project with
 * no target exports to the configured workspace, exactly as before.
 */
export const WORKSPACE = /^[a-z0-9][a-z0-9-]{0,62}$/;

export async function projectWorkspace(db: Db | Tx, projectId: string): Promise<string | null> {
  const row = await db.projectExportTarget.findFirst({ where: { projectId }, orderBy: { createdAt: 'desc' }, select: { workspace: true } });
  return row?.workspace ?? null;
}

export const exportTargetRoutes: FastifyPluginAsyncZod<{ db: Db; defaultWorkspace: string | null }> = async (app, { db, defaultWorkspace }) => {
  const Params = z.object({ projectId: z.string().uuid() });

  app.get('/projects/:projectId/export-target', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: Params } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const [rows, runs] = await Promise.all([
      db.projectExportTarget.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'desc' }, take: 10 }),
      db.rlGymProjectExport.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'desc' }, take: 10, select: { exportId: true, workspace: true, outcome: true, createdAt: true } }),
    ]);
    const users = new Map((await db.user.findMany({ where: { id: { in: rows.map((r) => r.setById) } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
    return {
      workspace: rows[0]?.workspace ?? null,
      defaultWorkspace: defaultWorkspace || null,
      effective: rows[0]?.workspace ?? (defaultWorkspace || null),
      history: rows.map((r) => ({ workspace: r.workspace, at: r.createdAt.toISOString(), by: users.get(r.setById) ?? null })),
      exports: runs.map((r) => ({ exportId: r.exportId, workspace: r.workspace, outcome: r.outcome, at: r.createdAt.toISOString() })),
    };
  });

  app.post(
    '/projects/:projectId/export-target',
    { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: Params, body: z.object({ workspace: z.string().trim().regex(WORKSPACE, 'The workspace is its short name in the RL Gym: lower case, digits and hyphens') }).strict() } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const p = await policyProject(tx, actor, req.params.projectId);
        const current = await projectWorkspace(tx, p.id);
        if (current === req.body.workspace) {
          await audit({ entityType: 'Project', entityId: p.id, action: 'project.export_target_unchanged', after: { workspace: current } });
          return { status: 200, body: { workspace: current, changed: false } };
        }
        const row = await tx.projectExportTarget.create({ data: { clientId: actor.clientId, projectId: p.id, workspace: req.body.workspace, setById: actor.userId } });
        await audit({ entityType: 'Project', entityId: p.id, action: 'project.export_target_set', before: { workspace: current }, after: { workspace: row.workspace } });
        return { status: 201, body: { workspace: row.workspace, changed: true } };
      });
      return reply;
    },
  );
};
