import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db';
import { AppError, notFound } from '../lib/errors';
import { projectIdFromRlGym } from '../anvil/rlgym-export';
import { envelope, recordEnvelopes, type ContentEnvelope, type ContentType } from '../content/envelopes';
import { formV2Of } from '../projects/setup';

/**
 * E-022 §3 / contracts-e022 §0.3: the content Authoring owns, served to Studio and the RL Gym by the same three reads,
 * read-only, with the service keys they already use (client-scoped; another client's content is "not found"):
 * - GET /content/{type}/{id}/versions         newest first, 10 a page (`?page=`)
 * - GET /content/{type}/{id}/versions/{v}     the envelope
 * - GET /content/by-hash/{sha256}             the envelope (immutable, cacheable)
 * Types: library_revision (id `project-<uuid>.library`), profile (`prj_<hex>.<key>`), task (`<task uuid>`), task_cases
 * (`<task uuid>.cases`) and rubric (`<task uuid>.rubric`). Every body hashes (JCS SHA-256) to the envelope's sha256.
 */
const SERVICE = { roles: [] as const, apiClient: 'ANVIL' as const };
const TYPES = ['library_revision', 'profile', 'task', 'task_cases', 'rubric'] as const;
const PAGE = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const contentRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  /** Every version of one piece of content, oldest first. Empty when it isn't this client's. */
  async function versions(clientId: string, type: (typeof TYPES)[number], id: string): Promise<ContentEnvelope[]> {
    if (type === 'library_revision') {
      const m = /^project-([0-9a-f-]{36})\.library$/.exec(id);
      if (!m || !UUID.test(m[1]!)) return [];
      const rows = await db.policyLibraryExport.findMany({ where: { clientId, projectId: m[1]! }, orderBy: { revision: 'asc' } });
      const users = new Map((await db.user.findMany({ where: { id: { in: rows.map((r) => r.createdById) } }, select: { id: true, roles: true } })).map((u) => [u.id, u.roles]));
      return rows.map((r) => envelope('library_revision', id, r.revision, JSON.parse(r.bytes) as Record<string, unknown>, r.createdAt, { state: 'approved', by_role: users.get(r.createdById)?.includes('ADMIN') ? 'admin' : 'pm', at: r.createdAt.toISOString() }));
    }
    if (type === 'profile') {
      const [prj, key] = id.split('.');
      const projectId = prj ? projectIdFromRlGym(prj) : null;
      if (!projectId || !key) return [];
      const rows = await db.projectProfile.findMany({ where: { clientId, projectId, profileKey: key }, orderBy: { version: 'asc' } });
      const approvals = new Map((await db.projectContentApproval.findMany({ where: { contentType: 'profile', contentId: { in: rows.map((r) => r.id) } } })).map((a) => [a.contentId, a]));
      return rows.map((r) => {
        const a = approvals.get(r.id);
        return envelope('profile', id, r.version, r.body as Record<string, unknown>, r.createdAt, a ? { state: 'approved', by_role: a.approvedRole.toLowerCase(), at: a.approvedAt.toISOString() } : { state: 'draft', by_role: 'pm', at: r.createdAt.toISOString() });
      });
    }
    const taskId = id.replace(/\.(cases|rubric)$/, '');
    const suffix = type === 'task' ? '' : type === 'task_cases' ? '.cases' : '.rubric';
    if (!UUID.test(taskId) || id !== `${taskId}${suffix}`) return [];
    const records = await db.approvedTaskRecord.findMany({ where: { clientId, taskInstanceId: taskId }, orderBy: { seq: 'asc' } });
    if (!records.length) return [];
    const project = await db.project.findUnique({ where: { id: records[0]!.projectId }, include: { template: true } });
    const form = project ? await formV2Of(db, project.template) : null;
    if (!project || !form) return [];
    const out: ContentEnvelope[] = [];
    for (const r of records) {
      const e = await recordEnvelopes(db, project.id, r, form, { studioKey: form.templateId, forgeTemplateId: project.template.lineageId, forgeVersion: project.template.version });
      out.push(type === 'task' ? e.task : type === 'task_cases' ? e.task_cases : e.rubric);
    }
    return out;
  }

  const clientOf = (req: { apiClient?: { clientId: string } | null }) => {
    if (!req.apiClient) throw new AppError(401, 'UNAUTHENTICATED', 'A service key is required.');
    return req.apiClient.clientId;
  };

  app.get('/content/:type/:id/versions', { config: { access: SERVICE }, schema: { tags: ['anvil'], params: z.object({ type: z.enum(TYPES), id: z.string().min(1).max(200) }), querystring: z.object({ page: z.coerce.number().int().min(1).default(1) }) } }, async (req, reply) => {
    const all = (await versions(clientOf(req), req.params.type, req.params.id)).reverse();
    if (!all.length) throw notFound('Content not found');
    const page = all.slice((req.query.page - 1) * PAGE, req.query.page * PAGE);
    return reply.header('Cache-Control', 'no-store').send({ content_type: req.params.type as ContentType, id: req.params.id, total: all.length, page: req.query.page, items: page.map((e) => ({ version: e.version, sha256: e.sha256, created_at: e.created_at, approval: e.approval })) });
  });

  app.get('/content/:type/:id/versions/:version', { config: { access: SERVICE }, schema: { tags: ['anvil'], params: z.object({ type: z.enum(TYPES), id: z.string().min(1).max(200), version: z.string().regex(/^[0-9]{1,9}$/) }) } }, async (req, reply) => {
    const e = (await versions(clientOf(req), req.params.type, req.params.id)).find((x) => x.version === req.params.version);
    if (!e) throw notFound('Content not found');
    return reply.header('Cache-Control', 'no-store').header('x-content-sha256', e.sha256).send(e);
  });

  app.get('/content/by-hash/:sha256', { config: { access: SERVICE }, schema: { tags: ['anvil'], params: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }) } }, async (req, reply) => {
    const clientId = clientOf(req);
    const sha = req.params.sha256;
    const lib = await db.policyLibraryExport.findFirst({ where: { clientId, bytesSha256: sha }, select: { projectId: true, revision: true } });
    const prof = lib ? null : await db.projectProfile.findFirst({ where: { clientId, bodySha256: sha }, select: { projectId: true, profileKey: true } });
    let found: ContentEnvelope | undefined;
    if (lib) found = (await versions(clientId, 'library_revision', `project-${lib.projectId}.library`)).find((e) => e.sha256 === sha);
    else if (prof) found = (await versions(clientId, 'profile', `prj_${prof.projectId.replace(/-/g, '')}.${prof.profileKey}`)).find((e) => e.sha256 === sha);
    else {
      // Task content is derived from the approved records of v2 projects (pilot scale: a scan of this client's tasks).
      const tasks = await db.approvedTaskRecord.findMany({ where: { clientId }, distinct: ['taskInstanceId'], select: { taskInstanceId: true } });
      for (const t of tasks) {
        for (const type of ['task', 'task_cases', 'rubric'] as const) {
          found = (await versions(clientId, type, `${t.taskInstanceId}${type === 'task' ? '' : type === 'task_cases' ? '.cases' : '.rubric'}`)).find((e) => e.sha256 === sha);
          if (found) break;
        }
        if (found) break;
      }
    }
    if (!found) throw notFound('Content not found');
    return reply.header('Cache-Control', 'public, max-age=31536000, immutable').header('x-content-sha256', found.sha256).send(found);
  });
};
