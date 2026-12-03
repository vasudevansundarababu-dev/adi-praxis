import { checkKeyFields, type TemplateProfileV2 } from './v2';

/**
 * D-191 (D-220, the C1 trigger checks contract, 2 Dec 2026): what a case's key gives for the template's criterion checks.
 * A check such as C1's compares output fields with the key's `outputs` (`expected.outputs` in the task_cases export):
 * - `compare: "exact"`: one value, e.g. trigger_verification = met | not_met | unable_to_verify;
 * - `compare: "by_id"`: a list matched on `id_field`, each key item giving its `match` fields, e.g. trigger_checks =
 *   [{id: credit_count, met: true}, …]. `met` null means "can't tell" (strict: null is not false).
 * The output contract gives the allowed values. D-193 (the contract's §9, owner 2 Dec ~16:40 CST): a by_id list's ids
 * are each case's own, its alert scenario's `parameters.checks` (see `caseKeyOutputFields`); the contract's ids, when
 * it still lists them, are the fallback. The object holds only the fields a check compares. Pure.
 */
export interface KeyOutputField {
  /** The checked criterion (C1) and its check's summary, shown verbatim. */
  criterionId: string;
  summary: string;
  /** The output-contract field, also the key's `outputs` name. */
  field: string;
  /** The contract's title, else the field's name in words. */
  label: string;
  compare: string;
  /** exact: the allowed values, when the contract lists them. */
  values?: string[];
  /** by_id: the item field that names each item, the ids the contract allows (in its order), and the compared fields. */
  idField?: string;
  ids?: string[];
  match?: string[];
  /** by_id: per compared item field, whether "can't tell" (null) is allowed. */
  nullable?: Record<string, boolean>;
  /** D-193, by_id, one case's fields only: the case's scenario, when `ids` are its checks. */
  scenario?: string;
  /** D-193, by_id: the case's scenario checks that the output contract's own ids leave out. */
  outsideContract?: string[];
  /** D-193, by_id: the project's dataset gives no checks for the case's scenario, and the contract lists no ids. */
  idsMissing?: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);
const words = (name: string) => {
  const w = name.replace(/_/g, ' ').trim();
  return w ? w[0]!.toUpperCase() + w.slice(1) : name;
};
const typesOf = (schema: unknown): string[] => (isObj(schema) ? (Array.isArray(schema.type) ? schema.type.filter((t): t is string => typeof t === 'string') : typeof schema.type === 'string' ? [schema.type] : []) : []);

/** The output fields every case's key gives for the template's criterion checks, in the checks' order. */
export function keyOutputFields(form: Pick<TemplateProfileV2, 'declaredScale' | 'outputContract'>): KeyOutputField[] {
  const props = isObj(form.outputContract) && isObj(form.outputContract.properties) ? form.outputContract.properties : {};
  const out: KeyOutputField[] = [];
  for (const c of form.declaredScale?.criterionChecks ?? []) {
    if (c.check.kind !== 'field_match') continue;
    for (const f of checkKeyFields(c.check.params)) {
      if (out.some((x) => x.field === f.field)) continue;
      const schema = isObj(props[f.field]) ? (props[f.field] as Record<string, unknown>) : {};
      const label = typeof schema.title === 'string' && schema.title.trim() ? schema.title.trim() : words(f.field);
      if (f.compare === 'by_id' && f.idField && f.match?.length) {
        const item = isObj(schema.items) && isObj(schema.items.properties) ? schema.items.properties : {};
        const ids = strings(isObj(item[f.idField]) ? (item[f.idField] as Record<string, unknown>).enum : undefined);
        const nullable = Object.fromEntries(f.match.map((m) => [m, typesOf(item[m]).includes('null')]));
        out.push({ criterionId: c.id, summary: c.check.summary, field: f.field, label, compare: 'by_id', idField: f.idField, match: f.match, ...(ids?.length ? { ids } : {}), nullable });
      } else {
        const values = strings(schema.enum);
        out.push({ criterionId: c.id, summary: c.check.summary, field: f.field, label, compare: f.compare, ...(values?.length ? { values } : {}) });
      }
    }
  }
  return out;
}

/**
 * D-193 (the C1 contract's §9): one case's alert scenario and its checks (`parameters.checks`, verbatim and in the
 * scenario's order), as Studio's dataset version gives them per case: `cases[].scenario`, the "case scenario checks"
 * interface, in the strict form Studio's schema gives it (studio-case-scenario-checks.md, 2 Dec): `id` and `version`
 * required strings of 1–80 characters; `checks` optional (absent when the scenario record has none), 1–20 unique
 * non-empty strings of at most 80 characters. Taken whole when it fits, otherwise ignored whole: never read half. A
 * case with no alert has no scenario. Pure.
 */
export interface CaseScenario {
  id: string;
  version: string;
  checks?: string[];
}
export function caseScenarioOf(v: unknown): CaseScenario | null {
  const text = (x: unknown): x is string => typeof x === 'string' && x.length >= 1 && x.length <= 80;
  if (!isObj(v) || !text(v.id) || !text(v.version)) return null;
  if (v.checks === undefined) return { id: v.id, version: v.version };
  const checks = v.checks;
  if (!Array.isArray(checks) || !checks.length || checks.length > 20 || !checks.every(text) || new Set(checks).size !== checks.length) return null;
  return { id: v.id, version: v.version, checks: [...checks] };
}

/**
 * D-193: one case's key fields. A by_id list takes the case's scenario checks as its ids, in the scenario's order (any
 * the contract's own ids leave out are named in `outsideContract`). `scenario` undefined (no case, or no project data to
 * read) leaves the template's fields as they are; null, or a scenario without checks (the dataset gives none for this
 * case), keeps the contract's ids when it lists them and otherwise marks the list `idsMissing`. Only a template whose
 * criterion check compares a by_id list has such a list, so a template without one (UC4's, KYC's) is never asked for
 * checks, whatever its cases' scenarios. Pure.
 */
export function caseKeyOutputFields(fields: KeyOutputField[], scenario: CaseScenario | null | undefined): KeyOutputField[] {
  if (scenario === undefined) return fields;
  const checks = scenario?.checks?.length ? scenario.checks : null;
  return fields.map((f) => {
    if (f.compare !== 'by_id') return f;
    if (!checks) return f.ids ? f : { ...f, idsMissing: true };
    const outside = f.ids ? checks.filter((c) => !f.ids!.includes(c)) : [];
    return { ...f, ids: [...checks], scenario: scenario!.id, ...(outside.length ? { outsideContract: outside } : {}) };
  });
}

/**
 * D-193: a case's key once its fixture changes: a by_id list keeps only the items of the new case's checks (another
 * scenario's checks don't apply to it); every other value is kept. Undefined when nothing is left. Pure.
 */
export function outputsForCase(fields: KeyOutputField[], outputs: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!outputs) return outputs;
  const res: Record<string, unknown> = { ...outputs };
  for (const f of fields) {
    const v = res[f.field];
    if (f.compare !== 'by_id' || !f.ids || !f.idField || !Array.isArray(v)) continue;
    const kept = v.filter((x) => isObj(x) && typeof x[f.idField!] === 'string' && f.ids!.includes(x[f.idField!] as string));
    if (kept.length) res[f.field] = kept;
    else delete res[f.field];
  }
  return Object.keys(res).length ? res : undefined;
}

/** D-193: "the checks of scenario X (a, b)" or the contract's ids, as a problem names the ids allowed. */
const idsText = (f: KeyOutputField) => (f.scenario ? `the checks of scenario ${f.scenario} (${(f.ids ?? []).join(', ')})` : (f.ids ?? []).join(', '));

/** How a compared value reads to the author: yes, no, can't tell, or the value in words. */
export const keyValueText = (v: unknown): string => (v === true ? 'yes' : v === false ? 'no' : v === null ? 'can’t tell' : typeof v === 'string' ? v.replace(/_/g, ' ') : JSON.stringify(v));

/**
 * What the author must still give in one case's `expected.outputs` (empty when it is complete). D-193: with one case's
 * fields (`caseKeyOutputFields`), a list whose checks the dataset doesn't give, or whose scenario checks the contract
 * doesn't allow, is the template's to fix (`owner`), not the author's. D-194: with `nullIsValue` (a job case's key) a
 * null is an expected value the RL Gym compares, not a gap; only a missing field is.
 */
export function caseOutputProblems(fields: KeyOutputField[], outputs: unknown, name: string, opts: { nullIsValue?: boolean } = {}): { field: string; message: string; owner?: 'template' }[] {
  const o = isObj(outputs) ? outputs : {};
  const out: { field: string; message: string; owner?: 'template' }[] = [];
  for (const f of fields) {
    const v = o[f.field];
    const by = `${f.criterionId} checks it`;
    if (f.compare === 'by_id' && f.idsMissing) {
      out.push({ field: f.field, message: `${name}: the project’s dataset doesn’t give the checks of this case’s scenario, so ${f.label} can’t be listed; ask the PM`, owner: 'template' });
      continue;
    }
    if (f.compare === 'by_id' && f.outsideContract?.length)
      out.push({ field: f.field, message: `${name}: ${f.label}: scenario ${f.scenario} checks ${f.outsideContract.join(', ')}, which the template’s output contract doesn’t allow; ask the PM`, owner: 'template' });
    if (f.compare !== 'by_id') {
      if (v === undefined || (v === null && !opts.nullIsValue) || v === '') out.push({ field: f.field, message: `${name}: ${f.label} is needed (${by})` });
      else if (v !== null && f.values && !f.values.includes(String(v))) out.push({ field: f.field, message: `${name}: ${f.label}: “${keyValueText(v)}” is not one of ${f.values.map(keyValueText).join(', ')}` });
      continue;
    }
    const idField = f.idField!;
    const items = Array.isArray(v) ? v.filter(isObj) : [];
    const ids = f.ids ?? [...new Set(items.map((x) => String(x[idField] ?? '')))].filter(Boolean);
    if (!ids.length) {
      out.push({ field: f.field, message: `${name}: ${f.label} is needed (${by})` });
      continue;
    }
    for (const id of ids) {
      const found = items.filter((x) => x[idField] === id);
      if (found.length > 1) out.push({ field: f.field, message: `${name}: ${f.label}: ${id} is given twice` });
      for (const m of f.match ?? []) {
        const val = found[0]?.[m];
        const allowed = f.nullable?.[m] ? 'yes, no or can’t tell' : 'yes or no';
        if (!found.length || val === undefined || (val === null && !f.nullable?.[m]) || (val !== null && typeof val !== 'boolean')) out.push({ field: f.field, message: `${name}: ${f.label}: ${id} ${m} is needed (${allowed}; ${by})` });
      }
    }
    if (f.ids) for (const x of items) if (typeof x[idField] === 'string' && !f.ids.includes(x[idField] as string)) out.push({ field: f.field, message: `${name}: ${f.label}: ${String(x[idField])} is not one of ${idsText(f)}` });
  }
  return out;
}

/**
 * The key's `outputs` for the export (contracts-e022 §8 addition): only the fields a check compares; a by_id list keeps
 * each item's id and compared fields, in the order of its ids (D-193: with one case's fields, its scenario's order). Null
 * when the template checks none.
 */
export function keyOutputsOf(fields: KeyOutputField[], outputs: unknown): Record<string, unknown> | null {
  if (!fields.length || !isObj(outputs)) return null;
  const res: Record<string, unknown> = {};
  for (const f of fields) {
    const v = outputs[f.field];
    if (v === undefined) continue;
    if (f.compare === 'by_id' && f.idField) {
      if (!Array.isArray(v)) continue;
      const order = (x: Record<string, unknown>) => (f.ids ? f.ids.indexOf(String(x[f.idField!])) : 0);
      res[f.field] = v
        .filter(isObj)
        .slice()
        .sort((a, b) => order(a) - order(b))
        .map((x) => ({ [f.idField!]: x[f.idField!], ...Object.fromEntries((f.match ?? []).filter((m) => m in x).map((m) => [m, x[m]])) }));
    } else res[f.field] = v;
  }
  return Object.keys(res).length ? res : null;
}

/**
 * D-194: a job case's key `outputs` for the export (the coordinator's mapping and the RL Gym's import, 2 Dec 2026): every
 * output-contract field the key gives, nulls written out (the RL Gym compares a null), a compared by_id list as
 * `keyOutputsOf` gives it. Only the compared fields when the template has no output contract. Null when none is left.
 */
export function jobKeyOutputsOf(fields: KeyOutputField[], form: Pick<TemplateProfileV2, 'outputContract'>, outputs: unknown): Record<string, unknown> | null {
  if (!isObj(outputs)) return null;
  const res: Record<string, unknown> = { ...(keyOutputsOf(fields, outputs) ?? {}) };
  const props = isObj(form.outputContract) && isObj(form.outputContract.properties) ? Object.keys(form.outputContract.properties) : [];
  for (const k of props) if (!(k in res) && outputs[k] !== undefined) res[k] = outputs[k];
  return Object.keys(res).length ? res : null;
}

/** The key's compared values in words, e.g. "Trigger verification: met · Trigger checks: credit_count yes, …" ('' when none). */
export function keyOutputsText(fields: KeyOutputField[], outputs: unknown): string {
  if (!isObj(outputs)) return '';
  return fields
    .map((f) => {
      const v = outputs[f.field];
      if (v === undefined) return null;
      if (f.compare === 'by_id' && Array.isArray(v)) return `${f.label}: ${v.filter(isObj).map((x) => `${String(x[f.idField!] ?? '')} ${(f.match ?? []).map((m) => keyValueText(x[m])).join(' ')}`).join(', ')}`;
      return `${f.label}: ${keyValueText(v)}`;
    })
    .filter(Boolean)
    .join(' · ');
}

/**
 * D-191: a proposed `outputs` (the AI's, from the SME's document) kept to the template's checks: an exact field only
 * with one of the contract's values; a by_id list only with its ids (D-193: with one case's fields, the checks of the
 * case's scenario), each compared field true, false, or null where the contract allows "can't tell"; nothing else (an
 * observed value is not graded). Each value left out is named, so the SME knows to pick it on the tab. Pure.
 */
export function cleanKeyOutputs(fields: KeyOutputField[], raw: unknown, name: string): { outputs: Record<string, unknown> | null; dropped: string[] } {
  const dropped: string[] = [];
  if (!fields.length || !isObj(raw)) return { outputs: null, dropped };
  const res: Record<string, unknown> = {};
  for (const f of fields) {
    const v = raw[f.field];
    if (v === undefined || v === null || v === '') continue;
    if (f.compare !== 'by_id') {
      if (typeof v === 'string' && (!f.values || f.values.includes(v))) res[f.field] = v;
      else dropped.push(`${name}: “${keyValueText(v)}” isn’t one of ${f.label}’s values${f.values ? ` (${f.values.map(keyValueText).join(', ')})` : ''}; the SME picks it.`);
      continue;
    }
    const idField = f.idField!;
    if (!f.ids) {
      dropped.push(f.idsMissing ? `${name}: the project’s dataset doesn’t give the checks of this case’s scenario, so no ${f.label} value was kept.` : `${name}: the template’s output contract doesn’t list the ids of ${f.label}, so none was kept.`);
      continue;
    }
    const items: Record<string, unknown>[] = [];
    for (const x of Array.isArray(v) ? v.filter(isObj) : []) {
      const id = x[idField];
      if (typeof id !== 'string' || !f.ids.includes(id)) {
        dropped.push(`${name}: ${f.label}: “${keyValueText(id ?? '')}” isn’t one of ${idsText(f)}.`);
        continue;
      }
      if (items.some((y) => y[idField] === id)) continue;
      const item: Record<string, unknown> = { [idField]: id };
      for (const m of f.match ?? []) {
        const val = x[m];
        if (typeof val === 'boolean' || (val === null && f.nullable?.[m])) item[m] = val;
        else if (val !== undefined) dropped.push(`${name}: ${f.label}: ${id} ${m} “${keyValueText(val)}” isn’t yes, no${f.nullable?.[m] ? ' or can’t tell' : ''}; the SME picks it.`);
      }
      if (Object.keys(item).length > 1) items.push(item);
    }
    if (items.length) res[f.field] = items.sort((a, b) => f.ids!.indexOf(String(a[idField])) - f.ids!.indexOf(String(b[idField])));
  }
  return { outputs: Object.keys(res).length ? res : null, dropped };
}
