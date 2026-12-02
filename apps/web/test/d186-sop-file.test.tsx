import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SopFileReview } from '@/components/projects/setup/sop-file';
import { addedMessage, initialRows, rowNote, singleSopProblem, sopFileAction, type SopFileHeading, type SopFilePlan, type SopRow } from '@/components/projects/setup/sop-file-logic';
import { SopLibrary } from '@/components/projects/setup/sop-library';
import { a11yProblems } from './a11y';

/**
 * D-186 (A2; 2 Dec 2026): one file holding several SOPs. The review lists the SOPs found with their ids and titles
 * filled in; the Add button says what is missing while it is disabled, as the single upload's button now does.
 * Synthetic TEST values only.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), useSearchParams: () => new URLSearchParams() }));
const RUN = 'uc1-design-20261201-1743';
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => `${m[1]}${/disabled=""/.test(m[0]) ? ' (disabled)' : ''}`);

const heading = (h: Partial<SopFileHeading> & Pick<SopFileHeading, 'index' | 'line' | 'sopId'>): SopFileHeading => ({ start: 0, title: '', chars: 120, bodyChars: 80, preview: 'Step 1 (TEST).', suggestedTitle: h.title ?? '', current: null, listedByDesign: null, ...h });
const PLAN: SopFilePlan = {
  fileName: 'TEST bank SOPs.docx',
  sha256: 'a'.repeat(64),
  format: 'docx',
  preambleChars: 42,
  headings: [
    heading({ index: 0, line: 3, sopId: 'SOP-L1-TRIAGE', title: 'Level 1 alert triage', listedByDesign: RUN }),
    heading({ index: 1, line: 9, sopId: 'ESC-02', title: 'Level 2 escalation', current: { version: 1, title: 'Level 2 escalation (TEST)' } }),
    heading({ index: 2, line: 14, sopId: 'ESC-03', title: 'Urgent routing', listedByDesign: RUN }),
    heading({ index: 3, line: 18, sopId: 'ESC-04', suggestedTitle: 'Designated reviewer / evidence request', listedByDesign: RUN }),
  ],
};

describe('D-186: one file holding several SOPs (logic)', () => {
  it('starts with every SOP ticked, its id and title filled in; says what each is, and where an unticked one’s text goes', () => {
    const rows = initialRows(PLAN);
    expect(rows.map((r) => [r.ticked, r.sopId, r.title])).toEqual([
      [true, 'SOP-L1-TRIAGE', 'Level 1 alert triage'],
      [true, 'ESC-02', 'Level 2 escalation'],
      [true, 'ESC-03', 'Urgent routing'],
      [true, 'ESC-04', 'Designated reviewer / evidence request'],
    ]);
    expect(sopFileAction(PLAN, rows)).toEqual({ label: 'Add 4 SOPs', count: 4, problems: [] });
    expect(PLAN.headings.map((_, i) => rowNote(PLAN, rows, i))).toEqual([`New SOP, listed by design run ${RUN}.`, 'Next version of ESC-02 (now version 1).', `New SOP, listed by design run ${RUN}.`, `New SOP, listed by design run ${RUN}.`]);
    const some: SopRow[] = rows.map((r, i) => (i === 0 || i === 2 ? { ...r, ticked: false } : i === 3 ? { ...r, sopId: 'ESC-04A' } : r));
    expect([0, 2, 3].map((i) => rowNote(PLAN, some, i))).toEqual(['Not added: it comes before the first ticked SOP.', 'Not added on its own: its text stays in ESC-02.', 'The file calls it ESC-04.']);
    expect(sopFileAction(PLAN, some)).toMatchObject({ label: 'Add 2 SOPs', problems: [] });
  });

  it('the Add button says what is missing while it is disabled', () => {
    const rows = initialRows(PLAN);
    expect(sopFileAction(PLAN, rows.map((r) => ({ ...r, ticked: false })))).toEqual({ label: 'Add SOPs', count: 0, problems: ['Tick at least one SOP to add.'] });
    expect(sopFileAction(PLAN, rows.map((r, i) => (i === 3 ? { ...r, title: '' } : i === 2 ? { ...r, sopId: 'ESC-02' } : r))).problems).toEqual(['ESC-04 needs a title.', '2 SOPs have the id ESC-02: give each its own id, or untick all but one.']);
    // The single upload: a file or pasted text.
    const single = { mode: 'file' as const, sopId: '', title: '', hasFile: false, text: '' };
    expect(singleSopProblem(single)).toBe('Enter the SOP’s id and title.');
    expect(singleSopProblem({ ...single, title: 'Triage' })).toBe('Enter the SOP id.');
    expect(singleSopProblem({ ...single, sopId: '9-X', title: 'Triage' })).toBe('“9-X” can’t be an SOP id: use capitals, digits and hyphens, starting with a letter, up to 40 characters (TRIAGE-01).');
    expect(singleSopProblem({ ...single, sopId: 'INV-01' })).toBe('Enter the title.');
    expect(singleSopProblem({ ...single, sopId: 'INV-01', title: 'Triage' })).toBe('Choose the SOP file.');
    expect(singleSopProblem({ ...single, mode: 'text', sopId: 'INV-01', title: 'Triage', text: ' ' })).toBe('Paste the SOP’s text.');
    expect(singleSopProblem({ ...single, sopId: 'INV-01', title: 'Triage', hasFile: true })).toBeNull();
    expect(addedMessage([{ sopId: 'SOP-L1-TRIAGE', version: 1, created: true }, { sopId: 'ESC-02', version: 2, created: true }, { sopId: 'ESC-04', version: 1, created: false }])).toBe('Added SOP-L1-TRIAGE (version 1) and ESC-02 (version 2). Review and approve each. ESC-04 already has the same text as version 1.');
  });
});

describe('D-186: the review and the SOP card', () => {
  it('lists each SOP found with its tick, id, title, line, size and first words; Add says what is missing', () => {
    const rows = initialRows(PLAN).map((r, i) => (i === 2 ? { ...r, ticked: false } : i === 3 ? { ...r, title: '' } : r));
    const html = renderToStaticMarkup(<SopFileReview plan={PLAN} rows={rows} busy={false} onChange={() => undefined} onAdd={() => undefined} onCancel={() => undefined} />);
    expect(a11yProblems(html)).toEqual([]);
    const t = text(html);
    expect(t).toContain('TEST bank SOPs.docx : 4 SOPs found. Untick a line that doesn’t start an SOP; its text stays in the SOP above it.');
    expect([...html.matchAll(/data-sop-file-heading="([A-Z0-9-]+)" data-ticked="(yes|no)"/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(['SOP-L1-TRIAGE yes', 'ESC-02 yes', 'ESC-03 no', 'ESC-04 yes']);
    expect(t).toContain(`Line 3 · 120 characters · New SOP, listed by design run ${RUN}.`);
    expect(t).toContain('Line 14 · 120 characters · Not added on its own: its text stays in ESC-02.');
    expect(t).toContain('The 42 characters before the first SOP aren’t added.');
    // An unticked SOP has no id or title to fill in.
    expect([...html.matchAll(/aria-label="(SOP id|Title), line (\d+)"/g)].map((m) => `${m[1]} ${m[2]}`)).toEqual(['SOP id 3', 'Title 3', 'SOP id 9', 'Title 9', 'SOP id 18', 'Title 18']);
    expect(buttons(html)).toEqual(['Add 3 SOPs (disabled)', 'Cancel']);
    expect(html).toMatch(/aria-describedby="sop-file-why"[^>]*data-sop-file-add/);
    expect(t).toContain('ESC-04 needs a title.');
  });

  it('the SOP card offers one file with several SOPs, and its Upload button says what is missing', () => {
    const html = renderToStaticMarkup(<SopLibrary projectId="p1" items={[]} latestRevision={null} />);
    expect(a11yProblems(html)).toEqual([]);
    const t = text(html);
    expect(t).toContain('A file Pasted text One file with several SOPs');
    expect(buttons(html)).toEqual(['Upload SOP (disabled)']);
    expect(html).toMatch(/aria-describedby="sop-upload-why"[^>]*data-sop-upload/);
    expect(t).toContain('Enter the SOP’s id and title.');
  });
});
