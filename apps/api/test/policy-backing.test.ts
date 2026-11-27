import { PolicyRuleBody } from '@praxis/shared';
import { describe, expect, it } from 'vitest';
import { applyChanges, checkedProposal, StubAnswerFiller } from '../src/policy/answers';
import { blockingProblems, exportBacking, lineBacking } from '../src/policy/backing';
import { findDocumentWords } from '../src/policy/document-words';
import { boundProcess, planPrepare, type PrepDoc } from '../src/policy/prepare';
import { evidenceProblems } from '../src/policy/rules';

/**
 * Owner, 27 Nov 2026: "this is the correct interpretation of rule and it is correctly applied when". The expert's
 * approval backs a line with no words from the document; the system first looks for the document's own words; a
 * clarification backs the lines it changed. Still blocking: a stored quote that isn't in the document.
 */
const BODY = PolicyRuleBody.parse({
  title: 'Minor: U.S. passport',
  requirement: 'Accept an unexpired U.S. Passport as identity for a minor or youth fallback applicant.',
  requirementType: 'obligation',
  visibility: 'agent_visible',
  applicability: { universal: false, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: 'Minor or youth fallback applicants under age 18' },
  prerequisites: [],
  precedence: [],
  exceptions: { kind: 'none', items: [] },
  effective: { from: null, to: null, conditionText: null },
  evidenceNeeds: [],
  verificationHint: null,
  uncertainty: [],
});
const DOC = [
  '# Acceptable identity documents',
  '',
  '| Applicant | Acceptable document |',
  '|---|---|',
  '| Minor / youth fallback (under 18) | U.S. Passport (unexpired) |',
  '| Adult | Driver’s licence (unexpired) |',
  '',
  'Staff must accept an unexpired U.S. Passport as proof of identity for a minor or',
  'youth fallback applicant who is under age 18.',
].join('\n');

describe('a missing quote is backed by the expert; a quote not in the document still blocks', () => {
  it('an expert-confirmed Applies line passes; the Requires line is backed by its quote; a stray quote still fails', () => {
    const cites = [{ fieldPath: 'requirement', resolution: 'RESOLVED', documentVersionId: 'dv1', locator: { page: 3 } }];
    const problems = evidenceProblems({ body: BODY, citations: cites });
    expect(problems).toEqual(['Link the applicability condition to a source quote.']);
    expect(blockingProblems(problems)).toEqual([]);
    const b = lineBacking(cites, { by: 'u1', byName: 'Priya Menon', at: '2026-11-27T10:00:00.000Z' });
    expect(b.requires).toEqual({ basis: 'document_quote', quotes: 1 });
    expect(b.applies).toMatchObject({ basis: 'expert_confirmed', byName: 'Priya Menon', documentVersionId: 'dv1', page: 3 });
    // A stored quote that isn't in the document contradicts it: still a blocker.
    const stray = evidenceProblems({ body: BODY, citations: [...cites, { fieldPath: 'requirement', resolution: 'QUOTE_MISMATCH', quote: 'rules.9.requirement' } as never] });
    expect(blockingProblems(stray).some((p) => p.startsWith('Quote 2'))).toBe(true);
  });

  it('C1 v1.1: one backing per version; any expert line makes it expert-backed, clarified wins; Where never decides', () => {
    const who = { by: 'u1', byName: 'Priya Menon', at: '2026-11-27T10:00:00.000Z' };
    const clar = [{ line: 'applies' as const, answerId: 'a1', text: 'It applies to teens 16 and under.', by: 'u1', byName: 'Priya Menon', at: '2026-11-27T09:00:00.000Z' }];
    expect(exportBacking(lineBacking([], who, clar), { exceptionsListed: false })).toEqual({ kind: 'expert_clarified', by: 'u1', at: '2026-11-27T09:00:00.000Z', clarification: 'It applies to teens 16 and under.' });
    expect(exportBacking(lineBacking([{ fieldPath: 'requirement', resolution: 'RESOLVED' }], who), { exceptionsListed: false })).toEqual({ kind: 'expert_confirmed', by: 'u1', at: '2026-11-27T10:00:00.000Z' });
    const quoted = [{ fieldPath: 'requirement', resolution: 'RESOLVED' }, { fieldPath: 'applicability.conditionText', resolution: 'RESOLVED' }];
    // Every claim backed by the document (Where and unlisted exceptions don't count): document_quote, no who/when.
    expect(exportBacking(lineBacking(quoted, who), { exceptionsListed: false })).toEqual({ kind: 'document_quote' });
    expect(exportBacking(lineBacking(quoted, who), { exceptionsListed: true })).toEqual({ kind: 'expert_confirmed', by: 'u1', at: '2026-11-27T10:00:00.000Z' });
  });
});

describe('the document’s own words', () => {
  it('finds a table row, and text wrapped over lines; returns the document’s exact text', () => {
    const row = findDocumentWords(DOC, 'Minor or youth fallback applicants under age 18: U.S. Passport, unexpired');
    expect(row?.quote).toBe('Minor / youth fallback (under 18) | U.S. Passport (unexpired)');
    expect(DOC.includes(row!.quote)).toBe(true);
    const wrapped = findDocumentWords(DOC, BODY.requirement);
    expect(wrapped?.quote).toContain('Staff must accept an unexpired U.S. Passport');
    expect(wrapped?.quote).toContain('who is under age 18.');
    expect(DOC.includes(wrapped!.quote)).toBe(true);
  });

  it('never invents: unrelated words find nothing', () => {
    expect(findDocumentWords(DOC, 'Report blocked property to OFAC within 10 business days')).toBeNull();
    expect(findDocumentWords(DOC, 'rules.9.requirement')).toBeNull();
  });

  it('prepare attaches the words, sets "always applies" and library defaults from the document, and fixes a stored quote', () => {
    const doc: PrepDoc = { versionId: 'dv1', text: DOC, pages: [], format: 'md', document: { libraryKind: 'bank_policy', jurisdiction: 'US', title: 'Bank KYC policy' } };
    const body = { ...BODY, condition: undefined, library: {} } as PolicyRuleBody;
    const cites = [{ documentVersionId: 'dv1', fieldPath: 'requirement', role: 'supports', quote: 'Staff must accept an unexpired US Passport as proof of identity', resolution: 'QUOTE_MISMATCH', section: null }];
    const plan = planPrepare(body, cites, [doc], { process: boundProcess({ execution: { policy_bindings: { facts: [{ fact: 'process', type: 'enum', allowed_values: ['account_opening'] }] } } }) });
    expect(plan.citations[0]!.quote).toBe('Staff must accept an unexpired U.S. Passport as proof of identity for a minor or');
    expect(plan.citations.some((c) => c.fieldPath === 'applicability.conditionText')).toBe(true);
    expect(plan.body.condition).toBeNull();
    expect(plan.body.library).toMatchObject({ kind: 'policy', issuer: 'bank', jurisdiction: 'US', scope: { process: 'account_opening' } });
    expect(plan.changes).toEqual(expect.arrayContaining(['quote 1: the document\'s own words', 'always applies']));
  });
});

describe('prepare cleans up what the extraction left', () => {
  // A PDF (as the live California policy): its quote check has no Markdown tolerance.
  const doc: PrepDoc = { versionId: 'dv1', text: DOC, pages: [DOC], format: 'pdf', document: { libraryKind: 'bank_policy', jurisdiction: 'US', title: 'Bank KYC policy' } };
  it('removes a field path left in place of a quote ("rules.9.requirement"), and strips Markdown marks from a fragment', () => {
    const cites = [
      { documentVersionId: 'dv1', fieldPath: 'requirement', role: 'supports', quote: 'rules.9.requirement', resolution: 'QUOTE_MISMATCH', section: null },
      { documentVersionId: 'dv1', fieldPath: 'applicability.conditionText', role: 'qualifies', quote: 'an **unexpired U.S. Passport** as proof of identity', resolution: 'QUOTE_MISMATCH', section: null },
    ];
    const plan = planPrepare({ ...BODY, condition: null, library: { kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'party', scope: { process: 'account_opening' } } } as PolicyRuleBody, cites, [doc]);
    expect(plan.citations.some((c) => c.quote === 'rules.9.requirement')).toBe(false);
    expect(plan.citations.find((c) => c.fieldPath === 'applicability.conditionText')!.quote).toBe('an unexpired U.S. Passport as proof of identity');
    expect(plan.citations.some((c) => c.fieldPath === 'requirement' && c.quote.startsWith('Staff must accept'))).toBe(true);
    expect(plan.changes).toContain('quote 1: removed (a field path, not words from the document)');
  });
  it('a new version with the same requirement and condition "clarifies" the approved one; a changed requirement stays the expert’s choice', () => {
    const body = { ...BODY, condition: null, library: { kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'party', scope: { process: 'account_opening' } } } as PolicyRuleBody;
    expect(planPrepare(body, [], [doc], { approvedBefore: body }).body.library?.change).toMatchObject({ kind: 'clarifies' });
    expect(planPrepare(body, [], [doc], { approvedBefore: { ...body, requirement: 'Something else.' } }).body.library?.change).toBeUndefined();
  });
});

describe('the screen and the check agree on "always applies"', () => {
  it('R-ACCENT-AND-TRANSLITERATION-ACCEPTANCE: condition null, unquoted "when" words → applies everywhere, words cleared', () => {
    const body = { ...BODY, condition: null, applicability: { ...BODY.applicability, universal: false, conditionText: 'When the names are the same name despite differences only in accents or transliteration.' }, library: { kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'party', scope: { process: 'account_opening' } } } as PolicyRuleBody;
    const plan = planPrepare(body, [], [{ versionId: 'dv1', text: DOC, pages: [], format: 'md', document: { libraryKind: 'bank_policy', jurisdiction: 'US', title: 'p' } }]);
    expect(plan.body.applicability).toMatchObject({ universal: true, conditionText: null });
    expect(plan.changes).toContain('always applies: the unquoted "when" words cleared');
  });
  it('never clears the expert’s own words: a clarified "applies to" stays', () => {
    const body = { ...BODY, condition: null, applicability: { ...BODY.applicability, conditionText: 'teens 16 and under, and only for joint accounts' }, library: { kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'party', scope: { process: 'account_opening' } } } as PolicyRuleBody;
    const plan = planPrepare(body, [], [{ versionId: 'dv1', text: DOC, pages: [], format: 'md', document: { libraryKind: 'bank_policy', jurisdiction: 'US', title: 'p' } }], { clarified: ['applies'] });
    expect(plan.body.applicability.conditionText).toBe('teens 16 and under, and only for joint accounts');
  });
});

describe('a clarification rewrites the rule’s lines', () => {
  it('"It applies to teens 16 and under, and only for joint accounts." → the Applies line, before → after', async () => {
    const r = await new StubAnswerFiller().fill({ question: 'What should change in this rule?', answer: 'It applies to teens 16 and under, and only for joint accounts.', rule: { ruleKey: 'R', title: 't', requirement: BODY.requirement, library: null, condition: null, effectiveFrom: null }, catalog: null });
    const p = checkedProposal(r.raw, BODY, null, () => '');
    expect(p.changes).toEqual([expect.objectContaining({ field: 'applies_to', before: 'Minor or youth fallback applicants under age 18', after: 'teens 16 and under, and only for joint accounts' })]);
    const next = applyChanges(BODY, p.changes);
    expect(next.applicability.conditionText).toBe('teens 16 and under, and only for joint accounts');
    expect(applyChanges(BODY, [{ field: 'exceptions', value: [] }]).exceptions).toEqual({ kind: 'none', items: [] });
  });
});
