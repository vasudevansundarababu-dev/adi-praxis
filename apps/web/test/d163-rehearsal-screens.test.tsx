import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AddRuleByHand } from '@/components/policy/add-rule';
import { chosenDocument, latestVersions, manualRuleProblems, manualRuleRequest, type ManualRuleInput } from '@/components/policy/add-rule-logic';
import { Extraction, PolicyWorkspace } from '@/components/policy/policy-workspace';
import { sameContent, SectionContentPanel, type SectionData } from '@/components/projects/setup/section-content';
import { a11yProblems } from './a11y';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));

/**
 * D-163 (the UC2–UC4 rehearsal, 1 Dec 2026), two screen gaps found as the TEST PM:
 * - R-9: no screen added a rule by hand, so the only way to a rule was extraction (a paid service, with its own keys);
 * - R-8: after saving a setup section, Confirm stayed disabled until a reload (the saved JSON came back in another key
 *   order), and a saved version's problems were never shown.
 * Synthetic data only.
 */
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const docs = [{ id: 'd1', title: 'TEST bank policy (synthetic)', versionId: 'v1', version: 2 }];
const input = (patch: Partial<ManualRuleInput> = {}): ManualRuleInput => ({ documentVersionId: 'v1', ruleKey: ' AML-TEST-ESC-01 ', title: ' Escalate for filing review ', quote: ' An investigator escalates an alerted case for filing review. ', requirementType: 'obligation', always: true, ...patch });

describe('R-9: Add a rule by hand', () => {
  it('sends a draft quoted from the document: the quote is the rule and its source; "always" is condition null', () => {
    expect(manualRuleRequest(input())).toEqual({
      documentVersionId: 'v1',
      ruleKey: 'AML-TEST-ESC-01',
      body: { title: 'Escalate for filing review', requirement: 'An investigator escalates an alerted case for filing review.', requirementType: 'obligation', applicability: { universal: true }, condition: null },
      citations: [{ fieldPath: 'requirement', role: 'supports', quote: 'An investigator escalates an alerted case for filing review.' }],
    });
    const open = manualRuleRequest(input({ always: false, ruleKey: '  ', requirementType: 'prohibition' }));
    expect(open.ruleKey).toBeNull();
    expect('condition' in open.body || 'applicability' in open.body).toBe(false);
    expect(open.body.requirementType).toBe('prohibition');
  });

  it('names what is missing, in plain words', () => {
    expect(manualRuleProblems(input())).toEqual([]);
    expect(manualRuleProblems(input({ documentVersionId: '', title: '', quote: '', ruleKey: 'bad key!' }))).toEqual([
      'Choose the document the rule comes from.',
      'The rule key uses letters, digits, dots, hyphens and underscores only (up to 80), starting with a letter or a digit.',
      'Give the rule a title.',
      'Paste the rule’s words from the document.',
    ]);
  });

  it('R-12: the document sent is the one the select shows, also when the first document arrived after the form was shown', () => {
    const two = [{ versionId: 'v1' }, { versionId: 'v2' }];
    expect(chosenDocument('', two)).toBe('v1');
    expect(chosenDocument('v2', two)).toBe('v2');
    expect(chosenDocument('gone', two)).toBe('v1');
    expect(chosenDocument('', [])).toBe('');
  });

  it('lists each document’s latest version; a document without versions is left out', () => {
    expect(latestVersions([{ id: 'a', title: 'A', versions: [{ id: 'a2', version: 2 }, { id: 'a1', version: 1 }] }, { id: 'b', title: 'B', versions: [] }])).toEqual([{ id: 'a', title: 'A', versionId: 'a2', version: 2 }]);
  });

  it('renders a labelled form under the document list, and says to add a document first when there is none', () => {
    const html = renderToStaticMarkup(<AddRuleByHand projectId="p" documents={docs} />);
    const t = text(html);
    for (const s of ['Add a rule by hand', 'Document *', 'Rule key', 'The rule keeps this id exactly as typed.', 'Title *', 'Kind of rule', 'The rule, quoted from the document *', 'It applies always (no condition)', 'Add as a draft', 'TEST bank policy (synthetic) v2']) expect(t).toContain(s);
    expect(html).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
    expect(a11yProblems(html)).toEqual([]);
    expect(text(renderToStaticMarkup(<AddRuleByHand projectId="p" documents={[]} />))).toContain('Add a policy document first: every rule quotes its source.');
  });

  it('is on the Policy page beside extraction; the hint no longer promises a screen that did not exist', () => {
    const documents = { maxPages: 20, items: [{ id: 'd1', title: 'TEST bank policy (synthetic)', category: null, latestVersion: 1, versions: [{ id: 'v1', version: 1, sha256: 'a'.repeat(64), fileName: 'p.txt', format: 'txt', pageCount: 1, pageCountMethod: 'estimated', locatorGranularity: 'line', origin: 'text', createdAt: '2026-12-01T08:00:00Z' }] }] };
    const page = renderToStaticMarkup(<PolicyWorkspace projectId="p" isAdmin={false} documents={documents as never} extraction={null} rules={[]} preview={null} />);
    expect(page).toContain('data-add-rule');
    const extraction = { available: false, problems: ['Extraction is off.'], profile: null, batches: [], budget: null } as never;
    const hint = text(renderToStaticMarkup(<Extraction projectId="p" isAdmin={false} data={extraction} documents={documents as never} />));
    expect(hint).toContain('You can still add rules by hand (Add a rule by hand, below).');
    expect(hint).not.toContain('from pasted text');
  });
});

const binding = (versions: SectionData['versions']): SectionData => ({
  section: { key: 'data', title: 'Environment and data', kind: 'inputs', help: null, fields: [] },
  declaredScale: null,
  environmentFamily: 'aml-uc2-test-env',
  datasets: [],
  versions,
});
const saved = (problems: string[] = []) => ({ version: 1, content: { dataset: { alias: 'aml_uc2_investigation_cases', version: 1 }, environment: { id: 'aml-uc2-test-env', version: '4' } }, contentSha256: 'c'.repeat(64), createdAt: '2026-12-01T08:16:00Z', confirmed: null, problems });
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => `${m[1]}${/disabled=""/.test(m[0]) ? ' (disabled)' : ''}`);

describe('R-8: Confirm after Save', () => {
  it('the form and the saved version are the same whatever the key order; a real change is still a change', () => {
    expect(sameContent({ environment: { id: 'e', version: '4' }, dataset: { alias: 'a', version: 1 } }, { dataset: { version: 1, alias: 'a' }, environment: { version: '4', id: 'e' } })).toBe(true);
    expect(sameContent({ environment: { id: 'e', version: '5' } }, { environment: { id: 'e', version: '4' } })).toBe(false);
    expect(sameContent({ a: [1, 2] }, { a: [2, 1] })).toBe(false);
    expect(sameContent({ n: Number.NaN }, { n: Number.NaN })).toBe(true);
  });

  it('a saved version in the database’s key order can be confirmed at once; Save waits for a change', () => {
    expect(buttons(renderToStaticMarkup(<SectionContentPanel projectId="p" data={binding([saved()])} />))).toEqual(['Save as version 2 (disabled)', 'Confirm version 1']);
  });

  it('a saved version that can’t be confirmed says why', () => {
    const html = renderToStaticMarkup(<SectionContentPanel projectId="p" data={binding([saved(['The environment must be aml-uc2-test-env, the template’s own (not other-env)'])])} />);
    expect(buttons(html)).toEqual(['Save as version 2 (disabled)', 'Confirm version 1 (disabled)']);
    expect(text(html)).toContain('Version 1 can’t be confirmed yet: The environment must be aml-uc2-test-env, the template’s own (not other-env)');
    expect(html).toContain('data-confirm-blocked');
  });
});
