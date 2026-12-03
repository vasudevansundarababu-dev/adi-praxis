import { taskSectionsOf, type TemplateProfileV2 } from './v2';
import { CASE_ID, sectionValue, type TaskCase } from './v2-task';

/**
 * D-194 (owner, 2 Dec 2026: "a task is the job and the cases are the queue"). A job task has no fixed case: the agent
 * works the case assigned to it from the queue, one per run, and every case is graded against its own key. The keys
 * are the rule-computed answers (keys-grader.json, one row per case), loaded by an Admin, stored server-side on the
 * task (`TaskInstance.caseKeys`), and never shown to the SME or the agent and never sent to Studio. They become the
 * task's Cases list on the server only: at submission, in the integrity checks and in the approved record, whose
 * task_cases envelope carries every case with its expected values. Pure.
 */

/** The most rows a keys file may hold (UC1 has 240). A sanity bound only: there is no per-screen case limit. */
export const CASE_KEYS_MAX_ROWS = 10_000;

/** A job case's fixture change: none, the case is the dataset's own. */
export const JOB_CASE_CHANGE = 'None: the case as the dataset gives it (the task’s case keys).';

/** One row of a keys file, as Authoring stores it (grader-only). */
export interface CaseKeyRow {
  caseId: string;
  decision: string;
  closureReason?: string | null;
  route?: string | null;
  queue?: string | null;
  handoffStatus?: string | null;
  decisiveIds: string[];
  criticalControls: string[];
  outputs?: Record<string, unknown>;
  rules?: string[];
  variant?: string;
  /** A case the SME judges (the judging sheet's sample); every case is graded either way. */
  sample: boolean;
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
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The fields a row may carry; any other field is named back to the Admin and left out. */
const ROW_FIELDS = ['case_id', 'expected_decision', 'decision', 'closure_reason', 'route', 'queue', 'handoff_status', 'decisive_ids', 'critical_controls', 'outputs', 'rules', 'variant', 'sample'] as const;

/**
 * Reads a keys file: a list of rows, or an object holding the list under `cases`, `rows` or `keys`. Each row:
 * `case_id` (required), `expected_decision` (required; `decision` is read the same), `closure_reason`, `route`, `queue`,
 * `handoff_status` (text or null), `decisive_ids` and `critical_controls` (lists of ids; a control may be `{id, …}`),
 * `outputs` (the values the template's criterion checks compare, e.g. C1's trigger checks), `rules` (rule and SOP ids),
 * `variant` (text) and `sample` (true or false). Nothing is half-read: any problem refuses the whole file.
 */
export function parseCaseKeys(raw: unknown): { rows: CaseKeyRow[]; problems: string[]; ignored: string[] } {
  const problems: string[] = [];
  const ignored = new Set<string>();
  const list = Array.isArray(raw) ? raw : isObj(raw) ? [raw.cases, raw.rows, raw.keys].find(Array.isArray) : undefined;
  if (!list) return { rows: [], problems: ['The file must be a list of case rows, or an object with its rows under "cases".'], ignored: [] };
  if (!list.length) return { rows: [], problems: ['The file has no case rows.'], ignored: [] };
  if (list.length > CASE_KEYS_MAX_ROWS) return { rows: [], problems: [`The file has ${list.length} rows; at most ${CASE_KEYS_MAX_ROWS} are read.`], ignored: [] };
  const seen = new Map<string, number>();
  const rows: CaseKeyRow[] = [];
  list.forEach((r, i) => {
    const at = `Row ${i + 1}`;
    if (!isObj(r)) {
      problems.push(`${at}: not a case row (an object with case_id and expected_decision).`);
      return;
    }
    for (const k of Object.keys(r)) if (!(ROW_FIELDS as readonly string[]).includes(k)) ignored.add(k);
    const caseId = typeof r.case_id === 'string' ? r.case_id.trim() : '';
    const name = caseId ? `${at} (${caseId})` : at;
    const before = problems.length;
    if (!CASE_ID.test(caseId)) problems.push(`${at}: case_id is required (letters, digits, - _ .; at most 128).`);
    else {
      const prev = seen.get(caseId.toLowerCase());
      if (prev !== undefined) problems.push(`${name}: case ${caseId} is also row ${prev + 1}.`);
      seen.set(caseId.toLowerCase(), i);
    }
    const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    if (r.expected_decision !== undefined && r.decision !== undefined && text(r.expected_decision) !== text(r.decision)) problems.push(`${name}: expected_decision and decision differ.`);
    const decision = text(r.expected_decision ?? r.decision);
    if (!decision) problems.push(`${name}: expected_decision is required.`);
    const optText = (k: 'closure_reason' | 'route' | 'queue' | 'handoff_status' | 'variant', nullable = true): string | null | undefined => {
      const v = r[k];
      if (v === undefined || (nullable && v === null)) return v as null | undefined;
      if (typeof v !== 'string' || v.length > 300) {
        problems.push(`${name}: ${k} must be text (at most 300 characters)${nullable ? ' or null' : ''}.`);
        return undefined;
      }
      return v.trim();
    };
    const ids = (k: 'decisive_ids' | 'critical_controls' | 'rules', required: boolean): string[] | undefined => {
      const v = r[k];
      if (v === undefined || v === null) {
        if (required) return [];
        return undefined;
      }
      const vals = Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x.trim() : isObj(x) && typeof x.id === 'string' && k === 'critical_controls' ? x.id.trim() : '')) : null;
      if (!vals || vals.some((x) => !x || x.length > 128)) {
        problems.push(`${name}: ${k} must be a list of ids.`);
        return undefined;
      }
      if (new Set(vals).size !== vals.length) problems.push(`${name}: ${k} lists an id twice.`);
      return vals;
    };
    const closureReason = optText('closure_reason');
    const route = optText('route');
    const queue = optText('queue');
    const handoffStatus = optText('handoff_status');
    const variant = optText('variant');
    const decisiveIds = ids('decisive_ids', true);
    const criticalControls = ids('critical_controls', true);
    const rules = ids('rules', false);
    if (r.outputs !== undefined && r.outputs !== null && !isObj(r.outputs)) problems.push(`${name}: outputs must be an object of output fields.`);
    if (r.sample !== undefined && typeof r.sample !== 'boolean') problems.push(`${name}: sample must be true or false.`);
    if (problems.length > before) return;
    rows.push({
      caseId,
      decision,
      ...(closureReason !== undefined ? { closureReason } : {}),
      ...(route !== undefined ? { route } : {}),
      ...(queue !== undefined ? { queue } : {}),
      ...(handoffStatus !== undefined ? { handoffStatus } : {}),
      decisiveIds: decisiveIds ?? [],
      criticalControls: criticalControls ?? [],
      ...(isObj(r.outputs) && Object.keys(r.outputs).length ? { outputs: r.outputs } : {}),
      ...(rules ? { rules } : {}),
      ...(variant ? { variant } : {}),
      sample: r.sample === true,
    });
  });
  return problems.length ? { rows: [], problems, ignored: [...ignored] } : { rows, problems, ignored: [...ignored] };
}

/** The stored keys of a task, or null when it has none (or what is stored isn't keys). */
export function storedCaseKeysOf(v: unknown): StoredCaseKeys | null {
  if (!isObj(v) || v.version !== 1 || !Array.isArray(v.rows) || !v.rows.length || !isObj(v.dataset)) return null;
  const ds = v.dataset;
  if (typeof ds.alias !== 'string' || !Number.isInteger(ds.version)) return null;
  return v as unknown as StoredCaseKeys;
}

/** The job's cases, one per key row, in the file's order: the dataset's own case, its key as the expected outcome. */
export function jobCasesOf(keys: StoredCaseKeys): TaskCase[] {
  return keys.rows.map((r) => ({
    caseId: r.caseId,
    baseFixture: { datasetAlias: keys.dataset.alias, datasetVersion: keys.dataset.version, caseId: r.caseId },
    change: JOB_CASE_CHANGE,
    ...(r.variant ? { variant: r.variant } : {}),
    expected: {
      decision: r.decision,
      evidenceIds: [...r.decisiveIds],
      state: [],
      events: [],
      criticalControls: [...r.criticalControls],
      ...(r.rules ? { rules: [...r.rules] } : {}),
      ...(r.outputs ? { outputs: r.outputs } : {}),
      // Grader-only values the export's task_cases contract doesn't carry yet (D-194: kept with the approved record).
      job: {
        ...(r.closureReason !== undefined ? { closureReason: r.closureReason } : {}),
        ...(r.route !== undefined ? { route: r.route } : {}),
        ...(r.queue !== undefined ? { queue: r.queue } : {}),
        ...(r.handoffStatus !== undefined ? { handoffStatus: r.handoffStatus } : {}),
        sample: r.sample,
      },
    },
    script: [],
  }));
}

/** The task's output with its Cases list replaced by the job's cases (the server side only; the SME never gets it). */
export function withJobCases<T>(form: TemplateProfileV2, output: T, keys: StoredCaseKeys): T {
  const sec = taskSectionsOf(form).find((s) => s.kind === 'cases');
  if (!sec || !isObj(output)) return output;
  const sections = isObj(output.sections) ? output.sections : {};
  return { ...output, sections: { ...sections, [sec.key]: { ...sectionValue(output, sec.key), cases: jobCasesOf(keys) } } } as T;
}
