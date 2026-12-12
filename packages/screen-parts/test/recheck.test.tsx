import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatePicker, FloatingHelp, fromC1, fromC1Definition, fromC1Wording, isAnswered, isJudged, ScreenRenderer, SidePanel, TextBox, type C1ProjectWording, type C1ScreenDefinition, type C1Template, type ScreenRendererProps } from '../src';
import { click, fire, focus, mount, settle, type } from './helpers';

/** What Codex's re-check of 92aaaf09 still found wrong. Each test was seen to fail before its fix. */

const nothing = () => undefined;
const LIST: ScreenRendererProps = {
  definition: { template: { key: 'example', version: 1 }, screen: 'project_setup', version: 1, isDefault: true, tabs: [{ id: 'rows', label: 'Rows', line: 'Check the rows.' }], fields: [{ fieldId: 'lines', tab: 'rows', order: 1, label: 'Lines' }] },
  fields: [{ id: 'lines', kind: 'list', parts: [{ id: 'units', kind: 'number', required: true }] }],
  entered: { lines: [{ units: '10' }] }, onEnter: nothing, zone: 'UTC', state: 'unsaved', onSave: nothing, onSubmit: nothing,
};
const box = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 360, x: 0, y: top, width: 360, height: bottom - top, toJSON: () => ({}) });
const dir = path.resolve(__dirname, 'fixtures/c1-4a68023');
const read = <T,>(name: string): T => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as T;
afterEach(() => vi.unstubAllGlobals());

describe('4. a stored time or date with time without its zone is not an answer', () => {
  it('a time needs its zone; a date with time needs date, time and zone', () => {
    expect(isAnswered({ id: 'a', kind: 'time' }, { time: '09:30' })).toBe(false);
    expect(isAnswered({ id: 'a', kind: 'time' }, { time: '09:30', zone: ' ' })).toBe(false);
    expect(isAnswered({ id: 'a', kind: 'time' }, { time: '09:30', zone: 'UTC' })).toBe(true);
    expect(isAnswered({ id: 'b', kind: 'date_time' }, { date: '2026-12-12', time: '09:30' })).toBe(false);
    expect(isAnswered({ id: 'b', kind: 'date_time' }, { date: '2026-12-12', time: '09:30', zone: 'UTC' })).toBe(true);
  });
});

describe('5. a list row with a number that cannot stand cannot be kept, and a cancelled row leaves no error behind', () => {
  it('a bare minus keeps Keep off; Cancel clears the row\'s errors from the list at the top, so Submit is not held back', async () => {
    const s = mount(<ScreenRenderer {...LIST} />);
    click(s.one('[data-action="main"]'));
    type(s.one('[id="lines.units"]'), '-');
    await settle();
    expect(s.one<HTMLButtonElement>('[data-action="keep-row"]').disabled).toBe(true);
    expect(s.all('[data-error-list] a').length).toBe(1);
    click(s.all('button').find((b) => b.textContent === 'Cancel')!);
    await settle();
    expect(s.all('[data-error-list] a')).toEqual([]);
    expect(s.one<HTMLButtonElement>('[data-action="submit"]').disabled).toBe(false);
  });
  it('closing the panel by Close or Back also clears them', async () => {
    const s = mount(<ScreenRenderer {...LIST} />);
    click(s.one('[data-action="main"]'));
    type(s.one('[id="lines.units"]'), '-');
    await settle();
    click(s.one('[data-action="close"]'));
    await settle();
    expect(s.all('[data-error-list] a')).toEqual([]);
  });
});

describe('7. only Correct, Change with its replacement, or Exclude with its reason count, whatever a caller passes', () => {
  it('no override can make another choice count, or Exclude count without a reason', () => {
    const anyRules = { choices: [{ value: 'other' }], reasonFor: [] } as unknown as Parameters<typeof isJudged>[1];
    expect(isJudged({ choice: 'other', reason: '' }, anyRules)).toBe(false);
    expect(isJudged({ choice: 'exclude', reason: '' }, anyRules)).toBe(false);
    expect(isJudged({ choice: 'exclude', reason: '  ' }, anyRules)).toBe(false);
    expect(isJudged({ choice: 'exclude', reason: 'It names a real person.' }, anyRules)).toBe(true);
    expect(isJudged({ choice: 'change', reason: '' }, anyRules)).toBe(false);
    expect(isJudged({ choice: 'change', reason: '' }, { ...anyRules, replacementGiven: true })).toBe(true);
    expect(isJudged({ choice: 'correct', reason: '' }, anyRules)).toBe(true);
  });
});

describe('9. the phone row panel holds focus by the real tab order', () => {
  const phone = () => vi.stubGlobal('matchMedia', (q: string) => ({ matches: !q.includes('min-width'), media: q }));
  it('with a date picker last, Tab from its calendar button goes back to the first stop', () => {
    phone();
    const s = mount(<SidePanel title="Edit" onClose={nothing}><DatePicker id="due" label="Due" value="" onChange={nothing} /></SidePanel>);
    const last = s.one<HTMLButtonElement>('button[aria-label="Open the calendar for Due"]');
    last.focus();
    const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    fire(last, e);
    expect(e.defaultPrevented).toBe(true);
    expect(document.activeElement?.getAttribute('data-action')).toBe('back');
  });
  it('Shift+Tab from the first stop goes to the calendar button, not to the hidden date input', () => {
    phone();
    const s = mount(<SidePanel title="Edit" onClose={nothing}><TextBox id="a" label="A" value="" onChange={nothing} /><DatePicker id="due" label="Due" value="" onChange={nothing} /></SidePanel>);
    const first = s.one<HTMLElement>('[data-action="back"]');
    first.focus();
    fire(first, new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Open the calendar for Due');
  });
});

describe('11. a link to a part of a list opens that row\'s editor and puts focus in the part', () => {
  it('when the editor starts closed', async () => {
    const s = mount(<ScreenRenderer {...LIST} errors={{ 'lines.units': 'Check the amount.' }} />);
    expect(s.all('[data-side-panel]')).toEqual([]);
    click(s.one('[data-error-list] a'));
    await settle();
    await settle();
    expect(s.all('[data-side-panel]')).toHaveLength(1);
    expect(document.activeElement?.id).toBe('lines.units');
  });
  it('a link that names a row opens that row', async () => {
    const s = mount(<ScreenRenderer {...LIST} entered={{ lines: [{ units: '10' }, { units: '20' }] }} errors={{ 'lines.1.units': 'Check the second amount.' }} />);
    expect(s.one('[data-error-list] a').textContent).toBe('Lines · Row 2 · Units: Check the second amount.');
    click(s.one('[data-error-list] a'));
    await settle();
    await settle();
    expect(s.one<HTMLInputElement>('[id="lines.units"]').value).toBe('20');
    expect(document.activeElement?.id).toBe('lines.units');
  });
});

describe('12. the floating help keeps its gap when the Save bar grows, with no resize', () => {
  it('watches the bar itself', async () => {
    vi.stubGlobal('innerHeight', 740);
    vi.stubGlobal('innerWidth', 360);
    const screen = (words: string) => <><div data-inclusion="save-submit" data-place="bottom" className="fixed">{words}</div><FloatingHelp context={{ screen: 'Task' }} /></>;
    const s = mount(screen('Saved'));
    const bar = s.one('[data-place="bottom"]');
    bar.setAttribute('style', 'position: fixed');
    bar.getBoundingClientRect = () => box(650, 740);
    fire(window, new Event('resize'));
    await settle();
    expect(s.one<HTMLElement>('[data-help-fab]').style.bottom).toBe('98px');
    bar.getBoundingClientRect = () => box(590, 740);
    s.rerender(screen('There are required fields to fill in before Submit.'));
    await settle();
    expect(s.one<HTMLElement>('[data-help-fab]').style.bottom).toBe('158px');
  });
});

describe('the adapter agrees with C1 (now merged into Studio\'s build branch at a85bee2, the same as 4a68023)', () => {
  it('refuses anything in a template reference beyond its key and version, as C1 does', () => {
    const d = read<C1ScreenDefinition & { template: Record<string, unknown> }>('sme-task.approved.json');
    d.template.fingerprint = 'a'.repeat(64);
    expect(() => fromC1Definition(d)).toThrow(/fingerprint/);
    const w = read<C1ProjectWording & { definition: { template: Record<string, unknown> } }>('project-wording.valid.json');
    w.definition.template.fingerprint = 'a'.repeat(64);
    expect(() => fromC1Wording(w, read('sme-task.approved.json'))).toThrow(/fingerprint/);
  });
  it('refuses anything extra in the approval, the person, the project and the definition a wording names', () => {
    const d = read<C1ScreenDefinition & { approved: { by: Record<string, unknown> } }>('sme-task.approved.json');
    d.approved.by.role = 'Admin';
    expect(() => fromC1Definition(d)).toThrow(/role/);
  });
  it('reads a field whose id is a name an ordinary object already has (constructor, tostring, hasownproperty, valueof)', () => {
    for (const id of ['constructor', 'tostring', 'hasownproperty', 'valueof']) {
      const d = read<C1ScreenDefinition>('sme-task.approved.json');
      const t = read<C1Template>('template.valid.json');
      const before = d.fields[0]!.field;
      d.fields[0]!.field = id;
      t.capture = t.capture!.map((f) => (f.id === before ? { ...f, id } : f));
      const w = read<C1ProjectWording>('project-wording.valid.json');
      w.fields = [{ field: id, label: 'Method' }];
      expect(fromC1Wording(w, d)[id]?.label, id).toBe('Method');
      const input = fromC1({ definition: d, template: t, wording: w });
      const s = mount(<ScreenRenderer definition={input.definition} fields={input.fields} wording={input.wording} entered={{}} onEnter={nothing} zone="UTC" state="untouched" onSave={nothing} onSubmit={nothing} tab={d.fields[0]!.tab} />);
      expect(s.one(`[data-field="${id}"] label, [data-field="${id}"] legend`).textContent, id).toContain('Method');
      expect(s.all(`[id="${id}-error"]`), id).toEqual([]);
    }
  });
  it('a field named constructor with no wording, no error and nothing entered reads as plain and empty', () => {
    const props: ScreenRendererProps = { ...LIST, definition: { ...LIST.definition, fields: [{ fieldId: 'constructor', tab: 'rows', order: 1, label: 'Name' }] }, fields: [{ id: 'constructor', kind: 'short_text', required: true }], entered: {} };
    const s = mount(<ScreenRenderer {...props} />);
    expect(s.one<HTMLInputElement>('[id="constructor"]').value).toBe('');
    expect(s.all('[data-error-list] a')).toEqual([]);
    expect(s.one('[data-submit-reason]').textContent).toBe('Submit is off: "Name" is not filled in');
    focus(s.one('[id="constructor"]'));
  });
});
