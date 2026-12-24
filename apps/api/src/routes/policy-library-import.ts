import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ObjectStorage } from '../candidate/storage';
import type { Db } from '../db';
import { runCommand } from '../platform/command';
import { POLICY_ACCESS, policyProject } from '../policy/access';
import { approveImportedRules, importLibrary, librariesOf, libraryView } from '../policy/library-import';
import { loadVersionText } from '../policy/documents';
import { publishLibrary } from './policy-library';
import { importFactMapFile } from '../policy/fact-map-v3';
import { projectFactCatalog } from '../policy/fact-catalog';

/**
 * 20 Dec 2026: the Admin's policy library in Authoring. Import a library file (its rules arrive as drafts), read the
 * library, approve its rules on this screen, and list the libraries a project's Setup can name. The Admin imports and
 * approves; a PM reads. Nothing here names a bank, use case or template.
 */
const params = z.object({ projectId: z.string().uuid() });
const ImportBody = z.object({
  library: z.record(z.string(), z.unknown()),
  requirements: z.record(z.string(), z.unknown()).nullable().optional(),
  factCatalog: z.record(z.string(), z.unknown()).nullable().optional(),
  /** 20 Dec 2026: optional; the library's fact map, in the format Studio and the RL Gym share (or fact map v3). */
  factMap: z.record(z.string(), z.unknown()).nullable().optional(),
  /** TASK-NB Phase E (D22): optional; the owner's marks on the rules (universal, guidance). */
  ruleMarks: z.record(z.string(), z.unknown()).nullable().optional(),
}).strict();
const FactMapBody = z.object({ factMap: z.record(z.string(), z.unknown()) }).strict();
// Review of PR #163: the Admin approves exactly the draft versions the screen showed, from one import, each by its id,
// version and the hash of what was shown.
const ApproveBody = z.object({
  importId: z.string().uuid(),
  versions: z.array(z.object({ versionId: z.string().uuid(), version: z.number().int().positive(), contentHash: z.string().regex(/^[0-9a-f]{64}$/) }).strict()).min(1).max(500),
}).strict();
export const LIBRARY_IMPORT_MAX_BYTES = 20 * 1024 * 1024;

export const policyLibraryImportRoutes: FastifyPluginAsyncZod<{ db: Db; storage: ObjectStorage }> = async (app, { db, storage }) => {
  app.post('/projects/:projectId/policy/library-imports', {
    config: { access: ['ADMIN'], rateLimit: { max: 10, timeWindow: '1 minute' } }, bodyLimit: LIBRARY_IMPORT_MAX_BYTES,
    schema: { tags: ['policy'], params, body: ImportBody },
  }, async (req, reply) => {
    // Review of PR #163: the document files are written inside the import; if its transaction does not commit (an
    // error, or another request with the same key won), the files whose document version doesn't exist are removed.
    const written: string[] = [];
    const tracked: ObjectStorage = { put: async (k, b, t) => { await storage.put(k, b, t); written.push(k); }, get: (k) => storage.get(k), delete: (k) => storage.delete(k) };
    try {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const p = await policyProject(tx, actor, req.params.projectId);
        const { factMap, ...files } = req.body;
        const out = await importLibrary(tx, tracked, files, { clientId: actor.clientId, projectId: p.id, actorId: actor.userId }, audit);
        // The fact map is checked against the catalog this import leaves stored, in the same transaction.
        const file = factMap ? await importFactMapFile(tx, { clientId: actor.clientId, projectId: p.id, actorId: actor.userId, map: factMap, catalog: await projectFactCatalog(tx, p.id) }, audit) : null;
        return { status: 201, body: { ...out, factMap: file && !file.v3 ? file.maps[0] : null, ...(file?.v3 ? { factMapV3: { ...file.v3, maps: file.maps } } : {}) } };
      });
    } finally {
      if (written.length) {
        const idOf = (k: string) => k.split('/')[3] ?? '';
        const kept = new Set((await db.policyDocumentVersion.findMany({ where: { id: { in: [...new Set(written.map(idOf))].filter((x) => /^[0-9a-f-]{36}$/.test(x)) } }, select: { id: true } })).map((v) => v.id));
        await Promise.all(written.filter((k) => !kept.has(idOf(k))).map((k) => storage.delete(k).catch(() => undefined)));
      }
    }
    return reply;
  });

  // 20 Dec 2026: a fact map on its own, for a library already imported (or published): the next publication carries
  // it as a new revision.
  app.post('/projects/:projectId/policy/library/fact-maps', {
    config: { access: ['ADMIN'], rateLimit: { max: 10, timeWindow: '1 minute' } }, bodyLimit: LIBRARY_IMPORT_MAX_BYTES,
    schema: { tags: ['policy'], params, body: FactMapBody },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      const file = await importFactMapFile(tx, { clientId: actor.clientId, projectId: p.id, actorId: actor.userId, map: req.body.factMap, catalog: await projectFactCatalog(tx, p.id) }, audit);
      const unchanged = file.maps.every((m) => m.unchanged);
      // A version-1 map answers as before; a v3 file answers with each pack's stored map, its notes and warnings.
      return { status: unchanged ? 200 : 201, body: file.v3 ? { ...file.v3, maps: file.maps, unchanged } : file.maps[0]! };
    });
    return reply;
  });

  app.get('/projects/:projectId/policy/library', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    return libraryView(db, req.actor!.clientId, p.id);
  });

  app.post('/projects/:projectId/policy/library/approvals', {
    config: { access: ['ADMIN'] }, schema: { tags: ['policy'], params, body: ApproveBody },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      const out = await approveImportedRules(tx, { clientId: actor.clientId, projectId: p.id, actorId: actor.userId, importId: req.body.importId, versions: req.body.versions }, audit);
      return { status: 200, body: out };
    });
    return reply;
  });

  // Publish the library (its next revision), so a project's Setup can name it and its export can carry it. The same
  // build and checks as the library export; only approved rules go in.
  app.post('/projects/:projectId/policy/library/publications', {
    config: { access: ['ADMIN'] }, schema: { tags: ['policy'], params, body: z.object({}).strict() },
  }, async (req, reply) => {
    await runCommand<unknown>(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      const out = await publishLibrary(tx, actor, p, (v) => loadVersionText(storage, v), audit);
      const { library: _library, ...summary } = out.body;
      return { status: out.status, body: summary };
    });
    return reply;
  });

  app.get('/policy-libraries', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'] } }, async (req) => ({ libraries: await librariesOf(db, req.actor!.clientId) }));
};
