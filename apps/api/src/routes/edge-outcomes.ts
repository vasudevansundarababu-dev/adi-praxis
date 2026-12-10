import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { familyCatalog } from '../anvil/edge-family-catalog';
import type { StudioClient, StudioResult } from '../anvil/studio-client';
import type { StudioTruthClient } from '../anvil/studio-truth-client';
import { BlindAnswer, NewBlindBatch, blindBatchView, commitBlindComparison, compareBlindBatch, createBlindBatch, loadBlindBatch, saveBlindAnswer } from '../benchmark-v3/blind-truth';
import { writeAudit } from '../platform/audit';
import type { Db } from '../db';
import { AppError, notFound } from '../lib/errors';
import { runCandidateCommandPrepared, runCommand, runCandidateCommand, runCommandPrepared } from '../platform/command';
import { answerItem, outcomeTimeReport, batchDto, createBatch, markChecked, NewOutcomeBatch, OutcomeAnswer, outcomeRequestBody, readyToSubmit, recordSubmission, waitingVariants, type Who } from '../forge/outcome-batches';
import { loadProject } from './projects';

const ACCESS = ['ADMIN', 'PM'] as const;
const Id = z.object({ id: z.string().uuid() });
const BatchParams = Id.extend({ batchId: z.string().uuid() });
const ItemParams = BatchParams.extend({ itemId: z.string().uuid() });
const MeBatch = z.object({ batchId: z.string().uuid() });
const MeItem = MeBatch.extend({ itemId: z.string().uuid() });
/** Default c: the active seconds the answerer spent on this item before saving (reported, never billed here). */
const Timed = z.object({ activeSeconds: z.coerce.number().int().min(0).max(86_400).optional() });

/**
 * E-001 §6b (owner, 24 Nov 2026): edge-case variant outcomes in one batch. Console (PM/Admin): the variants waiting for
 * an outcome, make a batch for one SME or answer it as Admin acting for an SME, check and write it to Studio. SME app:
 * the batches assigned to me, answer, submit.
 */
export const edgeOutcomeRoutes: FastifyPluginAsyncZod<{ db: Db; studio: StudioClient | null; truth?: StudioTruthClient | null }> = async (app, { db, studio, truth = null }) => {
  /** Writes the batch to Studio (outside the transaction), unless it now waits for its second check. */
  const send = async (b: Awaited<ReturnType<typeof readyToSubmit>>, who: Who): Promise<{ b: typeof b; result: StudioResult | null }> => {
    if (b.state === 'open' && b.secondCheck) return { b, result: null };
    const ready = b.state === 'awaiting_check' ? { ...b, items: b.items.map((i) => ({ ...i, checkedById: who.kind === 'admin' ? who.userId : who.smeUserId, checkedByKind: who.kind, checkedAt: new Date() })) } : b;
    const body = outcomeRequestBody(ready);
    return { b, result: studio ? await studio.writeOutcomes(body as unknown as Record<string, unknown>, body.request_sha256) : null };
  };

  app.get('/projects/:id/edge-outcomes', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Id } }, async (req) => {
    const p = await loadProject(db, req.params.id, req.actor!);
    if (p.template.studioRelease) {
      const batches = await db.outcomeBatch.findMany({
        where: { projectId: p.id, clientId: p.clientId, templateId: p.templateId, mode: 'blind_truth' },
        orderBy: { createdAt: 'desc' }, include: { items: true },
      });
      const disputes = await db.computedTruthDispute.findMany({
        where: { clientId: p.clientId, projectId: p.id }, orderBy: { createdAt: 'desc' },
        select: { id: true, caseId: true, label: true, createdAt: true },
      });
      const matched = batches.reduce((count, batch) => count + batch.matchedCount, 0);
      const compared = batches.reduce((count, batch) => count + batch.comparedCount, 0);
      return { mode: 'blind_truth', batches: batches.map((batch) => blindBatchView(batch)), disputes, agreement: { matched, compared, rate: compared ? matched / compared : null } };
    }
    const cat = await familyCatalog(db, p.template, studio, { fresh: true });
    const batches = await db.outcomeBatch.findMany({ where: { projectId: p.id, clientId: req.actor!.clientId }, orderBy: { createdAt: 'desc' }, include: { items: true } });
    const inOpen = new Set(batches.filter((b) => b.state === 'open' || b.state === 'awaiting_check').flatMap((b) => b.items.map((i) => i.variantId)));
    const tasks = await db.taskInstance.findMany({ where: { projectId: p.id }, select: { reviewerSmeUserId: true, assignedTo: { select: { smeUserId: true } } } });
    const ids = [...new Set(tasks.flatMap((t) => [t.assignedTo?.smeUserId, t.reviewerSmeUserId]).filter((x): x is string => !!x))];
    const people = await db.smeUser.findMany({ where: { id: { in: ids } }, select: { id: true, displayName: true, contactEmail: true } });
    return {
      catalog: { source: cat.source, fallbackReason: cat.fallbackReason, environmentKey: cat.environmentKey, revision: cat.catalogRevision, outcomeFields: cat.outcomeFields },
      waiting: waitingVariants(cat.families).map((w) => ({ familyId: w.family.familyId, familyName: w.family.name, variantId: w.variant.variantId, name: w.variant.name, boundary: w.variant.boundary, migrated: !!w.variant.outcome, fixture: w.variant.kind === 'fixture', proposed: !w.variant.outcome && !!w.variant.proposedOutcome, inBatch: inOpen.has(w.variant.variantId) })),
      people: people.map((s) => ({ smeUserId: s.id, name: s.displayName || s.contactEmail || 'SME' })),
      batches: batches.map(batchDto),
    };
  });

  app.post('/projects/:id/edge-outcomes/batches', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Id, body: z.union([NewBlindBatch, NewOutcomeBatch]) } }, async (req, reply) => {
    await runCommand<unknown>(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await loadProject(tx, req.params.id, actor);
      if ('mode' in req.body) {
        return { status: 201, body: await createBlindBatch(tx, p, actor.userId, req.body, audit) };
      }
      if (p.template.studioRelease) throw new AppError(409, 'BLIND_REVIEW_REQUIRED', 'Use a blind truth spot review on this project.');
      const cat = await familyCatalog(tx, p.template, studio, { fresh: true });
      return { status: 201, body: batchDto(await createBatch(tx, p, cat, actor.userId, req.body, audit)) };
    });
    return reply;
  });

  app.put('/projects/:id/edge-outcomes/batches/:batchId/items/:itemId', { config: { access: ACCESS }, schema: { tags: ['projects'], params: ItemParams, querystring: Timed, body: OutcomeAnswer } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await loadProject(tx, req.params.id, actor);
      if (p.template.studioRelease) throw new AppError(409, 'BLIND_REVIEW_REQUIRED', 'Only the assigned SME can judge a blind spot review.');
      const cat = await familyCatalog(tx, p.template, studio);
      const row = await answerItem(tx, req.params.batchId, req.params.itemId, { kind: 'admin', userId: actor.userId }, req.body, cat.outcomeFields, audit, { clientId: actor.clientId, projectId: p.id }, req.query.activeSeconds ?? 0);
      return { status: 200, body: { id: row.id, answer: row.answer, answeredAt: row.answeredAt?.toISOString() ?? null } };
    });
    return reply;
  });

  // Submit an Admin batch, or do a batch's second check; then it is written to Studio.
  app.post('/projects/:id/edge-outcomes/batches/:batchId/send', { config: { access: ACCESS }, schema: { tags: ['projects'], params: BatchParams, body: z.object({}).strict() } }, async (req, reply) => {
    await runCommandPrepared(
      db,
      req,
      reply,
      async (actor) => {
        const p = await loadProject(db, req.params.id, actor);
        if (p.template.studioRelease) throw new AppError(409, 'BLIND_REVIEW_REQUIRED', 'Spot reviews record judgment in Authoring and do not change Studio truth.');
        const who: Who = { kind: 'admin', userId: actor.userId };
        return { who, ...(await send(await readyToSubmit(db, req.params.batchId, who, { clientId: actor.clientId, projectId: p.id }), who)) };
      },
      async ({ tx, audit }, { who, b, result }) => {
        const batch = b.state === 'awaiting_check' ? await markChecked(tx, b, who) : b;
        const out = await recordSubmission(tx, batch, who, result, audit);
        return { status: out.state === 'send_failed' ? 502 : 200, body: out.state === 'send_failed' ? { error: 'STUDIO_NOT_TAKEN', message: `Studio did not take the batch: ${out.error ?? 'not connected'}. Your answers are kept; send again.` } : out };
      },
    );
    return reply;
  });

  app.post('/projects/:id/edge-outcomes/batches/:batchId/compare', {
    config: { access: ['ADMIN'] }, schema: { tags: ['projects'], params: BatchParams, body: z.object({}).strict() },
  }, async (req, reply) => {
    await runCommandPrepared(
      db, req, reply,
      async (actor) => {
        const project = await loadProject(db, req.params.id, actor);
        const selected = await db.outcomeBatch.findFirst({
          where: { id: req.params.batchId, clientId: actor.clientId, projectId: project.id, mode: 'blind_truth' },
          select: { id: true, assigneeSmeUserId: true },
        });
        if (!selected?.assigneeSmeUserId) throw notFound('Spot review not found');
        const batch = await loadBlindBatch(db, actor.clientId, selected.id, selected.assigneeSmeUserId);
        if (truth) {
          await writeAudit(db, { actorType: 'USER', clientId: actor.clientId, actorId: actor.userId, requestId: req.id }, {
            entityType: 'OutcomeBatch', entityId: batch.id, action: 'benchmark.blind_truth_read_requested',
            after: { projectId: project.id, bundleSha256: batch.bundleSha256, caseIds: batch.items.map((item) => item.variantId) },
          });
        }
        return { projectId: project.id, smeUserId: selected.assigneeSmeUserId, comparisons: await compareBlindBatch(batch, truth, true) };
      },
      async ({ tx, actor, audit }, prepared) => ({
        status: 200,
        body: await commitBlindComparison(tx, { clientId: actor.clientId, smeUserId: prepared.smeUserId }, req.params.batchId, prepared.projectId, prepared.comparisons, audit, true),
      }),
    );
    return reply;
  });

  // Default c (owner, 24 Nov 2026): SME time on outcome batches, per week and answerer (reporting only).
  app.get('/projects/:id/edge-outcomes/time', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Id } }, async (req) => {
    const p = await loadProject(db, req.params.id, req.actor!);
    return { rows: await outcomeTimeReport(db, req.actor!.clientId, p.id) };
  });

  // ── SME app ──
  app.get('/me/edge-outcomes', { config: { access: 'candidate' }, schema: { tags: ['work'] } }, async (req) => {
    const me = req.candidate!;
    const batches = await db.outcomeBatch.findMany({ where: { clientId: me.clientId, assigneeSmeUserId: me.smeUserId }, orderBy: { createdAt: 'desc' }, include: { items: true } });
    const projects = new Map((await db.project.findMany({ where: { id: { in: [...new Set(batches.map((b) => b.projectId))] } }, include: { template: true } })).map((p) => [p.id, p]));
    const fields = new Map<string, unknown>();
    const legacy = new Set(batches.filter((batch) => batch.mode !== 'blind_truth').map((batch) => batch.projectId));
    for (const p of projects.values()) if (legacy.has(p.id)) {
      fields.set(p.id, (await familyCatalog(db, p.template, studio)).outcomeFields);
    }
    const visible = batches.filter((batch) => batch.mode !== 'blind_truth' || projects.get(batch.projectId)?.templateId === batch.templateId);
    return { items: visible.map((b) => b.mode === 'blind_truth' ? blindBatchView(b, projects.get(b.projectId)?.name) : { ...batchDto(b), projectName: projects.get(b.projectId)?.name ?? 'Project', outcomeFields: fields.get(b.projectId) ?? [] }) };
  });

  app.put('/me/edge-outcomes/:batchId/items/:itemId', { config: { access: 'candidate' }, schema: { tags: ['work'], params: MeItem, querystring: Timed, body: z.union([BlindAnswer, OutcomeAnswer]) } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const b = await tx.outcomeBatch.findFirst({ where: { id: req.params.batchId, clientId: actor.clientId } });
      if (!b) throw notFound('Batch not found');
      if ('mode' in req.body) {
        return { status: 200, body: await saveBlindAnswer(tx, actor, b.id, req.params.itemId, req.body, audit) };
      }
      if (b.mode === 'blind_truth') throw new AppError(422, 'BLIND_JUDGMENT_REQUIRED', 'Submit a blind judgment for this case.');
      const p = await tx.project.findUniqueOrThrow({ where: { id: b.projectId }, include: { template: true } });
      const cat = await familyCatalog(tx, p.template, studio);
      const row = await answerItem(tx, b.id, req.params.itemId, { kind: 'sme', smeUserId: actor.smeUserId }, req.body, cat.outcomeFields, audit, { clientId: actor.clientId }, req.query.activeSeconds ?? 0);
      return { status: 200, body: { id: row.id, answer: row.answer, answeredAt: row.answeredAt?.toISOString() ?? null } };
    });
    return reply;
  });

  type BlindPrepared = { mode: 'blind_truth'; projectId: string; comparisons: Awaited<ReturnType<typeof compareBlindBatch>> };
  type LegacyPrepared = { mode: 'legacy'; who: Who } & Awaited<ReturnType<typeof send>>;
  app.post('/me/edge-outcomes/:batchId/submit', { config: { access: 'candidate' }, schema: { tags: ['work'], params: MeBatch, body: z.object({}).strict() } }, async (req, reply) => {
    await runCandidateCommandPrepared<BlindPrepared | LegacyPrepared, unknown>(
      db,
      req,
      reply,
      async (actor) => {
        const batchId = req.params.batchId;
        const existing = await db.outcomeBatch.findFirst({ where: { id: batchId, clientId: actor.clientId }, select: { mode: true } });
        if (existing?.mode === 'blind_truth') {
          const batch = await loadBlindBatch(db, actor.clientId, batchId, actor.smeUserId);
          if (truth) {
            await writeAudit(db, { actorType: 'CANDIDATE', clientId: actor.clientId, actorId: actor.smeUserId, requestId: req.id }, {
              entityType: 'OutcomeBatch', entityId: batch.id, action: 'benchmark.blind_truth_read_requested',
              after: { projectId: batch.projectId, bundleSha256: batch.bundleSha256, caseIds: batch.items.map((item) => item.variantId) },
            });
          }
          return { mode: 'blind_truth', projectId: batch.projectId, comparisons: await compareBlindBatch(batch, truth) };
        }
        const who: Who = { kind: 'sme', smeUserId: actor.smeUserId };
        return { mode: 'legacy', who, ...(await send(await readyToSubmit(db, batchId, who, { clientId: actor.clientId }), who)) };
      },
      async ({ tx, actor, audit }, prepared) => {
        if (prepared.mode === 'blind_truth') {
          const view = await commitBlindComparison(tx, actor, req.params.batchId, prepared.projectId, prepared.comparisons, audit);
          return { status: 200, body: view };
        }
        const out = await recordSubmission(tx, prepared.b, prepared.who, prepared.result, audit);
        return { status: out.state === 'send_failed' ? 502 : 200, body: out.state === 'send_failed' ? { error: 'STUDIO_NOT_TAKEN', message: `Studio did not take the batch: ${out.error ?? 'not connected'}. Your answers are kept; submit again.` } : out };
      },
    );
    return reply;
  });
};
