import { describe, expect, it } from 'vitest';
import { fixItems } from '@/components/policy/fix-logic';
import { dependsOn, inlineFixFor, suggestedLibrary } from '@/components/policy/quick-fix-logic';
import { approveBlockers, lineBasis } from '@/components/policy/simple-review-logic';

/**
 * Owner, 27 Nov 2026: "To fix anything I need to go back to Details page". Every message that can block "Correct, approve"
 * (the queue flags, the definition check and the quote check) maps to an inline fix on the one-rule screen.
 */
const DEFINITION = [
  'Add the requirement.',
  'Choose whether this is an obligation, prohibition, permission or definition.',
  'Define where the rule applies, or mark it as applying everywhere.',
  'Set the effective scope (a date, or "always" in the condition).',
];
const EVIDENCE = [
  'Link the requirement to a quote found in the source document.',
  'Link the applicability condition to a source quote.',
  'Link the listed exceptions to a source quote.',
  'Quote 2 (“rules.14.requirement”) isn\'t in the document word for word: remove it.',
];
const FLAGS = [
  { code: 'condition_not_set', message: 'Set when the rule applies.' },
  { code: 'condition_invalid', message: 'Unknown fact "xyz".' },
  { code: 'condition_not_quoted', message: 'No quote from the source says when this rule applies.' },
  { code: 'library_incomplete', message: 'Missing for the policy library: kind, issuer, jurisdiction, subject, scope.' },
  { code: 'library_incomplete', message: '"XX" is not a country.' },
  { code: 'no_effective_date', message: 'No date the rule is in force from.' },
  { code: 'change_missing', message: 'Say how it changes the version before.' },
  { code: 'definition_not_approved', message: 'This rule depends on us_person, whose definition rule is not approved yet.' },
  { code: 'coverage_unsupported', message: 'Studio (env-1): unsupported.' },
  { code: 'open_question', message: 'Does it cover remote openings?' },
  { code: 'needs_review', message: 'Is this a duplicate?' },
  { code: 'outside_scope', message: 'This is about lending.' },
];

describe('every blocker has an inline fix on the one-rule screen', () => {
  it('each queue flag, definition message and quote message maps to a control (none needs the full rule page)', () => {
    const items = fixItems({ queueFlags: [...FLAGS, { code: 'not_ready', message: [...DEFINITION, ...EVIDENCE].join(' ') }], definitionProblems: DEFINITION, evidenceProblems: EVIDENCE, body: { library: { jurisdiction: 'XX' } as never } });
    const unmapped = items.filter((f) => inlineFixFor(f) === null).map((f) => `${f.flag}: ${f.label}`);
    expect(unmapped).toEqual([]);
    const kinds = new Set(items.map((f) => inlineFixFor(f)));
    for (const k of ['requirement', 'type', 'applies', 'date', 'quote-add', 'quote-fix', 'exceptions', 'condition', 'library', 'jurisdiction', 'change', 'definition', 'answer']) expect(kinds, k).toContain(k);
  });

  it('a missing quote names the line it must back', () => {
    const items = fixItems({ queueFlags: [{ code: 'not_ready', message: 'x' }, { code: 'condition_not_quoted', message: 'y' }], evidenceProblems: EVIDENCE.slice(0, 3), definitionProblems: [], body: { library: {} } });
    expect(items.filter((f) => f.field === 'quotes').map((f) => f.target)).toEqual(expect.arrayContaining(['requirement', 'applicability', 'exceptions']));
  });

  it('reads the facts a definition message names, and suggests library values from the document', () => {
    expect(dependsOn('This rule depends on us_person, minor_age, whose definition rule is not approved yet.')).toEqual(['us_person', 'minor_age']);
    expect(suggestedLibrary({ jurisdiction: 'US', libraryKind: 'official_text', title: 'US federal KYC policy' })).toEqual({ jurisdiction: 'US', issuer: 'federal', kind: 'regulation' });
    expect(suggestedLibrary({ jurisdiction: 'US-CA', libraryKind: 'official_text' })).toEqual({ jurisdiction: 'US-CA', issuer: 'state', kind: 'regulation' });
    expect(suggestedLibrary({ jurisdiction: 'US', libraryKind: 'bank_policy' })).toEqual({ jurisdiction: 'US', issuer: 'bank', kind: 'policy' });
  });

  it('an excluded rule is brought back on the screen, not on the full rule page', () => {
    const ex = { state: 'EXCLUDED' as const, definitionProblems: [], evidenceProblems: [] };
    expect(approveBlockers(ex)).toEqual(['Excluded. Bring it back for review first (below).']);
    expect(approveBlockers(ex).join(' ')).not.toMatch(/full rule page/);
  });

  it('owner, 27 Nov: a missing quote never blocks "Correct, approve"; a stored quote not in the document, the type and an open question do', () => {
    const d: Parameters<typeof approveBlockers>[0] = { state: 'DRAFT', definitionProblems: ['Choose whether this is an obligation, prohibition, permission or definition.'], evidenceProblems: EVIDENCE, queueFlags: [{ code: 'open_question', message: 'Does it cover remote openings?' }] };
    const b = approveBlockers(d);
    expect(b.some((m) => /^Link the/.test(m))).toBe(false);
    expect(b).toEqual(expect.arrayContaining(['Choose whether this is an obligation, prohibition, permission or definition.', 'Does it cover remote openings?']));
    expect(b.some((m) => m.startsWith('Quote 2'))).toBe(true);
    // Only missing quotes: nothing blocks.
    expect(approveBlockers({ state: 'DRAFT', definitionProblems: [], evidenceProblems: EVIDENCE.slice(0, 3), queueFlags: [{ code: 'not_ready', message: EVIDENCE.slice(0, 3).join(' ') }] })).toEqual([]);
  });

  it('each line shows what backs it: a document quote, confirmed by you, or clarified by you', () => {
    const d = { citations: [{ fieldPath: 'requirement', resolution: 'RESOLVED' }], answers: [{ accepted: ['applies_to'] }], backing: null } as never;
    expect(lineBasis(d, 'Requires')).toBe('document_quote');
    expect(lineBasis(d, 'Applies to')).toBe('expert_clarified');
    expect(lineBasis(d, 'Exceptions')).toBe('expert_confirmed');
    expect(lineBasis({ citations: [], answers: [], backing: { where: { basis: 'expert_confirmed' } } } as never, 'Where')).toBe('expert_confirmed');
  });
});
