import { freezeStudioCoverage, studioApprovalSubmission } from '../benchmark-v3/approved-task';
import { isStudioTemplateV3 } from '../benchmark-v3/studio-template';
import { approvalProblems } from '../anvil/benchmark';
import { praxisContractIssues, EXECUTABLE_WORKFLOW } from '@praxis/shared';
import { AppError } from '../lib/errors';
import type { ApprovedTaskRecord, Prisma } from '@prisma/client';
import type { Tx } from '../db';
import { sha256, stableStringify } from '../lib/crypto';
import { provenanceFor } from '../tasks/drafting/service';
import type { StoredChecks } from '../tasks/submission';
import { storeTaskPackageOnApproval } from '../anvil/task-package-store';
import { appliesV2, caseScriptOverridesOf, storedCaseKeysOf, withDatasetCaseScripts, withJobCases, type StoredCaseKeys } from '@praxis/shared';
import { issueTaskEnvelopes } from '../content/envelopes';
import { formV2Of } from '../projects/setup';
import { pinsNow, taskContextV2 } from '../projects/task-context';
import { snapshotBenchmarkCoverage } from '../tasks/benchmark-coverage';

export const APPROVED_RECORD_SCHEMA_VERSION = 1;
/** One writer at a time extends the hash chain (transaction-scoped advisory lock). */
const CHAIN_LOCK = 7_310_001;

/** The fields covered by `content_hash`: input, output and lineage (SPEC: Approved Task Dataset). */
export function recordContent(r: Omit<ApprovedTaskRecord, 'id' | 'seq' | 'createdAt' | 'contentHash' | 'prevHash'>) {
  // Provenance (M9) is hashed only when present, so records written before it existed still verify.
  const { nearestDuplicateScore, provenance, ...rest } = r;
  return { ...rest, ...(provenance === null || provenance === undefined ? {} : { provenance }), nearestDuplicateScore: nearestDuplicateScore === null ? null : Number(nearestDuplicateScore).toFixed(4), submittedAt: r.submittedAt.toISOString(), reviewDecisionAt: r.reviewDecisionAt.toISOString() };
}
export const recordHash = (content: unknown, prevHash: string | null) => sha256(stableStringify({ content, prevHash }));

/**
 * Writes the dataset record for an accepted task, in the caller's transaction (a task cannot be accepted without its
 * record). Carries the full lineage; `prev_hash` links to the previous record so any tampering breaks the chain.
 */
export async function writeApprovedRecord(tx: Tx, args: { taskId: string; reviewerId: string; reviewNotes: string | null; duplicateDecision: 'ACCEPT_AS_DISTINCT' | null; decidedAt: Date }) {
  const t = await tx.taskInstance.findUniqueOrThrow({
    where: { id: args.taskId },
    include: { project: { include: { template: { include: { domain: true } } } }, slot: true, inputBatch: true, assignedTo: true, projectAssignment: { include: { smeAssignment: true } }, benchmarkCoverage: true },
  });
  if (!t.assignedTo || !t.submittedAt || !t.output) throw new Error('Only a submitted, assigned task can be recorded');
  const v3 = isStudioTemplateV3(t.project.template) ? await studioApprovalSubmission(tx, t) : null;
  // AUTHORING-SPEC 2.4: a task on a template whose expected values come from SMEs is not approved with a required
  // expected result empty, a value outside its choices or a state check the template does not allow.
  if (t.taskType === 'AUTHORING' && !v3) {
    const problems = approvalProblems(t.project.template, t.benchmark);
    if (problems.length) throw new AppError(422, 'BENCHMARK_INPUT_INCOMPLETE', `This task can't be approved yet: ${problems.join(' ')}`, { problems });
  }
  const smeUserId = t.assignedTo.smeUserId;
  const identity = await tx.identityAttempt.findFirst({ where: { smeUserId, status: 'VERIFIED' }, orderBy: { checkedAt: 'desc' } });
  const alternative = identity ? null : await tx.alternativeIdentityCheck.findFirst({ where: { smeUserId }, orderBy: { createdAt: 'desc' } });
  const enrollmentId = t.projectAssignment?.enrollmentId ?? t.projectAssignment?.smeAssignment?.enrollmentId ?? null;
  const acks = enrollmentId ? await tx.onboardingAcknowledgement.findMany({ where: { checklist: { enrollmentId }, termsHash: { not: null } } }) : [];
  const terms = acks.length ? await tx.termsDocument.findMany({ where: { sha256: { in: acks.map((a) => a.termsHash!) } } }) : [];
  const checks = t.checks as StoredChecks | null;
  const nearest = [...(checks?.similar ?? [])].sort((a, b) => Math.max(b.embeddingScore, b.structuredScore) - Math.max(a.embeddingScore, a.structuredScore))[0];
  const authorIndex = t.taskType === 'AUTHORING' ? (await tx.approvedTaskRecord.count({ where: { projectId: t.projectId, candidateId: t.assignedTo.id, supersedesId: null } })) + 1 : null;

  // E-021 (D11): a template-driven task is approved with the exact versions it was just checked against (the D18
  // revalidation runs in this transaction before this point): its library revision, profile, environment and dataset.
  const formV2 = t.taskType === 'AUTHORING' && !v3 ? await formV2Of(tx, t.project.template) : null;
  // D-194: a job task's record holds every case of its case keys, with its expected values (the task_cases envelope).
  const keys = formV2 ? storedCaseKeysOf(t.caseKeys) : null;
  const withJob = formV2 && keys && appliesV2(formV2, t.output) ? withJobCases(formV2, t.output, keys) : t.output;
  // D-198 (Studio v6, the time layer): each case's clock and v2 script from its dataset version's case scripts, or the PM's
  // override for this task, exactly as the approval's checks saw them; the export sends them from this record.
  const withCases = formV2 && appliesV2(formV2, t.output) ? withDatasetCaseScripts(formV2, withJob, await taskContextV2(tx, t.clientId, { id: t.projectId, templateId: t.project.templateId }, formV2), caseScriptOverridesOf(t.caseScriptOverrides)) : withJob;
  const approvedOutput = formV2 && appliesV2(formV2, t.output) ? { ...(withCases as Record<string, unknown>), pins: await pinsNow(tx, t.clientId, { id: t.projectId, templateId: t.project.templateId }, formV2, withCases, args.decidedAt) } : t.output;

  const base = {
    schemaVersion: APPROVED_RECORD_SCHEMA_VERSION,
    supersedesId: null,
    taskInstanceId: t.id,
    taskMode: t.taskType,
    input: t.input as Prisma.JsonValue,
    output: (v3?.latest.output ?? approvedOutput) as Prisma.JsonValue,
    activeSeconds: t.activeSeconds,
    submittedAt: t.submittedAt,
    slotId: t.slotId,
    coverageTags: (t.coverageTags ?? null) as Prisma.JsonValue,
    isOpenSlot: t.slot?.isOpen ?? false,
    nearestDuplicateId: nearest?.taskId ?? null,
    nearestDuplicateScore: nearest ? (Math.max(nearest.embeddingScore, nearest.structuredScore).toFixed(4) as unknown as Prisma.Decimal) : null,
    authorTaskIndex: authorIndex,
    inputSource: t.inputBatch?.source ?? null,
    inputBatchId: t.inputBatchId,
    uploadedById: t.inputBatch?.uploadedById ?? null,
    apiClientId: t.inputBatch?.apiClientId ?? null,
    candidateId: t.assignedTo.id,
    identityRef: identity ? `${identity.provider}:${identity.providerSessionId}` : alternative ? `alternative:${alternative.id}` : null,
    projectAssignmentId: t.projectAssignmentId,
    qualificationSnapshot: (t.projectAssignment?.smeAssignment?.qualificationSnapshot ?? null) as Prisma.JsonValue,
    reviewerId: args.reviewerId,
    reviewDecisionAt: args.decidedAt,
    reviewNotes: args.reviewNotes,
    reworkCount: t.reworkCount,
    duplicateDecision: args.duplicateDecision,
    clientId: t.clientId,
    projectId: t.projectId,
    templateId: t.project.templateId,
    templateVersion: t.project.templateVersion,
    domain: t.project.template.domain.name,
    workflow: t.project.template.workflowName,
    jdSnapshotId: t.project.jdSnapshotId,
    workerTermsVersion: terms.length ? terms.map((d) => `${d.key}:v${d.version}`).sort().join(',') : null,
    provenance: (await provenanceFor(tx, t, t.project.template.workflowName)) as Prisma.JsonValue,
  };

  const record = await appendRecord(tx, base, v3 ? undefined : t.benchmarkCoverage?.content, keys);
  if (v3) await freezeStudioCoverage(tx, record, v3.latest);
  return record;
}

type RecordBase = Omit<ApprovedTaskRecord, 'id' | 'seq' | 'createdAt' | 'contentHash' | 'prevHash'>;

/** Appends one record to the hash chain: under the chain lock, prev_hash is the latest record's content_hash. */
export async function appendRecord(tx: Tx, base: RecordBase, coverage?: unknown, keys?: StoredCaseKeys | null) {
  if (coverage === undefined && keys?.rows.some((row) => row.diagnosticReferences !== undefined))
    throw new AppError(422, 'BENCHMARK_COVERAGE_REQUIRED', 'Protected diagnostic references require approved case coverage.');
  const output = base.output as Record<string, unknown>;
  if (base.workflow === EXECUTABLE_WORKFLOW || (output && Object.hasOwn(output, 'praxisContract'))) {
    const issues = praxisContractIssues(output.praxisContract);
    if (issues.length) throw new AppError(422, 'CONTRACT_INVALID', 'Executable contract needs attention.', { issues });
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CHAIN_LOCK})`;
  const prev = await tx.approvedTaskRecord.findFirst({ orderBy: { seq: 'desc' }, select: { contentHash: true } });
  const prevHash = prev?.contentHash ?? null;
  const contentHash = recordHash(recordContent(base), prevHash);
  const record = await tx.approvedTaskRecord.create({
    data: {
      ...base,
      input: base.input as Prisma.InputJsonValue,
      output: base.output as Prisma.InputJsonValue,
      coverageTags: (base.coverageTags ?? undefined) as Prisma.InputJsonValue | undefined,
      qualificationSnapshot: (base.qualificationSnapshot ?? undefined) as Prisma.InputJsonValue | undefined,
      provenance: (base.provenance ?? undefined) as Prisma.InputJsonValue | undefined,
      prevHash,
      contentHash,
    },
  });
  // E-022: a template-driven record issues its task, task_cases and rubric envelopes now (served by version and by hash).
  const template = await tx.template.findUnique({ where: { id: record.templateId }, select: { workflowName: true, profileId: true, lineageId: true, version: true, anvilSpec: true } });
  if (template && isStudioTemplateV3(template)) return record;
  const formV2 = template ? await formV2Of(tx, template) : null;
  const activeForm = formV2 && appliesV2(formV2, record.output) ? formV2 : null;
  const reporting = coverage === undefined ? undefined : await snapshotBenchmarkCoverage(tx, record, coverage, activeForm, keys);
  if (activeForm) {
    await issueTaskEnvelopes(tx, record, activeForm, { studioKey: activeForm.templateId, forgeTemplateId: template!.lineageId, forgeVersion: template!.version }, reporting);
    return record;
  }
  // New RL Gym part 1: keep this revision's authored task package so RL Gym can fetch it by hash. Never blocks approval.
  await storeTaskPackageOnApproval(tx, record);
  return record;
}

/** Everything but the chain fields, as stored: the input to `recordContent` when verifying. */
export function baseOf(r: ApprovedTaskRecord): RecordBase {
  const { id: _i, seq: _s, createdAt: _c, contentHash: _h, prevHash: _p, ...rest } = r;
  return rest;
}
