import { z } from 'zod';
import { currentAssignees } from '../anvil/run-review-access';
import { jcsSha256 } from '../anvil/jcs';
import type { Db, Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';

const Id = z.string().min(1).max(200);
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const ReviewFixture = z.object({
  decision_wire: z.literal('v3_proposal_fixture'),
  tasks: z.array(z.object({
    task_id: z.string().uuid(),
    episodes: z.array(z.object({ item_id: Id, evidence_sha256: Hash }).strict()),
  }).strict()),
}).strict();

const Verdict = z.object({
  checks: z.array(z.object({ check_id: Id, verdict: z.enum(['PASS', 'RIGHT_FOR_WRONG_REASON', 'WRONG', 'SKIPPED', 'DECLARED_GAP']) })),
  case: z.object({ case_pass: z.boolean(), decision: Id }),
});

export type V3RunReviewClient = {
  readVerdict: (input: { clientId: string; projectId: string; runId: string; sha256: string }) => Promise<unknown>;
};
type InputDecision = {
  itemId: string;
  decision: string;
  rationale: string;
  criterionId?: string;
  evidenceSha256?: string;
};
type Actor = { clientId: string; smeUserId: string };
type Prepared = {
  batchId: string;
  items: (InputDecision & { taskId: string; sha256: string })[];
};

export function isV3RunReviewFixture(body: unknown) {
  return !!body && typeof body === 'object' && 'decision_wire' in body && body.decision_wire === 'v3_proposal_fixture';
}

export async function prepareFixtureRunReview(
  db: Db,
  client: V3RunReviewClient | undefined,
  actor: Actor,
  ref: string,
  decisions: InputDecision[],
  scorePass: number | undefined,
): Promise<Prepared | null> {
  const batch = await db.runReviewBatch.findFirst({
    where: { forgeBatchRef: ref, clientId: actor.clientId },
    include: { assignments: true },
  });
  if (!batch || !isV3RunReviewFixture(batch.body)) return null;
  const parsed = ReviewFixture.safeParse(batch.body).data;
  if (!parsed) throw new AppError(409, 'V3_REVIEW_REFERENCE_CHANGED', 'The run review references are invalid.');
  if (!client || !batch.runId) throw new AppError(409, 'V3_REVIEW_WIRE_PENDING', 'The run review contract is awaiting approval.');
  if (scorePass !== undefined) throw new AppError(422, 'V3_REVIEW_SCORE_FORBIDDEN', 'A v3 judgment references a verdict digest.');
  if (jcsSha256(batch.body) !== batch.bodySha256) throw new AppError(409, 'V3_REVIEW_REFERENCE_CHANGED', 'The review reference did not match its digest.');
  if (new Set(decisions.map((d) => d.itemId)).size !== decisions.length) throw new AppError(422, 'DUPLICATE_DECISION', 'Decide each review item at most once.');
  const assignments = currentAssignees(batch.assignments);
  const entries = parsed.tasks.flatMap((task) => task.episodes.map((item) => [item.item_id, { taskId: task.task_id, sha256: item.evidence_sha256 }] as const));
  const targets = new Map(entries);
  if (targets.size !== entries.length) throw new AppError(409, 'V3_REVIEW_REFERENCE_CHANGED', 'Run review item IDs must be unique.');

  const items = [];
  for (const decision of decisions) {
    const target = targets.get(decision.itemId);
    if (!target || assignments.get(target.taskId) !== actor.smeUserId) throw notFound('Run review item not found');
    if (decision.evidenceSha256 !== target.sha256) throw new AppError(409, 'V3_VERDICT_MISMATCH', 'The judgment must reference the exact immutable verdict.');
    const evidence = await client.readVerdict({ clientId: actor.clientId, projectId: batch.projectId, runId: batch.runId, sha256: target.sha256 });
    const verified = Verdict.safeParse(evidence);
    if (!verified.success || jcsSha256(evidence) !== target.sha256) {
      throw new AppError(409, 'V3_VERDICT_MISMATCH', 'The pinned verdict was unavailable or changed.');
    }
    if (decision.criterionId && !verified.data.checks.some((check) => check.check_id === decision.criterionId)) {
      throw new AppError(422, 'V3_VERDICT_CHECK_UNKNOWN', 'Choose a check from the pinned verdict.');
    }
    items.push({ ...decision, ...target });
  }
  return { batchId: batch.id, items };
}

export async function recordFixtureRunReview(tx: Tx, actor: Actor, prepared: Prepared, audit: (input: AuditInput) => Promise<void>) {
  const batch = await tx.runReviewBatch.findFirst({
    where: { id: prepared.batchId, clientId: actor.clientId },
    include: { assignments: true },
  });
  if (!batch) throw notFound('Run review not found');
  const assignments = currentAssignees(batch.assignments);
  const out = [];
  for (const item of prepared.items) {
    if (assignments.get(item.taskId) !== actor.smeUserId) throw notFound('Run review item not found');
    const row = await tx.runReviewDecision.create({
      data: {
        clientId: actor.clientId, batchRowId: batch.id, itemId: item.itemId, taskId: item.taskId,
        decision: item.decision, rationale: item.rationale, criterionId: item.criterionId,
        evidenceSha256: item.sha256, decidedById: actor.smeUserId, decidedBy: 'SME',
        sendOutcome: 'kept_in_forge',
      },
    });
    out.push({ itemId: row.itemId, decision: row.decision, evidenceSha256: row.evidenceSha256 });
  }
  await audit({
    entityType: 'RunReviewBatch', entityId: batch.id, action: 'benchmark.v3_run_review_decided',
    after: { runId: batch.runId, decisions: out },
  });
  return { decisions: out };
}
