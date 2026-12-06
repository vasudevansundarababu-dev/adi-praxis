import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SectionContentPanel, type SectionData } from '@/components/projects/setup/section-content';
import { a11yProblems } from './a11y';

/**
 * D-172 (A2 §1, E-029 widget `table_editor`): a project-level table, such as UC1's escalation matrix. The family sets
 * the columns; the PM's rows are searched, paged 10 at a time, saved as versions and confirmed. Synthetic TEST content.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => `${m[1]}${/disabled=""/.test(m[0]) ? ' (disabled)' : ''}`);
const COLS: [string, string][] = [['code', 'Code'], ['trigger', 'Trigger'], ['condition', 'Condition'], ['route_to', 'Route to'], ['urgency', 'Urgency'], ['due', 'Due within'], ['authority', 'Who decides'], ['sop', 'Conditional SOP']];
const row = (code: string) => ({ code, trigger: 'Structuring alert (TEST)', condition: '3 or more in 5 days', route_to: 'L2 investigations', urgency: 'High', due: '1 business day', authority: 'L2 lead', sop: 'INV-01' });
const data = (rows: Record<string, unknown>[] | null): SectionData => ({
  section: { key: 'escalation_matrix', title: 'Escalation matrix', kind: 'table', help: null, fields: COLS.map(([key, label]) => ({ key, type: 'text', label, help: `${label} (TEST).` })) },
  declaredScale: null,
  datasets: [],
  versions: rows ? [{ version: 1, content: { rows }, contentSha256: 'c'.repeat(64), createdAt: '2026-12-01T10:00:00Z', confirmed: null, problems: [] }] : [],
});

describe('D-172: the table editor', () => {
  it('rows under the family’s columns, 10 per page, with search and "Add a row"; Save as version and Confirm as every setup section', () => {
    const m = renderToStaticMarkup(<SectionContentPanel projectId="p" data={data(Array.from({ length: 12 }, (_, i) => row(`ESC-${i + 1}`)))} />);
    const t = text(m);
    expect(m).toContain('data-table-editor="escalation_matrix"');
    expect(t).toContain('Code Trigger Condition Route to Urgency Due within Who decides Conditional SOP');
    expect((m.match(/data-table-row=/g) ?? []).length).toBe(10);
    expect(m).toContain('data-table-row="ESC-10"');
    expect(m).not.toContain('data-table-row="ESC-11"');
    expect(t).toContain('Page 1 of 2');
    expect(t).toContain('12 rows · Code is each row’s key');
    expect(m).toContain('Search Escalation matrix');
    expect(buttons(m)).toEqual(expect.arrayContaining(['Add a row', 'Save as version 2 (disabled)', 'Confirm version 1', 'Previous (disabled)', 'Next']));
    expect(a11yProblems(m)).toEqual([]);
  });

  it('an empty table says so and offers the first row', () => {
    const m = renderToStaticMarkup(<SectionContentPanel projectId="p" data={data(null)} />);
    expect(m).toContain('data-table-empty');
    expect(text(m)).toContain('No rows yet. Add the first row.');
    expect(buttons(m)).toContain('Add a row');
    expect(a11yProblems(m)).toEqual([]);
  });
});
