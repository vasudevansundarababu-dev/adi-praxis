import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { conditionLabel, conditionProblems, FactCatalog, type ClauseCondition, type ConditionCompare, type ConditionPredicate, type FactDef, type PolicyRuleBody } from '@praxis/shared';
import { jcsSha256 } from '../anvil/jcs';
import { US_STATE_CODES } from './condition-values';

/**
 * E-012 §3.4 (owner, 28 Nov 2026): Studio's format check, run on every rule before it reaches the expert. Read-only and
 * local: it checks against the rule-check package Studio publishes (the fact catalog and the codes the cases carry), not
 * a network call. Expert time is the most expensive time in the product, so nothing here ever blocks the expert or asks
 * the expert a technical question:
 * - `fixed`: mechanical problems the system corrects with certainty before the expert sees the rule ("California" →
 *   "CA", one value written as a list, a number written as text, the in-force date the document states). The prepare
 *   pass makes them one audited system edit and the review screen shows them in plain words.
 * - `pm`: a fix the system can't make with certainty. It goes to the PM, never the expert.
 * - `questions`: meaning problems (a condition that can never be true, a country code that is also a state, two rules
 *   that say opposite things, a rule that needs a number the cases don't carry). One batched list in plain language,
 *   with one choice per question, that the PM or Admin sends in one sitting.
 * "Export & publish" stays the hard stop for the whole library; this check only gets the rules there in good shape.
 */

/** The code systems a rule-check package may name per fact (contracts-e022 draft 3 §16, P6; agreed with Studio). */
export const CODE_SYSTEMS = ['iso3166-1-alpha2', 'usps-state', 'iso3166-2', 'iso4217'] as const;
export type CodeSystem = (typeof CODE_SYSTEMS)[number];
export interface ValueCode {
  pattern: string;
  expected: string;
  aliases?: Record<string, string>;
  /** Which code system the fact's values belong to (optional; KYC's v1 package has none). */
  code_system?: CodeSystem;
}
export interface CheckPackage {
  schema_version: 'adi.studio.rule-check-package.v1';
  package_id: string;
  package_version: number;
  published_at: string;
  publisher?: string;
  library_format: string;
  fact_catalog: FactCatalog;
  value_codes: Record<string, ValueCode>;
  package_sha256: string;
}

/**
 * The rule-check packages Authoring holds (Studio's published files, kept in `check-package/`), each for one fact
 * catalog. Every `.json` file there is a package, so adding Studio's next one (AML's) is a file, not code (D-157). Each
 * is hash-checked when loaded; a project is checked with the package for its template's catalog (D-153).
 */
const PACKAGE_DIR = path.join(import.meta.dirname, 'check-package');
export const PACKAGE_FILES: readonly string[] = readdirSync(PACKAGE_DIR).filter((f) => f.endsWith('.json')).sort();

/** Reads a package and checks its hash (the SHA-256 of its canonical JSON without package_sha256). */
export function parseCheckPackage(raw: unknown): CheckPackage {
  const o = raw as Partial<CheckPackage> | null;
  if (!o || o.schema_version !== 'adi.studio.rule-check-package.v1') throw new Error('Not a rule-check package (adi.studio.rule-check-package.v1).');
  const { package_sha256, ...body } = o;
  if (!package_sha256 || jcsSha256(body) !== package_sha256) throw new Error('The rule-check package hash does not match its content.');
  for (const [fact, c] of Object.entries(o.value_codes ?? {})) if (c.code_system !== undefined && !(CODE_SYSTEMS as readonly string[]).includes(c.code_system)) throw new Error(`The rule-check package gives ${fact} an unknown code system “${c.code_system}” (known: ${CODE_SYSTEMS.join(', ')}).`);
  return { ...(o as CheckPackage), fact_catalog: FactCatalog.parse(o.fact_catalog) };
}

let byCatalog: Map<string, CheckPackage> | null = null;
const catalogKey = (c: { catalog_id: string; version: number }) => `${c.catalog_id}@${c.version}`;
/** Every package Authoring holds, by the catalog it checks against. */
export function checkPackages(): Map<string, CheckPackage> {
  byCatalog ??= new Map(PACKAGE_FILES.map((f) => parseCheckPackage(JSON.parse(readFileSync(path.join(PACKAGE_DIR, f), 'utf8')))).map((p) => [catalogKey(p.fact_catalog), p]));
  return byCatalog;
}

/**
 * The package a project's rules are checked with (E-012 §3.4, made generic 30 Nov 2026, D-144; D-153):
 * - Studio's package for the catalog the template binds (`policy_bindings.fact_catalog`, Studio's "<id>@<version>"),
 *   when Authoring holds it (KYC: `kyc-judgment-openenv.facts@1`), with or without the project's own copy of it;
 * - else Studio's package for the project's stored catalog's id (newest held version). The stored copy's `version` is
 *   the project's own save counter, so an edit of the catalog never loses the package;
 * - else a package made from the project's catalog, with no value codes (so no value is ever "corrected" to a code
 *   another dataset uses);
 * - null without a catalog (nothing is checked or corrected; the PM is told to load the catalog).
 */
export function checkPackageFor(catalog: FactCatalog | null, bound: string | null = null): CheckPackage | null {
  const held = checkPackages();
  if (bound && held.has(bound)) return held.get(bound)!;
  if (!catalog) return null;
  const studio = [...held.values()].filter((p) => p.fact_catalog.catalog_id === catalog.catalog_id).sort((a, b) => b.fact_catalog.version - a.fact_catalog.version)[0];
  if (studio) return studio;
  const body = { schema_version: 'adi.studio.rule-check-package.v1' as const, package_id: `project:${catalog.catalog_id}`, package_version: catalog.version, published_at: '', publisher: 'project', library_format: 'adi.utility.policy-library.v1.1', fact_catalog: catalog, value_codes: {} };
  return { ...body, package_sha256: jcsSha256(body) };
}

export interface CheckDoc {
  versionId: string;
  title: string;
  effectiveFrom: string | null;
  text?: string | null;
}
export interface CheckInput {
  ruleKey: string;
  body: PolicyRuleBody;
  /** The rule's documents (the ones its quotes come from), first one first. */
  documents: readonly CheckDoc[];
  /** Derived facts other rules define (conditions may name them). */
  derived?: readonly FactDef[];
  /** The rule has an approved version before this one (C1 then needs "how it changes"). */
  hasApprovedBefore?: boolean;
}
export interface Fixed {
  code: string;
  words: string;
}
export interface PmItem {
  code: string;
  words: string;
  /** What the PM can do, in plain words. */
  action: string;
}
export interface Question {
  code: string;
  question: string;
  choices: string[];
}
export interface CheckResult {
  body: PolicyRuleBody;
  fixed: Fixed[];
  pm: PmItem[];
  questions: Question[];
}

const isCompare = (c: ConditionPredicate): c is ConditionCompare => 'fact' in c;
type Scalar = string | number | boolean;
const LIST_OPS = new Set(['in', 'not_in']);
const norm = (s: string) => s.trim().toLowerCase().replace(/[\s-]+/g, '_');
const show = (v: unknown) => (Array.isArray(v) ? v.map((x) => `“${String(x)}”`).join(', ') : `“${String(v)}”`);
const labelOf = (f: FactDef | undefined, id: string) => (f?.label ?? id).toLowerCase();

function aliasFor(code: ValueCode, v: string): string | null {
  const t = v.trim();
  const re = new RegExp(code.pattern);
  if (re.test(t)) return t === v ? null : t;
  if (re.test(t.toUpperCase())) return t.toUpperCase();
  const hit = Object.entries(code.aliases ?? {}).find(([k]) => k.toLowerCase() === t.toLowerCase());
  return hit ? hit[1] : null;
}

/** One value, made into what the cases carry when that is certain; null when nothing needs to change or it can't be. */
function fixValue(f: FactDef, code: ValueCode | undefined, v: Scalar): Scalar | null {
  if (f.type === 'number' && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return Number(v.trim());
  if (f.type === 'boolean' && typeof v === 'string') {
    const t = v.trim().toLowerCase();
    if (t === 'true' || t === 'yes') return true;
    if (t === 'false' || t === 'no') return false;
  }
  if (f.type === 'enum' && typeof v === 'string') {
    const allowed = (f.allowed_values ?? []).filter((a): a is string => typeof a === 'string');
    if (allowed.includes(v)) return null;
    const hits = allowed.filter((a) => norm(a) === norm(v));
    return hits.length === 1 ? hits[0]! : null;
  }
  if (f.type === 'string' && typeof v === 'string' && code) return aliasFor(code, v);
  return null;
}

/** The condition with its mechanical problems fixed, and what changed in plain words. */
function fixCondition(c: ConditionPredicate, facts: Map<string, FactDef>, codes: Record<string, ValueCode>, fixed: Fixed[]): ConditionPredicate {
  if (!isCompare(c)) {
    if ('all' in c) return { all: c.all.map((p) => fixCondition(p, facts, codes, fixed)) };
    if ('any' in c) return { any: c.any.map((p) => fixCondition(p, facts, codes, fixed)) };
    return { not: fixCondition(c.not, facts, codes, fixed) };
  }
  const f = facts.get(c.fact);
  if (!f || c.op === 'present' || c.op === 'absent') return c;
  const name = labelOf(f, c.fact);
  let out: ConditionCompare = { ...c };
  // One value written as a list, or several values with "is": the operator that matches what is written.
  if ((c.op === 'eq' || c.op === 'ne') && Array.isArray(c.value)) {
    if (c.value.length === 1) {
      out = { ...out, value: c.value[0]! };
      fixed.push({ code: 'single_value_list', words: `When it applies: ${name} is compared with one value, written as a one-item list; now written as the value.` });
    } else if (c.value.length > 1) {
      out = { ...out, op: c.op === 'eq' ? 'in' : 'not_in' };
      fixed.push({ code: 'several_values', words: `When it applies: ${name} lists several values, so it reads “is ${c.op === 'eq' ? 'one' : 'none'} of” them.` });
    }
  } else if (LIST_OPS.has(c.op) && c.value !== undefined && !Array.isArray(c.value)) {
    out = { ...out, value: [c.value] };
    fixed.push({ code: 'list_of_one', words: `When it applies: ${name} “is one of” needs a list; the one value is now a list of one.` });
  }
  const fixOne = (v: Scalar): Scalar => {
    const to = fixValue(f, codes[c.fact], v);
    if (to === null || to === v) return v;
    fixed.push({ code: 'value_code', words: `When it applies: ${name} ${show(v)} is written as ${typeof to === 'string' ? `its code “${to}”` : String(to)}, the value the cases carry.` });
    return to;
  };
  if (Array.isArray(out.value)) out = { ...out, value: out.value.map(fixOne) };
  else if (out.value !== undefined) out = { ...out, value: fixOne(out.value) };
  return out;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const iso = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
};
/**
 * The date a document says it is in force from ("Effective January 1, 2026", "effective as of 2026-01-01", "in effect
 * from 1 March 2025"), when it states exactly one; null when it states none, several, or only an ambiguous one (01/02/2026).
 */
export function statedEffectiveDate(text: string | null | undefined): { from: string; words: string } | null {
  if (!text) return null;
  const found = new Map<string, string>();
  const re = /\b(?:effective|in effect|in force)\b(?:\s+(?:date|as of|on|from|beginning|starting))?[:\s,]+(?:(\w+)\s+(\d{1,2}),?\s+(\d{4})|(\d{1,2})\s+(\w+)\s+(\d{4})|(\d{4})-(\d{2})-(\d{2}))/gi;
  for (const m of text.matchAll(re)) {
    let d: string | null = null;
    if (m[1]) {
      const mi = MONTHS.indexOf(m[1].toLowerCase());
      d = mi >= 0 ? iso(Number(m[3]), mi + 1, Number(m[2])) : null;
    } else if (m[5]) {
      const mi = MONTHS.indexOf(m[5].toLowerCase());
      d = mi >= 0 ? iso(Number(m[6]), mi + 1, Number(m[4])) : null;
    } else if (m[7]) d = iso(Number(m[7]), Number(m[8]), Number(m[9]));
    if (d && !found.has(d)) found.set(d, m[0].trim());
  }
  if (found.size !== 1) return null;
  const [from, words] = [...found.entries()][0]!;
  return { from, words };
}

type Leaf = ConditionCompare;
/** The comparisons that must all hold together (top-level and nested "all"). */
function conjuncts(c: ConditionPredicate): Leaf[] {
  if (isCompare(c)) return [c];
  if ('all' in c) return c.all.flatMap(conjuncts);
  return [];
}

/** Why the comparisons on one fact can never all be true, or null. Multi-valued facts (cardinality many) are skipped. */
function impossible(leaves: Leaf[], f: FactDef | undefined): { why: string; values: Scalar[] } | null {
  if (f?.cardinality === 'many') return null;
  const eqs = [...new Set(leaves.filter((l) => l.op === 'eq' && !Array.isArray(l.value)).map((l) => l.value as Scalar))];
  if (eqs.length > 1) return { why: `it can't be both ${eqs.map((v) => `“${v}”`).join(' and ')}`, values: eqs };
  const name = labelOf(f, leaves[0]!.fact);
  if (eqs.length === 1) {
    const v = eqs[0]!;
    if (leaves.some((l) => l.op === 'ne' && l.value === v)) return { why: `${name} can't be “${v}” and not “${v}”`, values: [v] };
    if (leaves.some((l) => l.op === 'not_in' && Array.isArray(l.value) && l.value.includes(v))) return { why: `${name} is “${v}” and also none of a list that includes “${v}”`, values: [v] };
    const ins = leaves.filter((l) => l.op === 'in' && Array.isArray(l.value));
    if (ins.some((l) => !(l.value as Scalar[]).includes(v))) return { why: `${name} is “${v}”, which isn't in the list it must also be one of`, values: [v] };
  }
  const ins = leaves.filter((l) => l.op === 'in' && Array.isArray(l.value)).map((l) => l.value as Scalar[]);
  if (ins.length > 1) {
    const both = ins.reduce((a, b) => a.filter((x) => b.includes(x)));
    if (!both.length) return { why: `the lists of values for ${name} have nothing in common`, values: [...new Set(ins.flat())] };
  }
  if (f?.type === 'number') {
    let lo = -Infinity;
    let loIn = true;
    let hi = Infinity;
    let hiIn = true;
    for (const l of leaves) {
      const v = l.value;
      if (l.op === 'gt' && typeof v === 'number' && v >= lo) [lo, loIn] = [v, false];
      if (l.op === 'gte' && typeof v === 'number' && v > lo) [lo, loIn] = [v, true];
      if (l.op === 'lt' && typeof v === 'number' && v <= hi) [hi, hiIn] = [v, false];
      if (l.op === 'lte' && typeof v === 'number' && v < hi) [hi, hiIn] = [v, true];
      if (l.op === 'eq' && typeof v === 'number') {
        if (v > lo || (v === lo && loIn)) [lo, loIn] = [v, true];
        if (v < hi || (v === hi && hiIn)) [hi, hiIn] = [v, true];
      }
    }
    if (lo > hi || (lo === hi && !(loIn && hiIn))) return { why: `${name} can't be ${loIn ? 'at least' : 'more than'} ${lo} and ${hiIn ? 'at most' : 'less than'} ${hi} at once`, values: [lo, hi] };
  }
  return null;
}

/** USPS codes that are also the same place's ISO 3166-1 code (territories): never ambiguous. */
const US_TERRITORIES = new Set(['PR', 'GU', 'VI', 'AS', 'MP']);

const NUMBER_WORDS = /\b(risk (?:score|rating|weight|level)s?|score of|threshold|points?)\b/i;

/** Checks one rule version against the package. Pure: the caller applies `body` (the prepare pass) and lists the rest. */
export function checkRule(input: CheckInput, pkg: CheckPackage | null): CheckResult {
  // D-144: without a fact catalog (pkg null) the checks that need one don't run (every fact would look unknown and every
  // number unknown to the cases); nothing is corrected to codes; the PM is told once, on the panel, to load the catalog.
  const facts = new Map<string, FactDef>([...(pkg?.fact_catalog.facts ?? []), ...(input.derived ?? [])].map((f) => [f.id, f]));
  const fixed: Fixed[] = [];
  const pm: PmItem[] = [];
  const questions: Question[] = [];
  let body = input.body;

  // 1. When it applies: the mechanical fixes, then what is left.
  if (pkg && body.condition) {
    const next = fixCondition(body.condition, facts, pkg.value_codes, fixed);
    if (JSON.stringify(next) !== JSON.stringify(body.condition)) body = { ...body, condition: next };
  }
  const catalog = { facts: [...facts.values()] };
  if (pkg && body.condition) {
    for (const p of conditionProblems(body.condition, catalog)) {
      const unknown = /"([a-z0-9_]+)" is not a fact/.exec(p)?.[1];
      if (unknown) {
        const near = [...facts.keys()].filter((k) => k.includes(unknown) || unknown.includes(k));
        pm.push({ code: 'unknown_fact', words: `When it applies uses “${unknown}”, which the cases don't carry.`, action: near.length === 1 ? `Change it to “${near[0]}” on the rule page, or ask Studio to add the fact.` : 'Choose the fact the cases carry on the rule page, or ask Studio to add the fact.' });
      } else pm.push({ code: 'condition_value', words: `When it applies: ${p.replace(/^condition(\.[a-z]+\[\d+\])*: /, '')}`, action: 'Choose a value the cases carry on the rule page.' });
    }
    // A country fact with a value that is also a US state code: ask which one the rule means. The KYC catalog's question
    // (residency or citizenship "CA" where the rule meant California). It is asked only where the package itself carries
    // a second code system holding that value (KYC: governing_state's state codes), so a catalog without one never asks
    // (an India project's "IN" is India, not Indiana). D-144; Studio is asked to mark code systems in the package so the
    // facts and words come from it.
    const leaves = (c: ConditionPredicate): Leaf[] => (isCompare(c) ? [c] : 'all' in c ? c.all.flatMap(leaves) : 'any' in c ? c.any.flatMap(leaves) : leaves(c.not));
    const inOtherCodes = (fact: string, v: string) => Object.entries(pkg.value_codes).some(([k, c]) => k !== fact && c.expected !== pkg.value_codes[fact]?.expected && Object.values(c.aliases ?? {}).includes(v));
    const marked = Object.values(pkg.value_codes).some((c) => c.code_system);
    // A package that marks its code systems (draft 3 §16): a country fact's value that is also a US state's code (not a
    // territory, which is the same place either way) is asked about when the package also has a US-state fact. Words come
    // from the catalog's labels. A package without them keeps the KYC question below, unchanged.
    if (marked && Object.values(pkg.value_codes).some((c) => c.code_system === 'usps-state'))
      for (const l of leaves(body.condition)) {
        if (pkg.value_codes[l.fact]?.code_system !== 'iso3166-1-alpha2') continue;
        for (const v of Array.isArray(l.value) ? l.value : [l.value]) {
          if (typeof v !== 'string' || !US_STATE_CODES.has(v) || US_TERRITORIES.has(v)) continue;
          questions.push({ code: 'country_or_state', question: `${input.ruleKey} (“${input.body.title}”) applies when ${labelOf(facts.get(l.fact), l.fact)} is “${v}”. As a country, “${v}” is a different place from the US state ${v}. Which does the rule mean?`, choices: [`The country “${v}”`, `The US state ${v}`] });
        }
      }
    for (const l of marked ? [] : leaves(body.condition)) {
      if (l.fact !== 'residency' && l.fact !== 'citizenship') continue;
      for (const v of Array.isArray(l.value) ? l.value : [l.value]) {
        if (typeof v !== 'string' || !US_STATE_CODES.has(v) || !inOtherCodes(l.fact, v)) continue;
        const where = l.fact === 'residency' ? 'the country the customer lives in' : 'the customer’s citizenship';
        questions.push({ code: 'country_or_state', question: `${input.ruleKey} (“${input.body.title}”) applies when ${where} is “${v}”. As a country, “${v}” is a different place from the US state ${v}. Which does the rule mean?`, choices: [`The country “${v}”`, `The US state ${v}`] });
      }
    }
  }
  if (body.condition) {
    // A condition that can never be true (needs no catalog: with one, number ranges are checked too).
    const all = conjuncts(body.condition);
    const byFact = new Map<string, Leaf[]>();
    for (const l of all) byFact.set(l.fact, [...(byFact.get(l.fact) ?? []), l]);
    for (const [fact, ls] of byFact) {
      if (ls.length < 2) continue;
      const f = facts.get(fact);
      const why = impossible(ls, f);
      if (!why) continue;
      const name = labelOf(f, fact);
      questions.push({ code: 'never_applies', question: `${input.ruleKey} (“${input.body.title}”) can never apply as written: ${why.why}. When should it apply?`, choices: [...why.values.slice(0, 4).map((v) => `When ${name} is “${v}”`), 'Something else (please say)'] });
    }
  }

  // 2. In force from: the rule's date, else its document's, else the date the document states.
  if (body.library?.effectiveMode !== 'scenario_only' && !body.effective.from && !input.documents.some((d) => d.effectiveFrom)) {
    const stated = input.documents.map((d) => ({ d, s: statedEffectiveDate(d.text) })).find((x) => x.s);
    if (stated?.s) {
      body = { ...body, effective: { ...body.effective, from: stated.s.from } };
      fixed.push({ code: 'in_force_from_document', words: `In force from ${stated.s.from}: the document says “${stated.s.words}”.` });
    } else {
      const doc = input.documents[0];
      pm.push({ code: 'no_in_force_date', words: 'No date it is in force from, on the rule or its document.', action: doc ? `Set the in-force date of “${doc.title}” on the Documents tab (it covers every rule from that document).` : 'Choose the document it comes from, then set that document’s in-force date.' });
    }
  }

  // 3. What the library needs that the system can't fill in.
  const lib = body.library ?? {};
  const missing = (['kind', 'issuer', 'jurisdiction', 'subject', 'scope'] as const).filter((k) => lib[k] === undefined);
  if (missing.length) pm.push({ code: 'library_details', words: `Library details not set: ${missing.join(', ')}.`, action: 'Set them under Library details on the rule page, or set the document’s kind and jurisdiction on the Documents tab.' });
  if (input.hasApprovedBefore && !lib.change) pm.push({ code: 'change_kind', words: 'This is a new version of an approved rule, and it doesn’t say how it changes it.', action: 'Choose how it changes the approved version (for example corrects or narrows) under Library details.' });

  // 4. A rule that depends on a number the cases don't carry (a risk score, a threshold). Needs the catalog.
  if (!pkg) return { body, fixed, pm, questions };
  const numberFacts = new Set([...facts.values()].filter((f) => f.type === 'number').map((f) => f.id));
  const usesNumber = body.condition ? conjuncts(body.condition).some((l) => numberFacts.has(l.fact)) : false;
  const m = NUMBER_WORDS.exec(body.requirement);
  if (m && !usesNumber && ![...facts.values()].some((f) => /score|rating|weight/.test(f.id))) {
    questions.push({ code: 'needs_number', question: `${input.ruleKey} (“${input.body.title}”) depends on a ${m[1]!.toLowerCase()}, and the practice cases don't carry one. How should the benchmark treat it?`, choices: ['Leave it out of runs for now', 'Apply it to every case', 'Something else (please say)'] });
  }
  return { body, fixed, pm, questions };
}

const STOP = new Set('a an the and or of to in on for with by is are be must may not no any each this that from as at it its their his her who which when if than'.split(' '));
const words = (t: string) => new Set(t.toLowerCase().replace(/[^a-z0-9§ ]+/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)));
/** The share of the shorter text's content words the other text also has (0–1). */
export function overlap(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  const small = x.size <= y.size ? x : y;
  const big = small === x ? y : x;
  if (!small.size) return 0;
  return [...small].filter((w) => big.has(w)).length / small.size;
}

/**
 * Two rules that say opposite things in the same situation: the same condition, one an obligation and one a prohibition,
 * on the same subject, about the same thing (most of their words in common). A question for the expert, never a block.
 */
export function conflictQuestions(rules: readonly { ruleKey: string; body: PolicyRuleBody }[], pkg: CheckPackage | null = null): { ruleKeys: [string, string]; question: Question }[] {
  const out: { ruleKeys: [string, string]; question: Question }[] = [];
  const key = (b: PolicyRuleBody) => `${JSON.stringify(b.condition ?? null)}|${b.library?.subject ?? ''}`;
  const groups = new Map<string, { ruleKey: string; body: PolicyRuleBody }[]>();
  for (const r of rules) if (r.body.condition) groups.set(key(r.body), [...(groups.get(key(r.body)) ?? []), r]);
  for (const g of groups.values()) {
    const must = g.filter((r) => r.body.requirementType === 'obligation');
    const mustNot = g.filter((r) => r.body.requirementType === 'prohibition');
    for (const a of must)
      for (const b of mustNot) {
        // Only rules about the same thing: most of their words in common (else they are two rules, not a conflict).
        if (overlap(a.body.requirement, b.body.requirement) < 0.5) continue;
        const when = conditionLabel(a.body.condition as ClauseCondition, pkg?.fact_catalog ?? { facts: [] });
        out.push({ ruleKeys: [a.ruleKey, b.ruleKey], question: { code: 'rules_conflict', question: `${a.ruleKey} (“${a.body.title}”) requires something and ${b.ruleKey} (“${b.body.title}”) forbids something in the same situation (${when}). Which one wins?`, choices: [`${a.ruleKey} wins`, `${b.ruleKey} wins`, 'Both apply: they cover different things'] } });
      }
  }
  return out;
}
