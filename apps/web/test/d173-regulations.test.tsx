import type { PolicyRuleBody } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LibraryDetailsEditor, libraryBody, libraryForm } from '@/components/policy/library-details';
import { SectionContentPanel, type SectionData } from '@/components/projects/setup/section-content';
import { a11yProblems } from './a11y';

/**
 * D-173 (A2 §2, E-029 widget `regulations_library`): the project's regulations, separate from the bank's rules, and a
 * bank rule's "Implements regulation". Synthetic TEST content only.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => `${m[1]}${/disabled=""/.test(m[0]) ? ' (disabled)' : ''}`);
const REGS = [
  { regulationId: 'US-BSA-SAR', title: '31 CFR 1020.320 (TEST)', jurisdiction: 'US', version: 'current', effective: 'case-date specific', issuer: 'FinCEN', status: 'Published', source: 'https://www.ecfr.gov/ (TEST)', text: { documentId: '00000000-0000-4000-8000-000000000001', documentVersion: 2, sha256: 'a'.repeat(64) } },
  { regulationId: 'IN-PMLA-12', title: 'PMLA 2002, section 12 (TEST)', jurisdiction: 'IN', version: '2023', effective: '2023-03-07', issuer: 'Government of India', status: 'Published', source: 'PMLA 2002 (TEST)', byReference: true },
];
const data = (regulations: Record<string, unknown>[] | null): SectionData => ({
  section: { key: 'regulations', title: 'Regulations', kind: 'regulations', help: null, fields: [] },
  declaredScale: null,
  datasets: [],
  versions: regulations ? [{ version: 1, content: { regulations }, contentSha256: 'c'.repeat(64), createdAt: '2026-12-01T10:00:00Z', confirmed: { role: 'PM', at: '2026-12-01T10:05:00Z' }, problems: [] }] : [],
});

describe('D-173: the regulations library', () => {
  it('lists each regulation with its text (held, or by reference); search, "Add a regulation", Save as version and Confirm', () => {
    const m = renderToStaticMarkup(<SectionContentPanel projectId="p" data={data(REGS)} />);
    const t = text(m);
    expect(m).toContain('data-regulations-editor');
    expect(t).toContain('US-BSA-SAR 31 CFR 1020.320 (TEST) US current case-date specific FinCEN Text v2');
    expect(t).toContain('IN-PMLA-12 PMLA 2002, section 12 (TEST) IN 2023 2023-03-07 Government of India By reference');
    expect(m).toContain('Search regulations');
    expect(buttons(m)).toEqual(expect.arrayContaining(['Add a regulation', 'Save as version 2 (disabled)']));
    expect(a11yProblems(m)).toEqual([]);
  });

  it('an empty library says how to start', () => {
    const m = renderToStaticMarkup(<SectionContentPanel projectId="p" data={data(null)} />);
    expect(text(m)).toContain('No regulations yet. Add the first: upload its text, paste it, or add it by reference.');
  });

  it('a bank rule names the regulation it implements, among the confirmed ones; clearing it removes it', () => {
    const body = { title: 'File a SAR within 30 days', requirement: 'File within 30 days (TEST).', requirementType: 'obligation', condition: null, library: { kind: 'business_rule' } } as unknown as PolicyRuleBody;
    const m = renderToStaticMarkup(<LibraryDetailsEditor projectId="p" ruleId="r" contentHash={'a'.repeat(64)} body={body} approved={false} regulations={[{ regulationId: 'US-BSA-SAR', title: '31 CFR 1020.320 (TEST)' }]} />);
    expect(m).toContain('data-implements-regulation');
    expect(m).toContain('<option value="US-BSA-SAR">US-BSA-SAR: 31 CFR 1020.320 (TEST)</option>');
    expect(renderToStaticMarkup(<LibraryDetailsEditor projectId="p" ruleId="r" contentHash={'a'.repeat(64)} body={body} approved={false} />)).not.toContain('data-implements-regulation');
    const linked = libraryBody(body, { ...libraryForm(body), implementsRegulation: 'US-BSA-SAR' });
    expect(linked.body.library).toMatchObject({ implementsRegulation: 'US-BSA-SAR' });
    expect(libraryBody(linked.body, { ...libraryForm(linked.body), implementsRegulation: '' }).body.library).not.toHaveProperty('implementsRegulation');
  });
});
