import { describe, expect, it, vi } from 'vitest';
import { asWords, checkScreen, Refused, ScreenRenderer, standardWidget, tabMarks, WIDGETS, type Entered, type ScreenDefinition, type ScreenRendererProps, type TemplateField } from '../src';
import { before, click, markup, mount, type } from './helpers';

const few = (n: number) => Array.from({ length: n }, (_, i) => ({ value: `v${i + 1}`, label: `Choice ${i + 1}` }));

/** Two made-up templates with different fields, to show nothing is written for one of them. */
const FIELDS_ONE: TemplateField[] = [
  { id: 'title', kind: 'short_text', required: true, limit: 80 },
  { id: 'summary', kind: 'long_text' },
  { id: 'amount', kind: 'number', unit: 'units', min: 1, max: 100 },
  { id: 'starts', kind: 'date' },
  { id: 'opens', kind: 'time' },
  { id: 'level', kind: 'one_of', required: true, choices: few(3) },
  { id: 'area', kind: 'one_of', choices: few(7) },
  { id: 'place', kind: 'one_of', choices: few(14) },
  { id: 'covers', kind: 'several_of', choices: few(4) },
  { id: 'tags', kind: 'several_of', choices: few(14) },
  { id: 'checked', kind: 'yes_no' },
  { id: 'contact', kind: 'record', parts: [{ id: 'role', kind: 'short_text' }, { id: 'hours', kind: 'number', unit: 'hours' }] },
  { id: 'steps', kind: 'list', parts: [{ id: 'step', kind: 'short_text', required: true }, { id: 'needs', kind: 'one_of', choices: few(3) }] },
  { id: 'papers', kind: 'document' },
  { id: 'based_on', kind: 'reference' },
];
const DEF_ONE: ScreenDefinition = {
  template: { key: 'template-one', version: 2 }, screen: 'sme_task', version: 3, isDefault: false, approved: { by: 'Example Admin', at: '2026-12-12T09:00:00Z' }, title: 'Task one',
  tabs: [{ id: 'basics', label: 'Basics', line: 'Say what this is.' }, { id: 'choices', label: 'Choices', line: 'Choose what applies.' }, { id: 'more', label: 'More', line: 'Add the rest.' }],
  fields: [
    { fieldId: 'title', tab: 'basics', order: 1, label: 'Title', help: 'A few words.', examples: ['Example title'] },
    { fieldId: 'summary', tab: 'basics', order: 2, label: 'Summary' },
    { fieldId: 'amount', tab: 'basics', order: 3, label: 'Amount' },
    { fieldId: 'starts', tab: 'basics', order: 4, label: 'Starts on' },
    { fieldId: 'opens', tab: 'basics', order: 5, label: 'Opens at' },
    { fieldId: 'contact', tab: 'basics', order: 6, label: 'Who to ask', parts: { role: { label: 'Role' }, hours: { label: 'Hours' } } },
    { fieldId: 'level', tab: 'choices', order: 1, label: 'Level' },
    { fieldId: 'area', tab: 'choices', order: 2, label: 'Area' },
    { fieldId: 'place', tab: 'choices', order: 3, label: 'Place' },
    { fieldId: 'covers', tab: 'choices', order: 4, label: 'Covers' },
    { fieldId: 'tags', tab: 'choices', order: 5, label: 'Tags' },
    { fieldId: 'checked', tab: 'choices', order: 6, label: 'I have read the reference' },
    { fieldId: 'steps', tab: 'more', order: 1, label: 'Steps', parts: { step: { label: 'Step' }, needs: { label: 'Needs first' } } },
    { fieldId: 'papers', tab: 'more', order: 2, label: 'Papers' },
    { fieldId: 'based_on', tab: 'more', order: 3, label: 'Based on' },
  ],
};
const FIELDS_TWO: TemplateField[] = [{ id: 'name', kind: 'short_text', required: true }, { id: 'zone', kind: 'one_of', required: true, choices: few(8) }, { id: 'limit', kind: 'number', unit: 'units' }];
const DEF_TWO: ScreenDefinition = {
  template: { key: 'template-two', version: 1 }, screen: 'project_setup', version: 1, isDefault: true, title: 'Setup two',
  tabs: [{ id: 'about', label: 'About', line: 'Tell us about it.' }, { id: 'limits', label: 'Limits', line: 'Set the limits.' }],
  fields: [{ fieldId: 'name', tab: 'about', order: 1, label: 'Name' }, { fieldId: 'zone', tab: 'about', order: 2, label: 'Zone' }, { fieldId: 'limit', tab: 'limits', order: 1, label: 'Limit' }],
};
const ENTERED: Entered = { title: 'Example title', level: 'v2', covers: ['v1'], steps: [{ step: 'Do the first thing', needs: 'v1' }], contact: { role: 'Reviewer', hours: '4' } };
const props = (extra: Partial<ScreenRendererProps> = {}): ScreenRendererProps => ({ definition: DEF_ONE, fields: FIELDS_ONE, entered: ENTERED, onEnter: () => undefined, zone: 'Asia/Kolkata', state: 'unsaved', onSave: () => undefined, onSubmit: () => undefined, ...extra });
const screen = (extra: Partial<ScreenRendererProps> = {}) => <ScreenRenderer {...props(extra)} />;
const tabs = ['basics', 'choices', 'more'];

describe('REQ-C13 one renderer draws a screen from a stored definition', () => {
  it('the same definition gives the same screen every time', () => {
    for (const tab of tabs) {
      const first = markup(screen({ tab }));
      expect(markup(screen({ tab }))).toBe(first);
      expect(markup(<ScreenRenderer {...structuredClone({ definition: DEF_ONE, fields: FIELDS_ONE, entered: ENTERED })} onEnter={() => undefined} zone="Asia/Kolkata" state="unsaved" onSave={() => undefined} onSubmit={() => undefined} tab={tab} />)).toBe(first);
      expect(first.length).toBeGreaterThan(500);
    }
  });

  it('the order the fields are listed in does not matter; their stated order does', () => {
    const shuffled = { ...DEF_ONE, fields: [...DEF_ONE.fields].reverse() };
    for (const tab of tabs) expect(markup(screen({ definition: shuffled, tab }))).toBe(markup(screen({ tab })));
  });

  it('draws each field with the control its kind decides, with its label, help and example from the definition', () => {
    const basics = mount(screen({ tab: 'basics' }));
    expect(basics.all('[data-field]').map((f) => f.getAttribute('data-field'))).toEqual(['title', 'summary', 'amount', 'starts', 'opens', 'contact', 'contact.role', 'contact.hours']);
    expect(basics.one('[data-field="title"] label').textContent).toContain('Title');
    expect(basics.one('#title-help').textContent).toBe('A few words.');
    expect(basics.one<HTMLInputElement>('#title').placeholder).toBe('Example title');
    expect(basics.one<HTMLInputElement>('#title').value).toBe('Example title');
    expect(basics.one('[data-field="opens"] [data-zone]').textContent).toBe('Asia/Kolkata');
    expect(basics.one('fieldset[data-field="contact"] legend').textContent).toBe('Who to ask');
    expect(basics.one<HTMLInputElement>('[id="contact.role"]').value).toBe('Reviewer');
    const choices = mount(screen({ tab: 'choices' }));
    expect(choices.all('[data-control]').map((c) => c.getAttribute('data-control'))).toEqual(['choice_radio', 'pick_list', 'searchable_pick_list', 'multi_choice', 'searchable_multi_pick', 'yes_no']);
    const more = mount(screen({ tab: 'more' }));
    expect(more.one('[data-widget="table-with-row-form"]')).toBeTruthy();
    expect(more.one('[data-widget="document-library"]')).toBeTruthy();
    expect(more.one('[data-widget="pick-from-list"]')).toBeTruthy();
  });

  it('works unchanged for a different template and screen (nothing is written for one)', () => {
    const s = mount(screen({ definition: DEF_TWO, fields: FIELDS_TWO, entered: {} }));
    expect(s.one('[data-renderer]').getAttribute('data-screen')).toBe('project_setup');
    expect(s.all('[role="tab"]').map((t) => t.getAttribute('data-tab'))).toEqual(['about', 'limits']);
    expect(s.all('[data-control]').map((c) => c.getAttribute('data-control'))).toEqual(['text_box', 'pick_list']);
  });

  it('what a person enters is handed back against the field\'s id, so moving a field loses nothing', () => {
    const enter = vi.fn();
    const moved = { ...DEF_ONE, fields: DEF_ONE.fields.map((f) => (f.fieldId === 'title' ? { ...f, tab: 'choices', order: 99 } : f)) };
    const s = mount(screen({ definition: moved, tab: 'choices', onEnter: enter }));
    expect(s.one<HTMLInputElement>('#title').value).toBe('Example title');
    type(s.one('#title'), 'A new title');
    expect(enter).toHaveBeenCalledWith('title', 'A new title');
  });

  it('a project\'s own wording replaces the label, help and example, and nothing else', () => {
    const s = mount(screen({ tab: 'basics', wording: { title: { label: 'Heading', help: 'This project\'s help.', placeholder: 'This project\'s example' } } }));
    expect(s.one('[data-field="title"] label').textContent).toContain('Heading');
    expect(s.one('#title-help').textContent).toBe('This project\'s help.');
    expect(s.one<HTMLInputElement>('#title').placeholder).toBe('This project\'s example');
    expect(s.one<HTMLInputElement>('#title').required).toBe(true);
  });

  it('a list of values is edited through the Table with row form, and handed back by field id', () => {
    const enter = vi.fn();
    const s = mount(screen({ tab: 'more', onEnter: enter }));
    expect(s.all('[data-desktop-form="table"] tbody tr').map((r) => r.querySelector('th')?.textContent)).toEqual(['Do the first thing']);
    expect(s.one('[data-desktop-form="table"] tbody td').textContent).toBe('Choice 1');
    click(s.one('[data-action="main"]'));
    expect(s.one<HTMLButtonElement>('[data-action="keep-row"]').disabled).toBe(true);
    expect(s.text()).toContain('Keep is off: Step is required.');
    type(s.one('[id="steps.step"]'), 'Do the second thing');
    click(s.one('[data-action="keep-row"]'));
    expect(enter).toHaveBeenCalledWith('steps', [{ step: 'Do the first thing', needs: 'v1' }, { step: 'Do the second thing' }]);
  });
});

describe('REQ-C03 a dynamic screen uses the seventeen standard widgets and nothing else', () => {
  it('there are seventeen', () => {
    expect(WIDGETS).toHaveLength(17);
    expect(new Set(WIDGETS).size).toBe(17);
  });
  it('refuses an unknown widget', () => {
    for (const name of WIDGETS) expect(standardWidget(name)).toBe(name);
    for (const name of ['carousel', 'accordion', 'wizard', 'json_editor', '']) {
      expect(() => standardWidget(name)).toThrow(Refused);
      expect(() => standardWidget(name)).toThrow(/not one of the seventeen standard widgets/);
    }
  });
  it('refuses a definition that names a widget, known or not: the kind decides', () => {
    for (const widget of ['carousel', 'table']) {
      const named = { ...DEF_ONE, fields: DEF_ONE.fields.map((f) => (f.fieldId === 'title' ? { ...f, widget } : f)) } as ScreenDefinition;
      expect(checkScreen(named, FIELDS_ONE).join(' ')).toContain(`the definition names the widget "${widget}"`);
      const s = mount(screen({ definition: named }));
      expect(s.one('[data-widget="message"]').textContent).toContain('This screen cannot be drawn');
      expect(s.all('[data-field]')).toEqual([]);
    }
  });
  it('refuses a definition that sets colours, fonts or spacing', () => {
    const styled = { ...DEF_ONE, fields: DEF_ONE.fields.map((f) => (f.fieldId === 'title' ? { ...f, colour: 'red', font: 'big' } : f)) } as ScreenDefinition;
    const why = checkScreen(styled, FIELDS_ONE).join(' ');
    expect(why).toContain('sets "colour"');
    expect(why).toContain('sets "font"');
  });
  it('everything drawn on every tab is one of the standard widgets or controls', () => {
    const known = ['tabs', 'form', 'status-pill', 'table', 'table-with-row-form', 'document-library', 'pick-from-list', 'message'];
    for (const tab of tabs) {
      const s = mount(screen({ tab }));
      for (const w of s.all('[data-widget]')) expect(known).toContain(w.getAttribute('data-widget'));
    }
  });
});

describe('REQ-C12 no raw JSON or code is ever shown; a kind no control covers is refused', () => {
  it('refuses a template field whose kind no control covers, with the reason, and draws nothing', () => {
    for (const kind of ['json', 'code', 'object']) {
      const fields = [...FIELDS_ONE, { id: 'extra', kind }];
      expect(checkScreen(DEF_ONE, fields).join(' ')).toContain(`The field "extra": The field kind "${kind}" is refused: no standard control covers it.`);
      const s = mount(screen({ fields }));
      expect(s.one('[data-refusals]').textContent).toContain('no standard control covers it');
      expect(s.all('[data-field], [data-inclusion]')).toEqual([]);
    }
  });
  it('refuses such a kind inside a record or a list too', () => {
    const fields = FIELDS_ONE.map((f) => (f.id === 'contact' ? { ...f, parts: [{ id: 'blob', kind: 'json' }] } : f));
    expect(checkScreen(DEF_ONE, fields).join(' ')).toContain('In "contact", the field "blob"');
  });
  it('a record and a list are shown as fields and rows, never as JSON, even when they hold values', () => {
    for (const tab of tabs) {
      const s = mount(screen({ tab }));
      expect(s.all('pre, code')).toEqual([]);
      for (const box of s.all<HTMLInputElement>('input, textarea')) expect(box.value).not.toMatch(/[{}[\]]|"\w+":/);
      expect(s.text()).not.toMatch(/\{"|\[\{|\[object Object\]/);
    }
    expect(asWords(FIELDS_ONE[11]!, { role: 'Reviewer', hours: '4' })).toBe('Reviewer, 4 hours');
    expect(asWords(FIELDS_ONE[12]!, [{ step: 'x' }, { step: 'y' }])).toBe('2 entries');
    expect(asWords(FIELDS_ONE[8]!, ['v1', 'v3'])).toBe('Choice 1, Choice 3');
    expect(asWords(FIELDS_ONE[3]!, '2026-12-12')).toBe('12 Dec 2026');
  });
});

describe('the fit check (guidelines section 3) the renderer makes before drawing', () => {
  it('passes the two made-up definitions', () => {
    expect(checkScreen(DEF_ONE, FIELDS_ONE)).toEqual([]);
    expect(checkScreen(DEF_TWO, FIELDS_TWO)).toEqual([]);
  });
  it('refuses a field the template does not have', () => {
    const extra = { ...DEF_ONE, fields: [...DEF_ONE.fields, { fieldId: 'ghost', tab: 'basics', order: 9, label: 'Ghost' }] };
    expect(checkScreen(extra, FIELDS_ONE)).toContain('The field "ghost" is refused: the template does not have it.');
  });
  it('refuses a screen that leaves out a required field', () => {
    const missing = { ...DEF_ONE, fields: DEF_ONE.fields.filter((f) => f.fieldId !== 'level') };
    expect(checkScreen(missing, FIELDS_ONE)).toContain('The screen is refused: the required field "level" is not on it.');
  });
  it('refuses a field without a label, placed twice, or on a tab that does not exist', () => {
    const bad = { ...DEF_ONE, fields: [...DEF_ONE.fields.map((f) => (f.fieldId === 'summary' ? { ...f, label: ' ' } : f.fieldId === 'amount' ? { ...f, tab: 'nowhere' } : f)), DEF_ONE.fields[0]!] };
    const why = checkScreen(bad, FIELDS_ONE);
    expect(why).toContain('The field "summary" is refused: it has no label.');
    expect(why).toContain('The field "amount" is refused: its tab "nowhere" is not one of the screen\'s tabs.');
    expect(why).toContain('The field "title" is refused: it is placed more than once.');
  });
  it('refuses a definition that sets a field\'s kind or required mark (they are the template\'s)', () => {
    const owns = { ...DEF_ONE, fields: DEF_ONE.fields.map((f) => (f.fieldId === 'title' ? { ...f, required: false, kind: 'long_text' } : f)) } as ScreenDefinition;
    const why = checkScreen(owns, FIELDS_ONE).join(' ');
    expect(why).toContain('sets "required", which belongs to the template');
    expect(why).toContain('sets "kind", which belongs to the template');
  });
  it('refuses project wording that changes anything other than wording', () => {
    const why = checkScreen(DEF_ONE, FIELDS_ONE, { title: { label: 'Heading', required: false } as never, ghost: { label: 'x' } }).join(' ');
    expect(why).toContain('The project wording for "title" is refused: it changes "required".');
    expect(why).toContain('The project wording for "ghost" is refused: the template does not have that field.');
  });
});

describe('the standard inclusions on every drawn screen (guidelines 6 and 10.4)', () => {
  it('REQ-C08 Save at the top and again at the bottom; Submit always shown, next to Save', () => {
    for (const tab of tabs) {
      const s = mount(screen({ tab }));
      const bars = s.all('[data-inclusion="save-submit"]');
      expect(bars.map((b) => b.getAttribute('data-place'))).toEqual(['top', 'bottom']);
      for (const bar of bars) { expect(bar.querySelector('[data-action="save"]')).toBeTruthy(); expect(bar.querySelector('[data-action="submit"]')).toBeTruthy(); }
      expect(before(bars[0]!, s.one('[data-widget="tabs"]'))).toBe(true);
      expect(before(s.one('[data-widget="tabs"]'), bars[1]!)).toBe(true);
    }
  });
  it('REQ-C08 Submit is greyed with its reason while a required field is empty or there is an error, and on once there is none', () => {
    const submit = vi.fn();
    const missing = mount(screen({ entered: { title: 'Example title' }, onSubmit: submit }));
    expect(missing.one<HTMLButtonElement>('[data-action="submit"]').disabled).toBe(true);
    expect(missing.one('[data-submit-reason]').textContent).toBe('Submit is off: "Level" is not filled in');
    const wrong = mount(screen({ errors: { title: 'Enter at least two words.' } }));
    expect(wrong.one('[data-submit-reason]').textContent).toBe('Submit is off: 1 error to fix');
    const ready = mount(screen({ onSubmit: submit }));
    expect(ready.one<HTMLButtonElement>('[data-action="submit"]').disabled).toBe(false);
    click(ready.one('[data-action="submit"]'));
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it('REQ-C10 an error is shown at the top and beside its field, and the list jumps to the field\'s tab', () => {
    const tab = vi.fn();
    const s = mount(screen({ tab: 'choices', onTab: tab, errors: { title: 'Enter at least two words.', level: 'Choose one.' } }));
    expect(s.all('[data-error-list] a').map((a) => a.textContent)).toEqual(['Title: Enter at least two words.', 'Level: Choose one.']);
    expect(before(s.one('[data-error-list]'), s.one('[data-widget="tabs"]'))).toBe(true);
    expect(s.one('#level-error').textContent).toBe('Choose one.');
    click(s.one('[data-error-list] a'));
    expect(tab).toHaveBeenCalledWith('basics');
  });
  it('REQ-C11 a screen with more than one tab uses Tabs, each marked complete, has errors or untouched', () => {
    const marks = tabMarks(DEF_ONE, FIELDS_ONE, { title: 'Example title' }, { level: 'Choose one.' });
    expect(marks.map((m) => [m.id, m.mark])).toEqual([['basics', 'complete'], ['choices', 'errors'], ['more', 'untouched']]);
    const s = mount(screen({ entered: { title: 'Example title' }, errors: { level: 'Choose one.' } }));
    expect(s.all('[role="tab"]').map((t) => t.getAttribute('data-mark'))).toEqual(['complete', 'errors', 'untouched']);
    expect(s.one('[data-tab-line]').textContent).toBe('Say what this is.');
    click(s.one('[data-tab="choices"]'));
    expect(s.one('[data-tab-line]').textContent).toBe('Choose what applies.');
  });
  it('every field on every tab has a label', () => {
    for (const tab of tabs) {
      const s = mount(screen({ tab }));
      for (const box of s.all<HTMLInputElement>('input:not([type="radio"]):not([type="checkbox"]):not([aria-hidden="true"]), textarea, select')) {
        const labelled = (box.id && s.host.querySelector(`label[for="${box.id}"]`)) || box.closest('label') || box.getAttribute('aria-label');
        expect(labelled, `${tab}: ${box.outerHTML.slice(0, 80)}`).toBeTruthy();
      }
      for (const group of s.all('fieldset')) expect(group.querySelector('legend')?.textContent).toBeTruthy();
    }
  });
  it('a value the AI filled in carries the Proposed mark until accepted', () => {
    const accept = vi.fn();
    const s = mount(screen({ tab: 'basics', proposed: ['summary'], onAccept: accept, entered: { ...ENTERED, summary: 'A proposed summary.' } }));
    expect(s.one('[data-field="summary"]').getAttribute('data-proposed')).toBe('true');
    expect(s.one('[data-field="summary"] [data-widget="status-pill"]').textContent).toBe('Proposed');
    expect(s.one('[data-field="title"]').getAttribute('data-proposed')).toBeNull();
    click(s.all('[data-field="summary"] button').find((b) => b.textContent === 'Accept')!);
    expect(accept).toHaveBeenCalledWith('summary');
  });
  it('leaving with unsaved changes asks first; with nothing unsaved it does not', () => {
    const leave = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    const s = mount(screen({ state: 'unsaved' }));
    expect(leave()).toBe(true);
    s.rerender(screen({ state: 'saved', savedAt: '14:02' }));
    expect(leave()).toBe(false);
  });
  it('REQ-F12 the drawn screen leaves room for the phone\'s fixed Save bar so it never covers the last field', () => {
    const s = mount(screen());
    expect(s.one('[data-renderer]').className).toContain('pb-24');
    expect(s.one('[data-renderer]').className).toContain('sm:pb-0');
  });
});
