import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db';
import { AppError, notFound } from '../lib/errors';
import { publishedLibrary } from '../policy/library-publication';
import { projectIdFromRlGym, rlgymProjectId } from '../anvil/project-ids';
import { envelope, type ContentEnvelope, type ContentType } from '../content/envelopes';

/**
 * E-022 §3 / contracts-e022 §0.3: the content Authoring owns, served to Studio and the RL Gym by the same three reads,
 * read-only, with the service keys they already use (client-scoped; another client's content is "not found"):
 * - GET /content/{type}/{id}/versions         newest first, 10 a page (`?page=`)
 * - GET /content/{type}/{id}/versions/{v}     the envelope
 * - GET /content/by-hash/{sha256}             the envelope (immutable, cacheable)
 * Types and ids: library_revision (`project-<uuid>.library`), profile (`prj_<hex>.<key>`), task (`<task uuid>`),
 * task_cases (`<task uuid>.cases`) and rubric (`<task uuid>.rubric`). Library revisions and profiles are served from their
 * stored bodies; task content from the envelopes issued at approval (`ContentEnvelope`). Every body hashes (JCS SHA-256)
 * to its envelope's sha256. Two pieces with identical bodies share a hash; by-hash then serves the earliest issued.
 */
const SERVICE = { roles: [] as const, apiClient: 'ANVIL' as const };
const TYPES = ['library_revision', 'profile', 'task', 'task_cases', 'rubric'] as const;
type Type = (typeof TYPES)[number];
const PAGE = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const contentRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  const libraryEnvelopes = async (clientId: string, projectId: string): Promise<ContentEnvelope[]> => {
    const rows = await db.policyLibraryExport.findMany({ where: { ...publishedLibrary, clientId, projectId }, orderBy: { revision: 'asc' } });
    const roles = new Map((await db.user.findMany({ where: { id: { in: rows.map((r) => r.createdById) } }, select: { id: true, roles: true } })).map((u) => [u.id, u.roles]));
    // The publisher's role when they published (D-153); a revision published before it was recorded reads it now.
    return rows.map((r) => envelope('library_revision', `project-${projectId}.library`, r.revision, JSON.parse(r.bytes) as Record<string, unknown>, r.createdAt, { state: 'approved', by_role: r.publishedRole ? r.publishedRole.toLowerCase() : roles.get(r.createdById)?.includes('ADMIN') ? 'admin' : 'pm', at: r.createdAt.toISOString() }));
  };
  const profileEnvelopes = async (clientId: string, projectId: string, key: string): Promise<ContentEnvelope[]> => {
    const rows = await db.projectProfile.findMany({ where: { clientId, projectId, profileKey: key }, orderBy: { version: 'asc' } });
    const approvals = new Map((await db.projectContentApproval.findMany({ where: { contentType: 'profile', contentId: { in: rows.map((r) => r.id) } } })).map((a) => [a.contentId, a]));
    return rows.map((r) => {
      const a = approvals.get(r.id);
      // An unconfirmed version can be read but never pinned (contracts-e022 §0.1).
      return envelope('profile', `${rlgymProjectId(projectId)}.${key}`, r.version, r.body as Record<string, unknown>, r.createdAt, a ? { state: 'approved', by_role: a.approvedRole.toLowerCase(), at: a.approvedAt.toISOString() } : { state: 'draft', by_role: 'pm', at: r.createdAt.toISOString() });
    });
  };

  /** Every version of one piece of content, oldest first. Empty when it isn't this client's. */
  async function versions(clientId: string, type: Type, id: string): Promise<ContentEnvelope[]> {
    if (type === 'library_revision') {
      const m = /^project-([0-9a-f-]{36})\.library$/.exec(id);
      return m && UUID.test(m[1]!) ? libraryEnvelopes(clientId, m[1]!) : [];
    }
    if (type === 'profile') {
      const dot = id.indexOf('.');
      const projectId = dot > 0 ? projectIdFromRlGym(id.slice(0, dot)) : null;
      const key = dot > 0 ? id.slice(dot + 1) : '';
      return projectId && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(key) ? profileEnvelopes(clientId, projectId, key) : [];
    }
    const rows = await db.contentEnvelope.findMany({ where: { clientId, contentType: type, contentId: id }, orderBy: { version: 'asc' }, select: { envelope: true } });
    return rows.map((r) => r.envelope as unknown as ContentEnvelope);
  }

  const clientOf = (req: { apiClient?: { clientId: string } | null }) => {
    if (!req.apiClient) throw new AppError(401, 'UNAUTHENTICATED', 'A service key is required.');
    return req.apiClient.clientId;
  };

  app.get('/content/:type/:id/versions', { config: { access: SERVICE }, schema: { tags: ['anvil'], params: z.object({ type: z.enum(TYPES), id: z.string().min(1).max(200) }), querystring: z.object({ page: z.coerce.number().int().min(1).default(1) }) } }, async (req, reply) => {
    const all = (await versions(clientOf(req), req.params.type, req.params.id)).reverse();
    if (!all.length) throw notFound('Content not found');
    const page = all.slice((req.query.page - 1) * PAGE, req.query.page * PAGE);
    return reply.header('Cache-Control', 'no-store').send({ content_type: req.params.type, id: req.params.id, total: all.length, page: req.query.page, items: page.map((e) => ({ version: e.version, sha256: e.sha256, created_at: e.created_at, approval: e.approval })) });
  });

  app.get('/content/:type/:id/versions/:version', { config: { access: SERVICE }, schema: { tags: ['anvil'], params: z.object({ type: z.enum(TYPES), id: z.string().min(1).max(200), version: z.string().regex(/^[0-9]{1,9}$/) }) } }, async (req, reply) => {
    const e = (await versions(clientOf(req), req.params.type, req.params.id)).find((x) => x.version === req.params.version);
    if (!e) throw notFound('Content not found');
    return reply.header('Cache-Control', 'no-store').header('x-content-sha256', e.sha256).send(e);
  });

  app.get('/content/by-hash/:sha256', { config: { access: SERVICE }, schema: { tags: ['anvil'], params: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }) } }, async (req, reply) => {
    const clientId = clientOf(req);
    const sha = req.params.sha256;
    let found: ContentEnvelope | undefined;
    const issued = await db.contentEnvelope.findFirst({ where: { clientId, sha256: sha }, orderBy: { createdAt: 'asc' }, select: { envelope: true } });
    if (issued) found = issued.envelope as unknown as ContentEnvelope;
    if (!found) {
      const lib = await db.policyLibraryExport.findFirst({ where: { ...publishedLibrary, clientId, bytesSha256: sha }, orderBy: { createdAt: 'asc' }, select: { projectId: true } });
      if (lib) found = (await libraryEnvelopes(clientId, lib.projectId)).find((e) => e.sha256 === sha);
    }
    if (!found) {
      const prof = await db.projectProfile.findFirst({ where: { clientId, bodySha256: sha }, orderBy: { createdAt: 'asc' }, select: { projectId: true, profileKey: true } });
      if (prof) found = (await profileEnvelopes(clientId, prof.projectId, prof.profileKey)).find((e) => e.sha256 === sha);
    }
    if (!found) throw notFound('Content not found');
    // Immutable, but each client's own: never a shared cache (D-153).
    return reply.header('Cache-Control', 'private, max-age=31536000, immutable').header('x-content-sha256', found.sha256).send(found);
  });
};
