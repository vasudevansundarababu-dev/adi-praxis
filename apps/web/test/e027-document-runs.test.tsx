import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DocumentDraftRuns, type DocumentDraftRunView } from '@/components/tasks/task-review';
import { a11yProblems } from './a11y';

/**
 * E-027 §7.1 (owner, 2 Dec 2026): "Author with AI from my document" is recorded on the task's history for the Admin:
 * when the files were uploaded, when the proposal was ready and first shown, when judging finished, Correct / Change /
 * Exclude per tab, each difference from the computed key with the SME's reason, and what a project lacked. TEST data.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();

const JUDGED: DocumentDraftRunView = {
  id: '00000000-0000-4000-8000-0000000000e1',
  status: 'JUDGED',
  model: 'gemini-test',
  caseId: 'TRG-US-1022',
  files: ['uc1-write-up (TEST).docx', 'uc1-notes (TEST).pdf'],
  uploadedAt: '2026-12-02T21:00:00.000Z',
  requestedAt: '2026-12-02T21:00:05.000Z',
  proposedAt: '2026-12-02T21:01:30.000Z',
  shownAt: '2026-12-02T21:01:32.000Z',
  judgedAt: '2026-12-02T21:09:00.000Z',
  items: 12,
  perTab: { scenario: { correct: 3, change: 1, exclude: 0 }, cases: { correct: 0, change: 1, exclude: 0 } },
  keyDisagreements: [{ itemId: 'cases.case.0', reason: 'The history has a gap before the alert (TEST).' }],
  gaps: [],
  error: null,
};
const NOT_A_FIT: DocumentDraftRunView = {
  ...JUDGED,
  id: '00000000-0000-4000-8000-0000000000e2',
  status: 'NOT_A_FIT',
  proposedAt: null,
  shownAt: null,
  judgedAt: null,
  items: 0,
  perTab: {},
  keyDisagreements: [],
  gaps: [{ need: 'Screening records', change: 'record_kind_or_tool', detail: '' }],
};

describe('E-027 §7.1: the Admin sees each AI-from-document run on the task', () => {
  it('lists the files, the times, the marks per tab, the SME’s reasons and what the project lacked', () => {
    const m = renderToStaticMarkup(<DocumentDraftRuns runs={[JUDGED, NOT_A_FIT]} />);
    const t = text(m);
    expect(t).toContain('Author with AI from my document (2)');
    expect([...m.matchAll(/data-doc-draft-run="([A-Z_]+)"/g)].map((x) => x[1])).toEqual(['JUDGED', 'NOT_A_FIT']);
    expect(t).toContain('Judged and applied · uc1-write-up (TEST).docx, uc1-notes (TEST).pdf · case TRG-US-1022 · gemini-test');
    for (const w of ['Uploaded ', 'asked ', 'proposal ready ', 'first shown ', 'judging finished ']) expect(t).toContain(w);
    expect(t).toContain('scenario: 3 correct, 1 changed, 0 excluded · cases: 0 correct, 1 changed, 0 excluded');
    expect(t).toContain('cases.case.0 differs from the computed key. The author’s reason: The history has a gap before the alert (TEST).');
    expect(t).toContain('The document did not fit');
    expect(t).toContain('The project lacks: Screening records (A new record kind or tool)');
    expect(m).not.toMatch(/skill/i);
    expect(a11yProblems(m)).toEqual([]);
  });

  it('D-192: where the case came from, the fit check’s result, and when the kept items were applied', () => {
    const found: DocumentDraftRunView = {
      ...JUDGED,
      caseFrom: 'document',
      appliedAt: '2026-12-02T21:09:01.000Z',
      fit: { fits: true, summary: 'A write-up of one alert (TEST).', reasons: ['It covers the trigger and the decision.'], part: { label: 'TD-07', caseId: 'TRG-US-1022', where: 'pages 1-2' } },
    };
    const notApplied: DocumentDraftRunView = { ...found, id: '00000000-0000-4000-8000-0000000000e3', appliedAt: null };
    const noCase: DocumentDraftRunView = {
      ...NOT_A_FIT,
      id: '00000000-0000-4000-8000-0000000000e4',
      caseId: null,
      caseFrom: null,
      appliedAt: null,
      gaps: [],
      fit: { fits: false, summary: 'A write-up (TEST).', reasons: ['The document doesn’t name a case from the project’s dataset for Next Bank US (TEST) (NB-US), and no case was picked. Nothing was filled. Name the case in the document, or pick it from the list of cases, and try again.'], part: null },
    };
    const m = renderToStaticMarkup(<DocumentDraftRuns runs={[found, notApplied, noCase]} />);
    const t = text(m);
    expect(t).toContain('Judged and applied · uc1-write-up (TEST).docx, uc1-notes (TEST).pdf · case TRG-US-1022 (found in the document) · gemini-test');
    expect(t).toContain('applied ');
    expect(t).toContain('Fit check: fits. A write-up of one alert (TEST). Used: TD-07 (pages 1-2). It covers the trigger and the decision.');
    expect(t).toContain('Judged; Apply not recorded');
    expect(t).toContain('Fit check: doesn’t fit. A write-up (TEST). The document doesn’t name a case from the project’s dataset for Next Bank US (TEST) (NB-US)');
    expect([...m.matchAll(/data-doc-fit="([a-z-]+)"/g)].map((x) => x[1])).toEqual(['fits', 'fits', 'not-a-fit']);
    const picked = text(renderToStaticMarkup(<DocumentDraftRuns runs={[{ ...found, caseFrom: 'picked' }]} />));
    expect(picked).toContain('case TRG-US-1022 (picked by the author)');
    expect(a11yProblems(m)).toEqual([]);
  });
});
