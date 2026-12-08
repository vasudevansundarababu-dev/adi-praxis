import type { OutcomeBatch, OutcomeBatchItem } from '@prisma/client';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import type { StudioTruthClient } from '../anvil/studio-truth-client';
import type { Db, Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { projectBindingOf } from './project-review-binding';
import { StoredStudioCaseRef, truthBindingOf } from './task-truth-binding';

const Id = z.string().min(1).max(200);
const UUID = z.string().uuid();
export const NewBlindBatch = z.object({
  mode: z.literal('blind_truth'),
  task_id: UUID,
  assignee_sme_user_id: UUID,
  case_ids: z.array(Id).min(1).max(25).refine((ids) => new Set(ids).size === ids.length),
}).strict();

export const BlindAnswer = z.object({
  mode: z.literal('blind_truth'),
  decision: Id.trim(),
  rationale: z.string().trim().min(1).max(3000),
  evidence_refs: z.array(z.string().min(1).max(250)).max(50).default([]),
}).strict();
type BlindAnswer = z.infer<typeof BlindAnswer>;

type Batch = OutcomeBatch & { items: OutcomeBatchItem[] };
type Audit = (input: AuditInput) => Promise<void>;
const selectedItems = { orderBy: { variantId: 'asc' } } as const;

export function blindBatchView(batch: Batch, projectName?: string) {
  return {
    id: batch.id, mode: 'blind_truth' as const, project_id: batch.projectId, projectName,
    state: batch.state, matched: batch.matchedCount, compared: batch.comparedCount,
    items: batch.items.map((item) => ({
      id: item.id, case_id: item.variantId, evidence_refs: item.blindEvidenceRefs, answer: item.answer,
      ...(batch.state !== 'open' ? { comparison: item.blindComparison } : {}),
    })),
  };
}

export async function createBlindBatch(
  tx: Tx,
  project: { id: string; clientId: string; templateId: string },
  userId: string,
  input: z.infer<typeof NewBlindBatch>,
  audit: Audit,
) {
  const pin = await tx.studioTemplateRelease.findUnique({ where: { templateId: project.templateId } });
  const task = await tx.taskInstance.findFirst({
    where: { id: input.task_id, clientId: project.clientId, projectId: project.id },
    select: { input: true },
  });
  const refs = pin && truthBindingOf(task?.input, pin.bundleSha256);
  if (!pin || !refs) throw new AppError(409, 'BLIND_CASES_NOT_PINNED', 'Selected cases need verified task evidence and environment references.');
  const active = await projectBindingOf(tx, project.id, project.clientId);
  if (active && (active.templateId !== pin.templateId || active.bundleSha256 !== refs.bundle_sha256)) {
    throw new AppError(409, 'BLIND_REVIEW_BINDING_CHANGED', 'The spot review’s project binding is no longer current.');
  }
  const member = await tx.candidate.findFirst({
    where: { clientId: project.clientId, smeUserId: input.assignee_sme_user_id, deletedAt: null, smeUser: { accountStatus: 'ACTIVE' } },
    select: { id: true },
  });
  if (!member || (active?.state === 'review_only' && !active.smeUserIds.includes(input.assignee_sme_user_id))) {
    throw new AppError(422, 'BLIND_REVIEWER_SCOPE_INVALID', 'Choose an active SME within the approved project review scope.');
  }
  const chosen = refs.cases.filter((entry) => input.case_ids.includes(entry.case_id));
  if (chosen.length !== input.case_ids.length || chosen.some((entry) => !entry.evidence_refs.length)) {
    throw new AppError(409, 'BLIND_CASES_NOT_PINNED', 'Every selected case needs its own vetted evidence reference.');
  }
  const row = await tx.outcomeBatch.create({
    data: {
      clientId: project.clientId, projectId: project.id, templateId: pin.templateId,
      studioTemplateId: pin.studioTemplateVersionId, studioVersion: 0, requestId: crypto.randomUUID(),
      answererKind: 'sme', assigneeSmeUserId: input.assignee_sme_user_id, mode: 'blind_truth',
      bundleSha256: refs.bundle_sha256, environmentSha256: refs.environment_sha256, createdById: userId,
      items: {
        create: chosen.map(({ case_id, evidence_refs, ...truth }) => ({
          clientId: project.clientId, familyId: pin.templateKey, familyName: pin.templateKey, variantId: case_id, tag: case_id, name: case_id,
          blindEvidenceRefs: evidence_refs, blindTruthRef: { ...truth, case_id, evidence_refs },
        })),
      },
    },
    include: { items: selectedItems },
  });
  await audit({ entityType: 'OutcomeBatch', entityId: row.id, action: 'benchmark.blind_review_assigned', after: { projectId: project.id, taskId: input.task_id, caseIds: input.case_ids } });
  return blindBatchView(row);
}

export async function loadBlindBatch(db: Db | Tx, clientId: string, batchId: string, smeUserId: string) {
  const batch = await db.outcomeBatch.findFirst({
    where: { id: batchId, clientId, assigneeSmeUserId: smeUserId, mode: 'blind_truth' },
    include: { items: selectedItems },
  });
  if (!batch) throw notFound('Spot review not found');
  const project = await db.project.findFirst({
    where: { id: batch.projectId, clientId },
    select: { templateId: true, status: true, template: { select: { status: true } } },
  });
  if (!project || project.templateId !== batch.templateId || project.status === 'ARCHIVED' || project.template.status === 'ARCHIVED') {
    throw new AppError(409, 'BLIND_REVIEW_BINDING_CHANGED', 'The spot review’s project binding is no longer current.');
  }
  const active = await projectBindingOf(db, batch.projectId, clientId);
  if (active && (active.templateId !== batch.templateId || active.bundleSha256 !== batch.bundleSha256)) {
    throw new AppError(409, 'BLIND_REVIEW_BINDING_CHANGED', 'The spot review’s project binding is no longer current.');
  }
  if (active?.state === 'review_only' && !active.smeUserIds.includes(smeUserId)) throw notFound('Spot review not found');
  return batch;
}

export async function saveBlindAnswer(
  tx: Tx,
  scope: { clientId: string; smeUserId: string },
  batchId: string,
  itemId: string,
  answer: BlindAnswer,
  audit: Audit,
) {
  await tx.$executeRaw`SELECT 1 FROM "OutcomeBatch" WHERE id = ${batchId}::uuid AND client_id = ${scope.clientId}::uuid FOR UPDATE`;
  const batch = await loadBlindBatch(tx, scope.clientId, batchId, scope.smeUserId);
  if (batch.state !== 'open') throw new AppError(409, 'BLIND_REVIEW_SUBMITTED', 'The submitted judgment is frozen.');
  const item = batch.items.find((row) => row.id === itemId);
  if (!item) throw notFound('Spot review case not found');
  if (answer.evidence_refs.some((ref) => !item.blindEvidenceRefs.includes(ref))) {
    throw new AppError(422, 'BLIND_EVIDENCE_UNVERIFIED', 'Use the vetted evidence for this case.');
  }
  const row = await tx.outcomeBatchItem.update({
    where: { id: item.id },
    data: { answer, answeredById: scope.smeUserId, answeredByKind: 'sme', answeredAt: new Date() },
  });
  await audit({ entityType: 'OutcomeBatchItem', entityId: row.id, action: 'benchmark.blind_judgment_saved', after: { batchId } });
  return { id: row.id, answer: row.answer, answeredAt: row.answeredAt?.toISOString() ?? null };
}

type Comparison = {
  itemId: string;
  judgmentSha256: string;
  state: 'matched' | 'disputed' | 'pending_truth';
  computed_decision?: string;
};

export async function compareBlindBatch(batch: Batch, client: StudioTruthClient | null, retry = false) {
  if (batch.state !== (retry ? 'pending_truth' : 'open')) throw new AppError(409, 'BLIND_REVIEW_SUBMITTED', 'The submitted judgment is frozen.');
  if (batch.items.some((item) => !BlindAnswer.safeParse(item.answer).success)) {
    throw new AppError(422, 'BLIND_REVIEW_INCOMPLETE', 'Submit a judgment for every case first.');
  }
  return Promise.all(batch.items.map(async (item): Promise<Comparison> => {
    const judgment = BlindAnswer.parse(item.answer);
    const judgmentSha256 = jcsSha256(judgment);
    const ref = StoredStudioCaseRef.safeParse(item.blindTruthRef).data;
    const base = { itemId: item.id, judgmentSha256 };
    if (retry) {
      const existing = z.object({ state: z.enum(['matched', 'disputed']), computed_decision: Id.optional() }).safeParse(item.blindComparison);
      if (existing.success) return { ...base, ...existing.data };
    }
    if (ref?.disputed) return { ...base, state: 'disputed' };
    if (!client || !ref?.case_truth_sha256 || !batch.bundleSha256 || !batch.environmentSha256) {
      return { ...base, state: 'pending_truth' };
    }
    const result = await client.read(
      { projectId: batch.projectId, bundleSha256: batch.bundleSha256, environmentSha256: batch.environmentSha256 },
      { version_id: ref.version_id, case_id: ref.case_id, case_truth_sha256: ref.case_truth_sha256 },
    ).catch(() => null);
    if (!result) return { ...base, state: 'pending_truth' };
    return {
      ...base, state: result.decision === judgment.decision ? 'matched' : 'disputed',
      computed_decision: result.decision,
    };
  }));
}

export async function commitBlindComparison(
  tx: Tx,
  actor: { clientId: string; smeUserId: string },
  batchId: string,
  projectId: string,
  comparisons: Comparison[],
  audit: Audit,
  retry = false,
) {
  await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${projectId}::uuid FOR UPDATE`;
  await tx.$executeRaw`SELECT 1 FROM "OutcomeBatch" WHERE id = ${batchId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
  const batch = await loadBlindBatch(tx, actor.clientId, batchId, actor.smeUserId);
  if (batch.state !== (retry ? 'pending_truth' : 'open') || batch.items.some((item) => comparisons.find((x) => x.itemId === item.id)?.judgmentSha256 !== jcsSha256(item.answer))) {
    throw new AppError(409, 'BLIND_REVIEW_CHANGED', 'The spot review answers changed. Review and submit them again.');
  }

  const disputes = [];
  for (const item of batch.items) {
    const { state, computed_decision } = comparisons.find((x) => x.itemId === item.id)!;
    await tx.outcomeBatchItem.update({
      where: { id: item.id }, data: { blindComparison: computed_decision ? { state, computed_decision } : { state } },
    });
    if (state === 'disputed') disputes.push({ clientId: actor.clientId, projectId, batchItemId: item.id, caseId: item.variantId });
  }
  if (disputes.length) await tx.computedTruthDispute.createMany({ data: disputes, skipDuplicates: true });
  const matchedCount = comparisons.filter((row) => row.state === 'matched').length;
  const comparedCount = comparisons.filter((row) => row.computed_decision).length;
  const updated = await tx.outcomeBatch.update({
    where: { id: batch.id },
    data: {
      state: comparisons.some((row) => row.state === 'pending_truth') ? 'pending_truth' : 'submitted',
      submittedAt: new Date(), matchedCount, comparedCount,
    },
    include: { items: selectedItems },
  });
  const totals = await tx.outcomeBatch.aggregate({
    where: { projectId, clientId: actor.clientId, templateId: batch.templateId, mode: 'blind_truth' },
    _sum: { matchedCount: true, comparedCount: true },
  });
  const matched = totals._sum.matchedCount ?? 0;
  const compared = totals._sum.comparedCount ?? 0;
  await tx.project.update({
    where: { id: projectId },
    data: { truthSpotAgreement: { matched, compared, rate: compared ? matched / compared : null } },
  });
  await audit({
    entityType: 'OutcomeBatch', entityId: batch.id, action: retry ? 'benchmark.blind_comparison_retried' : 'benchmark.blind_review_submitted',
    after: { matched, compared, disputes: disputes.length, templateId: batch.templateId },
  });
  return blindBatchView(updated);
}
