import { isStudioTemplateV3 } from '../benchmark-v3/studio-template';
import {
  BenchmarkCoverageDraft,
  GRADER_KINDS,
  buildBenchmarkProtocol,
  caseReceiptReferences,
  coverageOpportunities,
  sectionValue,
  storedCaseKeysOf,
  taskSectionsOf,
  templateControlOf,
  templateCriterionCheckOf,
  type BenchmarkCoverage,
  type BenchmarkProtocolInput,
  type GraderKind,
  type TaskPinsV2,
  type TemplateProfileV2,
} from '@praxis/shared';
import type { ApprovedTaskRecord, Prisma } from '@prisma/client';
import type { Actor } from '../auth/actor';
import type { Db, Tx } from '../db';
import { jcsSha256 } from '../anvil/jcs';
import { AppError, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { CaseDiagnosticReferences, referenceGraderKind, type StoredCaseKeys } from '@praxis/shared';
import { formV2Of } from '../projects/setup';
import { KEYS_EDITABLE } from './case-keys';

type Json = Prisma.InputJsonValue;
type Scope = { projectId: string; taskId: string; clientId: string };

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function items(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(object) : [];
}

function problemsFor(draft: BenchmarkCoverage, output: unknown, form: TemplateProfileV2 | null, caseKeys?: unknown) {
  const rubricKey = form ? taskSectionsOf(form).find((s) => s.kind === 'rubric')?.key : 'S7';
  const rubric = rubricKey ? sectionValue(output, rubricKey) : {};
  const official = new Map<string, string | undefined>();
  for (const row of items(rubric.criteria)) {
    const id = row.criterionId ?? row.id;
    if (typeof id !== 'string') continue;
    const kind = (form ? templateCriterionCheckOf(form.declaredScale, id)?.check.kind : undefined) ?? object(row.grader).kind;
    official.set(id, typeof kind === 'string' ? kind : undefined);
  }
  for (const row of items(rubric.criticalFailures)) {
    if (typeof row.id !== 'string') continue;
    const kind = (form ? templateControlOf(form.declaredScale, row.id)?.check?.kind : undefined) ?? object(row.grader).kind;
    official.set(row.id, typeof kind === 'string' ? kind : undefined);
  }
  const allowed = new Set<GraderKind>(form?.graderKinds ?? GRADER_KINDS);
  const receipts = new Map(official);
  const problems = new Set<string>();
  for (const check of draft.diagnostic_checks) {
    if (official.has(check.id)) problems.add(`Diagnostic ${check.id} matches an official check ID.`);
    if (!allowed.has(check.grader.kind)) problems.add(`Diagnostic ${check.id} uses a grader kind the template does not allow.`);
    receipts.set(check.id, check.grader.kind);
  }
  for (const id of Object.keys(draft.skill_tags ?? {})) {
    if (!form) problems.add('Skill tags require a template-driven v2 rubric.');
    else if (!receipts.has(id)) problems.add(`Skill tag references unknown check ${id}.`);
  }
  const casesKey = form && taskSectionsOf(form).find((s) => s.kind === 'cases')?.key;
  const keys = storedCaseKeysOf(caseKeys);
  const cases = casesKey ? items(sectionValue(output, casesKey).cases) : [];
  const ids = keys
    ? new Set(keys.rows.filter((row) => !row.held).map((row) => row.caseId))
    : new Set(cases.filter((row) => !object(object(row.expected).job).held).map((row) => row.caseId));
  const hasRoster = Boolean(keys) || cases.length > 0;
  for (const entry of draft.cases) {
    if (hasRoster && !ids.has(entry.case_id)) problems.add(`Case ${entry.case_id} is outside the eligible task case set.`);
    for (const ref of caseReceiptReferences(entry)) {
      if (!receipts.has(ref.criterion)) problems.add(`Case ${entry.case_id} references unknown check ${ref.criterion}.`);
      const kind = receipts.get(ref.criterion);
      if (form && ref.block && kind && ref.block !== `${ref.criterion}:${kind}`) {
        problems.add(`Case ${entry.case_id}: ${ref.block} is not the declared receipt block for ${ref.criterion}.`);
      }
    }
  }
  return [...problems];
}

function coverageError(problems: string[]) {
  return new AppError(422, 'BENCHMARK_COVERAGE_INVALID', 'Review the benchmark coverage file.', { problems: problems.slice(0, 50) });
}

function parseDraft(content: unknown) {
  const draft = BenchmarkCoverageDraft.safeParse(content);
  if (!draft.success) throw coverageError(draft.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`));
  return draft.data;
}

function matchTask({ projectId, taskId, clientId }: Scope) {
  return { id: taskId, projectId, clientId, taskType: 'AUTHORING' as const };
}

async function latestRecord(db: Db | Tx, scope: Scope) {
  return db.approvedTaskRecord.findFirst({
    where: { taskInstanceId: scope.taskId, projectId: scope.projectId, clientId: scope.clientId },
    orderBy: { seq: 'desc' },
    select: { id: true, benchmarkCoverage: { select: { sha256: true, content: true } } },
  });
}

export async function benchmarkCoverageView(db: Db | Tx, scope: Scope) {
  const [task, approved] = await Promise.all([
    db.taskInstance.findFirst({
      where: matchTask(scope), select: { status: true, benchmarkCoverage: { select: { version: true, content: true } }, project: { select: { template: { select: { anvilSpec: true } } } } },
    }),
    latestRecord(db, scope),
  ]);
  if (!task) throw notFound('Authoring task not found');
  const studioV3 = isStudioTemplateV3(task.project.template);
  return {
    editable: !studioV3 && KEYS_EDITABLE.some((status) => status === task.status),
    draft: studioV3 ? null : task.benchmarkCoverage,
    approved: approved?.benchmarkCoverage ? { recordId: approved.id, ...approved.benchmarkCoverage } : null,
  };
}

export async function saveBenchmarkCoverage(tx: Tx, scope: Scope, actor: Actor, expectedVersion: number,
  input: unknown, audit: (event: AuditInput) => Promise<void>) {
  // Serialize with case-key loads, SME submit and task approval on the enclosing task.
  await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${scope.taskId}::uuid
    AND project_id = ${scope.projectId}::uuid AND client_id = ${scope.clientId}::uuid FOR UPDATE`;
  const task = await tx.taskInstance.findFirst({
    where: matchTask(scope),
    select: { status: true, output: true, caseKeys: true, benchmarkCoverage: true, project: { select: { template: true } } },
  });
  if (!task) throw notFound('Authoring task not found');
  if (isStudioTemplateV3(task.project.template)) throw new AppError(409, 'STUDIO_COVERAGE_READ_ONLY', 'Studio v3 coverage is frozen from the approved SME submission.');
  const draft = parseDraft(input);
  if (!KEYS_EDITABLE.some((status) => status === task.status))
    throw new AppError(409, 'BENCHMARK_COVERAGE_LOCKED', 'Send the task back for rework before editing its benchmark coverage.');
  const version = task.benchmarkCoverage?.version ?? 0;
  if (version !== expectedVersion)
    throw new AppError(409, 'BENCHMARK_COVERAGE_STALE', 'Benchmark coverage changed. Reload the task before saving.');
  const form = await formV2Of(tx, task.project.template);
  const problems = problemsFor(draft, task.output, form, task.caseKeys);
  if (problems.length) throw coverageError(problems);
  const sha256 = jcsSha256(draft);
  if (task.benchmarkCoverage && jcsSha256(task.benchmarkCoverage.content) === sha256) {
    await audit({
      entityType: 'TaskInstance', entityId: scope.taskId, action: 'task.benchmark_coverage_unchanged',
      after: { version, sha256 },
    });
    return { version, sha256 };
  }
  const next = { version: version + 1, content: draft as Json };
  await tx.benchmarkCoverageDraft.upsert({
    where: { taskId: scope.taskId, clientId: scope.clientId },
    create: { taskId: scope.taskId, clientId: scope.clientId, ...next },
    update: next,
  });
  await audit({
    entityType: 'TaskInstance',
    entityId: scope.taskId,
    action: 'task.benchmark_coverage_saved',
    before: { version },
    after: { version: next.version, projectId: scope.projectId, sha256, cases: draft.cases.length, by: actor.userId },
  });
  return { version: next.version, sha256 };
}

/** Snapshot staff bindings outside the actor/task output and the historical official rubric. */
export async function snapshotBenchmarkCoverage(tx: Tx, record: ApprovedTaskRecord, input: unknown, form: TemplateProfileV2 | null, keys?: StoredCaseKeys | null) {
  const draft = parseDraft(input);
  const problems = problemsFor(draft, record.output, form);
  const references = Object.fromEntries((keys?.rows ?? []).flatMap((row) =>
    row.diagnosticReferences !== undefined ? [[row.caseId, row.diagnosticReferences]] : []));
  const privateInputs = CaseDiagnosticReferences.safeParse(references);
  if (!privateInputs.success) problems.push('The protected diagnostic references are invalid.');
  if (privateInputs.success && Object.keys(privateInputs.data).length) {
    const declared = new Map(draft.diagnostic_checks.map((check) => [check.id, check.grader.kind]));
    const caseChecks = new Map(draft.cases.map((entry) => [entry.case_id, new Set(caseReceiptReferences(entry).map((ref) => ref.criterion))]));
    const activeCases = new Set(keys?.rows.filter((row) => !row.held).map((row) => row.caseId));
    for (const [caseId, refs] of Object.entries(privateInputs.data)) {
      if (!form || !activeCases.has(caseId) || Object.entries(refs).some(([id, value]) =>
        !caseChecks.get(caseId)?.has(id) || declared.get(id) !== referenceGraderKind[value.kind])) {
        problems.push(`Case ${caseId}: a protected reference needs a matching declared diagnostic in this case’s coverage.`);
      }
    }
  }
  if (problems.length) throw coverageError(problems);
  const revision = await tx.approvedTaskRecord.count({
    where: { taskInstanceId: record.taskInstanceId, seq: { lte: record.seq } },
  });
  const pins = object(record.output).pins as TaskPinsV2 | undefined;
  const submission = form ? null : await tx.taskSubmission.findFirst({
    where: { taskInstanceId: record.taskInstanceId, clientId: record.clientId },
    orderBy: { version: 'desc' },
    select: { policySnapshotId: true },
  });
  const policy = submission?.policySnapshotId ? await tx.taskPolicySnapshot.findFirst({
    where: { id: submission.policySnapshotId, taskInstanceId: record.taskInstanceId, clientId: record.clientId },
    select: { id: true, version: true, digest: true },
  }) : null;
  const environment = pins?.environment ? `${pins.environment.id}@${pins.environment.version}` : draft.environment_version ?? null;
  if (pins?.environment && draft.environment_version && draft.environment_version !== environment) {
    throw coverageError(['The recorded coverage environment differs from the task environment being approved.']);
  }
  const content = {
    schema_id: 'praxis.reporting-coverage.v1' as const,
    project_id: record.projectId,
    task_id: record.taskInstanceId,
    approved_record_id: record.id,
    task_revision: revision,
    template_id: record.templateId,
    template_version: record.templateVersion,
    library: pins?.libraryRevision ?? null,
    ...(policy ? { policy_snapshot: policy } : {}),
    environment_version: environment,
    metrics: coverageOpportunities(draft),
    diagnostics_supported: form !== null || items(sectionValue(record.output, 'S7').criteria).length > 0,
    bindings: draft,
  };
  await tx.benchmarkCoverageApproval.create({
    data: { recordId: record.id, clientId: record.clientId, content: content as Json, sha256: jcsSha256(content),
      ...(privateInputs.success && Object.keys(privateInputs.data).length ? { diagnosticReferences: privateInputs.data as Json } : {}),
    },
  });
  return { diagnostics: form ? draft.diagnostic_checks : [], skillTags: form ? draft.skill_tags : undefined };
}

export async function approvedBenchmarkProtocol(db: Db, scope: Scope, input: BenchmarkProtocolInput) {
  const [record, task] = await Promise.all([
    latestRecord(db, scope),
    db.taskInstance.findFirst({ where: matchTask(scope), select: { status: true, project: { select: { template: { select: { anvilSpec: true } } } } } }),
  ]);
  if (!task) throw notFound('Authoring task not found');
  if (isStudioTemplateV3(task.project.template)) throw new AppError(409, 'STUDIO_PROTOCOL_READ_ONLY', 'Use the immutable metric protocol bound by the Studio release.');
  const approved = record?.benchmarkCoverage;
  if (!approved || task.status !== 'ACCEPTED')
    throw new AppError(409, 'BENCHMARK_COVERAGE_NOT_APPROVED', 'Approve the current task and its benchmark coverage before building a suite protocol.');
  const content = object(approved.content);
  const draft = parseDraft(content.bindings);
  if (content.environment_version !== input.environment_version)
    throw coverageError(['Use the exact environment release recorded with the approved coverage.']);
  if (!content.diagnostics_supported && draft.diagnostic_checks.length) {
    throw coverageError(['This task has no supported private rubric for new reporting diagnostics. Use qualified existing receipts.']);
  }
  const revision = content.task_revision;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 1)
    throw new AppError(409, 'BENCHMARK_COVERAGE_NOT_APPROVED', 'The approved task has no usable content revision.');
  return buildBenchmarkProtocol(draft, input, { taskId: scope.taskId, revision, coverageSha256: approved.sha256 });
}
