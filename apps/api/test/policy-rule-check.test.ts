import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PolicyRuleBody } from '@praxis/shared';
import { describe, expect, it } from 'vitest';
import { FactCatalog } from '@praxis/shared';
import { jcsSha256 } from '../src/anvil/jcs';
import { checkPackageFor, checkPackages, checkRule, conflictQuestions, parseCheckPackage, PACKAGE_FILES, statedEffectiveDate, type CheckDoc } from '../src/policy/rule-check';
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
/** Studio's package for the KYC catalog (the one KYC projects are checked with). */
const KYC = () => checkPackages().get('kyc-judgment-openenv.facts@1')!;
const run = (body: PolicyRuleBody, documents = [doc], extra = {}) => checkRule({ ruleKey: 'R-T', body, documents, ...extra }, KYC());

describe('the rule-check package', () => {
  it('is today’s fact catalog (kyc-judgment-openenv.facts@1, 24 facts), and its hash is checked', () => {
    const pkg = KYC();
    expect(`${pkg.fact_catalog.catalog_id}@${pkg.fact_catalog.version}`).toBe('kyc-judgment-openenv.facts@1');
    expect(pkg.fact_catalog.facts).toHaveLength(24);
    expect([...checkPackages().keys()]).toEqual(['kyc-judgment-openenv.facts@1']);
    const raw = JSON.parse(readFileSync(path.join(import.meta.dirname, '../src/policy/check-package', PACKAGE_FILES[0]!), 'utf8'));
    expect(() => parseCheckPackage({ ...raw, package_version: 99 })).toThrow(/hash does not match/);
    expect(() => parseCheckPackage({ ...raw, schema_version: 'x' })).toThrow(/Not a rule-check package/);
  });
});

/** A catalog of another workflow (an AML-style one): no Studio package is held for it. */
const AML = FactCatalog.parse({
  schema_version: 'adi.utility.fact-catalog.v1',
  catalog_id: 'test-aml-uc2.facts',
  version: 1,
  owner: { kind: 'environment_version', id: 'test-aml-uc2-env@1' },
  facts: [
    { id: 'customer_risk_rating', label: 'Customer risk rating', type: 'enum', allowed_values: ['low', 'medium', 'high'], availability: 'case_data' },
    { id: 'residency', label: 'Country of residence', type: 'string', availability: 'case_data' },
    { id: 'alert_amount', label: 'Alert amount', type: 'number', unit: 'INR', availability: 'case_data' },
  ],
});

/** A Studio package that marks its code systems (draft 3 §16, P6): an AML catalog with a country fact and a US-state fact. */
function markedPackage(withState = true) {
  const catalog = FactCatalog.parse({ schema_version: 'adi.utility.fact-catalog.v1', catalog_id: 'test-aml-us.facts', version: 1, owner: { kind: 'environment_version', id: 'test-aml-us-env@1' }, facts: [{ id: 'residency', label: 'Country of residence', type: 'string', availability: 'case_data' }, { id: 'customer_state', label: 'Customer state', type: 'string', availability: 'case_data' }] });
  const value_codes: Record<string, unknown> = { residency: { pattern: '^[A-Z]{2}$', expected: 'an ISO country code, such as US', code_system: 'iso3166-1-alpha2' } };
  if (withState) value_codes.customer_state = { pattern: '^[A-Z]{2}$', expected: 'a two-letter state code, such as CA', code_system: 'usps-state' };
  const body = { schema_version: 'adi.studio.rule-check-package.v1', package_id: 'test-aml.rule-check', package_version: 1, published_at: '2026-11-30T00:00:00.000Z', publisher: 'studio', library_format: 'adi.utility.policy-library.v1.2', fact_catalog: catalog, value_codes };
  return { body, pkg: parseCheckPackage({ ...body, package_sha256: jcsSha256(body) }) };
}

describe('code systems marked in the package (draft 3 §16, P6)', () => {
  const rule = (value: string) => base({ condition: { fact: 'residency', op: 'eq', value } });
  it('a country that is also a US state is asked about only when the package has a US-state fact; the words come from the catalog', () => {
    const { pkg } = markedPackage();
    expect(checkRule({ ruleKey: 'R-IN', body: rule('IN'), documents: [doc] }, pkg).questions).toEqual([
      { code: 'country_or_state', question: 'R-IN (“California joint accounts”) applies when country of residence is “IN”. As a country, “IN” is a different place from the US state IN. Which does the rule mean?', choices: ['The country “IN”', 'The US state IN'] },
    ]);
    // A territory is the same place either way; a country that is no state's code is never asked about.
    expect(checkRule({ ruleKey: 'R-GU', body: rule('GU'), documents: [doc] }, pkg).questions).toEqual([]);
    expect(checkRule({ ruleKey: 'R-GB', body: rule('GB'), documents: [doc] }, pkg).questions).toEqual([]);
    // An India project's package (no US-state fact): "IN" is India.
    expect(checkRule({ ruleKey: 'R-IN', body: rule('IN'), documents: [doc] }, markedPackage(false).pkg).questions).toEqual([]);
  });
  it('the loader accepts the four agreed code systems and refuses any other; KYC’s package (none marked) is unchanged', () => {
    const { body } = markedPackage();
    const odd = { ...body, value_codes: { ...body.value_codes, residency: { pattern: '^[A-Z]{2}$', expected: 'x', code_system: 'iso-3166' } } };
    expect(() => parseCheckPackage({ ...odd, package_sha256: jcsSha256(odd) })).toThrow('The rule-check package gives residency an unknown code system “iso-3166” (known: iso3166-1-alpha2, usps-state, iso3166-2, iso4217).');
    expect(Object.values(KYC().value_codes).every((c) => c.code_system === undefined)).toBe(true);
    expect(run(base({ condition: { fact: 'residency', op: 'eq', value: 'CA' } })).questions.map((q) => q.code)).toEqual(['country_or_state']);
  });
});

describe('the package is the one for the project’s own fact catalog (D-144)', () => {
  it('a KYC project gets Studio’s KYC package, the same one as before (same hash)', () => {
    const stored = FactCatalog.parse(JSON.parse(JSON.stringify(KYC().fact_catalog)));
    const pkg = checkPackageFor(stored)!;
    expect(pkg).toBe(KYC());
    expect(pkg.package_sha256).toBe('cf3eebb6dbab4b8dcb970d638225ff1517691ebf042e1b1868d0d9fd4cb3c807');
  });
  it('another catalog gets a package made from that catalog: no value codes, so nothing is ever “corrected” to another dataset’s codes', () => {
    const pkg = checkPackageFor(AML)!;
    expect(pkg).toMatchObject({ package_id: 'project:test-aml-uc2.facts', package_version: 1, publisher: 'project', value_codes: {}, fact_catalog: AML });
    // A well-formed package: its hash is the canonical hash of its body.
    expect(parseCheckPackage(pkg).package_sha256).toBe(pkg.package_sha256);
    const r = checkRule({ ruleKey: 'R-A', body: base({ condition: { all: [{ fact: 'residency', op: 'eq', value: 'India' }, { fact: 'governing_state', op: 'eq', value: 'California' }] } }), documents: [doc] }, pkg);
    expect(r.fixed).toEqual([]);
    expect(r.body.condition).toEqual({ all: [{ fact: 'residency', op: 'eq', value: 'India' }, { fact: 'governing_state', op: 'eq', value: 'California' }] });
    // governing_state is KYC's fact, not this catalog's: the PM is told, with no near fact to suggest.
    expect(r.pm.map((p) => p.code)).toEqual(['unknown_fact']);
    expect(r.pm[0]!.words).toBe('When it applies uses “governing_state”, which the cases don\'t carry.');
    // Its own enum values and number type are checked from its own catalog.
    const own = checkRule({ ruleKey: 'R-B', body: base({ condition: { all: [{ fact: 'customer_risk_rating', op: 'eq', value: 'severe' }, { fact: 'alert_amount', op: 'gt', value: 1000000 }, { fact: 'alert_amount', op: 'lt', value: 10 }] } }), documents: [doc] }, pkg);
    expect(own.pm.map((p) => p.code)).toEqual(['condition_value']);
    expect(own.questions.map((q) => q.code)).toEqual(['never_applies']);
  });
  it('an India project’s “IN” is India: the country-or-state question is asked only where the package also holds a state code system', () => {
    const india = checkRule({ ruleKey: 'R-I', body: base({ condition: { fact: 'residency', op: 'not_in', value: ['IN'] } }), documents: [doc] }, checkPackageFor(AML));
    expect(india.questions).toEqual([]);
    // KYC's package holds governing_state's state codes: IN (Indiana) and CA (California) are asked about, as before.
    expect(run(base({ condition: { fact: 'residency', op: 'not_in', value: ['IN'] } })).questions.map((q) => q.code)).toEqual(['country_or_state']);
    expect(run(base({ condition: { fact: 'citizenship', op: 'eq', value: 'CA' } })).questions.map((q) => q.code)).toEqual(['country_or_state']);
    // GU (Guam) is the same place as a country code and a territory code, and no governing_state value: not asked.
    expect(run(base({ condition: { fact: 'residency', op: 'eq', value: 'GU' } })).questions).toEqual([]);
  });
  it('no fact catalog: no package; only the checks that need none run, and nothing is corrected', () => {
    expect(checkPackageFor(null)).toBeNull();
    const r = checkRule({ ruleKey: 'R-N', body: base({ effective: { from: null }, requirement: 'Alerts with a risk score above 70 go to the second line.', condition: { all: [{ fact: 'governing_state', op: 'eq', value: 'California' }, { fact: 'product', op: 'eq', value: 'teen_joint' }, { fact: 'product', op: 'eq', value: 'custodial' }] } }), documents: [{ ...doc, text: 'Effective January 1, 2026.' }] }, null);
    // The in-force date is still taken from the document; the condition is left as written (no codes to correct to).
    expect(r.fixed.map((f) => f.code)).toEqual(['in_force_from_document']);
    expect(r.body.condition).toEqual({ all: [{ fact: 'governing_state', op: 'eq', value: 'California' }, { fact: 'product', op: 'eq', value: 'teen_joint' }, { fact: 'product', op: 'eq', value: 'custodial' }] });
    // No “unknown fact” for every fact, no “number the cases don’t carry”: those need the catalog. A condition that can
    // never be true is still a question.
    expect(r.pm).toEqual([]);
    expect(r.questions.map((q) => q.code)).toEqual(['never_applies']);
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
