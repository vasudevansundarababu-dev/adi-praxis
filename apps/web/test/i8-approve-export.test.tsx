import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { plainValue, V4DecisionBox, V4TaskReview, type V4ReviewView } from '../components/forge/v4-task-review';
import { V4Export, type V4ExportState } from '../components/projects/v4-export';
import { a11yProblems } from './a11y';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;|’/g, "'").replace(/\s+/g, ' ');

const review: V4ReviewView = {
  template: { key: 'neutral-fixture', version: 2 }, version: 1, submittedAt: '2026-12-13T10:00:00.000Z', sha256: 'a'.repeat(64),
  screen: { tabs: [{ id: 'author', label: 'Author' }], fields: [{ field: 'notes', tab: 'author', label: 'Notes', value: 'Fixture note.' }, { field: 'kinds', tab: 'author', label: 'Kinds', value: [{ case_kind: 'standard request', recognised_by: 'Main queue' }] }] },
  procedure: [{ id: 'step:Decide', label: 'The rule "Decide" relies on at your bank', value: 'Our rule.' }],
  check: { problems: [] },
  signOff: { name: 'Fixture SME', email: 'fixture.sme@example.test', at: '2026-12-13T09:00:00.000Z', onBehalf: true },
  signedSheet: { fileName: 'signed.pdf', verification: { by: 'Fixture Verifier', note: 'Checked.' } },
  submittedOnBehalf: true, approved: false,
};

it('I8 shows a V4 task as submitted: every group, the procedure, the check, the sign-off and the signed sheet', () => {
  const html = renderToStaticMarkup(<V4TaskReview projectId="p" taskId="t" view={review} />);
  const words = text(html);
  for (const part of ['Version 1 as submitted', "entered on the SME's behalf", 'Author', 'Notes', 'Fixture note.', 'case kind: standard request', 'Our rule.', 'Nothing to fix', 'Fixture SME (fixture.sme@example.test)', "Entered on the SME's behalf", 'Verified by', 'Fixture Verifier']) {
    expect(words, part).toContain(part);
  }
  expect(html).toContain('href="/api/v1/projects/p/tasks/t/v4/signed-sheet"');
  expect(words).not.toMatch(/coverage/i);
  expect(a11yProblems(html)).toEqual([]);
  expect(text(renderToStaticMarkup(<V4TaskReview projectId="p" taskId="t" view={{ ...review, version: null }} />))).toContain('Nothing has been submitted');
});

it('I8 the decision is Approve, or Return with a reason; no checklist, reject or coverage', () => {
  const html = renderToStaticMarkup(<V4DecisionBox projectId="p" taskId="t" expectedVersion={1} expectedRevision={3} />);
  const words = text(html);
  expect(words).toContain('Approve');
  expect(words).toContain('Return to the SME');
  expect(words).toContain('Reason for returning');
  expect(words).not.toMatch(/Reject|checklist|coverage/i);
  expect(a11yProblems(html)).toEqual([]);
});

it('I8 export says what is missing, carries setup and approved tasks, and lists each export', () => {
  const state: V4ExportState = {
    canExport: false, reasons: ['Confirm Project Setup for template version 2.'], template: { key: 'neutral-fixture', version: 2 },
    setup: { revision: 3, confirmed: null }, workspace: '', linkError: null, tasks: [{ taskId: 't', status: 'ACCEPTED', approved: true, version: 1 }],
    exports: [{ number: 1, sha256: 'b'.repeat(64), at: '2026-12-13T11:00:00.000Z', by: 'Fixture PM', tasks: 1, received: null, receiptId: null, refusal: null }],
  };
  const words = text(renderToStaticMarkup(<V4Export projectId="p" state={state} />));
  for (const part of ['Export to the RL Gym', 'Not confirmed', '1 of 1', 'Not set', 'Not ready to export', 'Confirm Project Setup for template version 2.', 'Export 1', 'Fixture PM', 'Not received yet']) expect(words, part).toContain(part);
  expect(words).not.toMatch(/coverage|sign-off/i);
  expect(plainValue(true)).toBe('Yes');
  expect(plainValue(null)).toBe('Not entered');
});

it('M5 shows RL Gym readiness without disabling an otherwise ready export', () => {
  const state: V4ExportState = {
    canExport: true, reasons: [], template: { key: 'fixture', version: 2 },
    setup: { revision: 1, confirmed: null }, workspace: 'fixture', linkError: null, tasks: [], exports: [],
    gymReadiness: {
      environments: [{ id: 'fixture-env', ready: false }],
      eval_work: [{ name: 'Rule decision', step: 'Review', reference: 'Decision rule', status: 'Blocked', gap: 'Make evals ready' }],
    },
  };
  const html = renderToStaticMarkup(<V4Export projectId="p" state={state} />);
  expect(text(html)).toContain('Make evals ready');
  expect(text(html)).toContain('fixture-env');
  const button = html.match(/<button[^>]+>Export<\/button>/)?.[0];
  expect(button).toBeDefined();
  expect(button).not.toMatch(/ disabled(?:=|[ >])/);
});

it('the export panel says which Setup revision goes out, and the send-backs it answers (review of PR #163)', () => {
  const state: V4ExportState = {
    canExport: true, reasons: [], template: { key: 'fixture', version: 2 },
    setup: { revision: 9, confirmed: { by: 'Fixture PM', at: '2026-12-20T10:00:00.000Z', templateVersion: 2 }, brief: true, answersSendBacks: 2, library: { libraryId: 'bank.library', revision: 3 } },
    workspace: 'fixture', linkError: null, tasks: [], exports: [],
  };
  const words = text(renderToStaticMarkup(<V4Export projectId="p" state={state} />));
  expect(words).toContain('Revision 9, confirmed for version 2 by Fixture PM · answers 2 send-backs from the RL Gym');
  expect(words).toContain('bank.library · revision 3');
});

it('the export screen says the RL Gym refused the latest export, with its reason (20 Dec 2026)', () => {
  const exportRow = { number: 1, sha256: 'c'.repeat(64), at: '2026-12-20T11:00:00.000Z', by: 'Fixture PM', tasks: 1, received: 'refused', receiptId: 'r-1', refusal: 'The V4 export does not match the Authoring wire format' };
  const state: V4ExportState = {
    canExport: true, reasons: [], template: { key: 'fixture', version: 2 },
    setup: { revision: 1, confirmed: { by: 'Fixture PM', at: '2026-12-20T10:00:00.000Z', templateVersion: 2 }, brief: true },
    workspace: 'fixture', linkError: null, tasks: [], exports: [exportRow],
  };
  const html = renderToStaticMarkup(<V4Export projectId="p" state={state} />);
  const words = text(html);
  const sentence = 'The RL Gym refused this export: The V4 export does not match the Authoring wire format.';
  expect(words.split(sentence).length - 1).toBe(2); // the error message and the export's own row
  expect(html).toContain('data-kind="error" role="alert"');
  expect(a11yProblems(html)).toEqual([]);
  // A later receipt that was received clears the message.
  const received = text(renderToStaticMarkup(<V4Export projectId="p" state={{ ...state, exports: [{ ...exportRow, received: 'imported', refusal: null }] }} />));
  expect(received).not.toContain('The RL Gym refused this export');
  expect(received).toContain('Received: imported');
});

it('the export panel names the fact map going out, or says plainly that none serves the case kinds (owner, 20 Dec)', () => {
  const base: V4ExportState = {
    canExport: true, reasons: [], template: { key: 'fixture', version: 2 },
    setup: { revision: 9, confirmed: { by: 'Fixture PM', at: '2026-12-20T10:00:00.000Z', templateVersion: 2 }, brief: true, library: { libraryId: 'bank.library', revision: 3 } },
    workspace: 'fixture', linkError: null, tasks: [], exports: [],
  };
  const withMap = text(renderToStaticMarkup(<V4Export projectId="p" state={{ ...base, factMap: { version: 1, sha256: 'a'.repeat(64), caseKinds: ['joint', 'single'] }, notices: [] }} />));
  expect(withMap).toContain('Version 1, for the case kinds joint, single');
  const notice = 'No fact map for the case kinds review in library revision 3. The export goes without a fact map, and the RL Gym shows the facts as unmapped.';
  const html = renderToStaticMarkup(<V4Export projectId="p" state={{ ...base, factMap: null, notices: [notice] }} />);
  expect(html).toContain('data-export-notice');
  expect(text(html)).toContain(notice);
  expect(text(html)).not.toContain('Not ready to export');
});
