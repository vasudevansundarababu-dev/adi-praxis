import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DocumentLibrary, ErrorSummary, FloatingHelp, Form, FormGroup, formStateText, HeadlineTile, helpHeading, isJudged, JudgementControl, KeyFindings, Message,
  PickFromList, Progress, ReadinessCard, RecordView, refuseMessageText, Refusal, RequestForm, runTracked, SaveSubmit, STATUS_LOOKS, StatusPill, TableWithRowForm,
  Tabs, TextBox, TileRow, whatIsLeft, type LibraryDocument, type ProgressState, type Row, type TabItem,
} from '../src';
import { before, click, focus, key, markup, mount, settle, type } from './helpers';

const nothing = () => undefined;
const ROWS: Row[] = [{ id: 'a', values: { name: 'First step' } }, { id: 'b', values: { name: 'Second step' } }];

describe('REQ-C03 5.1 Form', () => {
  it('has a title, one line of help, fields in one column, and says its state', () => {
    const s = mount(<Form title="Details" help="Fill these in." state="unsaved"><TextBox id="a" label="A" value="" onChange={nothing} /><TextBox id="b" label="B" value="" onChange={nothing} /></Form>);
    expect(s.one('h2').textContent).toBe('Details');
    expect(s.text()).toContain('Fill these in.');
    expect(s.one('[data-form-state]').textContent).toBe('Unsaved changes');
    expect(s.one('[data-field="a"]').parentElement?.className).toContain('flex-col');
    expect(s.host.innerHTML).not.toMatch(/grid-cols-2|sm:flex-row sm:gap-6/);
  });
  it('each state has one look in words; saved carries the time and who', () => {
    expect(formStateText('untouched')).toBe('No changes yet');
    expect(formStateText('unsaved')).toBe('Unsaved changes');
    expect(formStateText('saved', '14:02', 'Example Admin')).toBe('Saved 14:02 by Example Admin');
    expect(formStateText('errors', undefined, undefined, 2)).toBe('2 errors to fix');
  });
  it('headings group fields, which is also how a record with parts is shown', () => {
    const s = mount(<Form title="Details" state="untouched"><FormGroup heading="Who to ask"><TextBox id="a" label="Role" value="" onChange={nothing} /></FormGroup></Form>);
    expect(s.one('[data-form-group] legend').textContent).toBe('Who to ask');
  });
});

describe('REQ-C08 Save at top and bottom; Submit always shown, greyed with its reason', () => {
  const bars = (extra = {}) => <><SaveSubmit place="top" state="unsaved" onSave={nothing} onSubmit={nothing} {...extra} /><SaveSubmit place="bottom" state="unsaved" onSave={nothing} onSubmit={nothing} {...extra} /></>;
  it('Save and Submit are both there, top and bottom, side by side', () => {
    const s = mount(bars());
    expect(s.all('[data-inclusion="save-submit"]').map((b) => b.getAttribute('data-place'))).toEqual(['top', 'bottom']);
    for (const bar of s.all('[data-inclusion="save-submit"]')) {
      expect(bar.querySelector('[data-action="save"]')?.textContent).toBe('Save');
      expect(bar.querySelector('[data-action="submit"]')?.textContent).toBe('Submit');
      expect(bar.querySelector('[data-action="save"]')?.nextElementSibling).toBe(bar.querySelector('[data-action="submit"]'));
    }
  });
  it('when Submit cannot be pressed it is greyed, never hidden, with the reason beside it', () => {
    const submit = vi.fn();
    const s = mount(<SaveSubmit place="top" state="unsaved" onSave={nothing} onSubmit={submit} submitOffReason="2 errors on Steps" />);
    const button = s.one<HTMLButtonElement>('[data-action="submit"]');
    expect(button.disabled).toBe(true);
    expect(s.one('[data-submit-reason]').textContent).toBe('Submit is off: 2 errors on Steps');
    expect(button.getAttribute('aria-describedby')).toBe(s.one('[data-submit-reason]').id);
    click(button);
    expect(submit).not.toHaveBeenCalled();
    expect(button.className).not.toContain('bg-action');
  });
  it('once Submit can be pressed it takes the same main look as Save', () => {
    const s = mount(<SaveSubmit place="top" state="saved" onSave={nothing} onSubmit={nothing} />);
    const submit = s.one<HTMLButtonElement>('[data-action="submit"]');
    expect(submit.disabled).toBe(false);
    expect(submit.className).toContain('bg-action');
    expect(submit.className).toContain('text-on-action');
  });
  it('Save can be off too (a read-only record), greyed with the reason, and pressing it does nothing', () => {
    const save = vi.fn();
    const s = mount(<SaveSubmit place="top" state="saved" onSave={save} onSubmit={nothing} saveOffReason="This task is read-only." />);
    const button = s.one<HTMLButtonElement>('[data-action="save"]');
    expect(button.disabled).toBe(true);
    expect(s.one('[data-save-reason]').textContent).toBe('Save is off: This task is read-only.');
    click(button);
    expect(save).not.toHaveBeenCalled();
    const both = mount(<SaveSubmit place="top" state="saved" onSave={save} onSubmit={nothing} saveOffReason="This task is read-only." submitOffReason="This task is read-only." />);
    expect(both.one<HTMLButtonElement>('[data-action="save"]').getAttribute('aria-describedby')).toBe(both.one('[data-submit-reason]').id);
  });
  it('shows unsaved changes, and Saved with the time', () => {
    expect(markup(bars())).toContain('Unsaved changes');
    expect(markup(<SaveSubmit place="top" state="saved" savedAt="14:02" onSave={nothing} onSubmit={nothing} />)).toContain('Saved 14:02');
  });
  it('says what Submit will do before doing something that cannot be undone', () => {
    const submit = vi.fn();
    const s = mount(<SaveSubmit place="top" state="saved" onSave={nothing} onSubmit={submit} submitWillDo="Submitting sends this for approval. You cannot edit it afterwards." />);
    click(s.one('[data-action="submit"]'));
    expect(submit).not.toHaveBeenCalled();
    expect(s.one('[role="alertdialog"]').textContent).toContain('You cannot edit it afterwards.');
    click(s.one('[data-action="confirm-submit"]'));
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it('says clearly when a save has not reached the server, and that what was typed is kept', () => {
    expect(markup(<SaveSubmit place="top" state="unsaved" notReached onSave={nothing} onSubmit={nothing} />)).toContain('Not saved yet: the save did not reach the server. What you typed is kept here.');
  });
  it('REQ-F13 on a phone the bottom bar is fixed at the bottom of the screen, as well as the one at the top', () => {
    const s = mount(bars());
    const bottom = s.one('[data-place="bottom"]');
    expect(bottom.getAttribute('data-phone-form')).toBe('fixed-at-bottom');
    expect(bottom.className).toMatch(/(^| )fixed /);
    expect(bottom.className).toContain('bottom-0');
    expect(bottom.className).toContain('sm:static');
    expect(s.one('[data-place="top"]').className).not.toContain('fixed');
  });
});

describe('REQ-C03 5.3 Table with row form', () => {
  const widget = (editing: Row | 'new' | null, extra = {}) => <TableWithRowForm title="Steps" columns={[{ id: 'name', label: 'Step', searchable: true }]} rows={ROWS} emptyText="No steps yet." addLabel="Add a step" editing={editing} onAdd={nothing} onEdit={nothing} onClose={nothing} rowForm={(row) => <TextBox id="rf" label="Step" value={row ? String(row.values.name) : ''} onChange={nothing} />} {...extra} />;
  it('Add and Edit open the Form in a side panel', () => {
    const add = vi.fn();
    const edit = vi.fn();
    const s = mount(widget(null, { onAdd: add, onEdit: edit }));
    expect(s.all('[data-side-panel]')).toEqual([]);
    click(s.one('[data-action="main"]'));
    expect(add).toHaveBeenCalled();
    click(s.one('tbody [data-row-action="Edit"]'));
    expect(edit.mock.calls[0]![0].id).toBe('a');
    s.rerender(widget(ROWS[1]!));
    expect(s.one('[data-side-panel] h2').textContent).toBe('Edit Second step');
    expect(s.one<HTMLInputElement>('[data-side-panel] input').value).toBe('Second step');
  });
  it('a full page is used only when the row\'s form has tabs of its own', () => {
    expect(mount(widget(ROWS[0]!)).one('[data-widget="table-with-row-form"]').getAttribute('data-row-form')).toBe('side-panel');
    const s = mount(widget(ROWS[0]!, { rowFormHasTabs: true }));
    expect(s.one('[data-widget="table-with-row-form"]').getAttribute('data-row-form')).toBe('full-page');
    expect(s.all('[data-side-panel]')).toEqual([]);
  });
  it('REQ-F13 on a phone the side panel becomes a full screen with Back', () => {
    const close = vi.fn();
    const s = mount(widget('new', { onClose: close }));
    const panel = s.one('[data-side-panel]');
    expect(panel.getAttribute('data-phone-form')).toBe('full-screen-with-back');
    expect(panel.className).toMatch(/(^| )fixed inset-0/);
    expect(panel.className).toContain('sm:static');
    const back = s.one('[data-action="back"]');
    expect(back.textContent).toContain('Back');
    expect(back.className).toContain('sm:hidden');
    expect(s.one('[data-desktop-form="close"]').className).toMatch(/(^| )hidden /);
    click(back);
    expect(close).toHaveBeenCalled();
  });
});

describe('REQ-C03 5.4 Document library', () => {
  const docs: LibraryDocument[] = [
    { id: '1', name: 'Procedure', version: '2', state: 'uploaded', who: 'Example PM', when: '11 Dec 2026' },
    { id: '2', name: 'Procedure', version: '1', state: 'superseded', who: 'Example PM', when: '02 Dec 2026' },
    { id: '3', name: 'Scan', version: '1', state: 'refused', refusedWhy: 'it is a picture', who: 'Example PM', when: '11 Dec 2026' },
    { id: '4', name: 'Notes', version: '1', state: 'uploading', progress: 40, who: 'Example PM', when: '12 Dec 2026' },
  ];
  it('is the Table with Upload, version, status, who and when', () => {
    const upload = vi.fn();
    const s = mount(<DocumentLibrary title="Documents" documents={docs} emptyText="No documents yet." onUploadOpen={upload} />);
    expect(s.all('thead th').map((t) => t.textContent?.replace(/[↕▲▼]/g, ''))).toEqual(['Document', 'Version', 'Status', 'Who', 'When']);
    expect(s.one('[data-action="main"]').textContent).toBe('Upload');
    click(s.one('[data-action="main"]'));
    expect(upload).toHaveBeenCalled();
    expect(s.one('[data-table-search]')).toBeTruthy();
  });
  it('shows each state in words: uploading with progress, uploaded, refused with the reason, superseded', () => {
    const s = mount(<DocumentLibrary title="Documents" documents={docs} emptyText="" onUploadOpen={nothing} />);
    expect(s.all('tbody [data-widget="status-pill"]').map((p) => p.textContent)).toEqual(['Uploaded', 'Superseded', 'Refused', 'Uploading, 40%']);
    expect(s.one('tbody [data-refused-why]').textContent).toBe('it is a picture');
  });
  it('has Approve only where the flow has one', () => {
    expect(markup(<DocumentLibrary title="Documents" documents={docs} emptyText="" onUploadOpen={nothing} />)).not.toContain('Approve');
    const approve = vi.fn();
    const s = mount(<DocumentLibrary title="Documents" documents={docs} emptyText="" onUploadOpen={nothing} onApprove={approve} />);
    click(s.one('tbody [data-row-action="Approve"]'));
    expect(approve).toHaveBeenCalledWith('1');
  });
});

describe('REQ-C03 5.5 Pick from a list', () => {
  it('is a searchable list showing name and version, and never takes free text', () => {
    const change = vi.fn();
    const s = mount(<PickFromList id="p" label="Based on" items={[{ id: 'x', name: 'Thing one', version: '3' }, { id: 'y', name: 'Thing two', version: '1' }]} value="" onChange={change} />);
    focus(s.one('input'));
    expect(s.all('[role="option"]').map((o) => o.textContent)).toEqual(['Thing one · version 3', 'Thing two · version 1']);
    type(s.one('input'), 'something that does not exist');
    key(s.one('input'), 'Enter');
    expect(change).not.toHaveBeenCalled();
    type(s.one('input'), 'two');
    key(s.one('input'), 'Enter');
    expect(change).toHaveBeenCalledWith('y');
  });
});

describe('REQ-C03 5.6 Request form with preview', () => {
  const preview = { willMake: ['10 examples'], refused: [{ what: '2 examples of another kind', why: 'nothing covers that kind' }] };
  const widget = (state: 'draft' | 'checking' | 'ready' | 'done' | 'refused', extra = {}) => <RequestForm title="Ask for examples" state={state} form={<TextBox id="n" label="How many" value="12" onChange={nothing} />} onCheck={nothing} onConfirm={nothing} preview={preview} {...extra} />;
  it('draft: the form, and nothing is previewed or made yet', () => {
    const s = mount(widget('draft'));
    expect(s.one('[data-widget="status-pill"]').textContent).toBe('Draft');
    expect(s.all('[data-preview]')).toEqual([]);
    expect(s.all('[data-action="confirm"]')).toEqual([]);
  });
  it('checking: shows progress', () => {
    const s = mount(widget('checking', { progress: { state: 'running', words: 'Checking your request', secondsLeft: 3 } }));
    expect(s.one('[data-widget="progress"]').textContent).toContain('Checking your request');
  });
  it('ready: previews what will be made and what is refused, each refusal with its reason, then Confirm', () => {
    const confirm = vi.fn();
    const s = mount(widget('ready', { onConfirm: confirm }));
    expect(s.one('[data-preview]').textContent).toContain('10 examples');
    expect(s.one('[data-refused]').textContent).toBe('2 examples of another kind: nothing covers that kind');
    expect(before(s.one('[data-preview] ul'), s.one('[data-action="confirm"]'))).toBe(true);
    click(s.one('[data-action="confirm"]'));
    expect(confirm).toHaveBeenCalledTimes(1);
  });
  it('refused: Confirm is off with the reason when nothing can be made; done says what was made', () => {
    const s = mount(widget('refused', { preview: { willMake: [], refused: preview.refused } }));
    expect(s.one<HTMLButtonElement>('[data-action="confirm"]').disabled).toBe(true);
    expect(s.text()).toContain('Confirm is off: nothing in this request can be made.');
    expect(markup(widget('done', { doneText: '10 examples were made.' }))).toContain('10 examples were made.');
  });
});

describe('REQ-C03 5.7 Judgement control', () => {
  const widget = (choice: string, reason = '', extra = {}) => <JudgementControl id="j" what="Step 2" value={<p>Check the list</p>} source="Page 3, step B" proposed judgement={{ choice, reason }} onJudge={nothing} changeField={<TextBox id="c" label="Step 2" value="Check the list" onChange={nothing} />} {...extra} />;
  it('shows the thing judged, where it came from, and three choices: Correct, Change, Exclude', () => {
    const s = mount(widget(''));
    expect(s.one('[data-judged-thing]').textContent).toBe('Check the list');
    expect(s.text()).toContain('Page 3, step B');
    expect(s.all('input[type="radio"]').map((r) => r.parentElement?.textContent)).toEqual(['Correct', 'Change', 'Exclude']);
  });
  it('never has a default: nothing counts as judged until the person chooses', () => {
    const s = mount(widget(''));
    expect(s.all<HTMLInputElement>('input[type="radio"]').filter((r) => r.checked)).toEqual([]);
    expect(s.one('[data-widget="judgement"]').getAttribute('data-judged')).toBe('false');
    expect(s.one('[data-widget="status-pill"]').textContent).toBe('Proposed');
    expect(isJudged({ choice: '', reason: '' })).toBe(false);
    expect(isJudged({ choice: 'correct', reason: '' })).toBe(true);
  });
  it('Change opens the field; Exclude asks for a reason and is not judged without one', () => {
    const judge = vi.fn();
    const s = mount(widget('', '', { onJudge: judge }));
    expect(s.all('[data-change-field]')).toEqual([]);
    click(s.all('input[type="radio"]')[1]!);
    expect(judge).toHaveBeenCalledWith({ choice: 'change', reason: '' });
    s.rerender(widget('change'));
    expect(s.one('[data-change-field] input')).toBeTruthy();
    s.rerender(widget('exclude'));
    expect(s.one('textarea')).toBeTruthy();
    expect(s.one('[data-widget="judgement"]').getAttribute('data-judged')).toBe('false');
    s.rerender(widget('exclude', 'It names a real person.'));
    expect(s.one('[data-widget="judgement"]').getAttribute('data-judged')).toBe('true');
  });
  it('once judged it says who and when', () => {
    expect(mount(widget('correct', '', { judgedBy: 'Example SME', judgedAt: '12 Dec 2026' })).one('[data-widget="status-pill"]').textContent).toBe('Judged by Example SME, 12 Dec 2026');
  });
});

describe('REQ-C03 5.8 to 5.12 Showing', () => {
  it('5.8 Record view: one item, read-only, labelled values in two columns under headings', () => {
    const s = mount(<RecordView title="Item 4" sections={[{ heading: 'About', items: [{ label: 'Name', value: 'Item 4' }, { label: 'Group', value: 'B' }] }]} />);
    expect(s.one('h3').textContent).toBe('About');
    expect(s.all('dt').map((d) => d.textContent)).toEqual(['Name', 'Group']);
    expect(s.one('dl').className).toContain('sm:grid-cols-2');
    expect(s.one('dl').className).toContain('grid-cols-1');
    expect(s.all('input, textarea, select, button')).toEqual([]);
  });
  it('5.9 Readiness card: "X of N complete", each line with an Open link', () => {
    const open = vi.fn();
    const s = mount(<ReadinessCard title="Readiness" lines={[{ id: 'a', label: 'Basics', done: true, href: '#a' }, { id: 'b', label: 'Steps', done: false, onOpen: open }, { id: 'c', label: 'Papers', done: false, href: '#c' }]} />);
    expect(s.one('[data-readiness-count]').textContent).toBe('1 of 3 complete');
    expect(s.all('[data-readiness-line]').map((l) => l.querySelector('a, button')?.textContent)).toEqual(['Open Basics', 'Open Steps', 'Open Papers']);
    expect(s.all('[data-widget="status-pill"]').map((p) => p.textContent)).toEqual(['Complete', 'Missing', 'Missing']);
    click(s.one('[data-readiness-line="b"] button'));
    expect(open).toHaveBeenCalled();
  });
  it('5.10 Status pill: five looks only, always with words, never colour alone', () => {
    expect([...STATUS_LOOKS]).toEqual(['good', 'attention', 'problem', 'neutral', 'proposed']);
    for (const look of STATUS_LOOKS) expect(markup(<StatusPill look={look}>Words</StatusPill>)).toContain(`data-look="${look}"`);
    expect(() => markup(<StatusPill look={'shiny' as 'good'}>Words</StatusPill>)).toThrow(/five looks only/);
    expect(() => markup(<StatusPill look="good">{''}</StatusPill>)).toThrow(/always carries words/);
  });
  it('5.11 Headline figure tile: a number, its label, what it is out of, up to two pills; a row of at most four', () => {
    const s = mount(<HeadlineTile label="Finished" figure="79%" outOf="19 of 24" pills={[{ look: 'good', words: 'No failures' }]} />);
    expect(s.one('[data-figure]').textContent).toBe('79%');
    expect(s.text()).toContain('Finished');
    expect(s.text()).toContain('19 of 24');
    expect(() => markup(<HeadlineTile label="x" figure="1" pills={[{ look: 'good', words: 'a' }, { look: 'good', words: 'b' }, { look: 'good', words: 'c' }]} />)).toThrow(/at most two/);
    const tiles = [1, 2, 3, 4, 5].map((n) => ({ label: `Tile ${n}`, figure: String(n) }));
    expect(mount(<TileRow tiles={tiles.slice(0, 4)} />).all('[data-widget="headline-tile"]')).toHaveLength(4);
    expect(() => markup(<TileRow tiles={tiles} />)).toThrow(/at most four/);
  });
  it('5.12 Key findings card: up to six sentences, each opening its evidence; labelled when the model wrote it', () => {
    const six = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `k${n}`, sentence: `Finding ${n}.`, evidenceHref: `#e${n}` }));
    const s = mount(<KeyFindings findings={six} writtenByModel={{ storedAt: '12 Dec 2026, 14:02 UTC' }} />);
    expect(s.all('[data-finding] a').map((a) => a.getAttribute('href'))).toEqual(['#e1', '#e2', '#e3', '#e4', '#e5', '#e6']);
    expect(s.one('[data-written-by-model]').textContent).toContain('Written by the in-app model');
    expect(s.one('[data-written-by-model]').textContent).toContain('Stored 12 Dec 2026, 14:02 UTC');
    expect(() => markup(<KeyFindings findings={[...six, { id: 'k7', sentence: 'Seven.', evidenceHref: '#' }]} />)).toThrow(/up to six/);
    expect(() => markup(<KeyFindings findings={[{ id: 'k', sentence: 'No evidence.' }]} />)).toThrow(/opens the evidence/);
    expect(markup(<KeyFindings findings={six.slice(0, 1)} />)).not.toContain('data-written-by-model');
  });
});

describe('REQ-C11 5.14 Tabs: each marked complete, has errors or untouched', () => {
  const TABS: TabItem[] = [{ id: 'a', label: 'First', mark: 'complete' }, { id: 'b', label: 'Second', mark: 'errors', errorCount: 2 }, { id: 'c', label: 'Third', mark: 'untouched' }];
  const widget = (current: string, select = nothing as (id: string) => void) => <Tabs label="Task" tabs={TABS} current={current} onSelect={select} line="Do this on this tab."><p>Body</p></Tabs>;
  it('tabs across the top, each with its mark in words, and one line under them saying what to do', () => {
    const s = mount(widget('a'));
    expect(s.all('[role="tab"]').map((t) => t.textContent)).toEqual(['FirstComplete', 'Second2 errors', 'ThirdUntouched']);
    expect(s.all('[role="tab"]').map((t) => t.getAttribute('data-mark'))).toEqual(['complete', 'errors', 'untouched']);
    expect(s.one('[data-tab-line]').textContent).toBe('Do this on this tab.');
    expect(before(s.one('[role="tablist"]'), s.one('[data-tab-line]'))).toBe(true);
    expect(s.one('[role="tablist"]').className).not.toContain('flex-col');
  });
  it('a "what is left" strip jumps to the first tab with something missing', () => {
    expect(whatIsLeft(TABS)).toMatchObject({ done: 1, of: 3, next: { id: 'b' } });
    const select = vi.fn();
    const s = mount(widget('a', select));
    expect(s.one('[data-what-is-left]').textContent).toContain('1 of 3 tabs complete');
    click(s.one('[data-what-is-left] button'));
    expect(select).toHaveBeenCalledWith('b');
    expect(whatIsLeft(TABS.map((t) => ({ ...t, mark: 'complete' as const }))).next).toBeNull();
  });
  it('REQ-C11 D-61 wraps the tab row and its groups on wide screens', () => {
    const s = mount(widget('a'));
    const list = s.one('[role="tablist"]');
    expect(list.classList.contains('lg:flex-wrap')).toBe(true);
    expect(list.classList.contains('lg:overflow-visible')).toBe(true);
    expect(s.one('[data-tab="a"]').parentElement?.classList.contains('lg:flex-wrap')).toBe(true);
  });
  it('REQ-C11 D-61 hides progress when every tab is read-only', () => {
    const tabs = TABS.map((t) => ({ ...t, mark: 'read_only' as const }));
    const s = mount(<Tabs label="Task" tabs={tabs} current="a" onSelect={nothing} line="Read this tab.">Body</Tabs>);
    expect(s.all('[data-what-is-left]')).toHaveLength(0);
    expect(s.all('[role="tab"]')).toHaveLength(3);
  });
  it('works from the keyboard: arrows, Home and End move between tabs', () => {
    const select = vi.fn();
    const s = mount(widget('a', select));
    expect(s.all('[role="tab"]').map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    key(s.one('[data-tab="a"]'), 'ArrowRight');
    expect(select).toHaveBeenLastCalledWith('b');
    key(s.one('[data-tab="a"]'), 'ArrowLeft');
    expect(select).toHaveBeenLastCalledWith('c');
    key(s.one('[data-tab="a"]'), 'End');
    expect(select).toHaveBeenLastCalledWith('c');
  });
  it('REQ-F13 on a phone the tabs are one row that scrolls sideways with the same marks, and the strip stays on top', () => {
    const s = mount(widget('a'));
    const list = s.one('[role="tablist"]');
    expect(list.getAttribute('data-phone-form')).toBe('one-row-scrolls');
    expect(list.className).toContain('overflow-x-auto');
    expect(list.classList.contains('flex-wrap')).toBe(false);
    expect(s.one('[data-what-is-left]').className).toMatch(/sticky top-0/);
    for (const t of s.all('[role="tab"]')) expect(t.className).toContain('min-h-11');
  });
});

describe('REQ-C09 5.15 Progress: an AI call shows progress in words and ends by saying what it produced or why it failed', () => {
  const slow = <T,>(ms: number, result: T) => () => new Promise<T>((resolve) => setTimeout(() => resolve(result), ms));
  it('a slow call: says what is happening and roughly how long, then that it finished and what it produced', async () => {
    const states: ProgressState[] = [];
    const out = await runTracked<string[]>({ words: 'Reading your document', aboutSeconds: 20, call: slow(30, ['a', 'b', 'c']), produced: (r) => `${r.length} values were proposed.` }, (s) => states.push(s));
    expect(states).toEqual([{ state: 'running', words: 'Reading your document', secondsLeft: 20 }, { state: 'done', produced: '3 values were proposed.' }]);
    expect(out).toEqual({ ok: true, result: ['a', 'b', 'c'] });
  });
  it('a failing call: says it failed and why, and hands back nothing, so nothing is half-applied', async () => {
    const states: ProgressState[] = [];
    const out = await runTracked({ words: 'Reading your document', call: () => Promise.reject(new Error('The document is protected by a password. Upload a copy without one.')), produced: () => 'never' }, (s) => states.push(s));
    expect(states.at(-1)).toEqual({ state: 'failed', why: 'The document is protected by a password. Upload a copy without one.' });
    expect(out).toEqual({ ok: false });
    expect('result' in out).toBe(false);
  });
  it('a cancelled call hands back nothing even if the call itself went on to finish', async () => {
    const stop = new AbortController();
    const states: ProgressState[] = [];
    const running = runTracked({ words: 'Reading', call: slow(30, 'late result'), produced: () => 'x' }, (s) => states.push(s), stop.signal);
    stop.abort();
    expect(await running).toEqual({ ok: false });
    expect(states.at(-1)).toEqual({ state: 'cancelled' });
  });
  it('on the screen: running lets the person keep working or cancel; done and failed are said in words', () => {
    const cancel = vi.fn();
    const s = mount(<Progress progress={{ state: 'running', words: 'Reading your document', secondsLeft: 20 }} onCancel={cancel} />);
    expect(s.text()).toContain('Reading your document · about 20 seconds left · You can keep working.');
    click(s.one('button'));
    expect(cancel).toHaveBeenCalled();
    expect(markup(<Progress progress={{ state: 'done', produced: '5 values were proposed.' }} />)).toContain('Finished. </span>5 values were proposed.');
    const failed = markup(<Progress progress={{ state: 'failed', why: 'The document is protected by a password.' }} />);
    expect(failed).toContain('role="alert"');
    expect(failed).toContain('It did not finish. </span>The document is protected by a password. Nothing was changed.');
    expect(markup(<Progress progress={{ state: 'idle' }} />)).toBe('');
  });
  it('the floating help shows progress while the in-app model answers, then the answer', async () => {
    let answer: (words: string) => void = () => undefined;
    const s = mount(<FloatingHelp context={{ screen: 'Task' }} onAsk={() => new Promise<string>((r) => { answer = r; })} />);
    click(s.one('[data-help-fab]'));
    type(s.one('#help-question'), 'What goes here?');
    click(s.all('button').find((b) => b.textContent === 'Ask')!);
    expect(s.one('[data-help-progress]').textContent).toContain('Finding an answer');
    answer('One action, starting with a verb.');
    await settle();
    expect(s.one('[data-help-answer]').textContent).toBe('One action, starting with a verb.');
  });
});

describe('REQ-C10 5.16 Message: an error is shown at the top and beside its field, in plain words, all errors listed together', () => {
  it('three kinds, each named in words, never colour alone', () => {
    expect(markup(<Message kind="error" title="The file was not saved" />)).toContain('Error: </span>The file was not saved');
    expect(markup(<Message kind="warning" title="The setup has changed" />)).toContain('Warning: ');
    expect(markup(<Message kind="information" title="Nothing is saved yet" />)).toContain('Note: ');
  });
  it('several errors are listed together, each linking to its field; the same text is beside the field', () => {
    const errors = [{ fieldId: 'title', where: 'Title', text: 'enter at least two words' }, { fieldId: 'level', where: 'Level', text: 'choose one' }];
    const s = mount(<><ErrorSummary errors={errors} /><TextBox id="title" label="Title" error="enter at least two words" value="" onChange={nothing} /></>);
    expect(s.one('[data-widget="message"]').getAttribute('role')).toBe('alert');
    expect(s.one('[data-widget="message"]').textContent).toContain('2 things to fix');
    expect(s.all('[data-error-list] a').map((a) => [a.getAttribute('href'), a.textContent])).toEqual([['#title', 'Title: enter at least two words'], ['#level', 'Level: choose one']]);
    expect(before(s.one('[data-widget="message"]'), s.one('#title'))).toBe(true);
    expect(s.one('#title-error').textContent).toBe('enter at least two words');
    expect(s.one(s.one('[data-error-list] a').getAttribute('href')!)).toBe(s.one('#title'));
    expect(markup(<ErrorSummary errors={[]} />)).toBe('');
  });
  it('a refusal by the product says which rule refused it and who can fix it', () => {
    const html = markup(<Refusal what="The export was refused" rule="Setup must be confirmed first." whoCanFix="The project's Admin or PM." />);
    expect(html).toContain('Rule: </span>Setup must be confirmed first.');
    expect(html).toContain('Who can fix it: </span>The project&#x27;s Admin or PM.');
  });
  it('never a code on its own, and never "Something went wrong"', () => {
    expect(refuseMessageText('ERR_4012')).toMatch(/code on its own/);
    expect(refuseMessageText('Something went wrong')).toMatch(/what went wrong/);
    expect(refuseMessageText('  ')).toMatch(/must say something/);
    expect(refuseMessageText('The file was not saved')).toBeNull();
    expect(() => markup(<Message kind="error" title="E500" />)).toThrow();
    expect(() => markup(<Message kind="error" title="Something went wrong." />)).toThrow();
  });
  it('stays on the screen: it is part of the page, not a pop-up that disappears', () => {
    const html = markup(<Message kind="error" title="The file was not saved" />);
    expect(html).not.toMatch(/fixed|absolute|animate|toast/);
  });
});

describe('REQ-C03 5.17 Floating help', () => {
  it('is the same floating icon, the purple helper, in the same corner, above the Save bar', () => {
    const s = mount(<FloatingHelp context={{ screen: 'Task' }} />);
    const icon = s.one('[data-help-fab]');
    expect(icon.getAttribute('aria-label')).toBe('Help');
    expect(icon.querySelector('svg linearGradient#ember-body')).toBeTruthy();
    expect(icon.className).toMatch(/fixed bottom-32 right-3/);
  });
  it('is contextual: it knows the screen, the tab and the field, and hands them on with the question', async () => {
    expect(helpHeading({ screen: 'Task', tab: 'Steps', fieldLabel: 'Rule' })).toBe('Help · Steps · Rule');
    const ask = vi.fn(async () => 'An answer.');
    const context = { screen: 'Task', tab: 'Steps', fieldId: 'rule', fieldLabel: 'Rule' };
    const s = mount(<FloatingHelp context={context} onAsk={ask}><p>What to enter: one action.</p></FloatingHelp>);
    click(s.one('[data-help-fab]'));
    expect(s.one('[data-help-panel] h2').textContent).toBe('Help · Steps · Rule');
    expect(s.text()).toContain('What to enter: one action.');
    type(s.one('#help-question'), 'What is a rule?');
    click(s.all('button').find((b) => b.textContent === 'Ask')!);
    await settle();
    expect(ask).toHaveBeenCalledWith('What is a rule?', context);
  });
  it('explains only: it is given no way to fill, save, submit or judge, and says so', () => {
    const s = mount(<FloatingHelp context={{ screen: 'Task' }} onAsk={async () => 'x'} />);
    click(s.one('[data-help-fab]'));
    expect(s.text()).toContain('I explain. I do not fill, save or submit.');
    expect(s.all('button').map((b) => b.textContent)).toEqual(['Close', 'Ask', 'Need help?']); // the last is the help icon itself
    const source = fs.readFileSync(path.resolve(__dirname, '../src/widgets/floating-help.tsx'), 'utf8');
    const takes = source.slice(source.indexOf('interface Props {'), source.indexOf('}\n', source.indexOf('interface Props {')));
    expect([...takes.matchAll(/^  (\w+)\??:/gm)].map((m) => m[1])).toEqual(['context', 'children', 'onAsk']);
  });
  it('REQ-F13 on a phone the help opens as a sheet from the bottom, above the Save bar', () => {
    const s = mount(<FloatingHelp context={{ screen: 'Task' }} />);
    click(s.one('[data-help-fab]'));
    const panel = s.one('[data-help-panel]');
    expect(panel.getAttribute('data-phone-form')).toBe('sheet-from-bottom');
    expect(panel.className).toMatch(/fixed inset-x-0 bottom-32/);
    expect(s.one('[data-help-icon]').className).toBe('hidden sm:block');
    expect(panel.className).toContain('rounded-t-2xl');
    expect(panel.className).toContain('sm:w-96');
  });
});
