import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ObjectStorage } from '../candidate/storage';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/errors';
import { runCommand } from '../platform/command';
import { POLICY_ACCESS } from '../policy/access';
import { loadVersionText } from '../policy/documents';
import { approveImportedRules, importLibrary, libraryView } from '../policy/library-import';
import { createLibrary, libraryList, libraryRecord, movableProjects, moveProjectLibrary } from '../policy/rule-libraries';
import { markExcluded, setApplied } from '../policy/rules';
import { LIBRARY_IMPORT_MAX_BYTES } from './policy-library-import';
import { publishLibrary } from './policy-library';

/**
 * 20 Dec 2026 (owner): Admin → Rule libraries. The client's libraries, each a record with a name and a description and
 * no template, project or budget. On a library's page the Admin imports (library, requirements and fact catalog; v1.4
 * with `requirement_check`), approves all or one with the content-hash checks, excludes with a reason and publishes
 * revisions: the same functions a project's library had, given the library's scope. Admins act; PMs read. The Admin
 * can also move a project's own imported library into a record (same rows, nothing copied). Nothing here names a bank,
 * use case or template.
 */
const params = z.object({ libraryId: z.string().uuid() });
const Name = z.string().trim().min(1).max(120);
const Description = z.string().trim().max(2000).default('');
const ImportBody = z.object({
  library: z.record(z.string(), z.unknown()),
  requirements: z.record(z.string(), z.unknown()).nullable().optional(),
  factCatalog: z.record(z.string(), z.unknown()).nullable().optional(),
}).strict();
const ApproveBody = z.object({
  importId: z.string().uuid(),
  versions: z.array(z.object({ versionId: z.string().uuid(), version: z.number().int().positive(), contentHash: z.string().regex(/^[0-9a-f]{64}$/) }).strict()).min(1).max(500),
}).strict();
const ExcludeBody = z.object({ ruleId: z.string().uuid(), expectedContentHash: z.string().regex(/^[0-9a-f]{64}$/), reason: z.string().trim().min(1).max(1000) }).strict();

export const ruleLibraryRoutes: FastifyPluginAsyncZod<{ db: Db; storage: ObjectStorage }> = async (app, { db, storage }) => {
  app.get('/rule-libraries', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'] } }, async (req) => {
    const actor = req.actor!;
    return { libraries: await libraryList(db, actor.clientId), movable: actor.roles.includes('ADMIN') ? await movableProjects(db, actor.clientId) : [] };
  });

  app.post('/rule-libraries', {
    config: { access: ['ADMIN'] }, schema: { tags: ['policy'], body: z.object({ name: Name, description: Description }).strict() },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const row = await createLibrary(tx, actor, req.body, audit);
      return { status: 201, body: { id: row.id, name: row.name } };
    });
    return reply;
  });

  // The move of a project's own imported library into a record (the K1 stopgap, for example): one Admin action.
  app.post('/rule-libraries/moves', {
    config: { access: ['ADMIN'] }, schema: { tags: ['policy'], body: z.object({ projectId: z.string().uuid(), name: Name, description: Description }).strict() },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const out = await moveProjectLibrary(tx, actor, req.body, audit);
      return { status: 201, body: { id: out.library.id, name: out.library.name, rules: out.rules, revisions: out.revisions, summary: out.summary } };
    });
    return reply;
  });

  app.get('/rule-libraries/:libraryId', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params } }, async (req) => {
    const rec = await libraryRecord(db, req.actor!, req.params.libraryId);
    const [view, entry] = await Promise.all([libraryView(db, rec.clientId, rec.scopeId), libraryList(db, rec.clientId).then((l) => l.find((x) => x.id === rec.id)!)]);
    return { library: entry, view };
  });

  app.post('/rule-libraries/:libraryId/imports', {
    config: { access: ['ADMIN'], rateLimit: { max: 10, timeWindow: '1 minute' } }, bodyLimit: LIBRARY_IMPORT_MAX_BYTES,
    schema: { tags: ['policy'], params, body: ImportBody },
  }, async (req, reply) => {
    // As on a project's library: files written by an import whose transaction does not commit are removed.
    const written: string[] = [];
    const tracked: ObjectStorage = { put: async (k, b, t) => { await storage.put(k, b, t); written.push(k); }, get: (k) => storage.get(k), delete: (k) => storage.delete(k) };
    try {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const rec = await libraryRecord(tx, actor, req.params.libraryId);
        const out = await importLibrary(tx, tracked, req.body, { clientId: actor.clientId, projectId: rec.scopeId, actorId: actor.userId }, audit);
        return { status: 201, body: out };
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

  app.post('/rule-libraries/:libraryId/approvals', { config: { access: ['ADMIN'] }, schema: { tags: ['policy'], params, body: ApproveBody } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const rec = await libraryRecord(tx, actor, req.params.libraryId);
      const out = await approveImportedRules(tx, { clientId: actor.clientId, projectId: rec.scopeId, actorId: actor.userId, importId: req.body.importId, versions: req.body.versions }, audit);
      return { status: 200, body: out };
    });
    return reply;
  });

  // Exclude with a reason, in one step: an approved rule is first set back to a draft (its approved version never
  // changes), then that draft is excluded; both in one transaction, each with the hash the Admin was shown.
  app.post('/rule-libraries/:libraryId/exclusions', { config: { access: ['ADMIN'] }, schema: { tags: ['policy'], params, body: ExcludeBody } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const rec = await libraryRecord(tx, actor, req.params.libraryId);
      const scope = { clientId: actor.clientId, projectId: rec.scopeId };
      const rule = await tx.policyRule.findFirst({ where: { id: req.body.ruleId, ...scope }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
      const latest = rule?.versions[0];
      if (!rule || !latest) throw notFound('That rule is not in this library.');
      let target = { id: latest.id, contentHash: latest.contentHash };
      if (latest.state === 'REVIEWED') {
        const back = await setApplied(tx, { ...scope, ruleId: rule.id, actorId: actor.userId, roles: actor.roles, applied: false, expectedContentHash: req.body.expectedContentHash }, audit);
        target = { id: back.version.id, contentHash: back.version.contentHash };
      } else if (latest.contentHash !== req.body.expectedContentHash) {
        throw conflict(`${rule.ruleKey} changed since it was shown. Read it again.`);
      }
      const v = await markExcluded(tx, { ...scope, ruleVersionId: target.id, actorId: actor.userId, expectedContentHash: target.contentHash, reason: req.body.reason, aiSuggestion: null }, audit);
      return { status: 200, body: { ruleKey: rule.ruleKey, versionId: v.id, state: v.state } };
    });
    return reply;
  });

  app.post('/rule-libraries/:libraryId/publications', { config: { access: ['ADMIN'] }, schema: { tags: ['policy'], params, body: z.object({}).strict() } }, async (req, reply) => {
    await runCommand<unknown>(db, req, reply, async ({ tx, actor, audit }) => {
      const rec = await libraryRecord(tx, actor, req.params.libraryId);
      const out = await publishLibrary(tx, actor, { id: rec.scopeId }, (v) => loadVersionText(storage, v), audit);
      const { library: _library, ...summary } = out.body;
      return { status: out.status, body: summary };
    });
    return reply;
  });

  app.get('/rule-libraries/:libraryId/revisions/:revision', {
    config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params: params.extend({ revision: z.coerce.number().int().min(1) }) },
  }, async (req, reply) => {
    const rec = await libraryRecord(db, req.actor!, req.params.libraryId);
    const row = await db.policyLibraryExport.findFirst({ where: { clientId: rec.clientId, projectId: rec.scopeId, revision: req.params.revision } });
    if (!row) return reply.code(404).send({ code: 'NOT_FOUND', message: 'No such revision.' });
    return reply.header('content-type', 'application/json; charset=utf-8').header('x-content-sha256', row.bytesSha256).send(row.bytes);
  });
};

