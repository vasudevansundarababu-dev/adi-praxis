import { describe, expect, it } from 'vitest';
import { evidenceProblems, reviewProblems } from '../src/policy/rules';

/**
 * Owner, 27 Nov 2026 ("Yes, tighten the quote check"): a rule can't be approved while any quote on it isn't found word
 * for word, even when another quote backs the same field. Every approve path (Mark Reviewed, "Confirm all ready" through
 * the queue's not_ready flag, and the one-rule review screen) reads reviewProblems, so this one check covers them all.
 */
const body = { title: 'EIN', requirement: 'An entity gives its EIN.', requirementType: 'obligation', applicability: { universal: true }, effective: { from: '2026-01-01' } };
const good = { fieldPath: 'requirement', resolution: 'RESOLVED', quote: 'Employer Identification Number (EIN) for entities/trusts' };
const stray = { fieldPath: 'requirement', resolution: 'QUOTE_MISMATCH', quote: 'rules.14.requirement' };

describe('strict quote check', () => {
  it('a stray mismatched quote next to a good one blocks approval, in plain words', () => {
    expect(evidenceProblems({ body, citations: [good, stray] })).toEqual(['Quote 2 (“rules.14.requirement”) isn\'t in the document word for word. Fix the words or remove the quote.']);
    expect(reviewProblems({ body, citations: [good, stray] as never })).toHaveLength(1);
  });

  it('an unlinked quote blocks too; a long quote is shortened in the message', () => {
    const long = { fieldPath: 'applicability.conditionText', resolution: 'UNRESOLVED', quote: 'For persons under age 18 who open a joint teen account at a branch' };
    expect(evidenceProblems({ body, citations: [good, long] })[0]).toBe('Quote 2 (“For persons under age 18 who open a join…”) isn\'t in the document word for word. Fix the words or remove the quote.');
  });

  it('every quote found word for word: nothing blocks (the check is only stricter)', () => {
    expect(evidenceProblems({ body, citations: [good, { ...good, quote: 'for entities/trusts' }] })).toEqual([]);
  });
});
