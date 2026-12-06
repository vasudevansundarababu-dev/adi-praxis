import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkedExclusions, StubExclusionSuggester, suggestedReason } from '../src/policy/exclusion';

/**
 * Owner, 27 Nov 2026: AI suggests → a person decides → excluded. The pass only stores suggestions; it never excludes,
 * approves or edits a rule. Database-free.
 */
const keys = new Set(['R-SAR-FILING-DEADLINE', 'R-HUMAN-FINAL-DECISION', 'R-HUMAN-FINAL-DECISION-MAKER', 'R-ACCEPT-ITIN']);

describe('AI exclusion suggestions', () => {
  it('checks the model’s answer: known rules only; an exclude has a category and a reason; a duplicate names another existing rule', () => {
    const out = checkedExclusions(
      {
        items: [
          { ruleKey: 'R-SAR-FILING-DEADLINE', verdict: 'exclude', category: 'aml_after_opening', reason: 'Filing a SAR is after opening.' },
          { ruleKey: 'R-HUMAN-FINAL-DECISION-MAKER', verdict: 'exclude', category: 'duplicate', reason: 'Same as the approved rule.', duplicateOf: 'R-HUMAN-FINAL-DECISION', confidence: 'high' },
          { ruleKey: 'R-ACCEPT-ITIN', verdict: 'belongs', reason: 'ID at opening.' },
          { ruleKey: 'R-NOT-ASKED', verdict: 'exclude', category: 'other', reason: 'x' },
          { ruleKey: 'R-SAR-FILING-DEADLINE', verdict: 'belongs', reason: 'second answer ignored' },
        ],
      },
      ['R-SAR-FILING-DEADLINE', 'R-HUMAN-FINAL-DECISION-MAKER', 'R-ACCEPT-ITIN'],
      keys,
    );
    expect(out).toEqual([
      { ruleKey: 'R-SAR-FILING-DEADLINE', verdict: 'exclude', category: 'aml_after_opening', reason: 'Filing a SAR is after opening.', duplicateOf: null, confidence: 'high' },
      { ruleKey: 'R-HUMAN-FINAL-DECISION-MAKER', verdict: 'exclude', category: 'duplicate', reason: 'Same as the approved rule.', duplicateOf: 'R-HUMAN-FINAL-DECISION', confidence: 'high' },
      { ruleKey: 'R-ACCEPT-ITIN', verdict: 'belongs', category: null, reason: 'ID at opening.', duplicateOf: null },
    ]);
  });

  it('a duplicate that names no real rule (or itself) becomes "other"; an unknown category becomes "other"', () => {
    const out = checkedExclusions({ items: [{ ruleKey: 'R-ACCEPT-ITIN', verdict: 'exclude', category: 'duplicate', duplicateOf: 'R-ACCEPT-ITIN', reason: '' }, { ruleKey: 'R-SAR-FILING-DEADLINE', verdict: 'exclude', category: 'weird' }] }, ['R-ACCEPT-ITIN', 'R-SAR-FILING-DEADLINE'], keys);
    expect(out.map((o) => [o.category, o.duplicateOf, o.reason])).toEqual([
      ['other', null, 'Out of scope'],
      ['other', null, 'Out of scope'],
    ]);
  });

  it('pre-fills the reason a person confirms or edits', () => {
    expect(suggestedReason({ category: 'aml_after_opening', duplicateOf: null })).toBe('AML, not account opening');
    expect(suggestedReason({ category: 'legal_entity', duplicateOf: null })).toBe('Legal-entity customers, out of scope (retail individuals)');
    expect(suggestedReason({ category: 'duplicate', duplicateOf: 'R-HUMAN-FINAL-DECISION' })).toBe('Duplicate of R-HUMAN-FINAL-DECISION');
  });

  it('the AI never excludes on its own: the pass only stores suggestions, never changes a rule', async () => {
    const src = readFileSync(new URL('../src/policy/exclusion.ts', import.meta.url), 'utf8');
    for (const forbidden of ['markExcluded', 'markReviewed', 'setApplied', 'editRule', "state: 'EXCLUDED'", 'policyRuleVersion.update', 'policyRule.update']) expect(src, forbidden).not.toContain(forbidden);
    const r = await new StubExclusionSuggester().suggest({ rules: [{ ruleKey: 'R-SAR-X', title: 'SAR filing', requirement: 'File a SAR within 30 days.', source: null, document: null, state: 'DRAFT' }], allRules: [] });
    expect(r.raw).toEqual({ items: [{ ruleKey: 'R-SAR-X', verdict: 'exclude', category: 'aml_after_opening', reason: 'AML work after the account is open, not an onboarding decision.' }] });
  });
});
