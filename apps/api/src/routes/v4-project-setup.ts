import '@fastify/multipart';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { appendSetup, assertWording, lockSetup, requireV4Project, setupEntries, setupView, v4Successors, wordingView } from '../benchmark-v3/v4-project-setup';
import { requireSelectableV4 } from '../benchmark-v3/v4-selection';
import { asJson, publishedScreenPin, readScreen, screens } from '../benchmark-v3/v4-screen-store';
import { keepSetupDocument, readSetupDocument, SETUP_DOCUMENT_MAX_BYTES, setupDocumentsOf, verifySetupDocument } from '../benchmark-v3/v4-setup-documents';
import type { MalwareScanner, ObjectStorage } from '../candidate/storage';
import type { Db } from '../db';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { runCommand, type CommandContext } from '../platform/command';
import { POLICY_ACCESS, policyProject } from '../policy/access';

const params = z.object({ projectId: z.string().uuid() });
const wordingParams = params.extend({ screen: z.enum(screens) });
const revision = z.object({ expectedRevision: z.number().int().nonnegative() });
const setupRevision = revision.extend({
  templateId: z.string().uuid(),
  declaration: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const setupSave = setupRevision.extend({ entries: z.record(z.unknown()) }).strict();
const setupMove = setupRevision.extend({ toTemplateId: z.string().uuid() }).strict();
const setupBody = z.union([setupSave, setupRevision]);
const access = { access: POLICY_ACCESS };

async function lockedProject({ tx, actor }: CommandContext, projectId: string) {
  await policyProject(tx, actor, projectId);
  await lockSetup(tx, projectId);
  return policyProject(tx, actor, projectId);
}

async function setupContext(ctx: CommandContext, projectId: string, expected: z.infer<typeof setupRevision>) {
  const project = await lockedProject(ctx, projectId);
  const pin = await requireV4Project(ctx.tx, project);
  const view = await setupView(ctx.tx, project, pin);
  if (view.fit.length) throw conflict('The Project Setup definition does not fit this template.');
  if (pin.templateId !== expected.templateId || view.revision !== expected.expectedRevision || view.declaration !== expected.declaration) {
    throw conflict('Project Setup has changed. Reload the project before saving.');
  }
  const user = await ctx.tx.user.findFirst({ where: { id: ctx.actor.userId, clientId: ctx.actor.clientId }, select: { name: true } });
  if (!user?.name) throw conflict('Your account needs a recorded name before saving setup.');
  return { project, pin, view, stamp: { by: ctx.actor.userId, name: user.name, at: new Date().toISOString(), revision: view.revision + 1 } };
}

type Deps = { db: Db; storage: ObjectStorage; scanner: MalwareScanner; maxPages: number };

export const v4ProjectSetupRoutes: FastifyPluginAsyncZod<Deps> = async (app, { db, storage, scanner, maxPages }) => {
  // G3g: one upload for every document box on Project Setup, for a person and a skill alike. Word, PDF, numbered text
  // or Markdown; the file and the text read from it are kept, and the sections offered are the document's own.
  app.post('/projects/:projectId/setup/documents', {
    config: { ...access, rateLimit: { max: 30, timeWindow: '1 minute' } }, schema: { tags: ['projects'], params },
  }, async (req, reply) => {
    const file = await req.file({ limits: { fileSize: SETUP_DOCUMENT_MAX_BYTES + 1, files: 1, fields: 0 } });
    if (!file) throw badRequest('Choose a document to upload.');
    const tooLarge = () => new AppError(413, 'FILE_TOO_LARGE', `The file is larger than ${SETUP_DOCUMENT_MAX_BYTES / 1024 / 1024} MB.`);
    const buf = await file.toBuffer().catch(() => { throw tooLarge(); });
    if (file.file.truncated || buf.length > SETUP_DOCUMENT_MAX_BYTES) throw tooLarge();
    const read = await readSetupDocument(buf, file.filename, maxPages);
    if ((await scanner.scan(buf)) === 'INFECTED') throw new AppError(422, 'FILE_REJECTED', 'This file could not be accepted.');
    await runCommand(db, req, reply, async (ctx) => {
      const project = await policyProject(ctx.tx, ctx.actor, req.params.projectId);
      await requireV4Project(ctx.tx, project);
      const document = await keepSetupDocument(storage, project.id, file.filename, buf, read);
      await ctx.audit({ entityType: 'Project', entityId: project.id, action: 'project.setup.document_read',
        after: { format: read.format, sha256: document.source!.sha256, textSha256: document.source!.textSha256, sections: document.sections.length } });
      return { status: 201, body: { document } };
    });
    return reply;
  });

  for (const confirm of [false, true]) {
    app.route({
      method: confirm ? 'POST' : 'PUT',
      url: confirm ? '/projects/:projectId/setup/confirm' : '/projects/:projectId/setup/draft',
      config: access,
      schema: { tags: ['projects'], params, body: setupBody },
      handler: async (req, reply) => {
        await runCommand(db, req, reply, async (ctx) => {
          const body = req.body;
          if (confirm ? 'entries' in body : !('entries' in body)) throw conflict('Save the draft before confirming.');
          const { project, pin, view, stamp } = await setupContext(ctx, req.params.projectId, body);
          if ('entries' in body) {
            const kinds = new Map((view.template.setup_needs ?? []).map((need) => [need.id, need.kind]));
            for (const doc of setupDocumentsOf(body.entries, kinds)) await verifySetupDocument(storage, project.id, doc);
          }
          const entries = setupEntries(view.template.setup_needs ?? [], 'entries' in body ? body.entries : {}, view.entries, stamp, confirm);
          if (view.confirmed && (confirm || jcsSha256(entries) === jcsSha256(view.entries))) {
            await ctx.audit({ entityType: 'Project', entityId: project.id, action: 'project.setup.unchanged', after: { revision: view.revision } });
            return { status: 200, body: { revision: view.revision, confirmed: view.confirmed } };
          }
          const row = await appendSetup(ctx.tx, project.id, pin, view.revision + 1, view.declaration, entries, stamp, confirm);
          await ctx.audit({ entityType: 'Project', entityId: project.id, action: confirm ? 'project.setup.confirmed' : 'project.setup.saved',
            after: { revision: row.revision, templateVersion: pin.version, fields: Object.keys(entries) } });
          return { status: 200, body: {
            revision: row.revision, confirmed: confirm ? { by: row.actorName, at: row.createdAt, templateVersion: pin.version } : null,
          } };
        });
        return reply;
      },
    });
  }

  app.post('/projects/:projectId/setup/template-version', {
    config: access, schema: { tags: ['projects'], params, body: setupMove },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async (ctx) => {
      const { project, pin, view, stamp } = await setupContext(ctx, req.params.projectId, req.body);
      await requireSelectableV4(ctx.tx, req.body.toTemplateId, project.clientId);
      const successors = await v4Successors(ctx.tx, pin);
      if (!successors.some(({ templateId }) => templateId === req.body.toTemplateId)) throw notFound('Published successor not found.');
      const target = await publishedScreenPin(ctx.tx, req.body.toTemplateId, project.clientId);
      if (!target) throw notFound('Published successor not found.');
      const next = await setupView(ctx.tx, project, target);
      if (next.fit.length) throw conflict('The successor Project Setup definition does not fit its template.');
      if (await ctx.tx.taskInstance.findFirst({ where: { projectId: project.id, OR: [{ assignedToId: { not: null } }, { status: { not: 'CREATED' } }] }, select: { id: true } })) {
        throw conflict('This project already has task history. Keep it on its current template version.');
      }
      await ctx.tx.project.update({ where: { id: project.id }, data: { templateId: target.templateId, templateVersion: target.version } });
      const row = await appendSetup(ctx.tx, project.id, target, view.revision + 1, next.declaration, next.entries, stamp, false);
      await ctx.audit({ entityType: 'Project', entityId: project.id, action: 'project.setup.template_moved',
        before: { templateId: pin.templateId }, after: { templateId: target.templateId, revision: row.revision } });
      return { status: 200, body: { revision: row.revision, version: target.version } };
    });
    return reply;
  });

  app.get('/projects/:projectId/screen-wording/:screen', {
    config: access, schema: { tags: ['projects'], params: wordingParams },
  }, async (req) => {
    const project = await policyProject(db, req.actor!, req.params.projectId);
    const pin = await requireV4Project(db, project);
    const view = await readScreen(db, pin, req.params.screen);
    const definition = view.current?.definition;
    return { ...view, ...(definition ? await wordingView(db, project.id, definition) : { revision: 0 }) };
  });

  app.put('/projects/:projectId/screen-wording/:screen', {
    config: access, schema: { tags: ['projects'], params: wordingParams, body: revision.extend({ wording: z.unknown() }).strict() },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async (ctx) => {
      const project = await lockedProject(ctx, req.params.projectId);
      const pin = await requireV4Project(ctx.tx, project);
      const view = await readScreen(ctx.tx, pin, req.params.screen);
      const definition = view.current?.definition;
      if (!definition || view.fit.length) throw conflict('This screen has no valid definition.');
      const before = await wordingView(ctx.tx, project.id, definition);
      if (before.revision !== req.body.expectedRevision) throw conflict('Screen wording has changed. Reload before saving.');
      const { wording } = req.body;
      assertWording(wording, project.id, definition);
      const row = await ctx.tx.v4ProjectWordingRevision.create({ data: {
        projectId: project.id, screen: req.params.screen, revision: before.revision + 1, wording: asJson(wording), actorId: ctx.actor.userId,
      } });
      await ctx.audit({ entityType: 'Project', entityId: project.id, action: 'project.screen_wording.saved',
        after: { screen: row.screen, revision: row.revision } });
      return { status: 200, body: { revision: row.revision, wording } };
    });
    return reply;
  });
};
