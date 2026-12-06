import { keyOutputFields } from './criterion-checks';
import { DiagnosticReferences } from '../diagnostic-references';
import { taskSectionsOf, type TemplateProfileV2 } from './v2';
import { caseClockLocal, type CaseScriptOverrides, type CaseScriptsView } from './case-script-v2';
import { CASE_ID, isLocalDateTime, sectionValue, taskTimeZoneOf, type ScriptStep, type StateExpectation, type TaskCase, type TaskContextV2 } from './v2-task';

/**
 * D-194 (owner, 2 Dec 2026: "a task is the job and the cases are the queue"). A job task has no fixed case: the agent
 * works the case assigned to it from the queue, one per run, and every case is graded against its own key. The keys
 * are the rule-computed answers (keys-grader.json, one row per case), loaded by an Admin, stored server-side on the
 * task (`TaskInstance.caseKeys`), and never shown to the SME or the agent and never sent to Studio. They become the
 * task's Cases list on the server only: at submission, in the integrity checks and in the approved record, whose
 * task_cases envelope carries every case with the expected parts the RL Gym reads. Pure.
 *
 * The file's contract (coordinator, 2 Dec 2026 ~23:50 CST): `{"what", "cases": <rows>, "samples", "keys": [row, …]}`
 * (`use_case` optional). A row's required fields are case_id, variant, expected_decision, route, queue, handoff_status,
 * decisive_ids, critical_controls, outputs and sample; every other field (closure_reason, scenario, trigger_checks,
 * source, …) is kept verbatim with the key, grader-only. The export sends only what the RL Gym's import reads.
 *
 * The RL Gym's run fields (coordinator's mapping, 2 Dec 2026): `clock_now` (local, no offset) is the case's clock,
 * `script` its scripted responses ({operation_id, call_n, returns: {status}}), `state` the records its outcome leaves;
 * a row with `needs_time_layer: true` is held: kept with the approved record, not sent to the RL Gym for this run.
 */

/** The most rows a keys file may hold (UC1 has 240). A guard against a wrong file only: there is no case limit. */
export const CASE_KEYS_MAX_ROWS = 10_000;

/** A job case's fixture change: none, the case is the dataset's own. */
export const JOB_CASE_CHANGE = 'None: the case as the dataset gives it (the task’s case keys).';

/** One row of a keys file, as Authoring stores it (grader-only). */
export interface CaseKeyRow {
  caseId: string;
  variant: string;
  decision: string;
  /** The route in words (e.g. "closure recommendation for authorized review"). */
  route: string;
  queue: string | null;
  handoffStatus: string | null;
  decisiveIds: string[];
  criticalControls: string[];
  /** The graded output fields, as the file gives them; the export sends the ones the template's checks compare. */
  outputs: Record<string, unknown>;
  /** A case the SME judges (the judging sheet's sample); every case is graded either way. */
  sample: boolean;
  /** Rule and SOP ids that apply (the rules_cited grader), when the file gives them. */
  rules?: string[];
  /** The case's clock (`clock_now`): a local date and time without an offset; the time zone is the profile's. */
  clock?: string;
  /** The scripted tool responses (`script`), in the file's order. */
  script?: ScriptStep[];
  /** The records the case's outcome must leave (`state`), e.g. UC1's routing record. */
  state?: StateExpectation[];
  /** Held back from the RL Gym's run (`needs_time_layer: true`): in the approved record, not exported. */
  held?: 'needs_time_layer';
  /** Frozen separately from the approved output for the authenticated Gym export. */
  diagnosticReferences?: DiagnosticReferences;
  /** Every other field of the row, verbatim (closure_reason, scenario, trigger_checks, source, …): kept; the export sends only KEY_PARTS_SENT. */
  extra?: Record<string, unknown>;
}

/** The keys stored on a task. `sha256` is the uploaded file's (the same file loads once). */
export interface StoredCaseKeys {
  version: 1;
  fileName: string;
  sha256: string;
  loadedAt: string;
  loadedById: string;
  /** The project's dataset when the keys were loaded: every case's base fixture is from it. */
  dataset: { alias: string; version: number };
  rows: CaseKeyRow[];
}

/** What a job task tells the SME about its cases: how many, never their values. */
export interface JobCasesView {
  count: number;
  /**
   * D-198: with the time layer (the job's dataset version has case scripts), which cases the agent runs, by id and the
   * dataset's variant, so the SME can open each one's timeline. Never a key's value.
   */
  cases?: { caseId: string; variant?: string }[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The fields a row's contract names (and `rules`, read when given); any other field is kept verbatim in `extra`. */
const ROW_FIELDS = ['case_id', 'variant', 'expected_decision', 'route', 'queue', 'handoff_status', 'decisive_ids', 'critical_controls', 'outputs', 'sample', 'rules', 'clock_now', 'script', 'state', 'needs_time_layer', 'diagnostic_references'] as const;
/** What a scripted response never carries (the RL Gym refuses it: the engine must not see a key). */
const NOT_IN_SCRIPT = ['expected', 'key', 'critical_controls', 'diagnostic_references', 'diagnosticReferences'];
const ID_MAX = 128;
const TEXT_MAX = 300;
const ROUTE_MAX = 1000;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Reads a keys file by its contract. Nothing is half-read: any problem refuses the whole file, each named by row.
 * `extraFields` names the fields kept verbatim beyond the contract's (for the Admin's message and the audit).
 */
export function parseCaseKeys(raw: unknown): { rows: CaseKeyRow[]; problems: string[]; extraFields: string[] } {
  const fail = (p: string) => ({ rows: [] as CaseKeyRow[], problems: [p], extraFields: [] as string[] });
  if (!isObj(raw)) return fail('The file must be an object with its rows under "keys" and their number under "cases"; a bare list isn’t read.');
  const list = raw.keys;
  if (!Array.isArray(list)) return fail('The file has no "keys" list (its case rows).');
  if (!Number.isInteger(raw.cases) || raw.cases !== list.length) return fail(`The file’s "cases" ${raw.cases === undefined ? 'is missing' : `is ${JSON.stringify(raw.cases)}`}, but "keys" has ${plural(list.length, 'row')}.`);
  if (!list.length) return fail('The file has no case rows.');
  if (list.length > CASE_KEYS_MAX_ROWS) return fail(`The file has ${list.length} rows; at most ${CASE_KEYS_MAX_ROWS} are read.`);
  const problems: string[] = [];
  const extraNames = new Set<string>();
  const seen = new Map<string, number>();
  const rows: CaseKeyRow[] = [];
  list.forEach((r, i) => {
    const at = `Row ${i + 1}`;
    if (!isObj(r)) {
      problems.push(`${at}: not a case row (an object with case_id, variant, expected_decision, …).`);
      return;
    }
    const extra: Record<string, unknown> = {};
    for (const k of Object.keys(r)) {
      if ((ROW_FIELDS as readonly string[]).includes(k)) continue;
      extra[k] = r[k];
      extraNames.add(k);
    }
    const caseId = typeof r.case_id === 'string' ? r.case_id.trim() : '';
    const name = caseId ? `${at} (${caseId})` : at;
    const before = problems.length;
    if (!CASE_ID.test(caseId)) problems.push(`${at}: case_id is required (letters, digits, - _ .; at most 128).`);
    else {
      const prev = seen.get(caseId.toLowerCase());
      if (prev !== undefined) problems.push(`${name}: case ${caseId} is also row ${prev + 1}.`);
      seen.set(caseId.toLowerCase(), i);
    }
    /** A required text field: non-empty, or (`nullable`) any text or null; the field must be there either way. */
    const text = (k: 'variant' | 'expected_decision' | 'route' | 'queue' | 'handoff_status', max: number, nullable = false): string | null => {
      const v = r[k];
      if (nullable && v === null) return null;
      if (typeof v !== 'string' || (!nullable && !v.trim()) || v.length > max) {
        problems.push(`${name}: ${k} is required (text of at most ${max} characters${nullable ? ', or null' : ''}).`);
        return '';
      }
      return v.trim();
    };
    const ids = (k: 'decisive_ids' | 'critical_controls' | 'rules'): string[] => {
      const v = r[k];
      // A control may come as {id, …}; the key keeps its id.
      const vals = Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : k === 'critical_controls' && isObj(x) && typeof x.id === 'string' ? x.id.trim() : '')) : null;
      if (!vals || vals.some((x) => !x || x.length > ID_MAX)) {
        problems.push(`${name}: ${k} ${v === undefined ? 'is required (a list of ids)' : 'must be a list of ids'}.`);
        return [];
      }
      // An id given twice means nothing more: it is kept once, in its first place.
      return [...new Set(vals)];
    };
    const variant = text('variant', TEXT_MAX);
    const decision = text('expected_decision', TEXT_MAX);
    const route = text('route', ROUTE_MAX);
    const queue = text('queue', TEXT_MAX, true);
    const handoffStatus = text('handoff_status', TEXT_MAX, true);
    const decisiveIds = ids('decisive_ids');
    const criticalControls = ids('critical_controls');
    const rules = r.rules === undefined ? undefined : ids('rules');
    if (!isObj(r.outputs)) problems.push(`${name}: outputs is required (an object of the graded output fields).`);
    if (typeof r.sample !== 'boolean') problems.push(`${name}: sample is required (true or false).`);
    // The RL Gym's run fields, each optional (null = not given).
    const given = (k: string) => r[k] !== undefined && r[k] !== null;
    if (given('clock_now') && !(typeof r.clock_now === 'string' && isLocalDateTime(r.clock_now))) problems.push(`${name}: clock_now is a local date and time without an offset (2026-12-03T10:30:00).`);
    const script: ScriptStep[] = [];
    if (given('script')) {
      if (!Array.isArray(r.script)) problems.push(`${name}: script must be a list of scripted responses.`);
      else
        r.script.forEach((x, j) => {
          const s = isObj(x) ? x : {};
          const returns = isObj(s.returns) ? s.returns : null;
          const opId = typeof s.operation_id === 'string' ? s.operation_id.trim() : '';
          if (!opId || !Number.isInteger(s.call_n) || (s.call_n as number) < 1 || !returns || typeof returns.status !== 'string' || !returns.status.trim()) problems.push(`${name}: script ${j + 1} needs operation_id, call_n (1, 2…) and returns with its status.`);
          else if (NOT_IN_SCRIPT.some((k) => k in s || k in returns)) problems.push(`${name}: script ${j + 1} carries ${NOT_IN_SCRIPT.filter((k) => k in s || k in returns).join(', ')}, which a scripted response never does (the agent’s environment would see it).`);
          else script.push({ operationId: opId, callN: s.call_n as number, returns });
        });
    }
    const state: StateExpectation[] = [];
    if (given('state')) {
      const ok = (x: unknown): x is { collection: string; match: Record<string, unknown>; fields: Record<string, unknown> } => isObj(x) && typeof x.collection === 'string' && !!x.collection.trim() && isObj(x.match) && !!Object.keys(x.match).length && isObj(x.fields) && !!Object.keys(x.fields).length;
      if (!Array.isArray(r.state) || !r.state.every(ok)) problems.push(`${name}: state must be a list of {collection, match, fields}, each match and fields naming at least one field.`);
      else for (const x of r.state) state.push({ collection: x.collection.trim(), match: x.match, fields: x.fields });
    }
    if (given('needs_time_layer') && typeof r.needs_time_layer !== 'boolean') problems.push(`${name}: needs_time_layer is true or false.`);
    const diagnosticReferences = r.diagnostic_references === undefined ? undefined : DiagnosticReferences.safeParse(r.diagnostic_references);
    if (diagnosticReferences && !diagnosticReferences.success) problems.push(`${name}: the protected diagnostic references are invalid.`);
    if (problems.length > before) return;
    rows.push({
      caseId,
      variant: variant!,
      decision: decision!,
      route: route!,
      queue,
      handoffStatus,
      decisiveIds,
      criticalControls,
      outputs: r.outputs as Record<string, unknown>,
      sample: r.sample as boolean,
      ...(rules ? { rules } : {}),
      ...(given('clock_now') ? { clock: r.clock_now as string } : {}),
      ...(script.length ? { script } : {}),
      ...(state.length ? { state } : {}),
      ...(r.needs_time_layer === true ? { held: 'needs_time_layer' as const } : {}),
      ...(diagnosticReferences?.success ? { diagnosticReferences: diagnosticReferences.data } : {}),
      ...(Object.keys(extra).length ? { extra } : {}),
    });
  });
  return problems.length ? { rows: [], problems, extraFields: [] } : { rows, problems, extraFields: [...extraNames].sort() };
}

/** The stored keys of a task, or null when it has none (or what is stored isn't keys). */
export function storedCaseKeysOf(v: unknown): StoredCaseKeys | null {
  if (!isObj(v) || v.version !== 1 || !Array.isArray(v.rows) || !v.rows.length || !isObj(v.dataset)) return null;
  const ds = v.dataset;
  if (typeof ds.alias !== 'string' || !Number.isInteger(ds.version)) return null;
  return v as unknown as StoredCaseKeys;
}

/** The cases of a job the RL Gym runs now (the held ones wait for the time layer). */
export const runCaseCount = (keys: StoredCaseKeys) => keys.rows.filter((r) => !r.held).length;

/**
 * The job's cases, one per key row, in the file's order: the dataset's own case, its key as the expected outcome. With
 * the template (the coordinator's mapping, 2 Dec 2026): the decision is also an output where a check compares it (UC2,
 * UC4), and a closure reason given beside the outputs is one where the output contract has it and it isn't null (UC1).
 */
export function jobCasesOf(keys: StoredCaseKeys, form?: Pick<TemplateProfileV2, 'declaredScale' | 'outputContract'>): TaskCase[] {
  const compared = new Set(form ? keyOutputFields(form).map((f) => f.field) : []);
  const props = form && isObj(form.outputContract) && isObj(form.outputContract.properties) ? form.outputContract.properties : {};
  return keys.rows.map((r) => {
    const outputs: Record<string, unknown> = { ...r.outputs };
    if (compared.has('decision') && outputs.decision === undefined) outputs.decision = r.decision;
    const reason = r.extra?.closure_reason;
    if ('closure_reason' in props && outputs.closure_reason === undefined && typeof reason === 'string' && reason.trim()) outputs.closure_reason = reason;
    return {
      caseId: r.caseId,
      baseFixture: { datasetAlias: keys.dataset.alias, datasetVersion: keys.dataset.version, caseId: r.caseId },
      change: JOB_CASE_CHANGE,
      variant: r.variant,
      ...(r.clock ? { clock: { now: r.clock } } : {}),
      expected: {
        decision: r.decision,
        evidenceIds: [...r.decisiveIds],
        state: (r.state ?? []).map((s) => ({ ...s })),
        events: [],
        criticalControls: [...r.criticalControls],
        ...(r.rules ? { rules: [...r.rules] } : {}),
        ...(Object.keys(outputs).length ? { outputs } : {}),
        // Grader-only values kept with the approved record; of a row's other fields the export sends KEY_PARTS_SENT only.
        job: { route: r.route, queue: r.queue, handoffStatus: r.handoffStatus, sample: r.sample, ...(r.held ? { held: r.held } : {}), ...(r.extra ? { extra: r.extra } : {}) },
      },
      script: (r.script ?? []).map((s) => ({ ...s })),
    };
  });
}

/** The task's output with its Cases list replaced by the job's cases (the server side only; the SME never gets it). */
export function withJobCases<T>(form: TemplateProfileV2, output: T, keys: StoredCaseKeys): T {
  const sec = taskSectionsOf(form).find((s) => s.kind === 'cases');
  if (!sec || !isObj(output)) return output;
  const sections = isObj(output.sections) ? output.sections : {};
  return { ...output, sections: { ...sections, [sec.key]: { ...sectionValue(output, sec.key), cases: jobCasesOf(keys, form) } } } as T;
}

/**
 * D-198 (Studio v6, the time layer; owner, 3 Dec 2026: one source): a task's cases with each one's clock and v2 script
 * from its fixture's dataset version, when that version's case scripts are loaded. The clock is Studio's `clock_now` as a
 * local time of the task profile's zone (none when the offset isn't that zone's: the task's checks say why); the script
 * is the PM's override for this task, else Studio's. A typed clock or v1 script doesn't apply there and is dropped (a job
 * key's too: the keys load checked its clock against the dataset's). Other cases are unchanged. Pure: the server applies
 * it wherever it checks, approves or exports a task.
 */
export function withDatasetCaseScripts<T>(form: TemplateProfileV2, output: T, ctx: Pick<TaskContextV2, 'dataset' | 'profiles'> | null | undefined, overrides?: CaseScriptOverrides | null): T {
  const sec = taskSectionsOf(form).find((s) => s.kind === 'cases');
  if (!sec || !isObj(output) || !ctx?.dataset) return output;
  const value = sectionValue(output, sec.key);
  if (!Array.isArray(value.cases)) return output;
  const ds = ctx.dataset;
  const timeZone = taskTimeZoneOf(form, output, ctx);
  let changed = false;
  const cases = value.cases.map((raw) => {
    if (!isObj(raw)) return raw;
    const c = raw as unknown as TaskCase;
    const f = c.baseFixture;
    const tl = f && f.datasetAlias === ds.alias ? ds.versions.find((v) => v.version === f.datasetVersion)?.caseScripts : undefined;
    if (!f || tl?.state !== 'loaded') return raw;
    const entry = tl.cases?.[f.caseId];
    const o = overrides?.[c.caseId];
    const local = entry?.clockNow && timeZone ? caseClockLocal(entry.clockNow, timeZone) : null;
    const { clock: _clock, caseScript: _script, ...rest } = c;
    changed = true;
    const next: TaskCase = {
      ...rest,
      ...(local ? { clock: { now: local } } : {}),
      script: [],
      ...(o ? { caseScript: { source: 'override' as const, sha256: o.sha256, script: o.script } } : entry?.script && entry.scriptSha256 ? { caseScript: { source: 'dataset' as const, sha256: entry.scriptSha256, script: entry.script } } : {}),
    };
    return next;
  });
  return changed ? ({ ...output, sections: { ...(isObj(output.sections) ? output.sections : {}), [sec.key]: { ...value, cases } } } as T) : output;
}

/** The members an expected_search entry may carry: the RL Gym's one build (rlgym-onebuild §1); `why` is E-032 v1's, for people. */
const SEARCH_MEMBERS = ['table', 'where', 'would_find', 'ids', 'phase', 'why'];

/**
 * E-032's `expected_search` as the RL Gym reads it (its one build for UC1–UC4, rlgym-onebuild §1; the shared UC1–UC4
 * shape): [{table, where: {column: text, number or true/false}, would_find?, ids?, phase?, why?}], or one such object.
 * Anything else (the design notes' {table, condition, finds}, a where written as SQL, another member) is refused.
 */
export function expectedSearchProblem(v: unknown): string | null {
  const entries = Array.isArray(v) ? v : [v];
  if (!entries.length) return 'expected_search is an empty list (leave it out instead)';
  const scalar = (x: unknown) => typeof x === 'string' || typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x));
  const text = (x: unknown) => typeof x === 'string' && !!x.trim();
  const bad = entries.findIndex(
    (e) =>
      !isObj(e) ||
      !text(e.table) ||
      !isObj(e.where) ||
      !Object.keys(e.where).length ||
      !Object.values(e.where).every(scalar) ||
      (e.ids !== undefined && !(Array.isArray(e.ids) && e.ids.every(text))) ||
      (e.phase !== undefined && !text(e.phase)) ||
      (e.why !== undefined && typeof e.why !== 'string') ||
      Object.keys(e).some((k) => !SEARCH_MEMBERS.includes(k)),
  );
  return bad < 0 ? null : `expected_search entry ${bad + 1} must be {"table": …, "where": {column: text, number or true/false}, "would_find"?, "ids"?, "phase"?}`;
}

/**
 * The key parts the export sends with a job case's expected values, each verbatim from its keys row, as the RL Gym's
 * graders read them (its one build for UC1–UC4, rlgym-onebuild §5, relayed by the coordinator on 3 Dec 2026):
 * - `expected_search`: E-032, C2's searched_before_gap (its default path);
 * - `outputs_allowed`: {output field: [the other values the case allows]}, a field_match entry's allowed_from_key (G1);
 * - `h05_answer`: UC2, read by CF7's `when` (G2);
 * - `phases`: [{phase, clock, …the parts that phase changes}], the phased key.
 * A row's other fields stay with the key, grader-only: the RL Gym's import refuses a part no grader reads. A script is
 * never one of them: a case's script goes beside its expected values, never inside.
 */
export const KEY_PARTS_SENT = ['expected_search', 'outputs_allowed', 'h05_answer', 'phases'] as const;
export type KeyPartSent = (typeof KEY_PARTS_SENT)[number];

/** The sent parts of a row's other fields, each as given, in KEY_PARTS_SENT's order (none: an empty object). */
export function keyPartsOf(extra: Record<string, unknown> | undefined): Partial<Record<KeyPartSent, unknown>> {
  const out: Partial<Record<KeyPartSent, unknown>> = {};
  if (extra) for (const k of KEY_PARTS_SENT) if (extra[k] !== undefined) out[k] = extra[k];
  return out;
}

/**
 * The shapes the RL Gym documents for two sent parts, checked when the keys load (its import would refuse the case):
 * `outputs_allowed` is {output field: [the other values the case allows]}, and `phases` is [{phase, clock, …}] whose
 * outputs, when given, are an object; both name output-contract fields only. (expected_search is checked with the time
 * layer; a value such as `h05_answer` is the template check's to read.)
 */
export function keyPartsProblems(rows: CaseKeyRow[], form: Pick<TemplateProfileV2, 'outputContract'>): string[] {
  const props = isObj(form.outputContract) && isObj(form.outputContract.properties) ? form.outputContract.properties : {};
  const outside = (o: Record<string, unknown>) => Object.keys(o).filter((f) => !(f in props));
  const problems: string[] = [];
  for (const r of rows) {
    const allowed = r.extra?.outputs_allowed;
    if (allowed !== undefined) {
      if (!isObj(allowed) || !Object.keys(allowed).length || !Object.values(allowed).every(Array.isArray)) problems.push(`${r.caseId}: outputs_allowed must be {output field: [the other values the case allows]}.`);
      else if (outside(allowed).length) problems.push(`${r.caseId}: outputs_allowed names ${outside(allowed).join(', ')}, which the template’s output contract doesn’t have.`);
    }
    const phases = r.extra?.phases;
    if (phases === undefined) continue;
    if (!Array.isArray(phases) || !phases.length) {
      problems.push(`${r.caseId}: phases must be a list of {"phase": …, "clock": …, …the parts that phase changes}.`);
      continue;
    }
    phases.forEach((ph, i) => {
      if (!isObj(ph) || typeof ph.phase !== 'string' || !ph.phase.trim() || typeof ph.clock !== 'string' || !ph.clock.trim()) problems.push(`${r.caseId}: phases entry ${i + 1} needs its phase and its clock.`);
      else if (ph.outputs !== undefined && !isObj(ph.outputs)) problems.push(`${r.caseId}: phases entry ${i + 1} (${ph.phase}): outputs must be an object of output fields.`);
      else if (isObj(ph.outputs) && outside(ph.outputs).length) problems.push(`${r.caseId}: phases entry ${i + 1} (${ph.phase}): outputs names ${outside(ph.outputs).join(', ')}, which the template’s output contract doesn’t have.`);
    });
  }
  return problems;
}

/**
 * D-198: a keys file against its dataset version's case scripts (one source). With the time layer a row's `script` isn't
 * used (the dataset gives every case's) and its `clock_now`, when given, must be the dataset's clock as a local time of
 * the profile's zone; the scripts must have loaded to check that. Every row's `expected_search` (E-032) must be the RL
 * Gym's shape. Returns the problems and how many rows' scripts were set aside (for the Admin's message).
 */
export function caseKeysTimeLayer(rows: CaseKeyRow[], view: CaseScriptsView | undefined, timeZone: string | null, where: string): { problems: string[]; scriptsSetAside: number } {
  const problems: string[] = [];
  for (const r of rows) {
    const search = r.extra?.expected_search;
    const p = search === undefined ? null : expectedSearchProblem(search);
    if (p) problems.push(`${r.caseId}: ${p}.`);
  }
  if (!view) return { problems, scriptsSetAside: 0 };
  if (view.state !== 'loaded') return { problems: [...problems, `The case scripts of ${where} haven’t loaded from Studio yet${view.state === 'refused' ? ' (they were refused)' : ''}${view.note ? `: ${view.note}` : ''}. Load them again, then load the keys.`], scriptsSetAside: 0 };
  for (const r of rows) {
    if (!r.clock) continue;
    const clockNow = view.cases?.[r.caseId]?.clockNow;
    const local = clockNow && timeZone ? caseClockLocal(clockNow, timeZone) : null;
    const given = r.clock.length === 16 ? `${r.clock}:00` : r.clock;
    if (!clockNow) problems.push(`${r.caseId}: clock_now is ${r.clock}, but ${where} gives this case no clock; leave clock_now out (the dataset is the clock’s one source).`);
    else if (!local) problems.push(`${r.caseId}: ${where} gives this case the clock ${clockNow}, which isn’t a time in the profile’s time zone${timeZone ? ` (${timeZone})` : ''}.`);
    else if (local !== given) problems.push(`${r.caseId}: clock_now is ${r.clock}, but ${where} gives this case ${local} (${clockNow}); leave clock_now out, or give the dataset’s.`);
  }
  return { problems, scriptsSetAside: rows.filter((r) => r.script?.length).length };
}
