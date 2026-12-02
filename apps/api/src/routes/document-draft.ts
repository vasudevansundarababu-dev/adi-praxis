import '@fastify/multipart';
import { AUTHORSHIP_VERSION, DOC_JUDGEMENTS } from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { MalwareScanner, ObjectStorage } from '../candidate/storage';
import type { Db } from '../db';
import { AppError, badRequest, notFound } from '../lib/errors';
import { runCandidateCommand } from '../platform/command';
import type { SelectionGate } from '../staffing/selection-gate';
import { chatOf } from '../tasks/conversation/service';
import { DOC_DRAFT_MAX_BYTES, type DocumentAuthor } from '../tasks/document-draft/author';
import { assertDocDraftable, docDraftForm, documentDraftView, executeDocumentDraft, judgeDocumentDraft, markDocumentDraftApplied, markDocumentDraftShown, startDocumentDraft } from '../tasks/document-draft/service';
import { storeSource } from '../tasks/drafting/service';
import { outstanding, ownTask, workContext } from './work';

const IdParams = z.object({ id: z.string().uuid() });
const RunParams = IdParams.extend({ runId: z.string().uuid() });
/** The documents to read (up to 5, in the SME's order) and the task's case, when the SME picked one. */
export const StartDocumentDraft = z.object({ sourceIds: z.array(z.string().uuid()).min(1).max(5), caseId: z.string().trim().min(1).max(128).nullish() }).strict();
export const JudgeDocumentDraft = z
  .object({ judgements: z.array(z.object({ itemId: z.string().min(1).max(200), decision: z.enum(DOC_JUDGEMENTS as [string, ...string[]]), value: z.unknown().optional(), reason: z.string().max(300).optional() }).strict()).min(1).max(400) })
  .strict();

/** Runs a job after the request (the model calls never hold a transaction or the request). Tests pass their own. */
export type Background = (job: () => Promise<void>) => void;
export const runInBackground: Background = (job) => {
  setImmediate(() => void job().catch(() => undefined));
};

/**
 * E-027 §7 "Author with AI from my document" on the SME task screen of a v2 task (see tasks/document-draft/service.ts).
 * The author's own task only; every write is audited and idempotent; the AI never saves or submits.
 */
export const documentDraftRoutes: FastifyPluginAsyncZod<{ db: Db; storage: ObjectStorage; scanner: MalwareScanner; selectionGate: SelectionGate; author: DocumentAuthor; background?: Background; log?: (msg: string, extra: Record<string, unknown>) => void }> = async (
  app,
  { db, storage, scanner, selectionGate, author, background = runInBackground, log },
) => {
  async function authorTask(tx: Parameters<typeof ownTask>[0], taskId: string, smeUserId: string) {
    const t = await ownTask(tx, taskId, smeUserId);
    const ctx = await workContext(tx, selectionGate, smeUserId, t.projectId);
    if (!ctx.ok) outstanding(ctx);
    await docDraftForm(tx, t);
    await assertDocDraftable(tx, t, chatOf(t).consent?.version ?? null, AUTHORSHIP_VERSION);
    return t;
  }

  app.get('/me/tasks/:id/document-drafts/latest', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams } }, async (req) => {
    const t = await ownTask(db, req.params.id, req.candidate!.smeUserId);
    await docDraftForm(db, t);
    const [run, sources] = await Promise.all([
      db.taskDocumentDraft.findFirst({ where: { taskInstanceId: t.id }, orderBy: { createdAt: 'desc' } }),
      db.taskSource.findMany({ where: { taskInstanceId: t.id, deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 5 }),
    ]);
    return { run: run ? documentDraftView(run) : null, sources: sources.map((s) => ({ id: s.id, fileName: s.fileName, sizeBytes: s.sizeBytes, textChars: s.textChars, flags: s.scanFlags, uploadedAt: s.createdAt.toISOString() })) };
  });

  app.get('/me/tasks/:id/document-drafts/:runId', { config: { access: 'candidate' }, schema: { tags: ['work'], params: RunParams } }, async (req) => {
    const t = await ownTask(db, req.params.id, req.candidate!.smeUserId);
    const run = await db.taskDocumentDraft.findFirst({ where: { id: req.params.runId, taskInstanceId: t.id } });
    if (!run) throw notFound('Proposal not found');
    return documentDraftView(run);
  });

  app.post('/me/tasks/:id/document-drafts/sources', { config: { access: 'candidate', rateLimit: { max: 40, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: IdParams } }, async (req, reply) => {
    const file = await req.file({ limits: { fileSize: DOC_DRAFT_MAX_BYTES + 1, files: 1, fields: 2 } });
    if (!file) throw badRequest('Attach a file');
    const declaration = (file.fields.declaration as { value?: string } | undefined)?.value === 'true';
    const tooLarge = () => new AppError(413, 'FILE_TOO_LARGE', `${file.filename}: the file is larger than 20 MB. Split it, or upload the part about this task.`);
    let buf: Buffer;
    try {
      buf = await file.toBuffer();
    } catch (err) {
      if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw tooLarge();
      throw err;
    }
    if (file.file.truncated || buf.length > DOC_DRAFT_MAX_BYTES) throw tooLarge();
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const t = await authorTask(tx, req.params.id, actor.smeUserId);
      const s = await storeSource(tx, { storage, scanner }, { task: t, smeUserId: actor.smeUserId, kind: 'DOCUMENT', fileName: file.filename, buf, declaration, formats: ['docx', 'pdf'], maxBytes: DOC_DRAFT_MAX_BYTES }, audit);
      return { status: 201, body: { id: s.id, fileName: s.fileName, sizeBytes: s.sizeBytes, textChars: s.textChars, flags: s.scanFlags } };
    });
    return reply;
  });

  app.post('/me/tasks/:id/document-drafts', { config: { access: 'candidate', rateLimit: { max: 30, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: IdParams, body: StartDocumentDraft } }, async (req, reply) => {
    let started: string | null = null;
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const t = await authorTask(tx, req.params.id, actor.smeUserId);
      const run = await startDocumentDraft(tx, { task: t, smeUserId: actor.smeUserId, sourceIds: req.body.sourceIds, caseId: req.body.caseId ?? null }, audit);
      started = run.id;
      return { status: 202, body: documentDraftView(run) };
    });
    // After the transaction committed: the fit check and the proposal run in the background; the screen polls.
    const runId = started as string | null;
    if (runId) background(() => executeDocumentDraft(db, { author, storage, log }, runId));
    return reply;
  });

  // For the owner's timing comparison: when the SME first saw the proposal.
  app.post('/me/tasks/:id/document-drafts/:runId/shown', { config: { access: 'candidate' }, schema: { tags: ['work'], params: RunParams } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const t = await ownTask(tx, req.params.id, actor.smeUserId);
      return { status: 200, body: await markDocumentDraftShown(tx, { task: t, runId: req.params.runId }, audit) };
    });
    return reply;
  });

  // D-192, for the owner's timing comparison: when the kept items went into the SME's saved draft (Apply).
  app.post('/me/tasks/:id/document-drafts/:runId/applied', { config: { access: 'candidate' }, schema: { tags: ['work'], params: RunParams } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const t = await ownTask(tx, req.params.id, actor.smeUserId);
      return { status: 200, body: await markDocumentDraftApplied(tx, { task: t, runId: req.params.runId }, audit) };
    });
    return reply;
  });

  app.post('/me/tasks/:id/document-drafts/:runId/judgements', { config: { access: 'candidate' }, schema: { tags: ['work'], params: RunParams, body: JudgeDocumentDraft } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const t = await authorTask(tx, req.params.id, actor.smeUserId);
      const r = await judgeDocumentDraft(tx, { task: t, runId: req.params.runId, judgements: req.body.judgements as never }, audit);
      return { status: 200, body: r };
    });
    return reply;
  });
};
