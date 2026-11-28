import type { FactCatalog } from '@praxis/shared';

/**
 * Overnight 27→28 Nov 2026 (coordinator, for the owner): seven approved rules said `governing_state eq "California"`,
 * but every case carries "CA", so the rules never applied, and nothing refused them. The fact catalog types
 * governing_state as a free string (no allowed values), so the condition check (fact names, enum values) and Studio's
 * import check (fact names only) both let any spelling through.
 *
 * This check looks at every value in a C1 library's conditions: enum values must be allowed values; numbers and
 * booleans must be of that type; and the free-string facts must use the codes the cases use (a two-letter state code,
 * an ISO 3166-1 alpha-2 country code). It reports; it never changes a value.
 */
export const STRING_FACT_CODES: Record<string, { pattern: RegExp; expected: string }> = {
  governing_state: { pattern: /^[A-Z]{2}$/, expected: 'a two-letter state code, such as CA' },
  citizenship: { pattern: /^[A-Z]{2}$/, expected: 'an ISO country code, such as US' },
  residency: { pattern: /^[A-Z]{2}$/, expected: 'an ISO country code, such as US' },
};

type Leaf = { fact: string; op: string; value?: unknown };
const LIST_OPS = new Set(['in', 'not_in', 'between']);

function leaves(c: unknown, out: Leaf[] = []): Leaf[] {
  if (!c || typeof c !== 'object') return out;
  const o = c as Record<string, unknown>;
  if (typeof o.fact === 'string' && typeof o.op === 'string') out.push(o as unknown as Leaf);
  for (const k of ['all', 'any'] as const) if (Array.isArray(o[k])) for (const x of o[k] as unknown[]) leaves(x, out);
  if (o.not) leaves(o.not, out);
  return out;
}

/** Problems with one value of one fact, in plain words; null when it is a value the cases can have. */
export function valueProblem(fact: FactCatalog['facts'][number] | undefined, value: unknown): string | null {
  if (!fact) return null; // an unknown fact is the condition check's finding, not this one
  const shown = JSON.stringify(value);
  if (fact.type === 'enum') return typeof value === 'string' && (fact.allowed_values ?? []).includes(value) ? null : `${shown} is not an allowed value of ${fact.id}`;
  if (fact.type === 'number') return typeof value === 'number' ? null : `${shown} is not a number`;
  if (fact.type === 'boolean') return typeof value === 'boolean' ? null : `${shown} is not true or false`;
  const code = STRING_FACT_CODES[fact.id];
  if (code && !(typeof value === 'string' && code.pattern.test(value))) return `${shown} is not ${code.expected} (the value the cases carry)`;
  return null;
}

/** Every value problem in a predicate, prefixed with where it is ("R-X v2 condition"). */
export function predicateValueProblems(c: unknown, catalog: Pick<FactCatalog, 'facts'>, at: string): string[] {
  const facts = new Map(catalog.facts.map((f) => [f.id, f]));
  const out: string[] = [];
  for (const l of leaves(c)) {
    if (l.op === 'present' || l.op === 'absent') continue;
    const values = LIST_OPS.has(l.op) && Array.isArray(l.value) ? l.value : [l.value];
    for (const v of values) {
      const p = valueProblem(facts.get(l.fact), v);
      if (p) out.push(`${at}: ${l.fact} ${l.op} ${p}.`);
    }
  }
  return out;
}

type LibVersion = { version: number; condition?: unknown; exceptions?: { condition?: unknown }[]; effective?: { mode: string; from?: string } };

/**
 * A from_date version that can never be in force: a later version is in force from the same date or earlier (the
 * environment serves the latest from_date version in force on the case's date). Approved versions stay in the library
 * (they are never changed), so a corrected version shadows the one it corrects.
 */
export function shadowed(versions: readonly LibVersion[]): Set<number> {
  const out = new Set<number>();
  versions.forEach((v, i) => {
    if (v.effective?.mode !== 'from_date' || !v.effective.from) return;
    if (versions.slice(i + 1).some((w) => w.effective?.mode === 'from_date' && w.effective.from && w.effective.from <= v.effective!.from!)) out.add(v.version);
  });
  return out;
}

/**
 * Every value problem in a C1 library's rule versions that can be in force or published (conditions and exception
 * conditions) and its derived facts; versions that can never be in force are listed apart.
 */
export function libraryValueProblems(lib: { rules: { rule_id: string; versions: LibVersion[] }[]; derived_facts?: { id: string; definition?: unknown }[] }, catalog: Pick<FactCatalog, 'facts'>): { problems: string[]; shadowedWithProblems: string[] } {
  const problems: string[] = [];
  const shadowedWithProblems: string[] = [];
  for (const r of lib.rules) {
    const dead = shadowed(r.versions);
    for (const v of r.versions) {
      const found = [...predicateValueProblems(v.condition, catalog, `${r.rule_id} v${v.version} condition`)];
      (v.exceptions ?? []).forEach((e, i) => found.push(...predicateValueProblems(e.condition, catalog, `${r.rule_id} v${v.version} exception ${i + 1}`)));
      (dead.has(v.version) ? shadowedWithProblems : problems).push(...found);
    }
  }
  for (const d of lib.derived_facts ?? []) problems.push(...predicateValueProblems(d.definition, catalog, `derived fact ${d.id}`));
  return { problems, shadowedWithProblems };
}
