import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ObjectStorage } from '../candidate/storage';
import type { Db } from '../db';
import { runCommand } from '../platform/command';
import { POLICY_ACCESS, policyProject } from '../policy/access';
import { approveImportedRules, importLibrary, librariesOf, libraryView } from '../policy/library-import';
import { loadVersionText } from '../policy/documents';
import { publishLibrary } from './policy-library';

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
}).strict();
const ApproveBody = z.object({ ruleIds: z.array(z.string().uuid()).min(1).max(200) }).strict();
export const LIBRARY_IMPORT_MAX_BYTES = 20 * 1024 * 1024;

export const policyLibraryImportRoutes: FastifyPluginAsyncZod<{ db: Db; storage: ObjectStorage }> = async (app, { db, storage }) => {
  app.post('/projects/:projectId/policy/library-imports', {
    config: { access: ['ADMIN'], rateLimit: { max: 10, timeWindow: '1 minute' } }, bodyLimit: LIBRARY_IMPORT_MAX_BYTES,
    schema: { tags: ['policy'], params, body: ImportBody },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      const out = await importLibrary(tx, storage, req.body, { clientId: actor.clientId, projectId: p.id, actorId: actor.userId }, audit);
      return { status: 201, body: out };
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
      const out = await approveImportedRules(tx, { clientId: actor.clientId, projectId: p.id, actorId: actor.userId, ruleIds: req.body.ruleIds }, audit);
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
