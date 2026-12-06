import { describe, expect, it } from 'vitest';
import { FIELD_PATH, normaliseLlama } from '../src/policy/extraction/llamaextract';

/**
 * Owner, 27 Nov 2026: 42 California rule versions got quotes like "rules.26.requirement" because LlamaExtract returned
 * the field's path as the citation's matching text. A path is never stored as a quote; the rule's sourceQuote is used.
 * Database-free.
 */
describe('LlamaExtract citations', () => {
  it('a field path is not a quote', () => {
    for (const p of ['rules.26.requirement', 'rules.0.conditionText', 'rules.65.sourceQuote']) expect(FIELD_PATH.test(p), p).toBe(true);
    for (const q of ['U.S. passport', 'Physical Address (No P.O. Boxes Allowed)', 'For persons under age 18']) expect(FIELD_PATH.test(q), q).toBe(false);
  });

  it('skips a path as matching text and falls back to the rule’s sourceQuote', () => {
    const out = normaliseLlama({
      extract_result: { rules: [{ ruleKey: 'R-P-O-BOX', title: 'P.O. box', requirement: 'No P.O. boxes.', requirementType: 'prohibition', sourceQuote: 'Physical Address (No P.O. Boxes Allowed)', conditionText: 'At account opening' }] },
      extract_metadata: { field_metadata: { document_metadata: { rules: [{ requirement: { citation: [{ page: 2, matching_text: 'rules.24.requirement' }] }, conditionText: { citation: [{ page: 2, matching_text: 'rules.24.conditionText' }] } }] } } },
    } as never);
    const quotes = out.candidates.flatMap((c) => c.citations.map((x) => `${x.fieldPath}: ${x.quote}`));
    expect(quotes).toEqual(['requirement: Physical Address (No P.O. Boxes Allowed)']);
  });
});
