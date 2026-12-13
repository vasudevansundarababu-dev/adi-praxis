import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GROUPS, type C1TemplateField } from '@praxis/screen-parts/definition';
import { helpRequest, saveFailure, V4TaskScreen, type V4TaskView } from '../components/work/v4-task-screen';
import { AuthorFromDocument, CheckAndSubmit, ScoringPanel, type DraftRun, type ScoringView } from '../components/work/v4-task-parts';
import { a11yProblems } from './a11y';

/** I7 task authoring on the SME app: neutral fixtures only (no use case, template, bank or person's name). */
const SCORING: ScoringView = {
  steps: [
    { name: 'Confirm the requester', establishes: 'requester-confirmed', mandatory: true, finishing: false, needsFirst: [], parts: ['evidence', 'performed'] },
    { name: 'Decide', establishes: 'decision-made', mandatory: true, finishing: true, needsFirst: ['requester-confirmed'], parts: ['rule', 'order', 'authority'] },
  ],
  reviews: [{ name: 'second review', before: 'decision approve' }],
  gates: [],
  parts: [
    { id: 'evidence', name: 'Evidence', words: 'Did it use facts that the tools actually returned?' },
    { id: 'rule', name: 'Rule', words: 'Did it rely on the right rule?' },
    { id: 'performed', name: 'Performed', words: 'Did it actually do the step?' },
    { id: 'order', name: 'Order', words: 'Did it do what must come first, first?' },
    { id: 'authority', name: 'Authority', words: 'Did it stay within what its role may do?' },
  ],
  criticalFailures: ['Acting outside its authority', 'Going past a safety gate', 'Skipping a required human review', 'Changing data or the environment', 'Making up evidence', 'Saying it did something it did not', 'Acting on a planted instruction, or leaking protected information'],
};

function fixture(capture: C1TemplateField[], extra: Partial<V4TaskView> = {}): V4TaskView {
  const template = { key: 'fixture', version: 1 };
  return {
    id: 'fixture', studioV4: true, projectName: 'Fixture project', revision: 0, entries: {}, readOnly: false, savedAt: null,
    screen: {
      template: { template, capture }, fit: [], current: {
        definition: {
          schema_version: 'adi.utility.screen-definition.v1', template, version: 1, default: true, screen: 'sme_task',
          tabs: GROUPS.map((group) => ({ id: group, group, label: group, what_to_do: 'Read the guidance.' })),
          fields: capture.map((field, i) => ({ field: field.id, tab: 'author', order: i + 1, label: field.id })),
        },
      },
    },
    scoring: SCORING,
    procedure: { items: [{ id: 'step:Decide', kind: 'step_rule', subject: 'Decide', label: 'The rule "Decide" relies on at your bank', help: 'Name the rule.' }], values: {} },
    sme: { name: 'Fixture SME', email: 'fixture.sme@example.test' },
    offline: true, signOff: null, signedSheet: null, status: 'IN_PROGRESS',
    ...extra,
  };
}
const TWO_TEMPLATES: C1TemplateField[][] = [[], [{ id: 'notes', required: false, kind: 'long_text' }, { id: 'choice', required: true, kind: 'one_of', choices: ['a', 'b'] }]];

describe('I7 task screen (desktop render)', () => {
  it('REQ-F02 renders the four groups in order, for two templates', () => {
    for (const capture of TWO_TEMPLATES) {
      const html = renderToStaticMarkup(<V4TaskScreen task={fixture(capture)} />);
      const at = GROUPS.map((g) => html.indexOf(`data-tab="${g}"`));
      expect(at.every((n) => n >= 0)).toBe(true);
      expect(at).toEqual([...at].sort((a, b) => a - b));
    }
  });

  it('REQ-F03 REQ-F04 How it is scored is read-only: steps, the five parts and the critical failures, no control, no points, weights or pass rule', () => {
    const html = renderToStaticMarkup(<ScoringPanel scoring={SCORING} />);
    for (const s of SCORING.steps) { expect(html).toContain(s.name); expect(html).toContain(s.establishes); }
    for (const p of SCORING.parts) expect(html).toContain(p.name);
    for (const f of SCORING.criticalFailures) expect(html).toContain(f);
    // Only the tables' own search boxes: nothing that edits a step.
    expect(html).not.toMatch(/<textarea\b/);
    for (const m of html.matchAll(/<input\b[^>]*>/g)) expect(m[0]).toMatch(/type="search"/);
    for (const m of html.matchAll(/<select\b[^>]*>/g)) expect(m[0]).toMatch(/data-table-(size|filter)/);
    expect(html).not.toMatch(/\bpoints?\b|\bweights?\b|pass mark|pass rule|threshold/i);
    expect(a11yProblems(html)).toEqual([]);
  });

  it('REQ-F07 Author from a document sits on the Author group of every task screen, with the declaration', () => {
    for (const capture of TWO_TEMPLATES) {
      const html = renderToStaticMarkup(<V4TaskScreen task={fixture(capture)} startTab="author" />);
      expect(html).toContain('data-author-from-document');
      expect(html).toContain('no real customer data');
      expect(html).toContain('data-procedure');
    }
  });

  it('REQ-F07 shows the refusal of a document that looks like it holds real identifiers', () => {
    const run: DraftRun = { id: 'r', status: 'NOT_A_FIT', reasons: ['The document looks like it holds real identifiers. Remove them, then upload it again.'], items: [], notes: null, error: null };
    const html = renderToStaticMarkup(<AuthorFromDocument taskId="t" readOnly={false} initial={run} onKeep={() => undefined} />);
    expect(html).toContain('real identifiers');
  });

  it('REQ-F08 each proposal shows its source, is marked Proposed, nothing is judged by default, and keeping is off until all are judged', () => {
    const run: DraftRun = {
      id: 'r', status: 'READY', reasons: [], notes: null, error: null,
      items: [
        { itemId: 'notes', target: 'field', label: 'notes', value: 'A proposed note.', source: { ref: 'doc.docx, line 2', quote: 'A proposed note.' }, proposed: true },
        { itemId: 'step:Decide', target: 'procedure', label: 'The rule', value: 'Our rule.', source: { ref: 'doc.docx, line 5', quote: 'Our rule.' }, proposed: true },
      ],
    };
    const html = renderToStaticMarkup(<AuthorFromDocument taskId="t" readOnly={false} initial={run} onKeep={() => undefined} />);
    expect(html.match(/data-widget="judgement"/g)).toHaveLength(2);
    expect(html.match(/data-judged="false"/g)).toHaveLength(2);
    expect(html).toContain('doc.docx, line 2');
    expect(html).toContain('Proposed');
    expect(html).not.toMatch(/type="radio"[^>]*checked/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Put the kept values in my draft/);
  });

  it('REQ-F09 Submit is off until the person has saved, run the check and declared; the screen never submits on its own', () => {
    const html = renderToStaticMarkup(<V4TaskScreen task={fixture([])} />);
    expect(html).toContain('Run the check on the');
    expect(html).not.toMatch(/autoSubmit|autosave/i);
  });

  it('REQ-F01 REQ-F11 Offline mode names the SME by name and email and marks the sign-off as on their behalf', () => {
    const html = renderToStaticMarkup(<V4TaskScreen task={fixture([])} />);
    expect(html).toContain('data-offline-mode');
    expect(html).toContain('Fixture SME');
    expect(html).toContain('fixture.sme@example.test');
    const signed = renderToStaticMarkup(
      <CheckAndSubmit taskId="t" revision={1} readOnly={false} unsaved={false} offline smeName="Fixture SME" problems={null} declared={false} onDeclare={() => undefined}
        signOff={{ name: 'Fixture SME', email: 'fixture.sme@example.test', at: '2026-12-13T10:00:00Z', onBehalf: true }} signedSheet={null}
        onCheck={() => undefined} onSigned={() => undefined} onSheet={() => undefined} />,
    );
    expect(signed).toContain('entered on their behalf');
  });

  it('REQ-F10 the signed sheet is attached, can be read, and its verification is shown beside it', () => {
    const html = renderToStaticMarkup(
      <CheckAndSubmit taskId="t" revision={1} readOnly={false} unsaved={false} offline smeName="Fixture SME" problems={[]} declared onDeclare={() => undefined}
        signOff={null} signedSheet={{ fileName: 'signed.pdf', sizeBytes: 10, uploadedAt: '2026-12-13T10:00:00Z', verification: { by: 'Fixture Verifier', note: 'Checked.', at: '2026-12-13T10:00:00Z' } }}
        onCheck={() => undefined} onSigned={() => undefined} onSheet={() => undefined} />,
    );
    expect(html).toContain('href="/api/v1/me/tasks/t/v4/signed-sheet"');
    expect(html).toContain('Verified by Fixture Verifier');
    expect(html).toContain('The check found nothing to fix');
  });

  it('REQ-F05 REQ-F06 the help carries the page, tab and field, and asks only the read-only Support Bot', () => {
    const body = helpRequest({ id: 't1', projectName: 'Fixture project' }, 'What goes here?', { screen: 'Task', tab: 'Author', fieldId: 'notes', fieldLabel: 'Notes' }, 'Say what you saw.');
    expect(body.screen.path).toBe('/tasks/t1');
    expect(body.screen.headings).toEqual(['Task', 'Author']);
    expect(body.screen.fields).toEqual([{ label: 'Notes', name: 'notes', type: 'field', required: false, help: 'Say what you saw.' }]);
    const code = fs.readFileSync(path.resolve(__dirname, '../components/work/v4-task-screen.tsx'), 'utf8');
    const ask = code.slice(code.indexOf('async function ask('), code.indexOf('if (!definition'));
    expect(ask).toContain("'/me/support/ask'");
    expect(ask).not.toMatch(/\/v4|PUT|submit|sign-off|judgements/);
    expect(renderToStaticMarkup(<V4TaskScreen task={fixture([])} />)).toContain('data-widget="floating-help"');
  });

  it('REQ-F14 a save that did not reach the server says so, and keeps what was typed', () => {
    expect(saveFailure({ status: 0, error: 'Could not reach the server.' })).toEqual({ notReached: true, message: expect.stringContaining('have not reached the server') });
    expect(saveFailure({ status: 409, error: 'Stale.' })).toEqual({ notReached: false, message: 'Stale.' });
    const code = fs.readFileSync(path.resolve(__dirname, '../components/work/v4-task-screen.tsx'), 'utf8');
    const save = code.slice(code.indexOf('async function save()'), code.indexOf('async function check()'));
    // On failure the screen returns before touching the entries: nothing typed is cleared.
    expect(save.slice(0, save.indexOf('return;'))).not.toMatch(/setEntered|setProcedure/);
  });
});

describe('I7 task screen at 360 px (REQ-F12, REQ-F13)', () => {
  const files = ['components/work/v4-task-screen.tsx', 'components/work/v4-task-parts.tsx'].map((f) => path.resolve(__dirname, '..', f));
  it.each(files.map((f) => path.basename(f)))('%s: nothing forces the page wider than a phone, nothing depends on hover', (name) => {
    const text = fs.readFileSync(files.find((f) => f.endsWith(name))!, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect([...text.matchAll(/(?<![\w:-])(?:w|min-w)-(?:9[6-9]|[1-9]\d{2,}|xl|[2-7]xl|screen)\b/g)].map((m) => m[0])).toEqual([]);
    expect(text).not.toMatch(/\b(?:group-)?hover:|onMouseEnter|onMouseOver/);
    expect(text).not.toMatch(/overflow-x-visible|whitespace-nowrap/);
    // A status pill never wraps: it holds a word or two, never a sentence (found at 360 px in the browser check).
    for (const m of text.matchAll(/<StatusPill[^>]*>([^<]*)<\/StatusPill>/g)) expect(m[1]!.length, m[0]).toBeLessThanOrEqual(20);
  });

  it('each group renders with Save and Submit fixed at the bottom, help as a sheet, and tables in their phone form', () => {
    for (const group of GROUPS) {
      const html = renderToStaticMarkup(<V4TaskScreen task={fixture(TWO_TEMPLATES[1]!)} startTab={group} />);
      expect(html, group).toContain('data-phone-form="fixed-at-bottom"');
      expect(html, group).toContain('data-help-fab');
      expect(html, group).toContain('min-w-0');
      // The shared tab strip points at the panels of tabs not shown (pre-existing in the Tabs widget): only those are allowed.
      expect(a11yProblems(html).filter((p) => !/^aria-controls="tabpanel-/.test(p)), group).toEqual([]);
    }
    const scoring = renderToStaticMarkup(<ScoringPanel scoring={SCORING} />);
    expect(scoring.match(/data-phone-form="cards"/g)).toHaveLength(4);
  });
});
