import { z } from 'zod';
import { canonicalJson } from '../workflow-graph/projection';
import { FIELD_TYPES, TemplateProfileFieldSchema, type TemplateProfileField } from './schema';
import { PROFILE_PARTS } from './v2-content';

/**
 * TemplateProfile v2: sections chosen by the template (E-021, approved by the owner 30 Nov 2026: "approve both, start
 * building AML UC1, 2, 3 and 4"). A template declares any number of sections, each with a **kind** (what it is, from one
 * fixed, versioned list) and a **level** (who fills it: the designer in Studio, the PM or Admin once per project, or the
 * author per task). Authoring builds the project's setup tabs from the project-level sections and the task form from the
 * task-level sections, in the template's order, with one screen and one check set per kind. A profile is data; a new
 * template or a changed layout needs no code. Only a genuinely new kind does (built once, then usable by every template).
 *
 * The S1–S8 profile (`praxis.template_profile.v1`) is unchanged: KYC and every existing form keep their path.
 */
export const PROFILE_V2_SCHEMA_VERSION = 'praxis.template_profile.v2' as const;

/** The kind list Studio owns (contracts-e022 §12, `section_kinds` v1). A new kind is a new list version. */
export const SECTION_KINDS_VERSION = 'adi.section-kinds.v1' as const;
/**
 * A2 §1 (UC1, 1 Dec 2026): `adi.section-kinds.v2` adds `regulations` (the regulations library) and `table` (rows under
 * columns the family defines, such as an escalation matrix). Studio sends v2 only for a form that uses either; a form
 * that uses neither stays on v1.
 */
export const SECTION_KINDS_VERSION_V2 = 'adi.section-kinds.v2' as const;
export const SECTION_KINDS = ['task', 'facts', 'inputs', 'tools', 'rules', 'sop', 'procedure', 'constraints', 'handoffs', 'output', 'cases', 'rubric', 'safety', 'profile', 'provenance', 'regulations', 'table'] as const;
export type SectionKind = (typeof SECTION_KINDS)[number];
/** The kinds only `adi.section-kinds.v2` has; both are project-level only. */
export const SECTION_KINDS_V2_ONLY: readonly SectionKind[] = ['regulations', 'table'];
/** A2 §1: the column types a table may use. */
export const TABLE_COLUMN_TYPES = ['text', 'long_text', 'number', 'date', 'pick_list'] as const;
export const SECTION_LEVELS = ['template', 'project', 'task'] as const;
export type SectionLevel = (typeof SECTION_LEVELS)[number];

/**
 * Where Authoring has a built-in screen for a kind (E-021 §3.3). Any other kind at a level is filled through its
 * declared fields, rendered generically, so a template may use it without code.
 * - project: rules (the policy library), sop (the SOP library), profile (bank profiles), inputs (bind the environment
 *   and dataset versions), rubric (the rubric defaults within the declared scale), regulations (the regulations library)
 *   and table (rows under the section's fields as columns);
 * - task: facts (the bank profile plus the declared fields), sop (primary and conditional SOP links), procedure (decision
 *   points), cases (test cases with hidden keys), rubric (criteria in the declared scale) and rules ("Applicable rules":
 *   published rules picked for the task, each with its applicability, rationale and exceptions).
 */
export const BUILT_IN_SCREENS: Record<'project' | 'task', readonly SectionKind[]> = {
  project: ['rules', 'sop', 'profile', 'inputs', 'rubric', 'regulations', 'table'],
  task: ['facts', 'sop', 'procedure', 'cases', 'rubric', 'rules'],
};
export const hasBuiltInScreen = (kind: SectionKind, level: SectionLevel) => level !== 'template' && BUILT_IN_SCREENS[level].includes(kind);

/** Plain-language names of the kinds (help text, E-012 §6 style: every new term explained). */
export const SECTION_KIND_HELP: Record<SectionKind, string> = {
  task: 'What the agent is asked to do. The agent sees it first.',
  facts: 'The facts that pick the case and the rules: for example the bank entity, the case date and the scenario version.',
  inputs: 'The data the task works on. At project level: the Studio-released environment and dataset versions this project uses.',
  tools: 'The systems the agent may use, from the environment’s tool catalog.',
  rules: 'In the project: the bank’s rules, approved and published as a library revision. In a task: the published rules that apply to it, each with its applicability, rationale and any exceptions.',
  sop: 'Standard operating procedures. In the project: the bank’s versioned SOP documents. In a task: the primary SOP it follows and the conditional SOPs it may switch to.',
  procedure: 'The steps the agent follows, with decision points: step, the rule that decides it, the conditional SOP it leads to, and what to record.',
  constraints: 'What the agent may not do, and hard limits. A tool refuses and records the attempt.',
  handoffs: 'Routes to other teams: the packet, the receiving owner and the receipt (accepted, rejected or not confirmed).',
  output: 'The final answer the agent gives: its fields and allowed values.',
  cases: 'Test cases: each is a base fixture with one change, a hidden expected outcome and, where it matters, the expected order of tool events.',
  rubric: 'How a run is scored: criteria with points in the template’s declared scale, a pass mark and critical failures.',
  safety: 'Trust and safety: what must never happen, such as tipping-off or unauthorised disclosure.',
  profile: 'A bank entity’s operating settings: time zone, calendar, queues with backups, acknowledgement targets, due times and who may do what.',
  provenance: 'Who wrote and reviewed the task, and the versions it was written against.',
  regulations: 'The regulations behind the bank’s rules: each with its citation, jurisdiction, version, when it takes effect, issuer and source, held in full text or by reference. Bank rules can say which regulation they implement.',
  table: 'A table with fixed columns, such as an escalation matrix: the project’s rows, saved as versions and confirmed. The first column is each row’s key.',
};

/** The grader kinds of the RL Gym (E-022 §4). A rubric criterion names one. */
export const GRADER_KINDS = ['field_match', 'rule_engine', 'trace', 'state', 'evidence', 'rules_cited', 'judge', 'code_verifier'] as const;
export type GraderKind = (typeof GRADER_KINDS)[number];

/**
 * D-197 (E-032, the coordinator for the owner, 3 Dec 2026): what a grader kind checks, in the expert's words, shown beside
 * a criterion the author grades with it (the SME's Rubric tab, the reviewer's read view). A criterion the template checks
 * itself shows the template's own summary instead. Only kinds whose meaning has been settled are listed.
 */
export const GRADER_KIND_HELP: Partial<Record<GraderKind, string>> = {
  evidence: 'Found the data: the decisive records were returned by a query or screen before the answer, and before declaring a gap the agent searched where the missing record would be.',
};
/** The help for a grader kind, or null (an unknown or unchosen kind has none). */
export const graderKindHelp = (kind: unknown): string | null =>
  typeof kind === 'string' && Object.prototype.hasOwnProperty.call(GRADER_KIND_HELP, kind) ? (GRADER_KIND_HELP[kind as GraderKind] ?? null) : null;

/**
 * contracts-e022 addendum A1 (agreed 1 Dec 2026 by Studio, the RL Gym and Authoring, on the owner's R-19 decision "Both:
 * (b) now, build (a)"): a template's critical failure may carry the check that grades it. Studio writes it at release,
 * summary included; the RL Gym's grader-kinds framework owns the params vocabulary. Authoring stores it as given, carries
 * it into every approved rubric untouched and shows its summary verbatim. It never reads params. Its kind is any RL Gym
 * grader kind the template grades with (A1 §4): UC2–UC4 use trace and field_match, and a mode in another kind (the RL
 * Gym's UC1 proposal: evidence, state) needs no change here.
 */
/** A1 §1: a check's params are at most 8 KB as canonical JSON (RFC 8785, UTF-8 bytes). */
export const CONTROL_CHECK_PARAMS_MAX_BYTES = 8192;
const jcsBytes = (v: unknown) => {
  try {
    return new TextEncoder().encode(canonicalJson(v)).length;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
};
export const ControlCheck = z
  .object({
    kind: z.enum(GRADER_KINDS),
    params: z
      .record(z.string(), z.unknown())
      .refine((p) => Object.keys(p).length > 0, 'params must not be empty')
      .refine((p) => jcsBytes(p) <= CONTROL_CHECK_PARAMS_MAX_BYTES, `params must be at most ${CONTROL_CHECK_PARAMS_MAX_BYTES} bytes as canonical JSON`),
    // Shown verbatim, so never trimmed or rewritten.
    summary: z.string().min(1).max(300).refine((s) => s.trim().length > 0, 'summary must not be blank'),
  })
  .strict();
export type ControlCheck = z.infer<typeof ControlCheck>;

/** A critical failure the template always applies: any one fails the case whatever the points. */
export const CriticalFailureDef = z.object({ id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/), text: z.string().trim().min(1).max(300), check: ControlCheck.optional() }).strict();
export type CriticalFailureDef = z.infer<typeof CriticalFailureDef>;

/**
 * D-191 (D-220, the C1 trigger checks contract, 2 Dec 2026): a rubric criterion the template checks itself, as A1 does for
 * a control: `{id, check {kind, params, summary}}` in `declaredScale.criterionChecks`. Studio writes it at release. The
 * task rubric's criterion with that id is graded by it under `<kind>-<id in lower case>` (C1: field_match-c1), so the
 * author picks nothing; Authoring stores it as given and never copies it onto the rubric. A field_match check's
 * `fields[].from_key` "outputs.<field>" names the output-contract fields each case's key gives (`expected.outputs`).
 */
export const CriterionCheckDef = z.object({ id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/), check: ControlCheck }).strict();
export type CriterionCheckDef = z.infer<typeof CriterionCheckDef>;

/** A1 §3: the criterion a checked control is bound under: `<kind>-<control id in lower case>` (e.g. trace-cf1). */
export const controlCriterion = (kind: string, id: string) => `${kind}-${id.toLowerCase()}`;
/** The template's own critical failure with this id (ids compare case-insensitively), or null. */
export const templateControlOf = (scale: { criticalFailures: CriticalFailureDef[] } | null | undefined, id: unknown): CriticalFailureDef | null =>
  typeof id === 'string' && id ? (scale?.criticalFailures.find((c) => c.id.toLowerCase() === id.toLowerCase()) ?? null) : null;
/** D-191: the template's check of the rubric criterion with this id (ids compare case-insensitively), or null. */
export const templateCriterionCheckOf = (scale: { criterionChecks?: CriterionCheckDef[] } | null | undefined, id: unknown): CriterionCheckDef | null =>
  typeof id === 'string' && id ? (scale?.criterionChecks?.find((c) => c.id.toLowerCase() === id.toLowerCase()) ?? null) : null;
/** A1 §4: the template sets every critical failure and how each is checked, so a task adds none of its own. */
export const controlsAllChecked = (scale: { criticalFailures: { check?: unknown }[] } | null | undefined) => !!scale && scale.criticalFailures.length > 0 && scale.criticalFailures.every((c) => !!c.check);

/**
 * The template's declared scale (E-009 §3.3; contracts-e022 §1, agreed with the RL Gym and Studio on 30 Nov 2026).
 * - all_or_zero: a criterion scores its points or nothing (criteria may differ in points unless `pointsEach` is set);
 * - anchored: a criterion scores one of exactly three anchored levels, the top one at its points.
 * There is no fractional "weighted" kind: no RL Gym grader returns a fraction.
 */
export const DeclaredScale = z
  .object({
    kind: z.enum(['all_or_zero', 'anchored']),
    /** Exact number of criteria per task, when the scale fixes it (AML: 4). */
    criteria: z.number().int().min(1).max(50).optional(),
    /** Points of every criterion, when the scale fixes it (AML: 25). */
    pointsEach: z.number().positive().max(1000).optional(),
    total: z.number().positive().max(1000),
    passMark: z.number().min(0).max(1000),
    /** Critical failures the template always applies. A plain text is numbered CF1, CF2… in order. Each may carry its check (A1). */
    criticalFailures: z
      .array(z.union([z.string().trim().min(1).max(300), CriticalFailureDef]))
      .max(50)
      .default([])
      .transform((list): CriticalFailureDef[] => list.map((c, i) => (typeof c === 'string' ? { id: `CF${i + 1}`, text: c } : c))),
    /** D-191: rubric criteria the template checks itself (C1: the trigger result and the trigger checks). */
    criterionChecks: z.array(CriterionCheckDef).max(50).optional(),
  })
  .strict();
export type DeclaredScale = z.infer<typeof DeclaredScale>;

export const ProfileSectionV2 = z
  .object({
    /** Stable key (lower snake case). Content moves between template versions by key and kind. */
    key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/, 'lower_snake_case, up to 40 characters'),
    title: z.string().trim().min(1).max(100),
    kind: z.enum(SECTION_KINDS),
    level: z.enum(SECTION_LEVELS),
    help: z.string().max(4000).optional(),
    fields: z.array(TemplateProfileFieldSchema).max(60).default([]),
    /** Template-level sections only: the designer's content (read-only in Authoring; agent-visible fields reach the agent). */
    content: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type ProfileSectionV2 = z.infer<typeof ProfileSectionV2>;

export const HandoffDef = z
  .object({
    id: z.string().regex(/^[A-Z][A-Z0-9-]{0,19}$/),
    route: z.string().trim().min(1).max(200),
    receivingOwner: z.string().trim().min(1).max(200),
    packetFields: z.array(z.string().trim().min(1).max(100)).max(50).default([]),
    receipts: z.array(z.string().trim().min(1).max(50)).max(10).default(['accepted', 'rejected', 'unconfirmed']),
  })
  .strict();

export const TemplateProfileV2Schema = z
  .object({
    schemaVersion: z.literal(PROFILE_V2_SCHEMA_VERSION),
    sectionKinds: z.enum([SECTION_KINDS_VERSION, SECTION_KINDS_VERSION_V2]).default(SECTION_KINDS_VERSION),
    profileId: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/),
    version: z.number().int().positive(),
    /** The workflow (template) name in Authoring; matched case-insensitively. */
    catalogWorkflowName: z.string().trim().min(1).max(200),
    /** The template's key in Studio (e.g. AML-UC2). */
    templateId: z.string().trim().min(1).max(100),
    agentMode: z.enum(['SINGLE', 'MULTI']),
    /** `<section key>.<field key>` of a task-level text field: the task's title. */
    titleField: z.string().regex(/^[a-z][a-z0-9_]{0,39}\.[A-Za-z][A-Za-z0-9_]*$/),
    sections: z.array(ProfileSectionV2).min(1).max(30),
    declaredScale: DeclaredScale.optional(),
    /** Grader kinds a criterion may name (default: all). */
    graderKinds: z.array(z.enum(GRADER_KINDS)).min(1).max(GRADER_KINDS.length).optional(),
    /** JSON Schema of the final output (Studio's output contract); a case's expected decision is checked against it. */
    outputContract: z.record(z.string(), z.unknown()).optional(),
    handoffs: z.array(HandoffDef).max(20).optional(),
    /**
     * contracts-e022 draft 3 §1: the operations the template's role may not perform. The environment refuses each one
     * (it answers `denied` and records the attempt); the activation sends this list as `refuse`. Each is a declared tool.
     */
    authority: z.array(z.object({ operationId: z.string().min(1).max(200), reason: z.string().trim().min(1).max(500) }).strict()).max(200).optional(),
  })
  .strict();
export type TemplateProfileV2 = z.infer<typeof TemplateProfileV2Schema>;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * D-191: the key fields a field_match check's params compare: each `fields[]` entry (or the one-field form) whose
 * `from_key` is `outputs.<field>`. Other keys (decision, evidence) are the case's own expected values. Pure.
 */
export function checkKeyFields(params: unknown): { field: string; compare: string; idField?: string; match?: string[] }[] {
  if (!isObj(params)) return [];
  const entries = Array.isArray(params.fields) ? params.fields : typeof params.field === 'string' ? [params] : [];
  const out: { field: string; compare: string; idField?: string; match?: string[] }[] = [];
  for (const e of entries) {
    if (!isObj(e) || typeof e.from_key !== 'string') continue;
    const m = /^outputs\.([A-Za-z_][A-Za-z0-9_]*)$/.exec(e.from_key);
    if (!m || out.some((x) => x.field === m[1])) continue;
    const match = Array.isArray(e.match) ? e.match.filter((x): x is string => typeof x === 'string') : undefined;
    out.push({ field: m[1]!, compare: typeof e.compare === 'string' ? e.compare : 'exact', ...(typeof e.id_field === 'string' ? { idField: e.id_field } : {}), ...(match ? { match } : {}) });
  }
  return out;
}

/** True when a form declares the v2 shape (sections by kind). */
export const isProfileV2 = (raw: unknown): boolean => isObj(raw) && raw.schemaVersion === PROFILE_V2_SCHEMA_VERSION;

/**
 * Studio writes field visibility `actor`; Authoring's word is `author_and_agent`. Normalised (at every depth) before the
 * form is checked or stored, so a stored form never carries the alias. Returns a copy; anything else is unchanged.
 */
export function normaliseProfileV2(raw: unknown): unknown {
  if (!isObj(raw) || !Array.isArray(raw.sections)) return raw;
  const fix = (fields: unknown): unknown =>
    Array.isArray(fields)
      ? fields.map((f) => (isObj(f) ? { ...f, ...(f.visibility === 'actor' ? { visibility: 'author_and_agent' } : {}), ...(Array.isArray(f.itemFields) ? { itemFields: fix(f.itemFields) } : {}) } : f))
      : fields;
  return { ...raw, sections: raw.sections.map((s) => (isObj(s) && Array.isArray(s.fields) ? { ...s, fields: fix(s.fields) } : s)) };
}

const KNOWN_TYPES = new Set<string>(FIELD_TYPES);
function unknownFieldTypes(raw: unknown): string[] {
  const out: string[] = [];
  const walk = (fields: unknown, path: string) => {
    if (!Array.isArray(fields)) return;
    fields.forEach((f, i) => {
      if (!isObj(f)) return;
      if (typeof f.type === 'string' && !KNOWN_TYPES.has(f.type)) out.push(`${path}[${i}] (${String(f.key)}): unsupported field type "${f.type}"`);
      walk(f.itemFields, `${path}[${i}].itemFields`);
    });
  };
  if (isObj(raw) && Array.isArray(raw.sections)) raw.sections.forEach((s, i) => isObj(s) && walk(s.fields, `sections[${i}].fields`));
  return out;
}

/** Singletons: one section per built-in screen and level (two SOP libraries in one project would be ambiguous). */
const SINGLETONS: [SectionKind, SectionLevel][] = [
  ['rules', 'project'],
  ['sop', 'project'],
  ['profile', 'project'],
  ['inputs', 'project'],
  ['rubric', 'project'],
  ['facts', 'task'],
  ['sop', 'task'],
  ['procedure', 'task'],
  ['cases', 'task'],
  ['rubric', 'task'],
  ['regulations', 'project'],
  ['rules', 'task'],
];

/**
 * Problem lines for schema issues. A value that may be given two ways (a critical failure as plain text or as an object)
 * is reported as the way it was given: D-167, so a wrong check names its field instead of "Invalid input".
 */
function issueLines(issues: readonly z.ZodIssue[]): string[] {
  return issues.flatMap((i) => {
    if (i.code === 'invalid_union') {
      const fitting = i.unionErrors.filter((e) => !e.issues.every((x) => x.code === 'invalid_type' && x.path.length === i.path.length));
      if (fitting.length === 1) return issueLines(fitting[0]!.issues);
    }
    return [`${i.path.join('.') || 'profile'}: ${i.message}`];
  });
}

/** Every reason a v2 form cannot be registered (empty = registrable). Pure. */
export function checkProfileV2(given: unknown): string[] {
  const raw = normaliseProfileV2(given);
  const types = unknownFieldTypes(raw);
  if (types.length) return types;
  const parsed = TemplateProfileV2Schema.safeParse(raw);
  if (!parsed.success) return issueLines(parsed.error.issues);
  const p = parsed.data;
  const out: string[] = [];
  const keys = new Set<string>();
  for (const s of p.sections) {
    if (keys.has(s.key)) out.push(`sections.${s.key}: duplicate section key`);
    keys.add(s.key);
    const fieldKeys = new Set<string>();
    for (const f of s.fields) {
      if (fieldKeys.has(f.key)) out.push(`${s.key}.${f.key}: duplicate field key`);
      fieldKeys.add(f.key);
    }
    if (s.content !== undefined && s.level !== 'template') out.push(`${s.key}: only a template-level section carries the designer's content`);
    if (s.level !== 'template' && !hasBuiltInScreen(s.kind, s.level) && !s.fields.length) out.push(`${s.key}: a ${s.level}-level "${s.kind}" section has no built-in screen, so it needs fields`);
    // A2 §1: the two v2 kinds are declared by the v2 list, at project level only; a table's fields are its columns.
    if (SECTION_KINDS_V2_ONLY.includes(s.kind)) {
      if (p.sectionKinds !== SECTION_KINDS_VERSION_V2) out.push(`${s.key}: the "${s.kind}" kind is in ${SECTION_KINDS_VERSION_V2}, so the form declares sectionKinds "${SECTION_KINDS_VERSION_V2}"`);
      if (s.level !== 'project') out.push(`${s.key}: a "${s.kind}" section is project-level only`);
    }
    if (s.kind === 'table' && s.level === 'project') {
      if (!s.fields.length) out.push(`${s.key}: a table's fields are its columns, so it needs at least one`);
      for (const f of s.fields) if (!(TABLE_COLUMN_TYPES as readonly string[]).includes(f.type)) out.push(`${s.key}.${f.key}: a table column is ${TABLE_COLUMN_TYPES.join(', ')} (not ${f.type})`);
    }
    // contracts-e022 §6: a profile is the operating profile; the section's fields only say which of its parts the agent sees.
    if (s.kind === 'profile' && s.level === 'project')
      for (const f of s.fields) if (!PROFILE_PARTS.includes(f.key)) out.push(`${s.key}.${f.key}: not a part of the operating profile (${PROFILE_PARTS.join(', ')}). A profile section’s fields only say which parts the agent sees; other per-project settings go in a project-level section of their own`);
  }
  for (const [kind, level] of SINGLETONS) {
    const n = p.sections.filter((s) => s.kind === kind && s.level === level).length;
    if (n > 1) out.push(`sections: at most one ${level}-level "${kind}" section (found ${n})`);
  }
  const has = (kind: SectionKind, level: SectionLevel) => p.sections.some((s) => s.kind === kind && s.level === level);
  if (!p.sections.some((s) => s.level === 'task')) out.push('sections: a template needs at least one task-level section');
  if (has('sop', 'task') && !has('sop', 'project')) out.push('sections: a task-level "sop" section links the project’s SOPs, so the template needs a project-level "sop" section');
  // D-158: SOPs reach tasks in the project's published library revision, which the library contract publishes only with
  // an approved rule and a fact catalog. Without a rules section the project could never be ready, so it is refused here.
  if (has('sop', 'project') && !has('rules', 'project')) out.push('sections: SOPs are published in the project’s library revision together with its approved rules, so a project-level "sop" section needs a project-level "rules" section');
  if (has('rubric', 'task') && !p.declaredScale) out.push('declaredScale: a task-level rubric needs the template’s declared scale');
  // A2 §1: Applicable rules cites the project's published rules; regulations are published with them in the library revision.
  if (has('rules', 'task') && !has('rules', 'project')) out.push('sections: a task-level "rules" section (Applicable rules) picks the project’s published rules, so the template needs a project-level "rules" section');
  if (has('regulations', 'project') && !has('rules', 'project')) out.push('sections: regulations are published in the project’s library revision together with its approved rules, so a project-level "regulations" section needs a project-level "rules" section');
  // E-021 §3.5 4a: every case starts from a base fixture of the project's bound dataset.
  if (has('cases', 'task') && !has('inputs', 'project')) out.push('sections: a task-level "cases" section starts each case from the project’s dataset, so the template needs a project-level "inputs" section (Environment and data)');
  if (has('rubric', 'project') && !p.declaredScale) out.push('declaredScale: rubric defaults need the template’s declared scale');
  if (p.declaredScale) {
    const d = p.declaredScale;
    if (d.passMark > d.total) out.push(`declaredScale.passMark: ${d.passMark} is above the total ${d.total}`);
    if (d.criteria !== undefined && d.pointsEach !== undefined && Math.abs(d.criteria * d.pointsEach - d.total) > 1e-9) out.push(`declaredScale: ${d.criteria} criteria × ${d.pointsEach} points is not the total ${d.total}`);
    const cf = new Set<string>();
    for (const c of d.criticalFailures) {
      if (cf.has(c.id.toLowerCase())) out.push(`declaredScale.criticalFailures: ${c.id} is used twice`);
      cf.add(c.id.toLowerCase());
      // contracts-e022 addendum A1 §1: a control's check is graded by one of the template's grader kinds.
      if (c.check && p.graderKinds && !p.graderKinds.includes(c.check.kind)) out.push(`declaredScale.criticalFailures: ${c.id} is checked by "${c.check.kind}", which is not one of the template’s grader kinds (${p.graderKinds.join(', ')})`);
    }
    // D-191: a checked criterion is a rubric criterion (never a control), checked once, by one of the template's kinds.
    const checked = new Set<string>();
    for (const c of d.criterionChecks ?? []) {
      if (checked.has(c.id.toLowerCase())) out.push(`declaredScale.criterionChecks: ${c.id} is checked twice`);
      checked.add(c.id.toLowerCase());
      if (cf.has(c.id.toLowerCase())) out.push(`declaredScale.criterionChecks: ${c.id} is a critical failure’s id; a criterion check names a rubric criterion`);
      if (p.graderKinds && !p.graderKinds.includes(c.check.kind)) out.push(`declaredScale.criterionChecks: ${c.id} is checked by "${c.check.kind}", which is not one of the template’s grader kinds (${p.graderKinds.join(', ')})`);
      const props = isObj(p.outputContract) && isObj(p.outputContract.properties) ? p.outputContract.properties : null;
      for (const f of checkKeyFields(c.check.params)) if (props && !(f.field in props)) out.push(`declaredScale.criterionChecks: ${c.id} reads outputs.${f.field} from the key, which is not a field of the output contract`);
    }
  }
  if (p.authority?.length) {
    const tools = templateToolIds(p);
    const seen = new Set<string>();
    p.authority.forEach((a, i) => {
      if (seen.has(a.operationId)) out.push(`authority[${i}]: ${a.operationId} is listed twice`);
      seen.add(a.operationId);
      if (!tools?.includes(a.operationId)) out.push(`authority[${i}]: ${a.operationId} is not one of the template’s tools (its template-level tools section)`);
    });
  }
  if (p.handoffs?.length) {
    const ids = new Set<string>();
    for (const h of p.handoffs) {
      if (ids.has(h.id)) out.push(`handoffs.${h.id}: duplicate handoff id`);
      ids.add(h.id);
    }
  }
  const [tk, tf] = p.titleField.split('.');
  const ts = p.sections.find((s) => s.key === tk);
  const field = ts?.fields.find((f) => f.key === tf);
  if (!ts || ts.level !== 'task') out.push(`titleField: "${p.titleField}" must name a field of a task-level section`);
  else if (!field || (field.type !== 'text' && field.type !== 'long_text')) out.push(`titleField: "${p.titleField}" must be a text field`);
  else if (field.required !== true) out.push(`titleField: "${p.titleField}" must be required`);
  // Conditions name `<section>.<field>` of the same form (or a sibling key inside a repeated item).
  const top = new Set(p.sections.flatMap((s) => s.fields.map((f) => `${s.key}.${f.key}`)));
  const walk = (fields: TemplateProfileField[], path: string, siblings: Set<string> | null) => {
    for (const f of fields) {
      const rule = f.required;
      if (rule && typeof rule === 'object')
        for (const c of [...rule.anyOf, ...(rule.unless ?? [])]) {
          const ok = c.field.includes('.') ? top.has(c.field) : !!siblings?.has(c.field);
          if (!ok) out.push(`${path}.${f.key}: condition names unknown field "${c.field}"`);
        }
      if (f.itemFields?.length) walk(f.itemFields as TemplateProfileField[], `${path}.${f.key}`, new Set(f.itemFields.map((x) => x.key)));
    }
  };
  for (const s of p.sections) walk(s.fields, s.key, null);
  return out;
}

export const projectSectionsOf = (p: TemplateProfileV2) => p.sections.filter((s) => s.level === 'project');
export const taskSectionsOf = (p: TemplateProfileV2) => p.sections.filter((s) => s.level === 'task');
export const templateSectionsOf = (p: TemplateProfileV2) => p.sections.filter((s) => s.level === 'template');
export const sectionOf = (p: TemplateProfileV2, kind: SectionKind, level: SectionLevel) => p.sections.find((s) => s.kind === kind && s.level === level) ?? null;

// ───────────────────────── registry (uploaded v2 forms) ─────────────────────────

const byIdV2 = new Map<string, TemplateProfileV2>();
const workflowKey = (name: string) => name.trim().toLowerCase();

/** Registers a v2 form by ID (forms are append-only by ID). Returns the problems when it is not registrable. */
export function registerProfileV2(given: unknown): { ok: true; profile: TemplateProfileV2 } | { ok: false; problems: string[] } {
  const raw = normaliseProfileV2(given);
  const problems = checkProfileV2(raw);
  if (problems.length) return { ok: false, problems };
  const profile = TemplateProfileV2Schema.parse(raw);
  byIdV2.set(profile.profileId, profile);
  return { ok: true, profile };
}

export const profileV2ById = (id: string): TemplateProfileV2 | undefined => byIdV2.get(id);

/** The v2 form of a template version, or null when the version uses a v1 form (or none). */
export function profileV2ForTemplate(t: { workflowName: string; profileId?: string | null }): TemplateProfileV2 | null {
  if (!t.profileId) return null;
  const p = byIdV2.get(t.profileId);
  if (!p || workflowKey(p.catalogWorkflowName) !== workflowKey(t.workflowName)) return null;
  return p;
}

/**
 * The tool ids the template declares (its template-level "tools" sections): the options of their pick-list and
 * multi-select fields, and those fields' values in the designer's content. Case events and scripted responses must name
 * one of them, and the template's execution must describe each one. Null when the template declares no tools.
 */
export function templateToolIds(p: Pick<TemplateProfileV2, 'sections'>): string[] | null {
  const ids = new Set<string>();
  for (const s of p.sections.filter((x) => x.kind === 'tools' && x.level === 'template')) {
    for (const f of s.fields) {
      if (f.type !== 'pick_list' && f.type !== 'multi_select') continue;
      for (const o of f.options ?? []) ids.add(o.value);
      const v = s.content?.[f.key];
      for (const x of Array.isArray(v) ? v : [v]) if (typeof x === 'string' && x) ids.add(x);
    }
  }
  return ids.size ? [...ids].sort() : null;
}

/** True when the template's output contract declares a `decision` field (then every case's expected decision is required). */
export function declaresDecision(p: Pick<TemplateProfileV2, 'outputContract'>): boolean {
  const props = (p.outputContract as { properties?: Record<string, unknown> } | undefined)?.properties;
  return !!props && Object.hasOwn(props, 'decision');
}
