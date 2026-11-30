import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PolicyRuleBody } from '@praxis/shared';
import { describe, expect, it } from 'vitest';
import { checkPackage, checkRule, conflictQuestions, parseCheckPackage, PACKAGE_FILE, statedEffectiveDate, type CheckDoc } from '../src/policy/rule-check';
import { planPrepare } from '../src/policy/prepare';

/**
 * E-012 §3.4 (owner, 28 Nov 2026): Studio's format check runs on every rule before the expert sees it. The system fixes
 * mechanical problems (shown in plain words); fixes it can't make for certain go to the PM; meaning problems are one
 * batched question list. Nothing blocks the expert.
 */
const base = (over: Record<string, unknown> = {}) =>
  PolicyRuleBody.parse({
    title: 'California joint accounts',
    requirement: 'Each joint owner must give a taxpayer ID.',
    requirementType: 'obligation',
    applicability: { universal: false, conditionText: 'In California' },
    effective: { from: '2026-01-01' },
    condition: null,
    library: { kind: 'policy', issuer: 'bank', jurisdiction: 'US-CA', subject: 'case', scope: { process: 'account_opening' } },
    ...over,
  });
const doc: CheckDoc = { versionId: 'dv1', title: 'Bank rules', effectiveFrom: null, text: null };
const run = (body: PolicyRuleBody, documents = [doc], extra = {}) => checkRule({ ruleKey: 'R-T', body, documents, ...extra });

describe('the rule-check package', () => {
  it('is today’s fact catalog (kyc-judgment-openenv.facts@1, 24 facts), and its hash is checked', () => {
    const pkg = checkPackage();
    expect(`${pkg.fact_catalog.catalog_id}@${pkg.fact_catalog.version}`).toBe('kyc-judgment-openenv.facts@1');
    expect(pkg.fact_catalog.facts).toHaveLength(24);
    const raw = JSON.parse(readFileSync(path.join(import.meta.dirname, '../src/policy/check-package', PACKAGE_FILE), 'utf8'));
    expect(() => parseCheckPackage({ ...raw, package_version: 99 })).toThrow(/hash does not match/);
    expect(() => parseCheckPackage({ ...raw, schema_version: 'x' })).toThrow(/Not a rule-check package/);
  });
});

describe('mechanical problems: fixed by the system, shown in plain words', () => {
  it('“California” → its code CA (and US-CA → CA)', () => {
    const r = run(base({ condition: { all: [{ fact: 'governing_state', op: 'eq', value: 'California' }, { fact: 'governing_state', op: 'ne', value: 'US-NY' }] } }));
    expect(r.body.condition).toEqual({ all: [{ fact: 'governing_state', op: 'eq', value: 'CA' }, { fact: 'governing_state', op: 'ne', value: 'NY' }] });
    expect(r.fixed.map((f) => f.words)).toContain('When it applies: governing state “California” is written as its code “CA”, the value the cases carry.');
    expect(r.pm).toEqual([]);
  });
  it('a country name → its ISO code; an enum written with spaces or capitals → the allowed value', () => {
    const r = run(base({ condition: { all: [{ fact: 'citizenship', op: 'ne', value: 'United States' }, { fact: 'product', op: 'eq', value: 'Adult Joint' }] } }));
    expect(r.body.condition).toEqual({ all: [{ fact: 'citizenship', op: 'ne', value: 'US' }, { fact: 'product', op: 'eq', value: 'adult_joint' }] });
    expect(r.fixed).toHaveLength(2);
  });
  it('a number or yes/no written as text; one value written as a list; several values with “is”', () => {
    const r = run(base({ condition: { all: [{ fact: 'age_on_submission', op: 'gte', value: '18' }, { fact: 'irrevocability_acknowledged', op: 'eq', value: 'yes' }, { fact: 'opening_channel', op: 'eq', value: ['remote'] }, { fact: 'product', op: 'eq', value: ['individual', 'adult_joint'] }, { fact: 'customer_type', op: 'in', value: 'individual' }] } }));
    expect(r.body.condition).toEqual({ all: [{ fact: 'age_on_submission', op: 'gte', value: 18 }, { fact: 'irrevocability_acknowledged', op: 'eq', value: true }, { fact: 'opening_channel', op: 'eq', value: 'remote' }, { fact: 'product', op: 'in', value: ['individual', 'adult_joint'] }, { fact: 'customer_type', op: 'in', value: ['individual'] }] });
    expect(r.fixed.map((f) => f.code)).toEqual(['value_code', 'value_code', 'single_value_list', 'several_values', 'list_of_one']);
  });
  it('no in-force date: the one date the document states', () => {
    expect(statedEffectiveDate('Policy 4.2. Effective January 1, 2026. Supersedes the 2024 version.')).toEqual({ from: '2026-01-01', words: 'Effective January 1, 2026' });
    expect(statedEffectiveDate('in effect from 1 March 2025')).toEqual({ from: '2025-03-01', words: 'in effect from 1 March 2025' });
    expect(statedEffectiveDate('Effective date: 2026-02-30')).toBeNull();
    expect(statedEffectiveDate('Effective January 1, 2026 … effective March 1, 2026')).toBeNull();
    expect(statedEffectiveDate('effective 01/02/2026')).toBeNull();
    const r = run(base({ effective: { from: null } }), [{ ...doc, text: 'Effective January 1, 2026.' }]);
    expect(r.body.effective.from).toBe('2026-01-01');
    expect(r.fixed[0]!.words).toBe('In force from 2026-01-01: the document says “Effective January 1, 2026”.');
  });
  it('a rule whose document has an in-force date needs nothing; a valid rule has no findings', () => {
    const r = run(base({ effective: { from: null } }), [{ ...doc, effectiveFrom: '2026-01-01' }]);
    expect(r).toMatchObject({ fixed: [], pm: [], questions: [] });
  });
});

describe('fixes the system can’t make for certain: to the PM, never the expert', () => {
  it('no in-force date anywhere → set the document’s date on the Documents tab', () => {
    const r = run(base({ effective: { from: null } }));
    expect(r.pm).toEqual([{ code: 'no_in_force_date', words: 'No date it is in force from, on the rule or its document.', action: 'Set the in-force date of “Bank rules” on the Documents tab (it covers every rule from that document).' }]);
  });
  it('an unknown fact (with the near one), a value no case carries, missing library details, a new version that doesn’t say how it changes', () => {
    const r = run(base({ condition: { all: [{ fact: 'state', op: 'eq', value: 'CA' }, { fact: 'product', op: 'eq', value: 'gold_card' }] }, library: { kind: 'policy' } }), [doc], { hasApprovedBefore: true });
    expect(r.pm.map((p) => p.code)).toEqual(['unknown_fact', 'condition_value', 'library_details', 'change_kind']);
    expect(r.pm[0]!.action).toBe('Change it to “governing_state” on the rule page, or ask Studio to add the fact.');
    expect(r.pm[1]!.words).toContain('"gold_card" is not a valid value');
    expect(r.pm[2]!.words).toBe('Library details not set: issuer, jurisdiction, subject, scope.');
  });
});

describe('meaning problems: one batched question list, one choice per question', () => {
  it('a condition that can never be true', () => {
    const r = run(base({ condition: { all: [{ fact: 'product', op: 'eq', value: 'teen_joint' }, { fact: 'product', op: 'eq', value: 'custodial' }] } }));
    expect(r.questions).toEqual([{ code: 'never_applies', question: "R-T (“California joint accounts”) can never apply as written: it can't be both “teen_joint” and “custodial”. When should it apply?", choices: ['When product is “teen_joint”', 'When product is “custodial”', 'Something else (please say)'] }]);
    const ages = run(base({ condition: { all: [{ fact: 'age_on_submission', op: 'lt', value: 18 }, { fact: 'age_on_submission', op: 'gte', value: 18 }] } }));
    expect(ages.questions[0]!.question).toMatch(/can't be at least 18 and less than 18 at once/);
    const lists = run(base({ condition: { all: [{ fact: 'product', op: 'in', value: ['individual'] }, { fact: 'product', op: 'in', value: ['custodial'] }] } }));
    expect(lists.questions[0]!.code).toBe('never_applies');
    // A multi-valued fact (citizenship, cardinality many) can hold two values: no question.
    expect(run(base({ condition: { all: [{ fact: 'citizenship', op: 'eq', value: 'US' }, { fact: 'citizenship', op: 'eq', value: 'MX' }] } })).questions).toEqual([]);
  });
  it('a country code that is also a US state', () => {
    const r = run(base({ condition: { fact: 'residency', op: 'eq', value: 'CA' } }));
    expect(r.questions[0]).toMatchObject({ code: 'country_or_state', choices: ['The country “CA”', 'The US state CA'] });
  });
  it('a rule that needs a number the cases don’t carry', () => {
    const r = run(base({ requirement: 'Accounts with a risk score above 70 need enhanced due diligence.' }));
    expect(r.questions[0]).toMatchObject({ code: 'needs_number', choices: ['Leave it out of runs for now', 'Apply it to every case', 'Something else (please say)'] });
  });
  it('two rules that say opposite things in the same situation', () => {
    const when = { fact: 'opening_channel', op: 'eq', value: 'remote' };
    const out = conflictQuestions([
      { ruleKey: 'R-A', body: base({ condition: when }) },
      { ruleKey: 'R-B', body: base({ condition: when, requirementType: 'prohibition', title: 'No remote joint' }) },
      { ruleKey: 'R-C', body: base({ condition: { fact: 'opening_channel', op: 'eq', value: 'branch' }, requirementType: 'prohibition' }) },
      // Same situation, opposite types, but about something else (605fed3e copy, 29 Nov: such pairs are not conflicts).
      { ruleKey: 'R-D', body: base({ condition: when, requirementType: 'prohibition', requirement: 'Do not accept a utility bill older than 90 days as proof of address.' }) },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.ruleKeys).toEqual(['R-A', 'R-B']);
    expect(out[0]!.question.choices).toEqual(['R-A wins', 'R-B wins', 'Both apply: they cover different things']);
  });
});

describe('the prepare pass and the check together (pure parts)', () => {
  it('prepare’s own plan is unchanged by the check (the check runs on its result)', () => {
    const body = base({ condition: { fact: 'governing_state', op: 'eq', value: 'California' } });
    const plan = planPrepare(body, [], [], {});
    const r = run(plan.body);
    expect(plan.body.condition).toEqual({ fact: 'governing_state', op: 'eq', value: 'California' });
    expect(r.body.condition).toEqual({ fact: 'governing_state', op: 'eq', value: 'CA' });
  });
});
