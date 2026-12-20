import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { type SetupProposalItem, setupProposalItems, type V4Assistant } from '../benchmark-v3/v4-assistant';
import { lockSetup, requireV4Project } from '../benchmark-v3/v4-project-setup';
import { briefChecks, briefProblems, briefShape, confirmedBrief, DOCUMENT_KINDS, latestBrief, libraryNameProblems, parseBrief, setupLibraries, type SetupBriefContent } from '../benchmark-v3/v4-setup-brief';
import { verifySetupDocument } from '../benchmark-v3/v4-setup-documents';
import type { ObjectStorage } from '../candidate/storage';
import type { Db, Tx } from '../db';
import { AppError, conflict, notFound } from '../lib/errors';
import { runCommand } from '../platform/command';
import { POLICY_ACCESS, policyProject } from '../policy/access';

/**
 * 20 Dec 2026: the new Project Setup's routes, for the PM or Admin (the project's own PM, or an Admin). Save keeps a
 * draft revision; Confirm needs every check to pass. "Propose from the documents" calls the in-app model and stores
 * its proposals; nothing reaches the Setup until the person judges each one and saves. Append-only revisions, audited.
 */
const params = z.object({ projectId: z.string().uuid() });
const SaveBody = z.object({ expectedRevision: z.number().int().nonnegative(), content: z.unknown() }).strict();
const ConfirmBody = z.object({ expectedRevision: z.number().int().nonnegative() }).strict();
const ReopenBody = z.object({
  expectedRevision: z.number().int().positive(), reason: z.string().trim().min(5).max(4000),
  sendBacks: z.array(z.string().uuid()).max(50).default([]),
}).strict();
const Judge = z.object({
  judgements: z.array(z.object({
    itemId: z.string().min(1).max(40), decision: z.enum(['correct', 'change', 'exclude']),
    value: z.unknown().optional(), reason: z.string().max(500).optional(),
  }).strict()).min(1).max(500),
}).strict();
const access = { access: POLICY_ACCESS };

type Ctx = { tx: Tx; actor: { userId: string; clientId: string } };

async function stamp(tx: Db | Tx, actor: { userId: string; clientId: string }) {
  const user = await tx.user.findFirst({ where: { id: actor.userId, clientId: actor.clientId }, select: { name: true } });
  if (!user?.name) throw conflict('Your account needs a recorded name before saving setup.');
  return user.name;
}

export async function briefView(db: Db | Tx, project: { id: string; clientId: string; templateId: string }) {
  const pin = await requireV4Project(db, project);
  const shape = briefShape(pin);
  const row = await latestBrief(db, project.id);
  const content = parseBrief(row && row.templateId === project.templateId ? row.content : {});
  const [checks, libraries, proposal, sendBacks, lastConfirmed] = await Promise.all([
    briefChecks(db, project.clientId, shape, content),
    setupLibraries(db, project.clientId, content.library),
    db.v4SetupProposal.findFirst({ where: { projectId: project.id, judgedAt: null }, orderBy: { createdAt: 'desc' } }),
    sendBacksOf(db, project.id),
    confirmedBrief(db, project),
  ]);
  const confirmed = row?.confirmed && row.templateId === project.templateId ? { by: row.actorName, at: row.createdAt.toISOString(), revision: row.revision } : null;
  // Re-opened for correction: the last confirmed revision still counts until this one is confirmed.
  const reopened = !confirmed && content.correction && lastConfirmed ? { ...content.correction, lastConfirmedRevision: lastConfirmed.revision } : null;
  return {
    model: 'setup-brief' as const, shape, revision: row?.revision ?? 0, content, confirmed, reopened, sendBacks, checks, libraries,
    documentKinds: DOCUMENT_KINDS,
    proposal: proposal ? { id: proposal.id, model: proposal.model, items: proposal.items as unknown as SetupProposalItem[], notes: proposal.notes, at: proposal.createdAt.toISOString() } : null,
  };
}

/** The RL Gym's send-backs for a project, newest first, in the words the PM reads. */
export async function sendBacksOf(db: Db | Tx, projectId: string) {
  const rows = await db.setupSendBack.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' } });
  return rows.map((r) => ({
    id: r.id, sendBackId: r.sendBackId, requestedBy: r.requestedByName, role: r.requestedByRole, reason: r.reason,
    items: r.items as { stepKey: string; stepName: string | null; part: string; note: string | null }[],
    status: r.status, addressedRevision: r.addressedRevision, at: r.createdAt.toISOString(),
  }));
}

export const v4SetupBriefRoutes: FastifyPluginAsyncZod<{ db: Db; storage: ObjectStorage; assistant: V4Assistant; log?: (msg: string, extra: Record<string, unknown>) => void }> = async (app, { db, storage, assistant, log }) => {
  app.get('/projects/:projectId/setup/brief', { config: access, schema: { tags: ['projects'], params } }, async (req) => {
    const project = await policyProject(db, req.actor!, req.params.projectId);
    return briefView(db, project);
  });

  async function write(ctx: Ctx, projectId: string, expectedRevision: number, content: SetupBriefContent, confirmed: boolean) {
    content = { ...content };
    const project = await policyProject(ctx.tx, ctx.actor as never, projectId);
    await lockSetup(ctx.tx, project.id);
    const pin = await requireV4Project(ctx.tx, project);
    const row = await latestBrief(ctx.tx, project.id);
    if ((row?.revision ?? 0) !== expectedRevision) throw conflict('Project Setup has changed. Reload the project before saving.');
    // A confirmed Setup is corrected only after it is re-opened, with a reason (20 Dec 2026).
    if (!confirmed && row?.confirmed && row.templateId === project.templateId) throw conflict('Setup is confirmed. Re-open it, with a reason, to correct it.');
    // The correction note is the server's record of the re-open; the screen cannot change it.
    const kept = row && row.templateId === project.templateId ? parseBrief(row.content).correction : undefined;
    if (kept && !row!.confirmed) content = { ...content, correction: kept }; else if (!confirmed) { const { correction: _c, ...rest } = content; content = rest; }
    const shape = briefShape(pin);
    const problems = briefProblems(shape, content);
    if (problems.length) throw new AppError(422, 'SETUP_INVALID', problems[0]!, { problems });
    if (confirmed) {
      const failing = (await briefChecks(ctx.tx, project.clientId, shape, content)).filter((c) => !c.ok);
      if (failing.length) throw new AppError(422, 'SETUP_NOT_READY', `Not ready to confirm: ${failing.map((c) => c.text).join('; ')}.`, { failing });
    }
    const name = await stamp(ctx.tx, ctx.actor);
    const next = await ctx.tx.v4ProjectSetupBrief.create({ data: {
      projectId: project.id, revision: (row?.revision ?? 0) + 1, templateId: pin.templateId, content: content as unknown as Prisma.InputJsonValue,
      confirmed, actorId: ctx.actor.userId, actorName: name,
    } });
    // Re-confirmed after a correction: the send-backs it answers are addressed by this revision.
    if (confirmed && content.correction?.sendBacks.length) {
      await ctx.tx.setupSendBack.updateMany({ where: { projectId: project.id, id: { in: content.correction.sendBacks }, status: 'OPEN' }, data: { status: 'ADDRESSED', addressedRevision: next.revision, addressedAt: new Date() } });
    }
    return { project, pin, next };
  }

  app.put('/projects/:projectId/setup/brief', { config: access, schema: { tags: ['projects'], params, body: SaveBody } }, async (req, reply) => {
    await runCommand(db, req, reply, async (ctx) => {
      const content = parseBrief(req.body.content);
      for (const d of content.documents) if (d.source) await verifySetupDocument(storage, req.params.projectId, d);
      // 20 Dec 2026: only a rule library under Admin (and one of its published revisions) can be named.
      const prior = await latestBrief(ctx.tx, req.params.projectId);
      const named = await libraryNameProblems(ctx.tx, ctx.actor.clientId, content.library, prior ? parseBrief(prior.content).library : null);
      if (named.length) throw new AppError(422, 'LIBRARY_NOT_NAMEABLE', named.join(' '), { problems: named });
      const { project, next } = await write(ctx, req.params.projectId, req.body.expectedRevision, content, false);
      await ctx.audit({ entityType: 'Project', entityId: project.id, action: 'project.setup_brief.saved', after: {
        revision: next.revision, documents: content.documents.length, library: content.library?.libraryId ?? null, steps: Object.keys(content.steps).length,
      } });
      return { status: 200, body: { revision: next.revision, confirmed: null } };
    });
    return reply;
  });

  app.post('/projects/:projectId/setup/brief/confirm', { config: access, schema: { tags: ['projects'], params, body: ConfirmBody } }, async (req, reply) => {
    await runCommand(db, req, reply, async (ctx) => {
      const row = await latestBrief(ctx.tx, req.params.projectId);
      if (!row) throw conflict('Save the Setup before confirming it.');
      const content = parseBrief(row.content);
      const { project, pin, next } = await write(ctx, req.params.projectId, req.body.expectedRevision, content, true);
      await ctx.audit({ entityType: 'Project', entityId: project.id, action: 'project.setup_brief.confirmed', after: { revision: next.revision, templateVersion: pin.version, library: content.library, correctionOf: content.correction?.fromRevision ?? null, sendBacksAddressed: content.correction?.sendBacks ?? [] } });
      return { status: 200, body: { revision: next.revision, confirmed: { by: next.actorName, at: next.createdAt.toISOString(), revision: next.revision } } };
    });
    return reply;
  });

  // Re-open a confirmed Setup for correction: the PM/Admin's own action, with a reason; it may answer the RL Gym's
  // send-backs. The last confirmed revision still counts until the corrected one is confirmed (20 Dec 2026).
  app.post('/projects/:projectId/setup/brief/reopen', { config: access, schema: { tags: ['projects'], params, body: ReopenBody } }, async (req, reply) => {
    await runCommand(db, req, reply, async (ctx) => {
      const project = await policyProject(ctx.tx, ctx.actor, req.params.projectId);
      await lockSetup(ctx.tx, project.id);
      const pin = await requireV4Project(ctx.tx, project);
      const row = await latestBrief(ctx.tx, project.id);
      if (!row || row.revision !== req.body.expectedRevision) throw conflict('Project Setup has changed. Reload the project before re-opening it.');
      if (!row.confirmed || row.templateId !== project.templateId) throw conflict('Only a confirmed Setup is re-opened.');
      const open = await ctx.tx.setupSendBack.findMany({ where: { projectId: project.id, id: { in: req.body.sendBacks }, status: 'OPEN' }, select: { id: true } });
      if (open.length !== req.body.sendBacks.length) throw conflict('A send-back named is not open on this project.');
      const name = await stamp(ctx.tx, ctx.actor);
      const content = { ...parseBrief(row.content), correction: { reason: req.body.reason, by: name, at: new Date().toISOString(), sendBacks: req.body.sendBacks, fromRevision: row.revision } };
      const next = await ctx.tx.v4ProjectSetupBrief.create({ data: {
        projectId: project.id, revision: row.revision + 1, templateId: pin.templateId, content: content as unknown as Prisma.InputJsonValue,
        confirmed: false, actorId: ctx.actor.userId, actorName: name,
      } });
      await ctx.audit({ entityType: 'Project', entityId: project.id, action: 'project.setup_brief.reopened', after: { revision: next.revision, fromRevision: row.revision, reason: req.body.reason, sendBacks: req.body.sendBacks } });
      return { status: 200, body: { revision: next.revision } };
    });
    return reply;
  });

  app.get('/projects/:projectId/setup/send-backs', { config: access, schema: { tags: ['projects'], params } }, async (req) => {
    const project = await policyProject(db, req.actor!, req.params.projectId);
    return { sendBacks: await sendBacksOf(db, project.id) };
  });

  // Propose from the documents: the model reads the saved documents (outside the transaction: it can take minutes).
  app.post('/projects/:projectId/setup/brief/proposals', { config: { ...access, rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { tags: ['projects'], params } }, async (req, reply) => {
    const project = await policyProject(db, req.actor!, req.params.projectId);
    const pin = await requireV4Project(db, project);
    const shape = briefShape(pin);
    const row = await latestBrief(db, project.id);
    const content = parseBrief(row?.content ?? {});
    if (!content.documents.length) throw new AppError(422, 'NO_DOCUMENTS', 'Upload the bank documents and save before asking for proposals.');
    const documents = content.documents.map((d) => ({ id: d.id, name: d.name, kind: d.kind, sections: d.sections }));
    let result;
    try {
      const p = await assistant.proposeSetup(shape, documents);
      result = { ...setupProposalItems(shape, documents, p.raw), use: p.use };
    } catch (err) {
      log?.('setup proposal failed', { projectId: project.id, err: err instanceof Error ? err.message : String(err) });
      throw new AppError(502, 'ASSISTANT_FAILED', 'The assistant could not read the documents just now. Nothing changed; try again, or fill Setup by hand.');
    }
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const out = await tx.v4SetupProposal.create({ data: {
        clientId: actor.clientId, projectId: project.id, model: result.use.model, items: result.items as unknown as Prisma.InputJsonValue,
        notes: [result.notes, result.dropped ? `${result.dropped} proposal${result.dropped === 1 ? ' was' : 's were'} left out: no real step, section or value.` : ''].filter(Boolean).join(' ') || null,
        requestedById: actor.userId,
      } });
      // The AI's own step is recorded as the AI's, never under the person's name.
      await tx.auditEvent.create({ data: { clientId: actor.clientId, actorId: 'setup-assistant', actorType: 'SYSTEM', entityType: 'Project', entityId: project.id, action: 'project.setup_brief.proposed', after: { proposalId: out.id, model: result.use.model, items: result.items.length, inputTokens: result.use.inputTokens, outputTokens: result.use.outputTokens } } });
      await audit({ entityType: 'Project', entityId: project.id, action: 'project.setup_brief.proposal_requested', after: { proposalId: out.id } });
      return { status: 201, body: { id: out.id, model: out.model, items: result.items, notes: out.notes, at: out.createdAt.toISOString() } };
    });
    return reply;
  });

  // The person judges every proposal. Kept values go back to the screen; the person saves them (nothing is saved here).
  app.post('/projects/:projectId/setup/brief/proposals/:proposalId/judgements', { config: access, schema: { tags: ['projects'], params: params.extend({ proposalId: z.string().uuid() }), body: Judge } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const project = await policyProject(tx, actor, req.params.projectId);
      const p = await tx.v4SetupProposal.findFirst({ where: { id: req.params.proposalId, projectId: project.id } });
      if (!p) throw notFound('Proposal not found');
      if (p.judgedAt) throw conflict('This proposal is already judged.');
      const items = p.items as unknown as SetupProposalItem[];
      const by = new Map(req.body.judgements.map((j) => [j.itemId, j]));
      const problems: string[] = [];
      for (const j of req.body.judgements) if (!items.some((i) => i.id === j.itemId)) problems.push(`There is no proposal "${j.itemId}".`);
      const kept: SetupProposalItem[] = [];
      for (const item of items) {
        const j = by.get(item.id);
        if (!j) { problems.push(`"${item.label}" is not judged yet.`); continue; }
        if (j.decision === 'exclude') continue;
        if (j.decision === 'change' && (j.value === undefined || j.value === '' || j.value === null)) { problems.push(`Give the changed value for "${item.label}".`); continue; }
        kept.push({ ...item, value: j.decision === 'change' ? j.value : item.value });
      }
      if (problems.length) throw new AppError(422, 'NOT_ALL_JUDGED', 'Judge every proposal first.', { problems });
      await tx.v4SetupProposal.update({ where: { id: p.id }, data: { judgedAt: new Date(), judgements: req.body.judgements as unknown as Prisma.InputJsonValue } });
      const count = (d: string) => req.body.judgements.filter((j) => j.decision === d).length;
      await audit({ entityType: 'Project', entityId: project.id, action: 'project.setup_brief.judged', after: { proposalId: p.id, correct: count('correct'), change: count('change'), exclude: count('exclude') } });
      return { status: 200, body: { kept } };
    });
    return reply;
  });
};
