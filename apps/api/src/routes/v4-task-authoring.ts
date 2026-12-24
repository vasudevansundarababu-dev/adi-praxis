import '@fastify/multipart';
import { createHash, randomUUID } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Prisma, TaskDocumentDraft } from '@prisma/client';
import { jcsSha256 } from '../anvil/jcs';
import { isHandoff, type Handoff } from '../benchmark-v3/v4-release-contract';
import { entryProblems, taskScreenEntries } from '../benchmark-v3/v4-screen-entries';
import { asJson, publishedScreenPin, screenTemplate } from '../benchmark-v3/v4-screen-store';
import {
  keptValues, procedureItems, procedureProblems, proposalTargets, scoringView, v4ProposalItems,
  V4_DOCUMENT_PROMPT_VERSION, type V4ProposalItem, type V4TaskAuthor,
} from '../benchmark-v3/v4-task-authoring';
import type { MalwareScanner, ObjectStorage } from '../candidate/storage';
import type { Db, Tx } from '../db';
import { forgeSettings } from '../forge/settings';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { runCandidateCommand } from '../platform/command';
import type { SelectionGate } from '../staffing/selection-gate';
import { conversationInputProblems } from '../tasks/conversation/guards';
import { DOC_DRAFT_MAX_BYTES } from '../tasks/document-draft/author';
import { storeSource } from '../tasks/drafting/service';
import { extractSourceText, scanSource } from '../tasks/drafting/source-text';
import { outstanding, ownTask, workContext } from './work';
import { authoringCheck, authoringProblems, libraryContext, projectBrief, scopeProblem, scopeRecordKinds, SmeAuthoring, staleRuleLinks, staleRuleText } from '../benchmark-v3/v4-sme-authoring';
import { briefShape } from '../benchmark-v3/v4-setup-brief';
import { templateFits } from '../benchmark-v3/v4-template-fits';
import { NoEnvironmentReader, type EnvironmentReader } from '../anvil/studio-environment';

/**
 * I7: authoring a Studio V4 task on the SME app. Every write is the signed-in person's own action, under their session,
 * audited and idempotent. The AI only proposes: it never saves, submits or signs (REQ-F09). Nothing here is written for
 * one template, project or person.
 */

const IdParams = z.object({ id: z.string().uuid() });
const RunParams = IdParams.extend({ runId: z.string().uuid() });
const EDITABLE = ['ASSIGNED', 'IN_PROGRESS', 'REWORK'];
/** The signed judgement sheet: a scan or an export, up to 20 MB. */
const SHEET_TYPES: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

/** Only the SME's entries and the procedure: steps, scoring and anything else the template owns are refused (REQ-F03). */
export const SaveV4Task = z.object({
  expectedRevision: z.number().int().min(0),
  output: z.record(z.string(), z.unknown()),
  procedure: z.record(z.string(), z.unknown()).default({}),
  /** 20 Dec 2026: the new authoring tabs (rules per step, tools, rights, coverage, output, provenance). */
  authoring: z.unknown().optional(),
  scopeRecordKinds: z.array(z.string().regex(/^\w+\.\w+$/)).optional(),
  activeSecondsDelta: z.number().int().min(0).max(3600).default(0),
}).strict();
export const StartV4Draft = z.object({ sourceId: z.string().uuid() }).strict();
export const JudgeV4Draft = z.object({
  judgements: z.array(z.object({
    itemId: z.string().min(1).max(300), decision: z.enum(['correct', 'change', 'exclude']),
    value: z.unknown().optional(), reason: z.string().max(500).optional(),
  }).strict()).min(1).max(400),
}).strict();
export const SignOffV4 = z.object({ expectedRevision: z.number().int().min(0), confirm: z.literal(true) }).strict();
export const SubmitV4 = z.object({ expectedRevision: z.number().int().min(0) }).passthrough();

export type Background = (job: () => Promise<void>) => void;
const runInBackground: Background = (job) => { setImmediate(() => void job().catch(() => undefined)); };

type Task = Awaited<ReturnType<typeof ownTask>>;
type Drafting = {
  screenEntries?: Record<string, unknown>;
  procedure?: Record<string, string>;
  authoring?: SmeAuthoring;
  scopeRecordKinds?: string[];
  signOff?: SignOff;
  signedSheet?: SignedSheet;
};
export interface SignOff {
  confirms: 'procedure';
  smeUserId: string;
  name: string | null;
  email: string | null;
  at: string;
  /** True when it was entered on the SME's behalf (Offline sign-in): REQ-F11. */
  onBehalf: boolean;
  procedureSha256: string;
}
export interface SignedSheet {
  fileName: string; contentType: string; sizeBytes: number; sha256: string; storageKey: string; uploadedAt: string;
  /** The verification of the sheet, recorded beside it (REQ-F10). */
  verification: { by: string; note: string; at: string };
}

const draftingOf = (t: { drafting: unknown }): Drafting => (t.drafting && typeof t.drafting === 'object' ? (t.drafting as Drafting) : {});
const procedureOf = (t: { drafting: unknown }): Record<string, string> => {
  const p = draftingOf(t).procedure;
  return p && typeof p === 'object' ? Object.fromEntries(Object.entries(p).filter(([, v]) => typeof v === 'string')) : {};
};
const handoffOf = (pin: { handoff: unknown }): Handoff => {
  if (!isHandoff(pin.handoff)) throw conflict('The published Studio template could not be verified.');
  return pin.handoff;
};
const compiled = (h: Handoff) => h.compiled.template as Record<string, unknown>;

/** Whether the project's Setup names a rule library (the new authoring), read once per request. */
const NOTHING_TO_FILL = 'This template has no fields the AI can fill from a document. Fill the task\'s tabs by hand; on Steps and rules the suggested rules help.';
async function usesLibrary(db: Db | Tx, t: { project: { id: string; templateId: string } }) {
  return Boolean((await projectBrief(db, t.project))?.content.library);
}
async function itemsFor(db: Db | Tx, t: { project: { id: string; templateId: string } }, h: Handoff) {
  return procedureItems(compiled(h), { rulesFromLibrary: await usesLibrary(db, t) });
}
const authoringOf = (t: { drafting: unknown }): SmeAuthoring | null => {
  const a = draftingOf(t).authoring;
  return a ? SmeAuthoring.parse(a) : null;
};
/** What the one sign-off confirms: the procedure, and the new authoring when there is one (else exactly as before). */
export const signedContent = (procedure: Record<string, string>, authoring: SmeAuthoring | null, scopeRecordKinds?: string[]) =>
  scopeRecordKinds === undefined ? (authoring ? { procedure, authoring } : procedure) : { procedure, authoring, scopeRecordKinds };

/** Whether the person is signed in by Offline sign-in (the owner acting on the SME's behalf, checkpoint 04). */
async function offline(db: Db | Tx, clientId: string) {
  return (await forgeSettings(db, clientId)).candidateSignIn !== 'ONLINE';
}

const sheetView = (s?: SignedSheet) => (s ? { fileName: s.fileName, contentType: s.contentType, sizeBytes: s.sizeBytes, sha256: s.sha256, uploadedAt: s.uploadedAt, verification: s.verification } : null);

/** What the task screen needs beyond the screen definition: scoring, the procedure, the sign-off and the sheet. */
export async function v4TaskExtras(db: Db | Tx, t: Task, pin: { handoff: unknown }, smeUserId: string) {
  const h = handoffOf(pin);
  const d = draftingOf(t);
  const items = await itemsFor(db, t, h);
  const latest = await db.taskSubmission.findFirst({ where: { taskInstanceId: t.id, clientId: t.clientId }, orderBy: { version: 'desc' }, select: { version: true, submittedAt: true } });
  const me = await db.smeUser.findUnique({ where: { id: smeUserId }, select: { displayName: true, contactEmail: true } });
  return {
    status: t.status,
    scopeChoices: scopeRecordKinds(pin.handoff),
    scopeRecordKinds: t.quarantinedAt ? undefined : d.scopeRecordKinds,
    sme: { name: me?.displayName ?? null, email: me?.contactEmail ?? null },
    scoring: scoringView(compiled(h)),
    procedure: { items, values: t.quarantinedAt ? {} : procedureOf(t) },
    signOff: d.signOff ?? null,
    signedSheet: sheetView(d.signedSheet),
    offline: await offline(db, t.clientId),
    submission: latest ? { version: latest.version, submittedAt: latest.submittedAt.toISOString() } : null,
  };
}

/**
 * Everything that stops Submit, in plain words, with where it is (REQ: run the check, then Submit).
 *
 * 20 Dec 2026 (readiness gap 6): on a library project each problem names the tab of the SME task screen it is on, and
 * the check asks only for what that screen shows. The procedure items are none there (`procedureItems`); the
 * template's own capture fields are on "Template fields"; the sign-off and the signed sheet are on "Provenance and
 * submit". It also checks the chosen environment version is fitted to the template and has step.record, and that at
 * least one source is cited. The older screen's check is unchanged.
 */
export async function v4CheckProblems(db: Db | Tx, t: Task, pin: { templateId: string; handoff: unknown }, environments: EnvironmentReader): Promise<{ where: string; text: string }[]> {
  const h = handoffOf(pin);
  const capture = screenTemplate(h).capture ?? [];
  const entries = taskScreenEntries(t.drafting);
  const procedure = procedureOf(t);
  const d = draftingOf(t);
  const library = await usesLibrary(db, t);
  const fieldsTab = library ? 'Template fields' : 'Author';
  const submitTab = library ? 'Provenance and submit' : 'Check and submit';
  const out: { where: string; text: string }[] = [];
  for (const p of entryProblems(capture, entries)) out.push({ where: fieldsTab, text: typeof p === 'string' ? p : JSON.stringify(p) });
  for (const f of capture) {
    const v = entries[f.id];
    if (f.required && (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length))) out.push({ where: fieldsTab, text: `"${f.id}" is required and not filled in.` });
  }
  if (!library) for (const item of await itemsFor(db, t, h)) if (!procedure[item.id]?.trim()) out.push({ where: 'Author', text: `${item.label}: not filled in.` });
  if (library) {
    const tpl = compiled(h);
    const steps = (Array.isArray(tpl.steps) ? tpl.steps : []).map((x) => String((x as Record<string, unknown>).name ?? '')).filter(Boolean);
    const authoring = authoringOf(t);
    const chosen = authoring?.inputs.environment ?? '';
    const fits = await templateFits(db, pin);
    const environment = { fits, tools: chosen && fits.some((f) => f.id === chosen) ? await environments.tools(chosen) : null };
    const brief = await projectBrief(db, t.project);
    const documents = (brief?.content.documents ?? []).map((x) => ({ id: x.id, name: x.name }));
    if (authoring && brief?.content.library) {
      const { rules } = await libraryContext(db, t.clientId, brief.content);
      out.push(...staleRuleLinks(authoring, rules).map((link) => ({ where: 'Steps and rules', text: staleRuleText(link) })));
    }
    out.push(...authoringCheck(authoring, { steps, reviewsNeeded: Array.isArray(tpl.reviews) && tpl.reviews.length > 0, environment, documents }));
  }
  const invalidScope = scopeProblem(d.scopeRecordKinds, pin.handoff);
  if (invalidScope) out.push({ where: library ? 'Assignment' : 'Author', text: invalidScope });
  if (!d.signOff) out.push({ where: submitTab, text: 'The procedure is not signed off yet.' });
  else if (d.signOff.procedureSha256 !== jcsSha256(signedContent(procedure, authoringOf(t), d.scopeRecordKinds))) out.push({ where: submitTab, text: 'The procedure changed after it was signed off. Sign it off again.' });
  if (await offline(db, t.clientId)) {
    if (!d.signedSheet) out.push({ where: submitTab, text: 'Attach the signed judgement sheet.' });
    else if (!d.signedSheet.verification.by.trim()) out.push({ where: submitTab, text: 'Record who verified the signed judgement sheet.' });
  }
  return out;
}

/**
 * The environment reader for one Submit: the chosen version's tools are read from Studio before the transaction (a
 * network call never holds the task's lock); a different version read inside it, which the revision check makes rare,
 * goes to Studio then.
 */
async function prefetched(environments: EnvironmentReader, versionId: string): Promise<EnvironmentReader> {
  if (!versionId) return environments;
  const first = await environments.tools(versionId);
  return { tools: async (id) => (id === versionId ? first : environments.tools(id)) };
}

const runView = (r: TaskDocumentDraft) => ({
  id: r.id, status: r.status, model: r.model, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
  reasons: ((r.fit as { reasons?: string[] } | null)?.reasons) ?? [],
  items: (r.items as unknown as V4ProposalItem[]).map((i) => ({ ...i, proposed: true })),
  notes: r.notes, error: (r.error as { message?: string } | null)?.message ?? null,
  judgements: r.judgements ?? null,
});

export const v4TaskAuthoringRoutes: FastifyPluginAsyncZod<{
  db: Db; storage: ObjectStorage; scanner: MalwareScanner; selectionGate: SelectionGate; author: V4TaskAuthor;
  background?: Background; log?: (msg: string, extra: Record<string, unknown>) => void; environments?: EnvironmentReader;
}> = async (app, { db, storage, scanner, selectionGate, author, background = runInBackground, log, environments = new NoEnvironmentReader() }) => {
  /** The person's own V4 task, on a published template, with the project's work open to them. */
  async function v4Task(tx: Db | Tx, taskId: string, smeUserId: string, opts: { editable: boolean }) {
    const t = await ownTask(tx, taskId, smeUserId);
    const pin = await publishedScreenPin(tx, t.project.templateId, t.clientId);
    if (!pin) throw notFound('This task has no published Studio template.');
    const ctx = await workContext(tx, selectionGate, smeUserId, t.projectId);
    if (!ctx.ok) outstanding(ctx);
    if (opts.editable) {
      if (t.quarantinedAt || !EDITABLE.includes(t.status)) throw new AppError(409, 'READ_ONLY', 'This task is read-only now.');
      if (t.project.status === 'PAUSED') throw new AppError(409, 'PROJECT_PAUSED', 'This project is paused. Your work is saved.');
    }
    return { t, pin, h: handoffOf(pin) };
  }

  // Save: the SME's entries and the procedure together, only by the person's own action (REQ-F09, F14).
  app.put('/me/tasks/:id/v4', { config: { access: 'candidate', rateLimit: { max: 120, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: IdParams, body: SaveV4Task } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const { t, h, pin } = await v4Task(tx, req.params.id, actor.smeUserId, { editable: true });
      const items = await itemsFor(tx, t, h);
      const problems = [...entryProblems(screenTemplate(h).capture ?? [], req.body.output), ...procedureProblems(items, req.body.procedure)];
      let authoring: SmeAuthoring | undefined;
      if (req.body.authoring !== undefined) {
        const parsed = SmeAuthoring.safeParse(req.body.authoring);
        if (!parsed.success) problems.push(...parsed.error.issues.map((i) => `authoring.${i.path.join('.')}: ${i.message}`));
        else {
          const brief = await projectBrief(tx, t.project);
          authoring = { ...parsed.data, ...(brief?.revision ? { setupRevision: brief.revision } : {}) };
          const lib = await libraryContext(tx, t.clientId, brief?.content ?? null);
          const shape = briefShape(pin);
          problems.push(...authoringProblems(authoring, { steps: shape.steps.map((x) => x.name), caseKinds: shape.caseKinds.map((k) => k.name), rules: lib.rules, facts: lib.facts, documents: (brief?.content.documents ?? []).map((x) => x.id) }));
        }
      }
      const d = draftingOf(t);
      const scopeRecordKinds = req.body.scopeRecordKinds ?? d.scopeRecordKinds;
      const invalidScope = scopeProblem(scopeRecordKinds, pin.handoff);
      if (invalidScope) problems.push(invalidScope);
      if (problems.length) throw new AppError(422, 'SCREEN_ENTRIES_INVALID', 'The draft contains invalid fields.', { problems });
      if (conversationInputProblems(JSON.stringify([req.body.output, req.body.procedure, authoring ?? null])).length) {
        throw new AppError(422, 'UNSAFE_INPUT', 'Remove sensitive data or instruction override attempts before saving.');
      }
      const procedure = Object.fromEntries(Object.entries(req.body.procedure as Record<string, string>).filter(([, v]) => v.trim()));
      // A sign-off confirms the procedure as it was: a change to it needs a new sign-off.
      const nextAuthoring = authoring ?? (d.authoring ? SmeAuthoring.parse(d.authoring) : null);
      const signOff = d.signOff && d.signOff.procedureSha256 === jcsSha256(signedContent(procedure, nextAuthoring, scopeRecordKinds)) ? d.signOff : undefined;
      const now = new Date();
      const { count } = await tx.taskInstance.updateMany({
        where: { id: t.id, revision: req.body.expectedRevision },
        data: {
          drafting: asJson({ ...d, screenEntries: req.body.output, procedure, scopeRecordKinds, ...(nextAuthoring ? { authoring: nextAuthoring } : {}), signOff }),
          status: 'IN_PROGRESS', startedAt: t.startedAt ?? now, lastSavedAt: now,
          activeSeconds: { increment: req.body.activeSecondsDelta }, revision: { increment: 1 },
        },
      });
      if (!count) throw new AppError(409, 'STALE_REVISION', 'This task changed in another window. Reload to continue. What you typed is still on this screen.', { revision: t.revision });
      if (t.slotId && t.status === 'ASSIGNED') await tx.coverageSlot.update({ where: { id: t.slotId }, data: { status: 'IN_PROGRESS' } });
      const previous = authoringOf(t);
      if (previous && authoring) {
        const updates = Object.entries(authoring.steps).flatMap(([step, { rules }]) => rules.flatMap((rule) => {
          const prior = previous.steps[step]?.rules.find((r) => r.ruleKey === rule.ruleKey);
          return prior && prior.version !== rule.version
            ? [{ step, ruleKey: rule.ruleKey, fromVersion: prior.version, toVersion: rule.version }]
            : [];
        }));
        if (updates.length) await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.rule_versions_updated', after: { revision: t.revision + 1, updates } });
      }
      await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.saved', after: { revision: t.revision + 1, procedureItems: Object.keys(procedure).length, signOffKept: Boolean(signOff), signOffCleared: Boolean(d.signOff && !signOff) } });
      return { status: 200, body: { revision: t.revision + 1, savedAt: now.toISOString(), signOff: signOff ?? null } };
    });
    return reply;
  });

  // Author from a document, step 1: upload. A document that looks like it holds real identifiers is refused (REQ-F07).
  app.post('/me/tasks/:id/v4/documents', { config: { access: 'candidate', rateLimit: { max: 40, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: IdParams } }, async (req, reply) => {
    const file = await req.file({ limits: { fileSize: DOC_DRAFT_MAX_BYTES + 1, files: 1, fields: 2 } });
    if (!file) throw badRequest('Attach a file');
    const declaration = (file.fields.declaration as { value?: string } | undefined)?.value === 'true';
    let buf: Buffer;
    try { buf = await file.toBuffer(); } catch (err) {
      if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new AppError(413, 'FILE_TOO_LARGE', `${file.filename}: the file is larger than 20 MB.`);
      throw err;
    }
    if (file.file.truncated || buf.length > DOC_DRAFT_MAX_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', `${file.filename}: the file is larger than 20 MB.`);
    const { text } = await extractSourceText(buf, DOC_DRAFT_MAX_BYTES);
    const { flags } = scanSource(text);
    await runCandidateCommand<unknown>(db, req, reply, async ({ tx, actor, audit }) => {
      const { t } = await v4Task(tx, req.params.id, actor.smeUserId, { editable: true });
      if (flags.length) {
        await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.source.refused', after: { fileName: file.filename.slice(0, 200), kinds: [...new Set(flags.map((f) => f.kind))], lines: flags.length } });
        return {
          status: 422,
          body: {
            error: 'REAL_IDENTIFIERS', message: 'This document looks like it holds real identifiers. Task content must be synthetic: remove them, then upload it again. Nothing was kept.',
            details: { lines: [...new Set(flags.map((f) => f.line))].slice(0, 12), kinds: [...new Set(flags.map((f) => f.kind))] },
          },
        };
      }
      const s = await storeSource(tx, { storage, scanner }, { task: t, smeUserId: actor.smeUserId, kind: 'DOCUMENT', fileName: file.filename, buf, declaration, formats: ['docx', 'pdf'], maxBytes: DOC_DRAFT_MAX_BYTES }, audit);
      return { status: 201, body: { id: s.id, fileName: s.fileName, sizeBytes: s.sizeBytes, textChars: s.textChars } };
    });
    return reply;
  });

  // Step 2: the in-app model proposes a value for each field, each with its source. It runs after the request.
  app.post('/me/tasks/:id/v4/drafts', { config: { access: 'candidate', rateLimit: { max: 30, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: IdParams, body: StartV4Draft } }, async (req, reply) => {
    let started: string | null = null;
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const { t, pin } = await v4Task(tx, req.params.id, actor.smeUserId, { editable: true });
      // 20 Dec 2026: with nothing for the AI to fill, the model is not called, and the SME is told so plainly.
      if (!(await draftTargets(tx, t, pin)).length) throw new AppError(409, 'NOTHING_TO_FILL', NOTHING_TO_FILL);
      const src = await tx.taskSource.findFirst({ where: { id: req.body.sourceId, taskInstanceId: t.id, deletedAt: null } });
      if (!src) throw notFound('Document not found. Upload it again.');
      if (await tx.taskDocumentDraft.findFirst({ where: { taskInstanceId: t.id, status: 'RUNNING' } })) throw new AppError(409, 'DRAFT_RUNNING', 'The AI is still reading a document for this task.');
      const run = await tx.taskDocumentDraft.create({
        data: { clientId: t.clientId, taskInstanceId: t.id, sourceId: src.id, sourceIds: [src.id], stage: 'proposal', promptVersion: V4_DOCUMENT_PROMPT_VERSION, requestedById: actor.smeUserId },
      });
      await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.document_draft.started', after: { runId: run.id, sourceId: src.id, promptVersion: V4_DOCUMENT_PROMPT_VERSION } });
      started = run.id;
      return { status: 202, body: runView(run) };
    });
    const runId = started as string | null;
    if (runId) background(() => proposeV4(runId));
    return reply;
  });

  async function finish(run: TaskDocumentDraft, data: Prisma.TaskDocumentDraftUpdateInput, action: string, after: Record<string, unknown>) {
    await db.$transaction(async (tx) => {
      await tx.taskDocumentDraft.update({ where: { id: run.id }, data: { ...data, finishedAt: new Date() } });
      // The AI's own step is recorded as the AI's, never under the person's name.
      await tx.auditEvent.create({ data: { clientId: run.clientId, actorId: 'document-author', actorType: 'SYSTEM', entityType: 'TaskInstance', entityId: run.taskInstanceId, action, after: asJson({ runId: run.id, ...after }) } });
    });
  }

  /** What "Author from a document" may fill: the template's own simple capture fields and the procedure items. */
  async function draftTargets(q: Db | Tx, t: { project: { id: string; templateId: string } }, pin: Parameters<typeof handoffOf>[0]) {
    const h = handoffOf(pin);
    const library = await usesLibrary(q, t);
    // 20 Dec 2026 (owner): on the new SME tabs the AI also proposes the tabs' text parts from the document.
    return proposalTargets(screenTemplate(h).capture ?? [], procedureItems(compiled(h), { rulesFromLibrary: library }), { authoring: library });
  }

  async function proposeV4(runId: string) {
    const run = await db.taskDocumentDraft.findUnique({ where: { id: runId } });
    if (!run || run.status !== 'RUNNING') return;
    try {
      const t = await db.taskInstance.findUniqueOrThrow({ where: { id: run.taskInstanceId }, include: { project: true } });
      const pin = await publishedScreenPin(db, t.project.templateId, t.clientId);
      if (!pin) throw new Error('The task has no published template.');
      const h = handoffOf(pin);
      const src = await db.taskSource.findFirst({ where: { id: run.sourceId, deletedAt: null } });
      if (!src) return finish(run, { status: 'FAILED', error: asJson({ message: 'The document was removed before the AI read it. Upload it again.' }) }, 'task.document_draft.failed', { reason: 'source_removed' });
      const doc = { name: src.fileName, text: (await extractSourceText(await storage.get(src.storageKey), DOC_DRAFT_MAX_BYTES)).text };
      const scan = scanSource(doc.text);
      if (scan.flags.length) return finish(run, { status: 'NOT_A_FIT', fit: asJson({ reasons: ['The document looks like it holds real identifiers. Remove them, then upload it again.'] }) }, 'task.document_draft.not_a_fit', { reason: 'real_identifiers' });
      const tpl = compiled(h);
      const targets = await draftTargets(db, t, pin);
      if (!targets.length) return finish(run, { status: 'FAILED', error: asJson({ message: NOTHING_TO_FILL }) }, 'task.document_draft.failed', { reason: 'nothing_to_fill' });
      const steps = scoringView(tpl).steps.map((s) => s.name);
      const p = await author.propose({ template: h.template.key, steps }, targets, doc);
      const result = v4ProposalItems(targets, p.raw, scan.forbidden);
      const notes = [result.notes, ...result.dropped.map((d) => `Left out: ${d}`)].filter(Boolean).join('\n') || null;
      if (!result.items.length) return finish(run, { status: 'FAILED', model: p.use.model, inputTokens: p.use.inputTokens, outputTokens: p.use.outputTokens, notes, error: asJson({ message: `The AI proposed nothing usable from this document.${notes ? ` What it said: ${notes.slice(0, 600)}` : ''} Your draft is unchanged.` }) }, 'task.document_draft.failed', { reason: 'empty' });
      await finish(run, { status: 'READY', model: p.use.model, items: asJson(result.items), notes, inputTokens: p.use.inputTokens, outputTokens: p.use.outputTokens }, 'task.document_draft.proposed', { model: p.use.model, items: result.items.length, dropped: result.dropped.length, inputTokens: p.use.inputTokens, outputTokens: p.use.outputTokens });
    } catch (err) {
      log?.('v4 document draft failed', { runId, err: err instanceof Error ? err.message : String(err) });
      await finish(run, { status: 'FAILED', error: asJson({ message: 'The AI could not read the document just now. Your draft is unchanged; try again, or fill the form by hand.' }) }, 'task.document_draft.failed', { reason: 'error' });
    }
  }

  app.get('/me/tasks/:id/v4/drafts/latest', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams } }, async (req) => {
    const { t } = await v4Task(db, req.params.id, req.candidate!.smeUserId, { editable: false });
    const run = await db.taskDocumentDraft.findFirst({ where: { taskInstanceId: t.id, promptVersion: V4_DOCUMENT_PROMPT_VERSION }, orderBy: { createdAt: 'desc' } });
    return { run: run ? runView(run) : null };
  });

  // Step 3: the SME judges each proposal. Every one must be judged; nothing is judged by default (REQ-F08). The kept
  // values go back to the screen as unsaved entries: the person saves them (REQ-F09). This route writes no draft.
  app.post('/me/tasks/:id/v4/drafts/:runId/judgements', { config: { access: 'candidate' }, schema: { tags: ['work'], params: RunParams, body: JudgeV4Draft } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const { t, h } = await v4Task(tx, req.params.id, actor.smeUserId, { editable: true });
      const run = await tx.taskDocumentDraft.findFirst({ where: { id: req.params.runId, taskInstanceId: t.id, promptVersion: V4_DOCUMENT_PROMPT_VERSION } });
      if (!run) throw notFound('Proposal not found');
      if (run.status !== 'READY') throw new AppError(409, 'NOT_READY', run.status === 'JUDGED' ? 'This proposal is already judged.' : 'This proposal is not ready to judge.');
      const items = run.items as unknown as V4ProposalItem[];
      const kept = keptValues(items, req.body.judgements);
      if (kept.problems.length) throw new AppError(422, 'NOT_ALL_JUDGED', 'Judge every proposed value first.', { problems: kept.problems });
      const misfit = entryProblems(screenTemplate(h).capture ?? [], kept.fields);
      if (misfit.length) throw new AppError(422, 'SCREEN_ENTRIES_INVALID', 'A changed value does not fit its field.', { problems: misfit });
      await tx.taskDocumentDraft.update({ where: { id: run.id }, data: { status: 'JUDGED', judgedAt: new Date(), judgements: asJson(req.body.judgements.map((j) => ({ ...j, at: new Date().toISOString() }))) } });
      const count = (d: string) => req.body.judgements.filter((j) => j.decision === d).length;
      await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.document_draft.judged', after: { runId: run.id, correct: count('correct'), change: count('change'), exclude: count('exclude') } });
      return { status: 200, body: { fields: kept.fields, procedure: kept.procedure, authoring: kept.authoring } };
    });
    return reply;
  });

  // The one sign-off, on the procedure (F7.3). In Offline mode it is entered on the SME's behalf and marked so (REQ-F11).
  app.post('/me/tasks/:id/v4/sign-off', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams, body: SignOffV4 } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const { t, h } = await v4Task(tx, req.params.id, actor.smeUserId, { editable: true });
      if (t.revision !== req.body.expectedRevision) throw new AppError(409, 'STALE_REVISION', 'Save your changes, then sign off.');
      const procedure = procedureOf(t);
      const missing = (await itemsFor(tx, t, h)).filter((i) => !procedure[i.id]?.trim());
      if (missing.length) throw new AppError(422, 'PROCEDURE_INCOMPLETE', 'Fill in every part of the procedure and save it before signing off.', { missing: missing.map((i) => i.label) });
      const me = await tx.smeUser.findUnique({ where: { id: actor.smeUserId }, select: { displayName: true, contactEmail: true } });
      const onBehalf = await offline(tx, t.clientId);
      const signOff: SignOff = { confirms: 'procedure', smeUserId: actor.smeUserId, name: me?.displayName ?? actor.name ?? null, email: me?.contactEmail ?? null, at: new Date().toISOString(), onBehalf, procedureSha256: jcsSha256(signedContent(procedure, authoringOf(t), draftingOf(t).scopeRecordKinds)) };
      await tx.taskInstance.update({ where: { id: t.id }, data: { drafting: asJson({ ...draftingOf(t), signOff }), revision: { increment: 1 } } });
      await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.procedure_signed_off', after: { onBehalf, procedureSha256: signOff.procedureSha256, revision: t.revision + 1 } });
      return { status: 200, body: { signOff, revision: t.revision + 1 } };
    });
    return reply;
  });

  // The signed judgement sheet, attached to the task, with its verification recorded beside it (REQ-F10).
  app.post('/me/tasks/:id/v4/signed-sheet', { config: { access: 'candidate', rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: IdParams } }, async (req, reply) => {
    const file = await req.file({ limits: { fileSize: DOC_DRAFT_MAX_BYTES + 1, files: 1, fields: 3 } });
    if (!file) throw badRequest('Attach the signed sheet');
    const field = (k: string) => String((file.fields[k] as { value?: unknown } | undefined)?.value ?? '').trim();
    const by = field('verifiedBy').slice(0, 200);
    const note = field('verification').slice(0, 1000);
    if (!by) throw badRequest('Say who verified the signed sheet.');
    const ext = (file.filename.split('.').pop() ?? '').toLowerCase();
    const contentType = SHEET_TYPES[ext];
    if (!contentType) throw new AppError(415, 'UNSUPPORTED_FILE', 'Attach the signed sheet as a PDF, Word file or picture (PNG or JPEG).');
    const buf = await file.toBuffer().catch(() => { throw new AppError(413, 'FILE_TOO_LARGE', 'The signed sheet is larger than 20 MB.'); });
    if (file.file.truncated || buf.length > DOC_DRAFT_MAX_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', 'The signed sheet is larger than 20 MB.');
    if ((await scanner.scan(buf)) === 'INFECTED') throw new AppError(422, 'FILE_REJECTED', 'This file could not be accepted.');
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const { t } = await v4Task(tx, req.params.id, actor.smeUserId, { editable: true });
      const storageKey = `task-signed-sheets/${t.id}/${randomUUID()}.${ext}`;
      await storage.put(storageKey, buf, contentType);
      const now = new Date().toISOString();
      const sheet: SignedSheet = {
        fileName: file.filename.replace(/[^\w.\- ]+/g, '_').slice(0, 200), contentType, sizeBytes: buf.length,
        sha256: createHash('sha256').update(buf).digest('hex'), storageKey, uploadedAt: now, verification: { by, note, at: now },
      };
      await tx.taskInstance.update({ where: { id: t.id }, data: { drafting: asJson({ ...draftingOf(t), signedSheet: sheet }), revision: { increment: 1 } } });
      await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.signed_sheet.attached', after: { sha256: sheet.sha256, sizeBytes: sheet.sizeBytes, verifiedBy: by, onBehalf: await offline(tx, t.clientId) } });
      return { status: 201, body: { signedSheet: sheetView(sheet), revision: t.revision + 1 } };
    });
    return reply;
  });

  app.get('/me/tasks/:id/v4/signed-sheet', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams } }, async (req, reply) => {
    const { t } = await v4Task(db, req.params.id, req.candidate!.smeUserId, { editable: false });
    const sheet = draftingOf(t).signedSheet;
    if (!sheet) throw notFound('No signed sheet is attached to this task.');
    const buf = await storage.get(sheet.storageKey);
    reply.header('content-type', sheet.contentType).header('content-disposition', `attachment; filename="${sheet.fileName}"`);
    return reply.send(buf);
  });

  // Run the check: what stops Submit, in plain words. It changes nothing.
  app.post('/me/tasks/:id/v4/check', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams } }, async (req) => {
    const { t, pin } = await v4Task(db, req.params.id, req.candidate!.smeUserId, { editable: false });
    const problems = await v4CheckProblems(db, t, pin, environments);
    return { ready: problems.length === 0, problems };
  });
};

/** Submit a V4 task: the person's own action (or the owner's on the SME's behalf in Offline mode), after a clean check. */
export async function submitV4Task(db: Db, req: FastifyRequest, reply: FastifyReply, selectionGate: SelectionGate, environments: EnvironmentReader = new NoEnvironmentReader()) {
  const { id } = IdParams.parse(req.params);
  const body = SubmitV4.parse(req.body);
  const pre = req.candidate ? await ownTask(db, id, req.candidate.smeUserId) : null;
  const environmentsFor = await prefetched(environments, (pre && authoringOf(pre)?.inputs.environment) || '');
  await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
    await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${id}::uuid FOR UPDATE`;
    const t = await ownTask(tx, id, actor.smeUserId);
    const pin = await publishedScreenPin(tx, t.project.templateId, t.clientId);
    if (!pin) throw notFound('This task has no published Studio template.');
    const ctx = await workContext(tx, selectionGate, actor.smeUserId, t.projectId);
    if (!ctx.ok) outstanding(ctx);
    if (t.quarantinedAt || !EDITABLE.includes(t.status)) throw new AppError(409, 'READ_ONLY', 'This task is read-only now.');
    if (t.project.status === 'PAUSED') throw new AppError(409, 'PROJECT_PAUSED', 'This project is paused. Your work is saved; you can submit when it resumes.');
    if (t.revision !== body.expectedRevision) throw new AppError(409, 'STALE_REVISION', 'Reload the current task revision before submitting.');
    const h = handoffOf(pin);
    const problems = await v4CheckProblems(tx, t, pin, environmentsFor);
    if (problems.length) throw new AppError(422, 'CHECK_FAILED', 'Fix what the check found before submitting.', { problems });
    const d = draftingOf(t);
    const onBehalf = await offline(tx, t.clientId);
    const latest = await tx.taskSubmission.findFirst({ where: { taskInstanceId: t.id, clientId: t.clientId }, orderBy: { version: 'desc' }, select: { version: true } });
    const version = (latest?.version ?? 0) + 1;
    const output = {
      kind: 'studio_v4_task', template: h.template, screenEntries: taskScreenEntries(t.drafting), procedure: procedureOf(t),
      ...(authoringOf(t) ? { authoring: authoringOf(t) } : {}),
      ...(d.scopeRecordKinds === undefined ? {} : { scopeRecordKinds: d.scopeRecordKinds }),
      signOff: d.signOff, signedSheet: sheetView(d.signedSheet), submittedOnBehalf: onBehalf,
    };
    await tx.taskSubmission.create({ data: { clientId: t.clientId, taskInstanceId: t.id, version, output: asJson(output), checks: asJson({ problems: [] }) } });
    await tx.taskInstance.update({ where: { id: t.id }, data: { status: 'SUBMITTED', submittedAt: new Date(), revision: { increment: 1 } } });
    await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.submitted', before: { status: t.status }, after: { status: 'SUBMITTED', version, onBehalf, template: h.template } });
    return { status: 200, body: { status: 'SUBMITTED', version } };
  });
}
