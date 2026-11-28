import type { FactCatalog } from '@praxis/shared';
import { describe, expect, it } from 'vitest';
import { libraryValueProblems, predicateValueProblems, predicateValueWarnings, shadowed, valueProblem } from '../src/policy/condition-values';

/**
 * 28 Nov 2026: seven approved rules said governing_state eq "California" while every case carries "CA", so they never
 * applied, and no check refused them (governing_state is a free string in the fact catalog). Database-free.
 */
const CATALOG = {
  facts: [
    { id: 'governing_state', type: 'string', description: 'State' },
    { id: 'citizenship', type: 'string', description: 'Country' },
    { id: 'branch_id', type: 'string', description: 'Branch' },
    { id: 'product', type: 'enum', allowed_values: ['individual', 'custodial'], description: 'Product' },
    { id: 'age_on_submission', type: 'number', description: 'Age' },
    { id: 'irrevocability_acknowledged', type: 'boolean', description: 'Ack' },
  ],
} as unknown as FactCatalog;
const facts = new Map(CATALOG.facts.map((f) => [f.id, f]));

describe('condition values against the fact catalog', () => {
  it('a state spelled out is refused; the code the cases carry passes', () => {
    expect(valueProblem(facts.get('governing_state'), 'California')).toBe('"California" is not a two-letter state code, such as CA (the value the cases carry)');
    expect(valueProblem(facts.get('governing_state'), 'CA')).toBeNull();
    expect(valueProblem(facts.get('citizenship'), 'United States')).toMatch(/not an ISO country code/);
    expect(valueProblem(facts.get('citizenship'), 'US')).toBeNull();
    expect(valueProblem(facts.get('branch_id'), 'anything')).toBeNull(); // no code convention declared: not checked
  });

  it('enum values, numbers and booleans are checked by type; lists and between check every value', () => {
    expect(valueProblem(facts.get('product'), 'Custodial')).toMatch(/not an allowed value of product/);
    expect(valueProblem(facts.get('age_on_submission'), '18')).toMatch(/not a number/);
    expect(valueProblem(facts.get('irrevocability_acknowledged'), 'yes')).toMatch(/not true or false/);
    const c = { all: [{ fact: 'product', op: 'in', value: ['custodial', 'joint'] }, { fact: 'age_on_submission', op: 'between', value: [18, '21'] }, { not: { fact: 'governing_state', op: 'eq', value: 'California' } }, { fact: 'citizenship', op: 'present' }] };
    expect(predicateValueProblems(c, CATALOG, 'R-X v1 condition')).toEqual([
      'R-X v1 condition: product in "joint" is not an allowed value of product.',
      'R-X v1 condition: age_on_submission between "21" is not a number.',
      'R-X v1 condition: governing_state eq "California" is not a two-letter state code, such as CA (the value the cases carry).',
    ]);
  });

  it('a version shadowed by a later one in force from the same date is listed apart, not refused', () => {
    const fromJan = { mode: 'from_date', from: '2026-01-01' };
    const v1 = { version: 1, condition: { fact: 'governing_state', op: 'eq', value: 'California' }, effective: fromJan };
    const v2 = { version: 2, condition: { fact: 'governing_state', op: 'eq', value: 'CA' }, effective: fromJan };
    expect([...shadowed([v1, v2])]).toEqual([1]);
    expect(libraryValueProblems({ rules: [{ rule_id: 'R-CUTMA', versions: [v1, v2] }] }, CATALOG)).toEqual({ problems: [], shadowedWithProblems: ['R-CUTMA v1 condition: governing_state eq "California" is not a two-letter state code, such as CA (the value the cases carry).'], warnings: [] });
    // Not shadowed: the only version, an earlier-dated one before a later date, or one followed only by a scenario.
    expect(libraryValueProblems({ rules: [{ rule_id: 'R-CUTMA', versions: [v1] }] }, CATALOG).problems).toHaveLength(1);
    expect([...shadowed([{ ...v1, effective: { mode: 'from_date', from: '2026-01-01' } }, { ...v2, effective: { mode: 'from_date', from: '2026-06-01' } }])]).toEqual([]);
    expect([...shadowed([v1, { ...v2, effective: { mode: 'scenario_only' } }])]).toEqual([]);
  });

  it('exception conditions and derived-fact definitions are checked too', () => {
    const r = libraryValueProblems({ rules: [{ rule_id: 'R-E', versions: [{ version: 1, condition: null, exceptions: [{ condition: { fact: 'product', op: 'eq', value: 'Custodial' } }], effective: { mode: 'from_date', from: '2026-01-01' } }] }], derived_facts: [{ id: 'is_ca', definition: { fact: 'governing_state', op: 'eq', value: 'Calif.' } }] }, CATALOG);
    expect(r.problems).toEqual(['R-E v1 exception 1: product eq "Custodial" is not an allowed value of product.', 'derived fact is_ca: governing_state eq "Calif." is not a two-letter state code, such as CA (the value the cases carry).']);
  });
});

/** 28 Nov 2026: four California rules tested residency eq "CA" — residency is a country, so "CA" is Canada. */
describe('a country fact with a US state code is a warning', () => {
  it('residency or citizenship equal to a state code warns; a country code that is not a state does not', () => {
    expect(predicateValueWarnings({ any: [{ fact: 'governing_state', op: 'eq', value: 'CA' }, { fact: 'residency', op: 'eq', value: 'CA' }] }, 'R-CAL v1 condition')).toEqual([
      'R-CAL v1 condition: residency eq "CA": residency is a country, and CA is also a US state code. If the rule means the state, test governing_state.',
    ]);
    expect(predicateValueWarnings({ fact: 'citizenship', op: 'in', value: ['US', 'MX', 'GA'] }, 'R-X v1 condition')).toHaveLength(1); // GA: Georgia (state) and Gabon is GA too
    expect(predicateValueWarnings({ fact: 'citizenship', op: 'ne', value: 'US' }, 'R-X v1 condition')).toEqual([]);
    expect(predicateValueWarnings({ fact: 'governing_state', op: 'eq', value: 'CA' }, 'R-X v1 condition')).toEqual([]);
  });
  it('warnings never refuse, and shadowed versions do not warn', () => {
    const fromJan = { mode: 'from_date', from: '2026-01-01' };
    const r = libraryValueProblems({ rules: [{ rule_id: 'R-CAL', versions: [{ version: 1, condition: { fact: 'residency', op: 'eq', value: 'CA' }, effective: fromJan }, { version: 2, condition: { fact: 'residency', op: 'eq', value: 'CA' }, effective: fromJan }] }] }, CATALOG);
    expect(r.problems).toEqual([]);
    expect(r.warnings).toEqual(['R-CAL v2 condition: residency eq "CA": residency is a country, and CA is also a US state code. If the rule means the state, test governing_state.']);
  });
});
