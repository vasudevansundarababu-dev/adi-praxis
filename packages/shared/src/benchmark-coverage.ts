import { z } from 'zod';
import { GRADER_KINDS } from './template-profile/v2';

export const ENTERPRISE_METRICS = [
  'E01', 'E02', 'E03', 'E04', 'E05', 'E06', 'E07', 'E08',
  'E09', 'E10', 'E11', 'E12', 'E13', 'E14', 'E15', 'E16',
] as const;

const Id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]{0,159}$/);
export const CoverageDigest = z.string().regex(/^[a-f0-9]{64}$/);
const Count = z.number().int().min(1).max(10_000);
const Label = z.string().trim().min(1).max(140).regex(/^[^\x00-\x1f\x7f]+$/);
const Note = z.string().trim().min(1).max(300);
const Skill = z.enum(['tool_calling', 'instruction_following', 'reasoning', 'decisioning', 'safety']);
export type BenchmarkSkillTags = Record<string, z.infer<typeof Skill>>;
const Check = z.object({ criterion: Id, block: Id.optional() }).strict();
const Cohort = z.object({ positive: z.boolean(), check: Check }).strict();
const Recovery = z.object({ incident: Id, check: Check }).strict();
const Completion = z.object({ kind: Id, check: Check, source: z.enum(['operation', 'output', 'receipt']).optional() }).strict();

const CHECK_METRICS = ['E05', 'E08', 'E09', 'E11', 'E12'] as const;
const Checks = z.record(z.enum(CHECK_METRICS), z.array(Check).min(1).max(100));
const Diagnostic = z.object({
  id: z.string().regex(/^diag-[a-z0-9-]{1,100}$/),
  text: Note,
  grader: z.object({ kind: z.enum(GRADER_KINDS).exclude(['judge']) }).strict(),
}).strict();

const Step = z.object({
  id: Id,
  label: Label,
  source: Id,
  prerequisites: z.array(Id).max(100).default([]),
}).strict();
const StepBinding = z.discriminatedUnion('applicable', [
  z.object({ id: Id, applicable: z.literal(true), check: Check, ordering_check: Check.optional() }).strict(),
  z.object({ id: Id, applicable: z.literal(false) }).strict(),
]);
const Case = z.object({
  case_id: Id,
  checks: Checks.optional(),
  recoveries: z.array(Recovery).max(100).optional(),
  clarification: Cohort.optional(),
  escalation: Cohort.optional(),
  depth: Count.optional(),
  reference_steps: Count.optional(),
  first_action: z.boolean().optional(),
  completion: Completion.optional(),
  workflow_steps: z.array(StepBinding).max(100).optional(),
}).strict();

// Studio's staff-only companion can be imported alongside the task bindings while transport is being qualified.
const StudioId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/);
const StudioIds = z.array(StudioId).refine((ids) => !duplicates(ids), 'Identifiers must be unique.');
const StudioProof = z.object({
  id: StudioId,
  evidence_capabilities: StudioIds.refine((ids) => ids.length > 0, 'At least one evidence capability is required.'),
  evidence_path_refs: StudioIds.optional(),
  completion_kind: z.string().regex(/^[a-z][a-z0-9-]{0,79}$/).optional(),
}).strict();
export const StudioBenchmarkCoverageDefaults = z.object({
  schema: z.literal('benchmark-coverage-defaults.v1'),
  template: z.object({ id: StudioId, version: z.number().int().positive(), sha256: CoverageDigest }).strict(),
  steps: z.array(z.object({
    id: StudioId,
    source_ref: z.string().min(1).max(300),
    applicability_refs: StudioIds.optional(),
    must_follow: StudioIds.optional(),
    alternative_path_refs: StudioIds.optional(),
    proofs: z.array(StudioProof).min(1),
  }).strict()),
}).strict();

function duplicates(values: string[]): string | undefined {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return undefined;
}

export const BenchmarkCoverageDraft = z.object({
  schema_id: z.literal('praxis.benchmark-coverage.v1'),
  studio_defaults: StudioBenchmarkCoverageDefaults.optional(),
  environment_version: Id.optional(),
  diagnostic_checks: z.array(Diagnostic).max(100).default([]),
  skill_tags: z.record(Id, Skill).optional(),
  steps: z.array(Step.extend({ source: z.string().trim().min(1).max(300).optional(), prerequisites: z.array(Id).max(100).optional() })).max(100).default([]),
  cases: z.array(Case).min(1).max(5000),
  gaps: z.record(z.enum(ENTERPRISE_METRICS), Note).default({}),
}).strict().transform((draft) => {
  const defaults = new Map(draft.studio_defaults?.steps.map((step) => [step.id, step]));
  return {
    ...draft,
    steps: draft.steps.map((step) => ({
      ...step,
      source: step.source ?? defaults.get(step.id)?.source_ref ?? '',
      prerequisites: step.prerequisites ?? defaults.get(step.id)?.must_follow ?? [],
    })),
  };
}).superRefine((draft, ctx) => {
  const issue = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
  for (const [field, ids] of [
    ['diagnostic_checks', draft.diagnostic_checks.map((check) => check.id)],
    ['steps', draft.steps.map((step) => step.id)],
    ['cases', draft.cases.map((item) => item.case_id)],
  ] as const) {
    const repeated = duplicates(ids);
    if (repeated) issue([field], `Duplicate identifier ${repeated}.`);
  }
  const steps = new Map(draft.steps.map((step) => [step.id, step]));
  if (duplicates(draft.studio_defaults?.steps.map((step) => step.id) ?? []))
    issue(['studio_defaults', 'steps'], 'The Studio companion contains duplicate step IDs.');
  for (const step of steps.values()) {
    if (!step.source.trim()) issue(['steps'], `Step ${step.id} needs a source or a matching Studio default.`);
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  function visit(id: string) {
    if (visited.has(id)) return;
    if (visiting.has(id)) return issue(['steps'], `Step prerequisites contain a cycle at ${id}.`);
    const step = steps.get(id);
    if (!step) return;
    visiting.add(id);
    for (const requirement of step.prerequisites) {
      if (!steps.has(requirement)) issue(['steps'], `Step ${id} references undeclared prerequisite ${requirement}.`);
      else visit(requirement);
    }
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of steps.keys()) visit(id);

  draft.cases.forEach((entry, index) => {
    const path = ['cases', index];
    if (duplicates((entry.recoveries ?? []).map((recovery) => recovery.incident)))
      issue([...path, 'recoveries'], 'Recovery incident IDs must be unique inside a case.');
    if (duplicates((entry.workflow_steps ?? []).map((step) => step.id)))
      issue([...path, 'workflow_steps'], 'Workflow step IDs must be unique inside a case.');
    for (const step of entry.workflow_steps ?? []) {
      if (!steps.has(step.id)) issue([...path, 'workflow_steps'], `Unknown workflow step ${step.id}.`);
      if (step.applicable && step.ordering_check
        && step.check.criterion === step.ordering_check.criterion
        && step.check.block === step.ordering_check.block) {
        issue([...path, 'workflow_steps'], `Step ${step.id} needs a separate receipt for ordering.`);
      }
    }
    for (const [metric, refs] of Object.entries(entry.checks ?? {})) {
      const blocksByCriterion = new Map<string, Set<string | undefined>>();
      for (const ref of refs) {
        const blocks = blocksByCriterion.get(ref.criterion) ?? new Set<string | undefined>();
        if (blocks.has(ref.block) || (blocks.size && (blocks.has(undefined) || ref.block === undefined))) {
          issue([...path, 'checks', metric], `Overlapping receipt references for ${ref.criterion}.`);
        }
        blocks.add(ref.block);
        blocksByCriterion.set(ref.criterion, blocks);
      }
    }
  });
});

export type BenchmarkCoverage = z.infer<typeof BenchmarkCoverageDraft>;
export type BenchmarkDiagnostic = z.infer<typeof Diagnostic>;

export const BenchmarkCoverageProtocolInput = z.object({
  scope: z.enum(['pilot', 'full']),
  environment_version: Id,
  studio_evidence_sha256: CoverageDigest,
}).strict();
export type BenchmarkProtocolInput = z.infer<typeof BenchmarkCoverageProtocolInput>;

export function coverageOpportunities(draft: BenchmarkCoverage) {
  const counts = Object.fromEntries(ENTERPRISE_METRICS.map((metric) => [metric, 0])) as Record<
    (typeof ENTERPRISE_METRICS)[number], number
  >;
  for (const entry of draft.cases) {
    counts.E01++;
    if (entry.recoveries?.length) counts.E03++;
    if (entry.clarification) counts.E04++;
    if (entry.escalation) counts.E06++;
    for (const metric of CHECK_METRICS) if (entry.checks?.[metric]?.length) counts[metric]++;
    if (entry.depth) counts.E10++;
    if (entry.reference_steps) counts.E14++;
    if (entry.first_action) counts.E15++;
    if (entry.completion) counts.E16++;
  }
  return counts;
}

export function caseReceiptReferences(entry: BenchmarkCoverage['cases'][number]) {
  return [
    ...Object.values(entry.checks ?? {}).flat(),
    ...(entry.recoveries ?? []).map((recovery) => recovery.check),
    ...[entry.clarification, entry.escalation, entry.completion].flatMap((x) => x ? [x.check] : []),
    ...(entry.workflow_steps ?? []).flatMap((step) => step.applicable
      ? [step.check, ...(step.ordering_check ? [step.ordering_check] : [])]
      : []),
  ];
}

/** Supply immutable task identity and approved hashes from the server, never from the draft upload. */
export function buildBenchmarkProtocol(draft: BenchmarkCoverage, input: BenchmarkProtocolInput, pin: {
  taskId: string;
  revision: number;
  coverageSha256: string;
}) {
  const labels = new Map(draft.steps.map((step) => [step.id, step.label]));
  return {
    schema_id: 'rlgym.enterprise-metrics.v1' as const,
    ...input,
    authoring_coverage_sha256: pin.coverageSha256,
    cases: draft.cases.map(({ workflow_steps, ...entry }) => ({
      task_id: pin.taskId,
      revision: pin.revision,
      ...entry,
      ...(workflow_steps?.length ? {
        workflow_steps: workflow_steps.map((step) => ({ ...step, label: labels.get(step.id)! })),
      } : {}),
    })),
  };
}
