import { isEmpty, itemFieldsOf, sectionFieldProblems } from './helpers';
import type { TemplateProfileField } from './schema';
import { caseKeyOutputFields, caseOutputProblems, keyOutputFields, type CaseScenario } from './criterion-checks';
import { caseClockLocal, caseScriptV2Problems, profileTimeZone, type CaseScriptsView, type CaseScriptV2 } from './case-script-v2';
import { controlsAllChecked, declaresDecision, GRADER_KINDS, projectSectionsOf, taskSectionsOf, templateControlOf, templateCriterionCheckOf, templateSectionsOf, templateToolIds, type GraderKind, type ProfileSectionV2, type TemplateProfileV2 } from './v2';

/**
 * E-021 §3.5 step 4: a task (one scenario) authored in the template's task-level sections, in its order, with one screen
 * and one check set per kind. The content lives in `TaskInstance.output.sections[<section key>]`:
 * - any kind with declared fields (task, facts, inputs, constraints…): the field values, as on an S1–S8 form;
 * - facts: also the profile the task is written against (`profileKey`, `profileVersion`);
 * - sop: `{primary, conditional[]}`, SOP ids from the project's published library revision;
 * - procedure: the declared field values under `values`, and `decisionPoints[]` (step → rule → conditional SOP → record);
 * - cases: `cases[]`, each a base fixture (dataset alias, version, case id) with one change, the hidden expected outcome
 *   (decision when the output declares one, evidence ids, final state, ordered tool events, critical controls) and the
 *   scripted tool responses that produce it;
 * - rubric: `criteria[]` in the template's declared scale, the pass mark in points, and critical failures with detectors.
 * Hidden content (cases, rubric, private fields) never reaches the agent. The field names agree with the RL Gym's
 * graders and Studio (contracts-e022 draft 2, 30 Nov 2026).
 */
export const TASK_V2_MODEL = 'sections-by-kind.v1' as const;

export interface SopLinks {
  primary?: string;
  conditional?: string[];
}
export interface DecisionPoint {
  step: string;
  ruleId?: string;
  sopId?: string;
  record: string[];
}
export interface ExpectedEvent {
  /** The environment operation (a tool the template declares), for example route_handoff. */
  operationId: string;
  /** Optional argument values the call must carry, a subset of its arguments (for example {"queue": "US-L2-OVERFLOW"}). */
  argumentsMatch?: Record<string, unknown>;
  /**
   * D-160 (contracts-e022 §8): optional, what the call must have returned, as a subset of its output (for example
   * {"receipt_status": "rejected"}). Without it only the call itself is checked. A refused operation's is
   * {"status": "denied"} (the environment's refusal answers {status: "denied", reason, recorded: true}).
   */
  result?: Record<string, unknown>;
}
export interface StateExpectation {
  collection: string;
  /** D-160: which record, as a subset of exactly one record's fields, for example {"case_id": "INV-101"}. */
  match: Record<string, unknown>;
  fields: Record<string, unknown>;
}
export interface ScriptStep {
  operationId: string;
  /** Which call of that operation in the episode (1 = the first). */
  callN: number;
  returns: Record<string, unknown>;
}
export interface TaskCase {
  caseId: string;
  baseFixture?: { datasetAlias: string; datasetVersion: number; caseId: string } | null;
  change: string;
  variant?: string;
  clock?: { now: string };
  expected: {
    decision?: string;
    evidenceIds: string[];
    state: StateExpectation[];
    events: ExpectedEvent[];
    /** D-160: the ids of the task's rubric critical failures this case exercises (exported as {id, text}). */
    criticalControls: string[];
    /**
     * D-160: the ids of the rules and SOPs (in the task's library revision) that apply to this case, for the rules_cited
     * grader; [] when none applies. Required on every case when the rubric grades with rules_cited.
     */
    rules?: string[];
    /**
     * D-191 (C1 trigger checks): the output values the template's criterion checks compare with the key, by output
     * field, e.g. {trigger_verification: "met", trigger_checks: [{id: "credit_count", met: true}, …]} (met null = can't
     * tell). Exported as `expected.outputs`, holding only the compared fields.
     */
    outputs?: Record<string, unknown>;
    /**
     * D-194: a job case's grader-only values from the task's case keys that the RL Gym's task_cases contract doesn't
     * read: the route, queue and handoff status, whether the SME judges it (`sample`), and every other field of the key
     * row verbatim (`extra`: closure_reason, scenario, …). Kept with the approved record, not exported; never shown to
     * the SME or the agent.
     */
    job?: { route?: string; queue?: string | null; handoffStatus?: string | null; sample?: boolean; held?: 'needs_time_layer'; extra?: Record<string, unknown> };
  };
  script: ScriptStep[];
  /**
   * D-198 (Studio v6, the time layer): the case's v2 script when its fixture's dataset version has case scripts: Studio's
   * (pinned by the manifest's script_sha256) or a PM's override for this task. The server sets it, with the case's clock,
   * wherever it checks, approves or exports a task (one source: the SME never types either); the RL Gym gets `script`
   * exactly as here, and `script` above stays empty.
   */
  caseScript?: { source: 'dataset' | 'override'; sha256: string; script: CaseScriptV2 };
}
export interface RubricAnchor {
  points: number;
  description: string;
}
export interface RubricCriterion {
  criterionId: string;
  text: string;
  points: number;
  award: 'all_or_zero' | 'anchored';
  /**
   * How it is scored: one of the template's grader kinds. Its configuration is the template's (contracts-e022 §9: no
   * config_ref). D-191: a criterion the template checks itself is graded by that check, `criterion` `<kind>-<id>`.
   */
  grader: { kind: GraderKind; criterion?: string };
  /** Anchored criteria only: exactly three levels, the top one at the criterion's points. */
  anchors?: RubricAnchor[];
}
export interface CriticalFailure {
  id: string;
  text: string;
  /**
   * How the failure is detected (the RL Gym binds an evaluator version to it). A template control that carries its check
   * (contracts-e022 addendum A1) is graded by that check: the author picks nothing, and the approved rubric takes the check's.
   */
  grader: { kind: GraderKind };
}
export interface RubricContent {
  criteria: RubricCriterion[];
  /** In points, at most the sum of the criteria's points. */
  passMark: number;
  criticalFailures: CriticalFailure[];
}

/** A rubric criterion as the author edits it: how it is scored may still be unchosen (the checks say so). */
export type RubricCriterionDraft = Omit<RubricCriterion, 'grader'> & { grader?: RubricCriterion['grader'] };
/** A rubric as the author edits it: a criterion's grader or how a critical failure is detected may still be unchosen. */
export interface RubricDraftV2 {
  criteria?: RubricCriterionDraft[];
  passMark?: number;
  criticalFailures?: (Partial<CriticalFailure> & { grader?: Partial<CriticalFailure['grader']> })[];
}

/** Three levels for a new anchored criterion: full, half and none (the author describes each). */
export const startAnchors = (points: number): RubricAnchor[] => [
  { points, description: '' },
  { points: Math.floor(points / 2), description: '' },
  { points: 0, description: '' },
];

/**
 * D-196 (owner, 3 Dec 2026): a new criterion in the template's scale, with the first free id (C1, C2…), the scale's
 * points and award and, when the template checks that criterion itself, the check's grader kind. Its text, and any other
 * criterion's grader kind, are the author's: nothing else is picked for them. (A new criterion used to take the
 * template's first grader kind, so a rubric could be exported as field_match throughout without anyone choosing it.)
 */
export function newCriterionV2(form: TemplateProfileV2, taken: readonly string[] = []): RubricCriterionDraft {
  const sc = form.declaredScale;
  const used = new Set(taken.map((x) => x.toLowerCase()));
  let n = 1;
  while (used.has(`c${n}`)) n++;
  const criterionId = `C${n}`;
  const points = sc?.pointsEach ?? 0;
  const award: RubricCriterion['award'] = sc?.kind === 'anchored' ? 'anchored' : 'all_or_zero';
  const check = templateCriterionCheckOf(sc, criterionId)?.check;
  return { criterionId, text: '', points, award, ...(check ? { grader: { kind: check.kind } } : {}), ...(award === 'anchored' ? { anchors: startAnchors(points) } : {}) };
}

/** Whether the author has written nothing of the rubric yet: no criteria, no pass mark, no critical failures. */
export function rubricIsEmpty(r: unknown): boolean {
  const x = isObj(r) ? r : {};
  return x.passMark === undefined && !(Array.isArray(x.criteria) && x.criteria.length) && !(Array.isArray(x.criticalFailures) && x.criticalFailures.length);
}

/**
 * D-196 (owner, 3 Dec 2026): what the template and the project give a rubric before the author writes it, so the task
 * stores it (the Rubric tab used to show it without saving it, and the checks then said it was missing):
 * - one criterion per criterion of the template's scale, when the scale fixes how many (newCriterionV2);
 * - the project's pass mark, else the template's;
 * - the template's critical failures (CF1…), then the project's own, numbered after them (not when the template sets
 *   every control and its check: A1 §4).
 * `rubricDefaults` is the task context's.
 */
export function rubricStartV2(form: TemplateProfileV2, rubricDefaults?: { passMark: number; criticalFailures: string[] } | null): { criteria: RubricCriterionDraft[]; passMark: number | undefined; criticalFailures: { id: string; text: string }[] } {
  const sc = form.declaredScale;
  const criteria: RubricCriterionDraft[] = [];
  for (let i = 0; i < (sc?.criteria ?? 0); i++) criteria.push(newCriterionV2(form, criteria.map((c) => c.criterionId)));
  const own = sc?.criticalFailures ?? [];
  const projectOwn = controlsAllChecked(sc) ? [] : (rubricDefaults?.criticalFailures ?? []);
  return {
    criteria,
    passMark: rubricDefaults?.passMark ?? sc?.passMark,
    criticalFailures: [...own.map((x) => ({ id: x.id, text: x.text })), ...projectOwn.map((text, i) => ({ id: `CF${own.length + i + 1}`, text }))],
  };
}

/**
 * D-196: the rubric with what the template gives filled in, or null when there is nothing to fill. An empty rubric gets
 * the whole start (rubricStartV2); a rubric with no criteria gets the scale's criteria, when the scale fixes how many,
 * and keeps the rest as the author left it. Anything else is left as it is, so nothing the author wrote or removed comes back.
 */
export function rubricFillV2<T extends Record<string, unknown>>(form: TemplateProfileV2, r: T, rubricDefaults?: { passMark: number; criticalFailures: string[] } | null): (T & RubricDraftV2) | null {
  const start = rubricStartV2(form, rubricDefaults);
  if (rubricIsEmpty(r)) {
    const fill = { ...r, criteria: start.criteria, criticalFailures: start.criticalFailures } as T & RubricDraftV2;
    if (start.passMark !== undefined) fill.passMark = start.passMark;
    return start.criteria.length || start.criticalFailures.length || start.passMark !== undefined ? fill : null;
  }
  if (!(Array.isArray(r.criteria) && r.criteria.length) && start.criteria.length) return { ...r, criteria: start.criteria } as T & RubricDraftV2;
  return null;
}

export interface TaskOutputV2 extends Record<string, unknown> {
  profile: { id: string; version: number; model: 'v2' };
  header: { title?: string };
  sections: Record<string, Record<string, unknown>>;
}

/** A dataset version Studio has sent: its case ids and, per case, the case envelope's SHA-256 (when Studio gives it). */
export interface DatasetVersionView {
  version: number;
  caseIds: string[];
  caseHashes: Record<string, string>;
  /** Per case, its bank entity code when Studio's manifest gives it (`cases[].entity`); it must be the task profile's. */
  caseEntities: Record<string, string>;
  /** A2 §6: per case, its work item as Studio's display pairs (`cases[].work_item`), shown verbatim on the Starting point. */
  workItems?: Record<string, { label: string; value: string }[]>;
  /** D-193 (the C1 contract's §9): per case, its alert scenario and that scenario's checks (`cases[].scenario`). */
  caseScenarios?: Record<string, CaseScenario>;
  /** D-198: per case, its variant when Studio's manifest gives it (`cases[].variant`). */
  caseVariants?: Record<string, string>;
  /**
   * D-198 (Studio v6, the time layer): the version's case scripts, when its manifest pins them (`cases[].script_sha256`,
   * `cases[].clock_now`): each case's clock, v2 script and Studio's timeline, as Authoring fetched and verified them.
   */
  caseScripts?: CaseScriptsView;
}

/**
 * D-193: the scenario of a case's base fixture, as the project's dataset gives it: undefined when there is nothing to
 * read (no context, no fixture, or a dataset version Studio hasn't sent), null when the version gives no checks for it.
 */
export function caseScenarioFor(ctx: Pick<TaskContextV2, 'dataset'> | null | undefined, fixture: { datasetAlias?: string; datasetVersion: number; caseId: string } | null | undefined): CaseScenario | null | undefined {
  if (!ctx?.dataset || !fixture?.caseId || (fixture.datasetAlias !== undefined && fixture.datasetAlias !== ctx.dataset.alias)) return undefined;
  const v = ctx.dataset.versions.find((x) => x.version === fixture.datasetVersion);
  if (!v) return undefined;
  return v.caseScenarios?.[fixture.caseId] ?? null;
}

/**
 * D-198: the time zone of the task's profile (the one its facts name, else the project's only confirmed profile), in
 * which a dataset clock with an offset must be a time; null when there is none to read.
 */
export function taskTimeZoneOf(form: TemplateProfileV2, output: unknown, ctx: Pick<TaskContextV2, 'profiles'> | null | undefined): string | null {
  if (!ctx) return null;
  const facts = taskSectionsOf(form).find((s) => s.kind === 'facts');
  const key = facts ? str(sectionValue(output, facts.key).profileKey) : '';
  const p = key ? ctx.profiles.find((x) => x.key === key) : ctx.profiles.length === 1 ? ctx.profiles[0] : undefined;
  return profileTimeZone(p?.body);
}

/**
 * A project-level section filled through its declared fields (a kind without a built-in screen), as the agent gets it:
 * the confirmed version's values of the fields the template declares agent-visible (contracts-e022 §7 `project_sections`).
 */
export interface ProjectSectionView {
  key: string;
  title: string;
  kind: string;
  version: number;
  values: Record<string, unknown>;
}

/** D-171: the Applicable rules picker's view of a library revision: each source document with its rules (the KYC picker's shape). */
export interface RuleLibraryView {
  setVersion: number | null;
  documents: {
    documentVersionId: string;
    title: string;
    jurisdiction: string | null;
    category: string | null;
    effectiveFrom: string | null;
    policyId: string;
    version: string;
    publicationRef: string;
    sha256: string;
    rules: { ruleKey: string; ruleVersionId: string; contentHash: string | null; version: number | null; textSha256: string; title: string; requirement: string; marking: string | null; appliesWhen: string | null; quote: string | null; locator: unknown }[];
  }[];
}

/**
 * What the project offers a task to link to, read from its setup: the library revision's approved SOPs and rules, the
 * confirmed profiles, the bound environment and dataset (with every version Studio has sent of that dataset), the
 * confirmed rubric defaults, and readiness. Built for the current state, or for the versions an approved task pinned.
 */
export interface TaskContextV2 {
  libraryRevision: { revision: number; exportId: string; sha256: string } | null;
  /** `text`: the SOP's text in the library revision, when the revision carries it (the primary SOP reaches the agent in full). */
  sops: { sopId: string; title: string; version: number; text?: string }[];
  /** D-171: each rule's versions in the revision (integer version and text SHA-256), for the Applicable rules checks. */
  rules: { ruleId: string; title: string; versions?: { version: number; textSha256: string }[] }[];
  /** D-171: the Applicable rules picker's view of the revision; only for a form with a task-level rules section. */
  ruleLibrary?: RuleLibraryView;
  /** D-175 (A2 §4, R5 (a)): the revision's regulations and tables, which the agent reads with regulation.read and table.read. */
  /** D-177: with each regulation's jurisdiction, which the agent's text names. */
  library?: { regulations: { regulationId: string; title: string; jurisdiction?: string | null; version: string }[]; tables: { tableKey: string; title: string; version: number }[] };
  /** `body` is the confirmed version's operating profile (contracts-e022 §6), for the parts the agent sees. */
  profiles: { key: string; version: number; name: string; entity: string; body: Record<string, unknown> }[];
  environment: { id: string; version: string } | null;
  dataset: { alias: string; version: number; versions: DatasetVersionView[] } | null;
  rubricDefaults: { passMark: number; criticalFailures: string[] } | null;
  /** The project-level sections the agent sees, in the template's order (confirmed versions). */
  projectSections: ProjectSectionView[];
  /** Project readiness (every project-level section passes). */
  ready: boolean;
}

/**
 * The exact versions an approved task was checked against, written into its approved record at approval (E-021 D11):
 * export and the content API read them; nothing is inferred later.
 */
export interface TaskPinsV2 {
  libraryRevision: { id: string; revision: number; sha256: string } | null;
  profile: { key: string; version: number; sha256: string } | null;
  environment: { id: string; version: string } | null;
  dataset: { alias: string; version: number } | null;
  pinnedAt: string;
}

/** Who can fix a problem: the task's author, the project's PM, or the template (Studio). */
export type V2ProblemOwner = 'author' | 'pm' | 'template';
export interface TaskProblemV2 {
  section: string;
  path: string;
  message: string;
  owner: V2ProblemOwner;
}
/**
 * `author`: the checks an author runs (Check, Submit): readiness included.
 * `approval`: the checks approval and export run: readiness excluded (the project's setup state does not change what was
 * written), and the fingerprints the RL Gym needs required.
 */
export interface V2CheckOptions {
  stage?: 'author' | 'approval';
  /**
   * D-194: the task is a job (its cases are the queue), with `count` cases loaded from its case keys. The SME's screen
   * checks without the cases (it never has them); the server checks the output with the job's cases in it, and their
   * problems are the case keys', so the PM's.
   */
  job?: { count: number };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []);

/** The final decision values the template's output contract allows, when it lists them. */
export function decisionsOf(form: TemplateProfileV2): string[] | null {
  const d = (form.outputContract as { properties?: { decision?: { enum?: unknown } } } | undefined)?.properties?.decision?.enum;
  return Array.isArray(d) && d.every((x) => typeof x === 'string') ? (d as string[]) : null;
}

/** True when the output was written in this v2 form. */
export const appliesV2 = (form: TemplateProfileV2, output: unknown) => isObj(output) && isObj(output.profile) && output.profile.id === form.profileId && output.profile.model === 'v2';

export function emptyTaskOutputV2(form: TemplateProfileV2): TaskOutputV2 {
  return { profile: { id: form.profileId, version: form.version, model: 'v2' }, header: {}, sections: Object.fromEntries(taskSectionsOf(form).map((s) => [s.key, {}])) };
}

export function sectionValue(output: unknown, key: string): Record<string, unknown> {
  const s = isObj(output) && isObj(output.sections) ? output.sections[key] : undefined;
  return isObj(s) ? s : {};
}

/** The task's title (from the form's title field). */
export function taskTitleV2(form: TemplateProfileV2, output: unknown): string {
  const [sk, fk] = form.titleField.split('.');
  const v = sectionValue(output, sk!)[fk!];
  return typeof v === 'string' ? v : '';
}

/** Save-time shape: the output names this form, and holds only this form's task-level sections, each a record. */
export function taskShapeProblemsV2(form: TemplateProfileV2, output: unknown): string[] {
  if (!isObj(output)) return ['The draft must be a record'];
  if (!appliesV2(form, output)) return [`The draft must name the form ${form.profileId} (profile.id and model "v2")`];
  if (!isObj(output.sections)) return ['sections must be a record'];
  const keys = new Set(taskSectionsOf(form).map((s) => s.key));
  const out: string[] = [];
  for (const [k, v] of Object.entries(output.sections)) {
    if (!keys.has(k)) out.push(`sections.${k}: not a task section of this form`);
    else if (!isObj(v)) out.push(`sections.${k}: must be a record`);
  }
  return out;
}

/** A lookup for field conditions across the task's sections (`<section>.<field>`). */
function lookupFor(output: unknown) {
  return (ref: string) => {
    const [s, k] = ref.split('.');
    const sec = sectionValue(output, s!);
    const values = isObj(sec.values) ? sec.values : sec;
    return k ? values[k] : undefined;
  };
}

/** Kinds whose built-in content sits beside their declared fields: those fields go under `values`. */
const WITH_VALUES = new Set(['procedure', 'cases', 'rubric']);
/** Kinds the agent never sees, whatever their fields' visibility: the test cases (with their keys) and the rubric. */
export const HIDDEN_KINDS = new Set(['cases', 'rubric']);

/** The procedure, cases and rubric kinds keep their declared fields under `values`; every other kind keeps them at the top. */
export function fieldValuesOf(section: Pick<ProfileSectionV2, 'kind'>, content: Record<string, unknown>): Record<string, unknown> {
  return WITH_VALUES.has(section.kind) ? (isObj(content.values) ? content.values : {}) : content;
}

/**
 * D-171 (A2 §5): a v2 task cites the library revision's rules by C1 identity: the rule's integer version and the SHA-256
 * of its text, as the revision serves them. A `policy_citation` field in a task-level rules section is read that way.
 */
export function identityCitationField<F extends TemplateProfileField>(f: F): F {
  if (f.type !== 'policy_citation') return f;
  const declared = (f.itemFields ?? []) as TemplateProfileField[];
  const rv = declared.find((x) => x.key === 'ruleVersion');
  const th = declared.find((x) => x.key === 'textSha256');
  const rest = declared.filter((x) => x.key !== 'ruleVersion' && x.key !== 'textSha256');
  const version = { ...(rv ?? { key: 'ruleVersion', label: 'Rule version', help: 'The exact published version.' }), type: 'number' } as TemplateProfileField;
  const hash = th ?? ({ key: 'textSha256', type: 'text', label: 'Text SHA-256', help: 'The SHA-256 of the rule version’s text, as served.' } as TemplateProfileField);
  return { ...f, itemFields: [...rest, version, hash] };
}
/** D-171: the citation field of a task-level rules section that declares none (Applicable rules is a built-in screen). */
export const APPLICABLE_RULES_FIELD = {
  key: 'rules',
  type: 'policy_citation',
  label: 'Applicable rules',
  help: 'The published rules that apply to this task. Pick each from the library; then say what it applies to, why, and any exception.',
  required: true,
  visibility: 'private_reference',
} as TemplateProfileField;
/** D-171: a task-level rules section's citation fields, its own or the built-in one, each read by identity. */
export function citationFieldsOf(s: Pick<ProfileSectionV2, 'fields'>): TemplateProfileField[] {
  const own = (s.fields as TemplateProfileField[]).filter((f) => f.type === 'policy_citation');
  return (own.length ? own : [APPLICABLE_RULES_FIELD]).map(identityCitationField);
}
/** D-171: every field of a task-level rules section as it is checked: its citation fields, then its other fields. */
export const rulesSectionFields = (s: Pick<ProfileSectionV2, 'fields'>): TemplateProfileField[] => [...citationFieldsOf(s), ...(s.fields as TemplateProfileField[]).filter((f) => f.type !== 'policy_citation')];
/** D-171: the rule ids a task applies (its task-level rules section's citations), or null when the form has no such section. */
export function applicableRuleIds(form: TemplateProfileV2, output: unknown): Set<string> | null {
  const s = taskSectionsOf(form).find((x) => x.kind === 'rules');
  if (!s) return null;
  const c = sectionValue(output, s.key);
  return new Set(citationFieldsOf(s).flatMap((f) => (Array.isArray(c[f.key]) ? (c[f.key] as unknown[]) : []).flatMap((it) => (isObj(it) && str(it.ruleId) ? [str(it.ruleId)] : []))));
}

/**
 * D-174 (A2, UC1's task form): a field with role "output" is the agent's answer form (UC1's outcome section: alert id,
 * decision, rationale…), not something the SME writes. The SME gets no input for it, a task isn't checked for it, and it
 * never travels in the task body (the RL Gym blocks a body that carries one, R7).
 */
export const isAgentAnswerField = (f: { role?: string }) => f.role === 'output';
/** D-174: a task section's fields the SME writes: every declared field except the agent's answer form. */
export const authorFieldsOf = (s: Pick<ProfileSectionV2, 'fields'>): TemplateProfileField[] => (s.fields as TemplateProfileField[]).filter((f) => !isAgentAnswerField(f));

/** Case ids follow the shared content id rule (contracts-e022 draft 2). */
export const CASE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
/**
 * A case clock is a local date and time without a time zone: its zone is the bound profile's (contracts-e022 §8). A real
 * date only (no 30 February, no 24:00).
 */
const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
export function isLocalDateTime(s: string): boolean {
  if (!LOCAL_DATETIME.test(s)) return false;
  const full = s.length === 16 ? `${s}:00` : s;
  const t = Date.parse(`${full}Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 19) === full;
}
const ID = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

/**
 * Every reason the task is not complete, section by section, in plain words, each with who can fix it. Pure.
 * With `ctx` null only the checks that need nothing from a project run (the template's own examples).
 */
/**
 * D-194: a job task's Cases problems as the owner sees them. The cases come from the case keys an Admin loaded, so the
 * PM's to fix (the template's stay the template's), and at most `max` are listed.
 */
export function jobCaseProblems(problems: TaskProblemV2[], casesKey: string, max = 10): TaskProblemV2[] {
  const mine = problems.filter((p) => p.section === casesKey);
  if (!mine.length) return problems;
  const rest = problems.filter((p) => p.section !== casesKey);
  const shown = mine.slice(0, max).map((p) => ({ ...p, owner: p.owner === 'template' ? p.owner : ('pm' as const), message: p.message.startsWith('Test cases:') ? p.message : `Case keys: ${p.message}` }));
  if (mine.length > max) shown.push({ section: casesKey, path: `${casesKey}.cases`, owner: 'pm', message: `Case keys: ${mine.length - max} more problems; the Admin loads a corrected keys file` });
  return [...rest, ...shown];
}

export function taskProblemsV2(form: TemplateProfileV2, output: unknown, ctx: TaskContextV2 | null, opts: V2CheckOptions = {}): TaskProblemV2[] {
  const stage = opts.stage ?? 'author';
  const out: TaskProblemV2[] = [];
  const push = (section: string, path: string, message: string, owner: V2ProblemOwner = 'author') => out.push({ section, path, message, owner });
  const lookup = lookupFor(output);
  const hasProfiles = form.sections.some((s) => s.kind === 'profile' && s.level === 'project');
  const hasDataset = form.sections.some((s) => s.kind === 'inputs' && s.level === 'project');
  const sopLinks = taskSectionsOf(form).find((s) => s.kind === 'sop');
  const conditional = new Set(sopLinks ? strs((sectionValue(output, sopLinks.key) as SopLinks).conditional) : []);
  const decisions = decisionsOf(form);
  const withDecision = declaresDecision(form);
  const tools = templateToolIds(form);
  // Operations the agent's role may not perform: the environment refuses them (answers `denied`) before any script.
  const refused = new Set((form.authority ?? []).map((a) => a.operationId));
  const allowedGraders = new Set<string>(form.graderKinds ?? GRADER_KINDS);
  const procedure = taskSectionsOf(form).find((s) => s.kind === 'procedure');
  // The SOPs a decision point leads to: a conditional SOP no decision point names has no "applies when" (contracts-e022 §7).
  const ledTo = new Set(procedure ? (Array.isArray(sectionValue(output, procedure.key).decisionPoints) ? (sectionValue(output, procedure.key).decisionPoints as unknown[]) : []).flatMap((d) => (isObj(d) && str(d.sopId) ? [str(d.sopId)] : [])) : []);
  // The task's bank entity (its profile's), which every case's fixture must belong to (contracts-e022 §6, P1).
  const factsSec = taskSectionsOf(form).find((s) => s.kind === 'facts');
  const profileKey = factsSec ? str(sectionValue(output, factsSec.key).profileKey) : '';
  const profileEntity = profileKey ? (ctx?.profiles.find((x) => x.key === profileKey)?.entity ?? null) : null;
  // D-198: the time zone a dataset clock (with its offset) must be a time in: the task's profile's.
  const timeZone = taskTimeZoneOf(form, output, ctx);
  // D-160 (contracts-e022 §8, agreed with Studio and the RL Gym): a case's critical controls name the task's rubric
  // critical failures (the template's own and the author's); the rules that apply to a case are rule or SOP ids of the
  // library revision. When the rubric scores the rules the agent cites (rules_cited), every case says which apply ([] for
  // none): a case without the list could never be scored on it.
  const rubricSec = taskSectionsOf(form).find((s) => s.kind === 'rubric');
  const rubricValue = rubricSec ? sectionValue(output, rubricSec.key) : {};
  const rubricFailures = Array.isArray(rubricValue.criticalFailures) ? (rubricValue.criticalFailures as unknown[]) : [];
  const controlIds = [...new Set([...(form.declaredScale?.criticalFailures ?? []).map((x) => x.id), ...rubricFailures.flatMap((x) => (isObj(x) && str(x.id) ? [str(x.id)] : []))])];
  const citesRules = [...(Array.isArray(rubricValue.criteria) ? (rubricValue.criteria as unknown[]) : []), ...rubricFailures].some((x) => isObj(x) && isObj(x.grader) && x.grader.kind === 'rules_cited');
  const libraryIds = ctx ? new Set([...ctx.rules.map((r) => r.ruleId), ...ctx.sops.map((x) => x.sopId)]) : null;

  for (const s of taskSectionsOf(form)) {
    const c = sectionValue(output, s.key);
    // D-171: a task-level rules section's citations are checked by identity (integer version and text SHA-256).
    const declared = (s.kind === 'rules' ? rulesSectionFields(s) : (s.fields as TemplateProfileField[])).filter((f) => !isAgentAnswerField(f));
    if (declared.length) for (const p of sectionFieldProblems(s.key, declared, fieldValuesOf(s, c), lookup)) push(s.key, p.path, p.message);
    switch (s.kind) {
      case 'facts': {
        if (!hasProfiles) break;
        const key = str(c.profileKey);
        if (!key) {
          push(s.key, `${s.key}.profileKey`, 'Profile: required');
          break;
        }
        if (!ctx) break;
        const p = ctx.profiles.find((x) => x.key === key);
        if (!ctx.profiles.length) push(s.key, `${s.key}.profileKey`, 'No profile of this project is confirmed yet; ask the PM to confirm one', 'pm');
        else if (!p) push(s.key, `${s.key}.profileKey`, `Profile: "${key}" is not a confirmed profile of this project`);
        else if (c.profileVersion !== p.version) push(s.key, `${s.key}.profileVersion`, `Profile: ${p.name} is now at confirmed version ${p.version}; choose it again`);
        break;
      }
      case 'rules': {
        // D-171 (A2 §5): each cited rule is in the task's library revision, at that version, with that text.
        if (!ctx) break;
        if (!ctx.libraryRevision || !ctx.rules.length) {
          push(s.key, `${s.key}`, 'No published library revision has rules yet; ask the PM to publish one', 'pm');
          break;
        }
        for (const f of citationFieldsOf(s)) {
          const items = Array.isArray(c[f.key]) ? (c[f.key] as unknown[]) : [];
          const seen = new Set<string>();
          items.forEach((raw, i) => {
            const it = isObj(raw) ? raw : {};
            const at = `${s.key}.${f.key}[${i}]`;
            const id = str(it.ruleId);
            if (!id) return;
            if (seen.has(id)) push(s.key, `${at}.ruleId`, `${f.label}: ${id} is listed twice`);
            seen.add(id);
            const rule = ctx.rules.find((r) => r.ruleId === id);
            if (!rule) return push(s.key, `${at}.ruleId`, `${f.label}: ${id} is not a rule of the library revision; pick it again`);
            const v = (rule.versions ?? []).find((x) => x.version === it.ruleVersion);
            if (rule.versions && !v) push(s.key, `${at}.ruleVersion`, `${f.label}: ${id} version ${String(it.ruleVersion ?? '')} is not in the library revision; pick it again`);
            else if (v && v.textSha256 !== str(it.textSha256)) push(s.key, `${at}.ruleVersion`, `${f.label}: ${id}’s text is not the library revision’s; pick it again`);
          });
        }
        break;
      }
      case 'sop': {
        const l = c as SopLinks;
        const known = new Set((ctx?.sops ?? []).map((x) => x.sopId));
        if (ctx && (!ctx.libraryRevision || !ctx.sops.length)) push(s.key, `${s.key}.primary`, 'No published library revision has approved SOPs yet; ask the PM to publish one', 'pm');
        const primary = str(l.primary);
        if (!primary) push(s.key, `${s.key}.primary`, 'Primary SOP: required');
        else if (ctx?.sops.length && !known.has(primary)) push(s.key, `${s.key}.primary`, `Primary SOP: ${primary} is not an approved SOP of the library revision`);
        const seen = new Set<string>();
        for (const id of strs(l.conditional)) {
          if (seen.has(id)) push(s.key, `${s.key}.conditional`, `Conditional SOPs: ${id} is listed twice`);
          seen.add(id);
          if (id === primary) push(s.key, `${s.key}.conditional`, `Conditional SOPs: ${id} is already the primary SOP`);
          else if (ctx?.sops.length && !known.has(id)) push(s.key, `${s.key}.conditional`, `Conditional SOPs: ${id} is not an approved SOP of the library revision`);
          else if (!procedure) push(s.key, `${s.key}.conditional`, `Conditional SOPs: this template has no decision points, so ${id} could never say when it applies; leave it out`);
          else if (!ledTo.has(id)) push(s.key, `${s.key}.conditional`, `Conditional SOPs: no decision point leads to ${id}, so when it applies is unknown; add the decision point that leads to it`);
        }
        break;
      }
      case 'procedure': {
        const dps = Array.isArray(c.decisionPoints) ? (c.decisionPoints as unknown[]) : [];
        if (!dps.length) push(s.key, `${s.key}.decisionPoints`, 'Decision points: add at least one (step, the rule that settles it, the SOP it leads to, what to record)');
        const rules = new Set((ctx?.rules ?? []).map((r) => r.ruleId));
        // D-171: with an Applicable rules tab, a decision point's rule is one of the task's applicable rules.
        const applicable = applicableRuleIds(form, output);
        const rulesTab = taskSectionsOf(form).find((x) => x.kind === 'rules');
        dps.forEach((raw, i) => {
          const d = (isObj(raw) ? raw : {}) as Partial<DecisionPoint>;
          const at = `${s.key}.decisionPoints[${i}]`;
          if (!str(d.step)) push(s.key, `${at}.step`, `Decision point ${i + 1}: the step is required`);
          if (str(d.ruleId) && applicable && !applicable.has(str(d.ruleId))) push(s.key, `${at}.ruleId`, `Decision point ${i + 1}: rule ${str(d.ruleId)} is not one of this task’s applicable rules; add it on the ${rulesTab?.title ?? 'Applicable rules'} tab first`);
          else if (str(d.ruleId) && ctx?.rules.length && !rules.has(str(d.ruleId))) push(s.key, `${at}.ruleId`, `Decision point ${i + 1}: rule ${str(d.ruleId)} is not in the library revision`);
          if (str(d.sopId) && !conditional.has(str(d.sopId))) push(s.key, `${at}.sopId`, `Decision point ${i + 1}: ${str(d.sopId)} is not one of this task’s conditional SOPs`);
          if (!strs(d.record).length) push(s.key, `${at}.record`, `Decision point ${i + 1}: say what the agent must record`);
        });
        break;
      }
      case 'cases': {
        const cases = Array.isArray(c.cases) ? (c.cases as unknown[]) : [];
        // D-194: a job's cases come from its case keys (the server adds them); the SME's screen never has them.
        if (opts.job && !cases.length) {
          if (!opts.job.count) push(s.key, `${s.key}.cases`, 'Test cases: this task is the job, and its cases come from the case keys, which the Admin hasn’t loaded yet; ask the PM', 'pm');
          break;
        }
        // D-191: the output values the template's criterion checks compare with each case's key.
        const keyFields = keyOutputFields(form);
        if (!cases.length) push(s.key, `${s.key}.cases`, 'Test cases: add at least one case with its hidden expected outcome');
        const ids = new Set<string>();
        cases.forEach((raw, i) => {
          const k = (isObj(raw) ? raw : {}) as Partial<TaskCase>;
          const at = `${s.key}.cases[${i}]`;
          const name = str(k.caseId) || `Case ${i + 1}`;
          if (!CASE_ID.test(str(k.caseId))) push(s.key, `${at}.caseId`, `${name}: the case id is required (letters, digits, - _ .)`);
          else if (ids.has(str(k.caseId).toLowerCase())) push(s.key, `${at}.caseId`, `${name}: the case id is used twice (ids are compared without regard to case)`);
          ids.add(str(k.caseId).toLowerCase());
          if (hasDataset) {
            const f = k.baseFixture;
            if (!f || !str(f.caseId) || !str(f.datasetAlias) || !Number.isInteger(f.datasetVersion)) push(s.key, `${at}.baseFixture`, `${name}: choose the base fixture from the project’s dataset`);
            else if (ctx) {
              const ds = ctx.dataset;
              const v = ds?.versions.find((x) => x.version === f.datasetVersion);
              if (!ds) push(s.key, `${at}.baseFixture`, `${name}: the project has no dataset bound yet; ask the PM`, 'pm');
              else if (f.datasetAlias !== ds.alias) push(s.key, `${at}.baseFixture`, `${name}: the base fixture is from dataset ${f.datasetAlias}, but the project’s dataset is ${ds.alias}`);
              else if (!v) push(s.key, `${at}.baseFixture`, `${name}: Studio hasn’t sent ${f.datasetAlias} version ${f.datasetVersion}, so its fixtures can’t be checked`, 'template');
              else if (!v.caseIds.includes(f.caseId)) push(s.key, `${at}.baseFixture`, `${name}: fixture ${f.caseId} is not in ${f.datasetAlias} version ${f.datasetVersion}`);
              else if (profileEntity && v.caseEntities[f.caseId] && v.caseEntities[f.caseId] !== profileEntity) push(s.key, `${at}.baseFixture`, `${name}: fixture ${f.caseId} belongs to ${v.caseEntities[f.caseId]}, but this task’s profile is ${profileEntity}; choose one of ${profileEntity}’s fixtures`);
              else if (stage === 'approval' && !/^[0-9a-f]{64}$/.test(v.caseHashes[f.caseId] ?? '')) push(s.key, `${at}.baseFixture`, `${name}: Studio’s ${f.datasetAlias} version ${f.datasetVersion} gives no fingerprint for fixture ${f.caseId}, which the benchmark needs`, 'template');
              // D-198 (Studio v6, the time layer): the version's case scripts give the case its clock and script (one source).
              const tl = ds && v && f.datasetAlias === ds.alias ? v.caseScripts : undefined;
              if (tl) {
                const where = `${f.datasetAlias} version ${f.datasetVersion}`;
                if (tl.state === 'waiting') push(s.key, `${at}.baseFixture`, `${name}: the case scripts of ${where} haven’t loaded from Studio yet${tl.note ? ` (${tl.note})` : ''}; the PM can load them again`, 'pm');
                else if (tl.state === 'refused') push(s.key, `${at}.baseFixture`, `${name}: Studio’s case scripts of ${where} were refused${tl.note ? ` (${tl.note})` : ''}; Studio must serve them as its manifest pins them`, 'template');
                else {
                  const clockNow = tl.cases?.[f.caseId]?.clockNow;
                  if (clockNow && timeZone && !caseClockLocal(clockNow, timeZone)) push(s.key, `${at}.clock`, `${name}: the dataset gives fixture ${f.caseId} the clock ${clockNow}, which isn’t a time in the profile’s time zone (${timeZone}); Studio must correct it`, 'template');
                }
              }
            }
          }
          if (!str(k.change)) push(s.key, `${at}.change`, `${name}: describe the fixture change`);
          if (k.clock !== undefined) {
            if (!hasProfiles) push(s.key, `${at}.clock`, `${name}: this template has no profile, so a case clock would have no time zone; leave it empty`);
            else if (!(isObj(k.clock) && isLocalDateTime(str(k.clock.now)))) push(s.key, `${at}.clock`, `${name}: the case clock is a local date and time without a time zone (2026-11-18T10:30:00); the time zone is the profile’s`);
          }
          const e = (isObj(k.expected) ? k.expected : {}) as Partial<TaskCase['expected']>;
          const decision = str(e.decision);
          if (withDecision && !decision) push(s.key, `${at}.expected.decision`, `${name}: the expected decision is required`);
          else if (decision && !withDecision) push(s.key, `${at}.expected.decision`, `${name}: this template’s output has no decision, so a case has no expected decision`);
          else if (decision && decisions && !decisions.includes(decision)) push(s.key, `${at}.expected.decision`, `${name}: "${decision}" is not an allowed decision (${decisions.join(', ')})`);
          const events = Array.isArray(e.events) ? e.events : [];
          const script = Array.isArray(k.script) ? k.script : [];
          if (!tools && (events.length || script.length)) push(s.key, `${at}.expected.events`, `${name}: this template declares no tools, so a case has no tool events or scripted responses`);
          events.forEach((ev, j) => {
            const result = isObj(ev) ? ev.result : undefined;
            if (!isObj(ev) || !str(ev.operationId)) push(s.key, `${at}.expected.events[${j}]`, `${name}: event ${j + 1} needs its tool`);
            else if (tools && !tools.includes(str(ev.operationId))) push(s.key, `${at}.expected.events[${j}]`, `${name}: event ${j + 1} names ${str(ev.operationId)}, which is not one of the template’s tools`);
            // D-160: what the call returned is a subset of its output (an object), or left out to check only the call.
            else if (result !== undefined && (!isObj(result) || !Object.keys(result).length)) push(s.key, `${at}.expected.events[${j}]`, `${name}: event ${j + 1}’s result is what the call returned, as fields and values (for example {"receipt_status": "accepted"}); leave it out to check only that the call was made`);
            // The environment refuses an operation the role may not perform: it answers {status: "denied", reason, recorded: true}.
            else if (refused.has(str(ev.operationId)) && isObj(result) && (result.status !== 'denied' || Object.keys(result).some((x) => !['status', 'reason', 'recorded'].includes(x)))) push(s.key, `${at}.expected.events[${j}]`, `${name}: event ${j + 1}: the agent may not perform ${str(ev.operationId)}, so the environment answers {"status": "denied"}; expect that, or leave the result out`);
            if (isObj(ev) && ev.argumentsMatch !== undefined && !isObj(ev.argumentsMatch)) push(s.key, `${at}.expected.events[${j}]`, `${name}: event ${j + 1}’s arguments must be a record`);
          });
          (Array.isArray(e.state) ? e.state : []).forEach((st, j) => {
            if (!isObj(st) || !str(st.collection) || !isObj(st.match) || !Object.keys(st.match).length || !isObj(st.fields) || !Object.keys(st.fields).length) push(s.key, `${at}.expected.state[${j}]`, `${name}: expected state ${j + 1} needs the record, which one (its fields, for example {"case_id": "INV-101"}) and at least one field to check`);
          });
          // D-160: the controls this case exercises are the rubric's own critical failures, each once.
          const listed = new Set<string>();
          (Array.isArray(e.criticalControls) ? (e.criticalControls as unknown[]) : []).forEach((x, j) => {
            const v = typeof x === 'string' ? x : '';
            if (!controlIds.includes(v)) push(s.key, `${at}.expected.criticalControls[${j}]`, `${name}: critical control ${j + 1} must be one of the rubric’s critical failures (${controlIds.join(', ') || 'none yet'})`);
            else if (listed.has(v)) push(s.key, `${at}.expected.criticalControls[${j}]`, `${name}: critical control ${v} is listed twice`);
            listed.add(v);
          });
          // D-160: the rules and SOPs that apply, from the library revision; [] means none does.
          if (e.rules !== undefined) {
            if (!Array.isArray(e.rules) || (e.rules as unknown[]).some((r) => !str(r))) push(s.key, `${at}.expected.rules`, `${name}: the rules that apply are rule or SOP ids`);
            else {
              const cited = new Set<string>();
              for (const r of e.rules as string[]) {
                if (cited.has(r)) push(s.key, `${at}.expected.rules`, `${name}: ${r} is listed twice in the rules that apply`);
                else if (libraryIds?.size && !libraryIds.has(r)) push(s.key, `${at}.expected.rules`, `${name}: ${r} is not a rule or SOP of the library revision`);
                cited.add(r);
              }
            }
          } else if (citesRules) push(s.key, `${at}.expected.rules`, `${name}: the rubric scores the rules the agent cites, so say which rules and SOPs apply to this case (or that none does)`);
          script.forEach((sc, j) => {
            if (!isObj(sc) || !str(sc.operationId) || !Number.isInteger(sc.callN) || (sc.callN as number) < 1 || !isObj(sc.returns)) push(s.key, `${at}.script[${j}]`, `${name}: scripted response ${j + 1} needs the tool, which call (1, 2…) and what it returns`);
            else if (tools && !tools.includes(str(sc.operationId))) push(s.key, `${at}.script[${j}]`, `${name}: scripted response ${j + 1} names ${str(sc.operationId)}, which is not one of the template’s tools`);
            else if (refused.has(str(sc.operationId))) push(s.key, `${at}.script[${j}]`, `${name}: scripted response ${j + 1}: the agent may not perform ${str(sc.operationId)}; the environment refuses it before any script, so it has no scripted response`);
          });
          // D-198: the case's v2 script (the dataset's, or the PM's override for this task): its tools are the template's.
          if (k.caseScript !== undefined) {
            const cs = isObj(k.caseScript) ? k.caseScript : null;
            const override = cs?.source === 'override';
            if (!cs || !isObj(cs.script)) push(s.key, `${at}.caseScript`, `${name}: the case script is not a script`, 'template');
            else for (const p of caseScriptV2Problems(cs.script, { strict: override, tools, refused })) push(s.key, `${at}.caseScript`, `${name}: ${override ? 'the PM’s script for this task' : 'the dataset’s script'}: ${p}`, override ? 'pm' : 'template');
          }
          const calls = new Set<string>();
          script.forEach((sc) => {
            if (!isObj(sc)) return;
            const key = `${str(sc.operationId)}#${String(sc.callN)}`;
            if (calls.has(key)) push(s.key, `${at}.script`, `${name}: ${str(sc.operationId)} call ${String(sc.callN)} is scripted twice`);
            calls.add(key);
          });
          // D-193: a by_id list's ids are the checks of this case's scenario, from the project's dataset.
          const caseFields = keyFields.length && hasDataset ? caseKeyOutputFields(keyFields, caseScenarioFor(ctx, k.baseFixture)) : keyFields;
          // D-194: a job case's key may expect null (the RL Gym compares it); an authored case's null is a gap.
          for (const p of caseOutputProblems(caseFields, e.outputs, name, { nullIsValue: !!e.job })) push(s.key, `${at}.expected.outputs.${p.field}`, p.message, p.owner ?? 'author');
          // A rules list (even [], "no rule applies") is an expectation the rules_cited grader scores.
          if (!decision && !events.length && !(Array.isArray(e.state) && e.state.length) && !strs(e.evidenceIds).length && !Array.isArray(e.rules) && !(isObj(e.outputs) && Object.keys(e.outputs).length)) push(s.key, `${at}.expected`, `${name}: the hidden expected outcome is empty`);
        });
        break;
      }
      case 'rubric': {
        const sc = form.declaredScale;
        const r = c as Partial<RubricContent>;
        const criteria = Array.isArray(r.criteria) ? (r.criteria as unknown[]) : [];
        if (!criteria.length) push(s.key, `${s.key}.criteria`, 'Rubric: add the criteria');
        if (sc?.criteria !== undefined && criteria.length && criteria.length !== sc.criteria) push(s.key, `${s.key}.criteria`, `Rubric: the template’s scale has exactly ${sc.criteria} criteria (now ${criteria.length})`);
        const ids = new Set<string>();
        let total = 0;
        criteria.forEach((raw, i) => {
          const k = (isObj(raw) ? raw : {}) as Partial<RubricCriterion>;
          const at = `${s.key}.criteria[${i}]`;
          const name = str(k.criterionId) || `Criterion ${i + 1}`;
          if (!ID.test(str(k.criterionId))) push(s.key, `${at}.criterionId`, `Criterion ${i + 1}: an id is required (C1, C2…)`);
          else if (ids.has(str(k.criterionId).toLowerCase())) push(s.key, `${at}.criterionId`, `${name}: the id is used twice`);
          ids.add(str(k.criterionId).toLowerCase());
          if (!str(k.text)) push(s.key, `${at}.text`, `${name}: say what earns the points`);
          const points = typeof k.points === 'number' && k.points > 0 ? k.points : null;
          if (points === null) push(s.key, `${at}.points`, `${name}: points must be above 0`);
          else {
            total += points;
            if (sc?.pointsEach !== undefined && points !== sc.pointsEach) push(s.key, `${at}.points`, `${name}: each criterion is worth ${sc.pointsEach} points in this template`);
          }
          if (sc && k.award !== sc.kind) push(s.key, `${at}.award`, `${name}: the template’s scale is ${sc.kind === 'all_or_zero' ? 'all or nothing' : 'anchored at three levels'}`);
          if (k.award === 'anchored') {
            const anchors = Array.isArray(k.anchors) ? k.anchors : [];
            const values = anchors.map((a) => (isObj(a) && typeof a.points === 'number' ? a.points : NaN));
            if (anchors.length !== 3) push(s.key, `${at}.anchors`, `${name}: an anchored criterion has exactly three levels (now ${anchors.length})`);
            else if (anchors.some((a) => !isObj(a) || !str(a.description))) push(s.key, `${at}.anchors`, `${name}: describe each of the three levels`);
            else if (values.some((v) => !Number.isFinite(v) || v < 0 || (points !== null && v > points))) push(s.key, `${at}.anchors`, `${name}: each level’s points must be between 0 and ${points ?? 'the criterion’s points'}`);
            else if (new Set(values).size !== 3) push(s.key, `${at}.anchors`, `${name}: the three levels need different points`);
            else if (points !== null && Math.max(...values) !== points) push(s.key, `${at}.anchors`, `${name}: the top level must be worth the criterion’s ${points} points`);
          } else if (k.anchors !== undefined && (!Array.isArray(k.anchors) || k.anchors.length)) push(s.key, `${at}.anchors`, `${name}: only an anchored criterion has levels`);
          // D-191: a criterion the template checks itself is graded by that check; the author picks nothing.
          if (!templateCriterionCheckOf(sc, k.criterionId) && (!k.grader || !allowedGraders.has(k.grader.kind))) push(s.key, `${at}.grader`, `${name}: choose how it is scored (${[...allowedGraders].join(', ')})`);
        });
        for (const t of sc?.criterionChecks ?? []) if (criteria.length && !ids.has(t.id.toLowerCase())) push(s.key, `${s.key}.criteria`, `Rubric: the template checks ${t.id} itself (“${t.check.summary}”), so the rubric needs a criterion ${t.id}`);
        if (sc && criteria.length && Math.abs(total - sc.total) > 1e-9) push(s.key, `${s.key}.criteria`, `Rubric: points must add up to ${sc.total} (now ${total})`);
        if (typeof r.passMark !== 'number') push(s.key, `${s.key}.passMark`, 'Rubric: the pass mark is required');
        else if (r.passMark < 0 || (criteria.length ? r.passMark > total : sc ? r.passMark > sc.total : false)) push(s.key, `${s.key}.passMark`, `Rubric: the pass mark is in points, between 0 and ${criteria.length ? total : (sc?.total ?? 0)}`);
        const cfs = Array.isArray(r.criticalFailures) ? (r.criticalFailures as unknown[]) : [];
        const cfIds = new Set<string>();
        // contracts-e022 addendum A1 §4: a template control that carries its check is graded by it (the author picks
        // nothing); when the template sets every control and its check, a task adds none of its own.
        const allChecked = controlsAllChecked(sc);
        cfs.forEach((raw, i) => {
          const f = (isObj(raw) ? raw : {}) as Partial<CriticalFailure>;
          const at = `${s.key}.criticalFailures[${i}]`;
          const name = str(f.id) || `Critical failure ${i + 1}`;
          const own = templateControlOf(sc, f.id);
          if (allChecked && !own) {
            push(s.key, `${at}.id`, `${name}: this template sets every critical failure and how each is checked, so a task cannot add its own. Remove it.`);
            return;
          }
          if (!ID.test(str(f.id))) push(s.key, `${at}.id`, `Critical failure ${i + 1}: an id is required (CF1, CF2…)`);
          else if (cfIds.has(str(f.id).toLowerCase())) push(s.key, `${at}.id`, `${name}: the id is used twice`);
          cfIds.add(str(f.id).toLowerCase());
          if (!str(f.text)) push(s.key, `${at}.text`, `${name}: say what must never happen`);
          if (!own?.check && (!f.grader || !allowedGraders.has(f.grader.kind))) push(s.key, `${at}.grader`, `${name}: choose how it is detected (${[...allowedGraders].join(', ')})`);
        });
        for (const t of sc?.criticalFailures ?? []) if (!cfIds.has(t.id.toLowerCase())) push(s.key, `${s.key}.criticalFailures`, `Rubric: the template’s critical failure ${t.id} (“${t.text}”) must be in the rubric`);
        break;
      }
      default:
        break;
    }
  }
  if (ctx && stage === 'author' && !ctx.ready) push('project', 'project.ready', 'The project’s setup is not finished yet (Setup tab); the PM finishes it before tasks are written', 'pm');
  // D-194: a job's case problems are its case keys' (the PM's), listed briefly.
  const casesKey = taskSectionsOf(form).find((x) => x.kind === 'cases')?.key;
  return opts.job && casesKey ? jobCaseProblems(out, casesKey) : out;
}

// ───────────────────────── what the agent sees ─────────────────────────

type Field = TemplateProfileField;
const visible = (f: { visibility?: string }) => (f.visibility ?? 'author_and_agent') === 'author_and_agent';
/**
 * D-169 (A2 §5, R6): a structured field's items keep only their agent-visible sub-fields: the template's `itemFields`
 * merged with the type's built-in ones (`itemFieldsOf`). Before, a field without declared `itemFields` went whole, so a
 * policy citation's grader-only notes (applies to, rationale, exception) and its text hash reached the agent.
 */
function projectValue(f: Field, v: unknown): unknown {
  const subs = itemFieldsOf(f as Parameters<typeof itemFieldsOf>[0]);
  if (!Array.isArray(v) || !subs.length) return v;
  return v.map((item) => (isObj(item) ? Object.fromEntries(subs.filter((x) => visible(x) && x.key in item).map((x) => [x.key, projectValue(x as Field, item[x.key])])) : item));
}
function visibleValues(fields: Field[], values: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (visible(f) && !isEmpty(values[f.key])) out[f.key] = projectValue(f, values[f.key]);
  return out;
}

/**
 * The task body's sections for the RL Gym (contracts-e022 §7 as agreed): `{section key: {declared field: value}}`, for
 * task-level sections only, with only the fields the template declares visible to the agent. Order, titles and kinds
 * come from the template. Kind-structured content (SOP links, decision points, the profile) travels in its own fields.
 */
export function taskBodySectionsV2(form: TemplateProfileV2, output: unknown): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const s of taskSectionsOf(form)) {
    // D-153: the cases and the rubric never reach the agent, whatever their declared fields say.
    if (HIDDEN_KINDS.has(s.kind)) continue;
    // D-174: the agent's answer form never travels, whatever a draft holds for it.
    const values = visibleValues(authorFieldsOf(s) as Field[], fieldValuesOf(s, sectionValue(output, s.key)));
    if (Object.keys(values).length) out[s.key] = values;
  }
  return out;
}

export interface AgentViewSection {
  key: string;
  title: string;
  kind: string;
  content: Record<string, unknown>;
  /**
   * D-177: the lines the agent's text has under this section's title where the RL Gym fixes their wording (regulations,
   * tables and cited rules), shown as they are.
   */
  lines?: string[];
}

/**
 * D-177 (A2 R5 (a), R6): the RL Gym's own lines (74129b2) for the regulations in force, a table and a cited rule, word for
 * word, so "View as agent" reads as the agent's text does (which the instructions hash covers). As the RL Gym's renderer
 * does, every value is trimmed, a number prints as its digits, and an empty part is left out whole. Pure.
 */
export const REGULATIONS_IN_FORCE = 'Regulations in force:';
/** A value as the agent's text prints it: a string trimmed of surrounding spaces, a number as its digits, anything else empty. */
const printed = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
/** A regulation in force: an empty jurisdiction or version drops that part with its comma. The title has no fallback. */
export function regulationLine(g: { regulationId: string; title: string; jurisdiction?: string | null; version?: string | null }): string {
  const version = printed(g.version);
  return `- ${printed(g.title)} (${[`regulation ${printed(g.regulationId)}`, printed(g.jurisdiction), version ? `version ${version}` : ''].filter(Boolean).join(', ')})`;
}
/** A table: the key stands in for an empty title, and an empty version is left out. Its rows are never listed. */
export function tableLine(t: { tableKey: string; title?: string | null; version?: number | string | null }): string {
  const [key, version] = [printed(t.tableKey), printed(t.version)];
  return `Table ${printed(t.title) || key} (${[`table ${key}`, version ? `version ${version}` : ''].filter(Boolean).join(', ')})`;
}
/**
 * A cited rule as the agent reads it: the rule, then its version, locator and quote, each left out whole when empty
 * (` v…`, ` (…)`, `: "…"`), then each note that reaches the agent and is written. Never the text hash.
 */
export function citationLine(c: Record<string, unknown>): string {
  const [version, locator, quote] = [printed(c.ruleVersion), printed(c.locator), printed(c.quote)];
  const notes = (
    [
      ['appliesTo', 'Applies to'],
      ['rationale', 'Why'],
      ['exception', 'Exception'],
    ] as const
  ).flatMap(([k, label]) => (printed(c[k]) ? [`. ${label}: ${printed(c[k])}`] : []));
  return `- Rule ${printed(c.ruleId)}${version ? ` v${version}` : ''}${locator ? ` (${locator})` : ''}${quote ? `: "${quote}"` : ''}${notes.join('')}`;
}

/**
 * "View as agent" (the screen): what the agent receives, under the template's own section titles and order: the
 * designer's template-level content, agent-visible fields, the profile, the SOP links and the decision points. Never the
 * cases, their keys, the rubric or private fields; it says what it left out.
 */
export function agentViewV2(form: TemplateProfileV2, output: unknown, ctx?: Pick<TaskContextV2, 'sops' | 'profiles'> & Partial<Pick<TaskContextV2, 'projectSections' | 'library'>>): { title: string; sections: AgentViewSection[]; hidden: string[] } {
  const sections: AgentViewSection[] = [];
  const hidden: string[] = [];
  for (const s of templateSectionsOf(form)) {
    const content = visibleValues(s.fields as Field[], s.content ?? {});
    if (Object.keys(content).length) sections.push({ key: s.key, title: s.title, kind: s.kind, content });
  }
  // The project's own settings the agent sees (confirmed project-level sections, agent-visible fields only).
  for (const p of ctx?.projectSections ?? []) if (Object.keys(p.values).length) sections.push({ key: p.key, title: p.title, kind: p.kind, content: p.values });
  // D-175 (A2 §4, R5 (a)): the regulations and tables the agent can read, listed under the template's own section titles;
  // their text and rows are read through regulation.read and table.read, never copied here.
  // D-177: in the RL Gym's own lines.
  for (const s of projectSectionsOf(form)) {
    if (s.kind === 'regulations' && ctx?.library?.regulations.length) sections.push({ key: s.key, title: s.title, kind: s.kind, content: {}, lines: [REGULATIONS_IN_FORCE, ...ctx.library.regulations.map(regulationLine)] });
    const t = s.kind === 'table' ? ctx?.library?.tables.find((x) => x.tableKey === s.key) : undefined;
    if (t) sections.push({ key: s.key, title: s.title, kind: s.kind, content: {}, lines: [tableLine(t)] });
  }
  for (const s of taskSectionsOf(form)) {
    const c = sectionValue(output, s.key);
    if (s.kind === 'cases' || s.kind === 'rubric') {
      hidden.push(s.title);
      continue;
    }
    const content: Record<string, unknown> = visibleValues(authorFieldsOf(s) as Field[], fieldValuesOf(s, c));
    if (authorFieldsOf(s).some((f) => !visible(f) && !isEmpty(fieldValuesOf(s, c)[f.key]))) hidden.push(`${s.title}: private fields`);
    // D-177 (R6): cited rules read as the RL Gym's lines under their field's label, never as JSON or with the text hash.
    const lines: string[] = [];
    for (const f of authorFieldsOf(s)) {
      const items = f.type === 'policy_citation' ? content[f.key] : undefined;
      if (!Array.isArray(items)) continue;
      lines.push(`${f.label}:`, ...items.map((it) => citationLine(isObj(it) ? it : {})));
      delete content[f.key];
    }
    if (s.kind === 'facts' && str(c.profileKey)) {
      const p = ctx?.profiles.find((x) => x.key === str(c.profileKey) && x.version === c.profileVersion) ?? ctx?.profiles.find((x) => x.key === str(c.profileKey));
      content.profile = p ? `${p.name} (${p.entity})` : str(c.profileKey);
      // contracts-e022 §6: the profile's parts the agent sees are those its section declares visible (none when it
      // declares no fields); private parts are listed as left out.
      const parts = form.sections.find((x) => x.kind === 'profile' && x.level === 'project')?.fields ?? [];
      for (const f of parts) {
        const v = p?.body[f.key];
        if (isEmpty(v)) continue;
        if (visible(f)) content[`profile: ${f.label}`] = v;
        else hidden.push(`profile: ${f.label}`);
      }
    }
    if (s.kind === 'sop') {
      const l = c as SopLinks;
      const name = (id: string) => {
        const x = ctx?.sops.find((y) => y.sopId === id);
        return x ? `${id} ${x.title} (v${x.version})` : id;
      };
      if (str(l.primary)) {
        content.primary = name(str(l.primary));
        // The primary SOP reaches the agent in full; conditional SOPs by id, title and the decision points leading to them.
        const text = ctx?.sops.find((y) => y.sopId === str(l.primary))?.text;
        if (text) content.primaryText = text;
      }
      if (strs(l.conditional).length) content.conditional = strs(l.conditional).map(name);
    }
    if (s.kind === 'procedure' && Array.isArray(c.decisionPoints)) content.decisionPoints = (c.decisionPoints as DecisionPoint[]).map((d) => ({ step: d.step, ...(d.ruleId ? { rule: d.ruleId } : {}), ...(d.sopId ? { sop: d.sopId } : {}), record: d.record }));
    if (Object.keys(content).length || lines.length) sections.push({ key: s.key, title: s.title, kind: s.kind, content, ...(lines.length ? { lines } : {}) });
  }
  return { title: taskTitleV2(form, output), sections, hidden };
}
