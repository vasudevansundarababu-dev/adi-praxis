import '@fastify/multipart';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { jcsSha256 } from '../anvil/jcs';
import { exportWorkbook, readWorkbook, type ExcelBatch } from '../benchmark-v3/calibration-excel';
import type { Db, Tx } from '../db';
import { forgeSettings } from '../forge/settings';
import { AppError, badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { runCandidateCommand, runStaffOrServiceCommand } from '../platform/command';

/**
 * M4: labelling narratives for the RL Gym's wording judge, in the SME app.
 *
 * The RL Gym pushes a batch over its trusted link (the existing RL Gym -> Authoring key) and reads the labels back. The
 * batch is assigned to the SME who authored the project's tasks; a second opinion goes to a different author on the
 * same project. Labelling is blind: no suggested label, and the narrative's source shows only after the SME submits.
 * Every label is the signed-in SME's own action. An Admin, a reviewer or another SME cannot label or import for them.
 * Nothing here is written for one template, project or person.
 */

const ANVIL = { roles: [] as const, apiClient: 'ANVIL' as const };
const Sha = z.string().regex(/^[a-f0-9]{64}$/);
const PointId = z.string().regex(/^[A-Za-z0-9_.@-]{1,100}$/);
const BatchParams = z.object({ batchId: z.string().uuid() });
const ItemParams = BatchParams.extend({ itemId: z.string().uuid() });
export const PushBatch = z.object({
  batch_id: z.string().uuid(),
  kind: z.enum(['label', 'cross_check', 'spot_check']),
  project_id: z.string().uuid(),
  task_ids: z.array(z.string()).max(2000),
  exclude_labellers: z.array(z.string()).max(50).default([]),
  title: z.string().min(1).max(300),
  set: z.object({ id: z.string().min(1).max(100), version: z.number().int().min(1), sha256: Sha }).strict(),
  points: z.array(z.object({ id: PointId, text: z.string().min(1).max(1000) }).strict()).min(1).max(40),
  items: z.array(z.object({
    item_id: z.string().min(1).max(100), narrative: z.string().min(1).max(20000), narrative_sha256: Sha, source_note: z.string().max(1000),
  }).strict()).min(1).max(500),
  spot_check: z.record(z.string(), z.unknown()).optional(),
}).strict();
// Zod's record parser drops the valid point ID "__proto__". Validate the entries without rebuilding the record.
const Labels = z.object({
  labels: z.custom<Record<string, boolean>>((value) =>
    value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.entries(value).every(([id, mark]) => PointId.safeParse(id).success && typeof mark === 'boolean'),
  ),
}).strict();

// Let Prisma serialize the label record as JSON without copying keys onto a regular object.
const labelJson = (labels: Record<string, boolean>): Prisma.InputJsonValue => ({ toJSON: () => labels });

const batchContents = { items: true, labels: true, approval: true } as const;
type Batch = Prisma.CalibrationBatchGetPayload<{ include: typeof batchContents }>;

function latestLabels<T extends { itemId: string; smeUserId: string; revision: number }>(labels: T[]) {
  const latest = new Map<string, T>();
  for (const label of labels) {
    const key = `${label.itemId}:${label.smeUserId}`;
    if ((latest.get(key)?.revision ?? 0) < label.revision) latest.set(key, label);
  }
  return [...latest.values()];
}

const ownLabels = (b: Batch, smeUserId: string) => new Map(
  latestLabels(b.labels.filter((l) => l.smeUserId === smeUserId)).map((l) => [l.itemId, l]),
);

const lockBatch = (tx: Tx, batchId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`calibration:${batchId}`}))`;

function requireOpen(b: Batch) {
  if (b.approval) throw new AppError(409, 'JUDGE_APPROVED', 'The judge was approved for this set. Its labels are closed.');
}

/** The SME who authored most of these tasks on the project (earliest assignment breaks a tie). */
async function authorOf(tx: Db | Tx, clientId: string, projectId: string, taskIds: string[]) {
  const tasks = await tx.taskInstance.findMany({
    where: { clientId, projectId, id: { in: taskIds.filter((t) => /^[0-9a-f-]{36}$/i.test(t)) }, assignedToId: { not: null } },
    select: { assignedAt: true, assignedTo: { select: { smeUserId: true } } }, orderBy: { assignedAt: 'asc' },
  });
  const counts = new Map<string, number>();
  for (const t of tasks) if (t.assignedTo) counts.set(t.assignedTo.smeUserId, (counts.get(t.assignedTo.smeUserId) ?? 0) + 1);
  let best: string | null = null;
  for (const [id, n] of counts) if (best === null || n > counts.get(best)!) best = id;
  return best;
}

/** Another author on the same project, for a second opinion: task authors first, then people assigned to it. */
async function secondAuthor(tx: Db | Tx, clientId: string, projectId: string, exclude: string[]) {
  const authors = await tx.taskInstance.findMany({
    where: { clientId, projectId, assignedToId: { not: null } }, orderBy: { assignedAt: 'asc' },
    select: { assignedTo: { select: { smeUserId: true } } },
  });
  const assigned = await tx.projectAssignment.findMany({
    where: { clientId, projectId, releasedAt: null }, orderBy: { assignedAt: 'asc' }, select: { candidate: { select: { smeUserId: true } } },
  });
  const ids = [...authors.map((t) => t.assignedTo!.smeUserId), ...assigned.map((a) => a.candidate.smeUserId)];
  return ids.find((id) => !exclude.includes(id)) ?? null;
}

const view = (b: Batch, smeUserId: string) => {
  const mine = ownLabels(b, smeUserId);
  const items = [...b.items].sort((x, y) => x.position - y.position);
  const next = items.find((i) => !mine.has(i.id)) ?? null;
  return {
    id: b.id, title: b.title, kind: b.kind, points: b.points as { id: string; text: string }[],
    total: items.length, labelled: mine.size, approved: Boolean(b.approval),
    next: next ? { itemId: next.id, number: next.position, narrative: next.narrative } : null,
    // Only items already labelled show where they came from (blind until submitted).
    done: items.filter((i) => mine.has(i.id)).map((i) => ({
      itemId: i.id, number: i.position, narrative: i.narrative, labels: mine.get(i.id)!.labels,
      via: mine.get(i.id)!.via, source: i.sourceNote,
    })),
  };
};

const offline = async (db: Db | Tx, clientId: string) => (await forgeSettings(db, clientId)).candidateSignIn !== 'ONLINE';

export const calibrationLabellingRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  /** The batch, only for the SME it is assigned to. Anyone else is told it does not exist. */
  async function myBatch(tx: Db | Tx, batchId: string, smeUserId: string, clientId: string): Promise<Batch> {
    const b = await tx.calibrationBatch.findFirst({ where: { id: batchId, clientId }, include: batchContents });
    if (!b || b.assignedSmeUserId !== smeUserId) throw notFound('Labelling task not found');
    return b;
  }

  // ---- The RL Gym's trusted link ----------------------------------------------------------------------------------

  app.post('/integrations/rl-gym/calibration-batches', {
    config: { access: ANVIL }, schema: { tags: ['anvil'], body: PushBatch },
  }, async (req, reply) => {
    const body = req.body;
    if (req.headers['idempotency-key'] !== body.batch_id) throw new AppError(428, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key must be the batch id.');
    if (req.headers['x-adi-content-sha256'] !== jcsSha256(body)) throw new AppError(409, 'CONTENT_HASH_MISMATCH', 'The batch digest header does not match its body.');
    for (const item of body.items) {
      if (jcsSha256(item.narrative) !== item.narrative_sha256) throw new AppError(409, 'CONTENT_HASH_MISMATCH', `Narrative ${item.item_id} does not match its digest.`);
    }
    if (new Set(body.items.map((i) => i.item_id)).size !== body.items.length) throw badRequest('An item appears twice.');
    await runStaffOrServiceCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const prior = await tx.calibrationBatch.findUnique({ where: { id: body.batch_id } });
      if (prior) {
        if (prior.clientId !== actor.clientId || prior.requestSha256 !== jcsSha256(body)) throw conflict('This batch id was already used for a different batch.');
        const who = await tx.smeUser.findUnique({ where: { id: prior.assignedSmeUserId }, select: { displayName: true } });
        await audit({ entityType: 'CalibrationBatch', entityId: prior.id, action: 'calibration.batch_replayed' });
        return { status: 200, body: { batch_id: prior.id, assigned_to: who?.displayName ?? null } };
      }
      const project = await tx.project.findFirst({ where: { id: body.project_id, clientId: actor.clientId }, select: { id: true } });
      if (!project) throw notFound('Project not found');
      const sme = body.kind === 'cross_check'
        ? await secondAuthor(tx, actor.clientId, project.id, body.exclude_labellers)
        : await authorOf(tx, actor.clientId, project.id, body.task_ids);
      if (!sme) {
        throw conflict(body.kind === 'cross_check'
          ? 'No other author is on this project for a second opinion. An Admin adds one on the project\'s People screen.'
          : 'None of these tasks has an author on this project.');
      }
      await tx.calibrationBatch.create({
        data: {
          id: body.batch_id, clientId: actor.clientId, projectId: project.id, kind: body.kind, title: body.title,
          setRef: body.set, points: body.points, taskIds: body.task_ids, assignedSmeUserId: sme, requestSha256: jcsSha256(body),
          items: { create: body.items.map((i, n) => ({ itemKey: i.item_id, position: n + 1, narrative: i.narrative, narrativeSha256: i.narrative_sha256, sourceNote: i.source_note })) },
        },
      });
      const who = await tx.smeUser.findUnique({ where: { id: sme }, select: { displayName: true } });
      await audit({ entityType: 'CalibrationBatch', entityId: body.batch_id, action: 'calibration.batch_received', after: { kind: body.kind, projectId: project.id, items: body.items.length, assignedTo: sme, set: body.set } });
      return { status: 201, body: { batch_id: body.batch_id, assigned_to: who?.displayName ?? null } };
    });
    return reply;
  });

  app.get('/integrations/rl-gym/calibration-batches/:batchId/labels', {
    config: { access: ANVIL }, schema: { tags: ['anvil'], params: BatchParams,
      querystring: z.object({ history: z.literal('true').optional() }) },
  }, async (req, reply) => {
    const b = await db.calibrationBatch.findFirst({ where: { id: req.params.batchId, clientId: req.apiClient!.clientId }, include: batchContents });
    if (!b) throw notFound('Batch not found');
    const items = new Map(b.items.map((i) => [i.id, i]));
    const people = new Map((await db.smeUser.findMany({ where: { id: { in: [...new Set(b.labels.map((l) => l.smeUserId))] } }, select: { id: true, displayName: true } })).map((p) => [p.id, p.displayName]));
    const serialize = (l: Batch['labels'][number]) => ({
      item_id: items.get(l.itemId)!.itemKey, narrative_sha256: items.get(l.itemId)!.narrativeSha256, labels: l.labels,
      labeller: { id: l.smeUserId, name: people.get(l.smeUserId) ?? 'Unnamed SME' }, via: l.via, on_behalf: l.onBehalf,
      revision: l.revision, labelled_at: l.createdAt.toISOString(),
    });
    return reply.header('Cache-Control', 'no-store').send({
      labels: latestLabels(b.labels).map(serialize),
      ...(req.query.history ? { revisions: [...b.labels].sort((a, b) => a.revision - b.revision).map(serialize) } : {}),
    });
  });

  app.post('/integrations/rl-gym/calibration-batches/:batchId/approval', {
    config: { access: ANVIL }, schema: { tags: ['anvil'], params: BatchParams },
  }, async (req, reply) => {
    await db.$transaction(async (tx) => {
      await lockBatch(tx, req.params.batchId);
      const batch = await tx.calibrationBatch.findFirst({
        where: { id: req.params.batchId, clientId: req.apiClient!.clientId }, select: { id: true, approval: true },
      });
      if (!batch) throw notFound('Batch not found');
      if (!batch.approval) await tx.calibrationBatchApproval.create({ data: { batchId: batch.id } });
    });
    return reply.code(204).send();
  });

  // ---- The SME's own work -----------------------------------------------------------------------------------------

  app.get('/me/calibration', { config: { access: 'candidate' }, schema: { tags: ['work'] } }, async (req) => {
    const me = req.candidate!;
    const rows = await db.calibrationBatch.findMany({ where: { clientId: me.clientId, assignedSmeUserId: me.smeUserId }, include: { items: { select: { id: true } }, labels: { where: { smeUserId: me.smeUserId }, select: { itemId: true } } }, orderBy: { receivedAt: 'asc' } });
    const projects = new Map((await db.project.findMany({ where: { id: { in: rows.map((r) => r.projectId) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
    return { items: rows.map((r) => ({ id: r.id, title: r.title, kind: r.kind, project: projects.get(r.projectId) ?? null, total: r.items.length, labelled: new Set(r.labels.map((l) => l.itemId)).size })) };
  });

  app.get('/me/calibration/:batchId', { config: { access: 'candidate' }, schema: { tags: ['work'], params: BatchParams } }, async (req) => {
    const me = req.candidate!;
    const b = await myBatch(db, req.params.batchId, me.smeUserId, me.clientId);
    const project = await db.project.findUnique({ where: { id: b.projectId }, select: { name: true } });
    return { ...view(b, me.smeUserId), project: project?.name ?? null };
  });

  await app.register(async (labelRoutes) => {
    // Only the boolean label record accepts "__proto__" as an own key. Other routes keep the default JSON parser.
    labelRoutes.removeContentTypeParser('application/json');
    labelRoutes.addContentTypeParser('application/json', { parseAs: 'string' }, labelRoutes.getDefaultJsonParser('ignore', 'error'));
    labelRoutes.withTypeProvider<ZodTypeProvider>().post('/me/calibration/:batchId/items/:itemId/labels', {
      config: { access: 'candidate' }, schema: { tags: ['work'], params: ItemParams, body: Labels },
    }, async (req, reply) => {
      await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
        await lockBatch(tx, req.params.batchId);
        const b = await myBatch(tx, req.params.batchId, actor.smeUserId, actor.clientId);
        requireOpen(b);
        const item = b.items.find((i) => i.id === req.params.itemId);
        if (!item) throw notFound('Narrative not found');
        const prior = ownLabels(b, actor.smeUserId).get(item.id);
        const points = (b.points as { id: string }[]).map((p) => p.id);
        const given = req.body.labels;
        const missing = points.filter((p) => !Object.hasOwn(given, p));
        if (missing.length || Object.keys(given).some((k) => !points.includes(k))) throw new AppError(422, 'LABEL_INCOMPLETE', 'Mark every point Met or Not met first.', { missing });
        const onBehalf = await offline(tx, actor.clientId);
        if (!prior || jcsSha256(prior.labels) !== jcsSha256(given)) {
          const revision = (prior?.revision ?? 0) + 1;
          await tx.calibrationLabel.create({ data: { clientId: actor.clientId, batchId: b.id, itemId: item.id, smeUserId: actor.smeUserId, revision, labels: labelJson(given), via: 'screen', onBehalf } });
          await audit({ entityType: 'CalibrationBatch', entityId: b.id, action: 'calibration.labelled', after: { item: item.itemKey, revision, via: 'screen', onBehalf } });
        }
        const after = await myBatch(tx, b.id, actor.smeUserId, actor.clientId);
        const body = { source: item.sourceNote, ...view(after, actor.smeUserId) };
        return { status: 201, body, replayBody: { toJSON: () => body } };
      });
      return reply;
    });
  });

  const excelBatch = (b: Batch): ExcelBatch => ({
    id: b.id, title: b.title, setRef: b.setRef as unknown as ExcelBatch['setRef'], points: b.points as unknown as ExcelBatch['points'],
    items: b.items.map((i) => ({ id: i.id, itemKey: i.itemKey, narrative: i.narrative, narrativeSha256: i.narrativeSha256 })),
  });

  app.get('/me/calibration/:batchId/excel', { config: { access: 'candidate' }, schema: { tags: ['work'], params: BatchParams } }, async (req, reply) => {
    const me = req.candidate!;
    const b = await myBatch(db, req.params.batchId, me.smeUserId, me.clientId);
    const eb = excelBatch(b);
    const marks = new Map([...ownLabels(b, me.smeUserId)].map(([id, l]) => [id, l.labels as Record<string, boolean>]));
    const bytes = await exportWorkbook(eb, eb.items, marks);
    const set = b.setRef as { version: number };
    reply.header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="calibration-labels-v${set.version}-${b.items.length}.xlsx"`)
      .header('cache-control', 'no-store');
    return reply.send(bytes);
  });

  app.post('/me/calibration/:batchId/excel', { config: { access: 'candidate', rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: BatchParams } }, async (req, reply) => {
    if (!req.candidate) throw forbidden('Only the SME, signed in as themselves, may import labels.');
    const file = await req.file({ limits: { fileSize: 10 * 1024 * 1024 + 1, files: 1 } });
    if (!file) throw badRequest('Attach the labelled Excel file');
    const bytes = await file.toBuffer().catch(() => { throw new AppError(413, 'FILE_TOO_LARGE', 'The file is larger than 10 MB.'); });
    type ImportBody = { saved?: number; changed?: number; checks: { check: string; ok: boolean; detail: string }[]; error?: string; message?: string };
    await runCandidateCommand<ImportBody>(db, req, reply, async ({ tx, actor, audit }) => {
      await lockBatch(tx, req.params.batchId);
      const b = await myBatch(tx, req.params.batchId, actor.smeUserId, actor.clientId);
      requireOpen(b);
      const mine = ownLabels(b, actor.smeUserId);
      const already = new Map([...mine].map(([id, l]) => [id, l.labels as Record<string, boolean>]));
      const result = await readWorkbook(excelBatch(b), already, bytes);
      if (result.checks.some((c) => !c.ok)) {
        await audit({ entityType: 'CalibrationBatch', entityId: b.id, action: 'calibration.import_refused', after: { checks: result.checks } });
        return { status: 422, body: { error: 'IMPORT_REFUSED', message: 'Nothing was saved. Fix the file and import it again.', checks: result.checks } };
      }
      const onBehalf = await offline(tx, actor.clientId);
      const revisions = result.labels.map((l) => ({ ...l, revision: (mine.get(l.itemId)?.revision ?? 0) + 1 }));
      const changed = revisions.filter((l) => l.revision > 1).length;
      for (const l of revisions) {
        await tx.calibrationLabel.create({ data: { clientId: actor.clientId, batchId: b.id, itemId: l.itemId, smeUserId: actor.smeUserId, revision: l.revision, labels: labelJson(l.labels), via: 'excel', onBehalf } });
      }
      const me = await tx.smeUser.findUnique({ where: { id: actor.smeUserId }, select: { displayName: true } });
      const checks = [...result.checks, { check: 'Imported by', ok: true, detail: `${me?.displayName ?? 'You'}, signed in` }];
      await audit({ entityType: 'CalibrationBatch', entityId: b.id, action: 'calibration.imported', after: {
        saved: revisions.length, changed, onBehalf, revisions: revisions.map(({ itemId, revision }) => ({ itemId, revision })),
      } });
      return { status: 201, body: { saved: revisions.length, changed, checks } };
    });
    return reply;
  });
};
