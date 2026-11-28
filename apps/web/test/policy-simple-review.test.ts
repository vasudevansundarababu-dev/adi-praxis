import { describe, expect, it } from 'vitest';
import { approveBlockers, badge, doneForYou, nextRule, progress, quoteColour, understood, type SimpleItem } from '@/components/policy/simple-review-logic';

/** Owner, 27 Nov 2026 ("Yes, build it"): the one-rule review screen's logic. The server checks again on every action. */
const item = (o: Partial<SimpleItem>): SimpleItem => ({ ruleId: 'r', ruleKey: 'R-X', versionId: 'v', contentHash: 'h', state: 'DRAFT', title: 'T', group: 'decide', ready: false, question: false, suggestsExclude: null, document: null, ...o });
const cite = (fieldPath: string, resolution = 'RESOLVED', quote = 'words') => ({ id: fieldPath, fieldPath, role: 'supports', quote, locator: {}, resolution, documentVersionId: 'dv', document: 'Doc', documentVersion: 1, sha256: 'x' });

describe('one-rule review screen', () => {
  it('approve is refused while any check fails, and says what is missing in plain words', () => {
    expect(approveBlockers({ state: 'DRAFT', queueFlags: [], evidenceProblems: [], definitionProblems: [] })).toEqual([]);
    expect(approveBlockers({ state: 'DRAFT', queueFlags: [{ code: 'library_incomplete', message: 'Missing for the policy library: jurisdiction.' }], evidenceProblems: ['Quote 2 (“rules.14.requirement”) isn\'t in the document word for word: remove it.'], definitionProblems: [] })).toEqual([
      'Missing for the policy library: jurisdiction.',
      'Quote 2 (“rules.14.requirement”) isn\'t in the document word for word: remove it.',
    ]);
    expect(approveBlockers({ state: 'REVIEWED', queueFlags: [], evidenceProblems: [], definitionProblems: [] })).toEqual(['Already approved.']);
  });

  it('what the AI understood: plain lines, coloured like the words that back them; "always applies" needs no quote', () => {
    const lines = understood({ body: { title: 't', requirement: 'A human makes the final decision.', condition: null, applicability: { universal: true, conditionText: null }, exceptions: { kind: 'unknown', items: [] }, library: { jurisdiction: 'US', issuer: 'federal', scope: { process: 'account_opening' } } } as never, citations: [cite('requirement')] as never, library: null });
    expect(lines).toEqual([
      { label: 'Applies to', text: 'Every application (always applies)', colour: 0, backed: true },
      { label: 'Requires', text: 'A human makes the final decision.', colour: 2, backed: true },
      { label: 'Exceptions', text: 'None stated', colour: 0, backed: true },
      { label: 'Where', text: 'US · federal · account opening', colour: 0, backed: true },
    ]);
    expect(quoteColour('applicability.conditionText')).toBe(1);
    expect(quoteColour('exceptions')).toBe(3);
  });

  it('done for you lists only checks that pass', () => {
    expect(doneForYou({ body: { condition: null, library: { jurisdiction: 'US' } } as never, citations: [cite('requirement')] as never, library: { inForce: { from: '2026-01-01', source: 'document' } } as never, evidenceProblems: [], definitionProblems: [] })).toEqual(['✓ Every line backed by the document', '✓ Always applies: no “when” needed', '✓ Jurisdiction US', '✓ In force from the document’s date']);
    expect(doneForYou({ body: { library: {} } as never, citations: [cite('requirement', 'QUOTE_MISMATCH')] as never, library: null, evidenceProblems: ['x'], definitionProblems: [] })).toEqual([]);
  });

  it('badges, progress and next rule', () => {
    expect(badge(item({ group: 'exclude' })).text).toBe('Exclude?');
    expect(badge(item({ question: true })).text).toBe('Question');
    expect(badge(item({ ready: true })).text).toBe('Check');
    const items = [item({ ruleId: 'a', group: 'approved' }), item({ ruleId: 'b' }), item({ ruleId: 'c', group: 'excluded' }), item({ ruleId: 'd', group: 'exclude' })];
    expect(progress(items)).toMatchObject({ approved: 1, decide: 1, exclude: 1, excluded: 1, total: 3, percent: 33 });
    expect(nextRule(items, 'b')!.ruleId).toBe('c');
    expect(nextRule(items, 'd')!.ruleId).toBe('a');
    expect(nextRule([], 'x')).toBeNull();
  });
});

/** Pass A defect (owner, 27 Nov 2026): the screen shows the condition that is checked under the words, before ✓ Correct. */
describe('Applies to shows the checked condition', () => {
  const body = (condition: unknown, conditionText: string | null) => ({ title: 't', requirement: 'Proof of address must be dated within 30 days.', condition, applicability: { universal: false, conditionText }, exceptions: { kind: 'unknown', items: [] }, library: {} }) as never;
  const lib = (text: string | null) => ({ conditionSet: text !== null, conditionText: text, conditionFacts: [], inForce: null });
  it('clarified words with the old condition: both are shown, so the mismatch is seen before approving', () => {
    const [applies] = understood({ body: body({ fact: 'proof_of_address_age_days', op: 'gt', value: 30 }, 'Applies when a proof of address is presented.'), citations: [] as never, library: lib('Age of the proof of address is more than 30') as never });
    expect(applies!.text).toBe('Applies when a proof of address is presented.');
    expect(applies!.checkedAs).toBe('Age of the proof of address is more than 30');
  });
  it('no extra line when the words are the condition’s own words, or when it always applies', () => {
    expect(understood({ body: body({ fact: 'x', op: 'eq', value: 1 }, null), citations: [] as never, library: lib('X is 1') as never })[0]!.checkedAs).toBeUndefined();
    expect(understood({ body: body(null, null), citations: [] as never, library: lib(null) as never })[0]!.checkedAs).toBeUndefined();
  });
});
