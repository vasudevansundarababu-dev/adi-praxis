import { describe, expect, it } from 'vitest';
import { jcsSha256 } from '../src/anvil/jcs';
import { checkRuleSource, clauseText } from '../src/routes/rule-studio';

const clause = 'Review is required at the threshold.';
const other = 'This separate section covers documentation.';
const request = {
  export_sha256: 'a'.repeat(64), workspace: 'fixture', kind: 'threshold',
  field: 'rule', text: clause, text_sha256: jcsSha256(clause),
  case_kinds: ['review'],
  fact_shape: { threshold: 'number', subject: { threshold: 'number' }, evidence: [{ amount: 'number' }] } as const,
};

describe('D-106 rule source (no database)', () => {
  it('REQ-I5 accepts only the selected Setup section and its exact text digest', () => {
    const document = { setup: { entries: { rule: { value: {
      section_or_clause: '1',
      document: { sections: [{ number: '1', text: clause }, { number: '2', text: other }] },
    } } } } };
    expect(checkRuleSource(document, request)).toBe(true);
    expect(checkRuleSource(document, { ...request, text: other, text_sha256: jcsSha256(other) })).toBe(false);
    expect(checkRuleSource(document, { ...request, text_sha256: 'b'.repeat(64) })).toBe(false);
    expect(checkRuleSource(document, { ...request, field: 'constructor' })).toBe(false);
  });

  it('REQ-I5 supports the confirmed clause text in an unnumbered document', () => {
    const document = { setup: { entries: { rule: { value: {
      section_or_clause: clause,
      document: { sections: [{ text: `${other}   ${clause}\n` }] },
    } } } } };
    expect(checkRuleSource(document, request)).toBe(true);
  });

  it('REQ-I5 D-106 a clause brings its sub-clauses; sibling clauses stay out', () => {
    const sections = [
      { number: '7', text: 'Funding Policy' },
      { number: '7.1', text: 'Hold outbound debits until checks clear.' },
      { number: '7.2', text: 'First funding must be first-party.' },
      { number: '8', text: 'Other policy' },
      { heading: 'Part A', text: 'Before opening, collect at least:' },
      { number: '1', text: 'the name;' },
      { number: '2', text: 'an address.' },
      { heading: 'Part B', text: 'Owners.' },
      { heading: '9. Receipt Rule', text: 'Look up status before sending.' },
      { number: '10', text: 'Regulatory Requirements Rule' },
    ];
    expect(clauseText(sections, '7')).toBe('Funding Policy\n7.1. Hold outbound debits until checks clear.\n7.2. First funding must be first-party.');
    expect(clauseText(sections, 'Part A')).toBe('Before opening, collect at least:\n1. the name;\n2. an address.');
    expect(clauseText(sections, 'part b')).toBe('Owners.');
    expect(clauseText(sections, '9. Receipt Rule')).toBe('Look up status before sending.');
    expect(clauseText([...sections, { number: '3', text: 'a' }, { number: '3', text: 'b' }], '3')).toBe(null);
    const full = clauseText(sections, '7')!;
    const document = { setup: { entries: { rule: { value: { section_or_clause: '7', document: { sections } } } } } };
    expect(checkRuleSource(document, { ...request, text: full, text_sha256: jcsSha256(full) })).toBe(true);
    expect(checkRuleSource(document, { ...request, text: 'Funding Policy', text_sha256: jcsSha256('Funding Policy') })).toBe(false);
  });

});
