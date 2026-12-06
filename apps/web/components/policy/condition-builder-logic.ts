import { CLAUSE_OPS, opsFor, type ConditionOp, type FactDef } from '@praxis/shared';

/**
 * D-122: the rule page's "when it applies" and a derived fact's "true when" as rows (fact, how it compares, value), not
 * JSON. A condition that is one comparison, or "all of" / "any of" plain comparisons, is edited as rows; anything deeper
 * (a "not", nested groups) is kept as it is and shown in plain words, with the JSON only under "Advanced". Pure.
 */
export type Scalar = string | number | boolean;
export interface Row {
  fact: string;
  op: ConditionOp;
  /** The value as typed: one value, a list (in, not in) or [low, high] (between). */
  value: Scalar | Scalar[] | undefined;
}
export interface Rows {
  join: 'all' | 'any';
  rows: Row[];
}
export interface FactOption {
  id: string;
  label: string | null;
  type: FactDef['type'];
  allowedValues: Scalar[];
}

export const OP_WORDS: Record<ConditionOp, string> = { eq: 'is', ne: 'is not', in: 'is one of', not_in: 'is none of', lt: 'is less than / before', lte: 'is at most / on or before', gt: 'is more than / after', gte: 'is at least / on or after', between: 'is between', present: 'is known', absent: 'is not known' };

type Compare = { fact: string; op: ConditionOp; value?: Scalar | Scalar[] };
const isCompare = (c: unknown): c is Compare => !!c && typeof c === 'object' && typeof (c as Compare).fact === 'string' && CLAUSE_OPS.includes((c as Compare).op);

/** The condition JSON as rows, or null when it is too deep to edit as rows (it is then kept as it is). */
export function toRows(json: string): Rows | null {
  if (!json.trim()) return { join: 'all', rows: [] };
  let c: unknown;
  try {
    c = JSON.parse(json);
  } catch {
    return null;
  }
  if (isCompare(c)) return { join: 'all', rows: [{ fact: c.fact, op: c.op, value: c.value }] };
  if (c && typeof c === 'object') {
    for (const join of ['all', 'any'] as const) {
      const list = (c as Record<string, unknown>)[join];
      if (Array.isArray(list) && list.every(isCompare) && Object.keys(c).length === 1) return { join, rows: list.map((x) => ({ fact: x.fact, op: x.op, value: x.value })) };
    }
  }
  return null;
}

const takesNoValue = (op: ConditionOp) => op === 'present' || op === 'absent';
const takesList = (op: ConditionOp) => op === 'in' || op === 'not_in';

/** One row as a comparison, with its value typed for the fact; a problem in plain words when it isn't complete. */
function rowCompare(r: Row, f: FactOption | undefined): { cmp?: Compare; problem?: string } {
  if (!r.fact) return { problem: 'Choose a fact for every line.' };
  if (!f) return { problem: `“${r.fact}” is not a fact of this project.` };
  const name = f.label ?? f.id;
  if (takesNoValue(r.op)) return { cmp: { fact: r.fact, op: r.op } };
  const typed = (v: Scalar): Scalar | null => {
    if (f.type === 'number') {
      const n = typeof v === 'number' ? v : Number(String(v).trim());
      return String(v).trim() === '' || Number.isNaN(n) ? null : n;
    }
    if (f.type === 'boolean') return v === true || v === 'true' ? true : v === false || v === 'false' ? false : null;
    const s = String(v).trim();
    return s ? s : null;
  };
  const list = Array.isArray(r.value) ? r.value : r.value === undefined || r.value === '' ? [] : [r.value];
  const values = list.map(typed);
  if (values.some((v) => v === null) || !values.length) return { problem: `Give a value for ${name}.` };
  if (r.op === 'between') return values.length === 2 ? { cmp: { fact: r.fact, op: r.op, value: values as Scalar[] } } : { problem: `Give a low and a high value for ${name}.` };
  if (takesList(r.op)) return { cmp: { fact: r.fact, op: r.op, value: values as Scalar[] } };
  return values.length === 1 ? { cmp: { fact: r.fact, op: r.op, value: values[0]! } } : { problem: `${name} “${OP_WORDS[r.op]}” takes one value; use “is one of” for several.` };
}

/** The rows as condition JSON (what the rule saves), or the problems that stop it. No rows is "not set". */
export function fromRows(r: Rows, facts: readonly FactOption[]): { json: string; problems: string[] } {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const out = r.rows.map((x) => rowCompare(x, byId.get(x.fact)));
  const problems = [...new Set(out.flatMap((o) => (o.problem ? [o.problem] : [])))];
  if (problems.length) return { json: '', problems };
  const cmps = out.map((o) => o.cmp!);
  if (!cmps.length) return { json: '', problems: [] };
  const cond = cmps.length === 1 ? cmps[0] : { [r.join]: cmps };
  return { json: JSON.stringify(cond, null, 2), problems: [] };
}

/** The operators a fact allows (the catalog's own list, or the defaults for its type). */
export function opsForFact(f: FactOption | undefined): ConditionOp[] {
  if (!f) return ['eq'];
  return opsFor({ id: f.id, type: f.type, availability: 'case_data' } as FactDef);
}

/** A new row for a fact: its first operator and an empty value of the right shape. */
export function newRow(f: FactOption | undefined, op?: ConditionOp): Row {
  const o = op ?? opsForFact(f)[0] ?? 'eq';
  return { fact: f?.id ?? '', op: o, value: takesNoValue(o) ? undefined : takesList(o) || o === 'between' ? [] : '' };
}
