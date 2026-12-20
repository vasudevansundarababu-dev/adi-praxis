import { describe, expect, it, vi } from 'vitest';
import { allowedText, ChoiceRadio, DatePicker, couldBeNumber, FileUpload, LongTextBox, numberProblem, MultiChoice, NumberBox, PickList, refuseFile, SearchablePickList, TextBox, TimeField, YesNo } from '../src';
import { before, blur, click, focus, key, markup, mount, type } from './helpers';

const few = (n: number) => Array.from({ length: n }, (_, i) => ({ value: `v${i + 1}`, label: `Choice ${i + 1}` }));
const KINDS = [{ name: 'Word', endings: ['.docx'] }, { name: 'PDF', endings: ['.pdf'] }];
const nothing = () => undefined;

/** One of each control, with the same standard props, so the rules true for every control are tested on every control. */
const each = (extra: Record<string, unknown> = {}) => ({
  text_box: <TextBox id="f" label="Field label" help="Help line" value="abc" onChange={nothing} {...extra} />,
  long_text_box: <LongTextBox id="f" label="Field label" help="Help line" value="abc" onChange={nothing} {...extra} />,
  number_box: <NumberBox id="f" label="Field label" help="Help line" value="12" onChange={nothing} {...extra} />,
  choice_radio: <ChoiceRadio id="f" label="Field label" help="Help line" choices={few(3)} value="" onChange={nothing} {...extra} />,
  multi_choice: <MultiChoice id="f" label="Field label" help="Help line" choices={few(3)} value={[]} onChange={nothing} {...extra} />,
  yes_no: <YesNo id="f" label="Field label" help="Help line" value={false} onChange={nothing} {...extra} />,
  pick_list: <PickList id="f" label="Field label" help="Help line" choices={few(7)} value="" onChange={nothing} {...extra} />,
  searchable_pick_list: <SearchablePickList id="f" label="Field label" help="Help line" choices={few(12)} value={[]} onChange={nothing} {...extra} />,
  date_picker: <DatePicker id="f" label="Field label" help="Help line" value="2026-12-12" onChange={nothing} {...extra} />,
  time: <TimeField id="f" label="Field label" help="Help line" zone="Asia/Kolkata" value="14:02" onChange={nothing} {...extra} />,
  file_upload: <FileUpload id="f" label="Field label" help="Help line" kinds={KINDS} maxBytes={1024} value={null} onChoose={nothing} onRemove={nothing} {...extra} />,
});
const names = Object.keys(each()) as Array<keyof ReturnType<typeof each>>;
const control = (s: ReturnType<typeof mount>) => s.one('input, textarea, select');

describe('REQ-C05 every field control meets its standard', () => {
  it.each(names)('%s: the label sits above the control and help sits under the label', (name) => {
    const s = mount(each({ required: true })[name]);
    const label = s.one('label, legend');
    expect(label.textContent).toContain('Field label');
    expect(label.textContent).toContain('*');
    if (name !== 'yes_no') {
      expect(before(label, control(s))).toBe(true);
      expect(before(label, s.one('#f-help'))).toBe(true);
      expect(before(s.one('#f-help'), control(s))).toBe(true);
    }
    expect(s.one('#f-help').textContent).toBe('Help line');
  });

  it.each(names)('%s: an error shows beside the control, in words, and is tied to it', (name) => {
    const s = mount(each({ error: 'Enter a value.' })[name]);
    const error = s.one('[role="alert"]');
    expect(error.textContent).toBe('Enter a value.');
    expect(error.id).toBe('f-error');
    expect(s.one('[data-field="f"]').getAttribute('data-has-error')).toBe('true');
    expect(s.host.innerHTML).toContain('f-error');
    expect(s.all('[aria-invalid="true"], [aria-describedby*="f-error"]').length).toBeGreaterThan(0);
  });

  it.each(names)('%s: a control that cannot be used is greyed, with the reason beside it', (name) => {
    const s = mount(each({ offReason: 'Off until the task is assigned.' })[name]);
    expect(s.one('#f-reason').textContent).toBe('Off until the task is assigned.');
    const inputs = s.all<HTMLInputElement>('input, textarea, select').filter((i) => i.getAttribute('aria-hidden') !== 'true');
    expect(inputs.length).toBeGreaterThan(0);
    for (const i of inputs) expect(i.disabled).toBe(true);
  });

  it.each(names)('%s: a read-only value is shown as text, not as a greyed box', (name) => {
    const s = mount(each({ readOnly: true })[name]);
    expect(s.all('input, textarea, select')).toEqual([]);
    expect(s.one('[data-read-only]').textContent).not.toBe('');
  });

  it.each(names)('%s: a value filled in by AI carries the Proposed mark until the person accepts it', (name) => {
    const accept = vi.fn();
    const s = mount(each({ proposed: true, onAccept: accept })[name]);
    expect(s.one('[data-widget="status-pill"]').textContent).toBe('Proposed');
    expect(s.one('[data-widget="status-pill"]').getAttribute('data-look')).toBe('proposed');
    click(s.all('button').find((b) => b.textContent === 'Accept')!);
    expect(accept).toHaveBeenCalledTimes(1);
    s.rerender(each({ proposed: false })[name]);
    expect(s.all('[data-widget="status-pill"]')).toEqual([]);
  });

  it.each(names)('%s: works from the keyboard (a real control that takes focus, never a clickable picture)', (name) => {
    const s = mount(each()[name]);
    const c = control(s);
    expect(['INPUT', 'TEXTAREA', 'SELECT']).toContain(c.tagName);
    expect(c.getAttribute('tabindex')).not.toBe('-1');
    focus(c);
    expect(document.activeElement).toBe(c);
  });

  it.each(names)('%s: same height as the others, at least 44 px on a phone, 16 px text so the phone does not zoom', (name) => {
    const html = markup(each()[name]);
    expect(html).toMatch(/min-h-11/);
    expect(html).toMatch(/text-base/);
  });

  it('a placeholder is an example only, never the label', () => {
    const s = mount(<TextBox id="f" label="Title" example="Example title" value="" onChange={nothing} />);
    expect(s.one<HTMLInputElement>('input').placeholder).toBe('Example title');
    expect(s.one('label').textContent).toBe('Title');
  });

  it('a control is as wide as what goes in it: short for a number, full for a sentence', () => {
    expect(markup(<NumberBox id="n" label="N" value="1" onChange={nothing} />)).toContain('sm:w-48');
    expect(markup(<TextBox id="t" label="T" value="" onChange={nothing} />)).not.toContain('sm:w-48');
  });
});

describe('REQ-C05 each control: what it always does', () => {
  it('text box: shows the limit and trims spaces at the ends', () => {
    const change = vi.fn();
    const s = mount(<TextBox id="t" label="Title" limit={80} value="  two words  " onChange={change} />);
    expect(s.text()).toContain('13 of 80 characters');
    blur(s.one('input'));
    expect(change).toHaveBeenCalledWith('two words');
  });

  it('long text box: grows with the text up to a set height, then scrolls; shows the count against the limit', () => {
    const html = markup(<LongTextBox id="l" label="Summary" limit={400} value={'x'.repeat(71)} onChange={nothing} />);
    expect(html).toContain('71 of 400 characters');
    expect(html).toMatch(/field-sizing-content/);
    expect(html).toMatch(/max-h-64/);
    expect(html).toMatch(/overflow-y-auto/);
  });

  it('number box: unit beside it, states the range, refuses letters, never a slider', () => {
    const change = vi.fn();
    const s = mount(<NumberBox id="n" label="Amount" unit="units" min={1} max={5000} value="" onChange={change} />);
    expect(s.one('[data-unit]').textContent).toBe('units');
    expect(s.text()).toContain('Between 1 and 5,000.');
    type(s.one('input'), '12');
    expect(change).toHaveBeenLastCalledWith('12');
    expect(s.all('input[type="range"]')).toEqual([]);
    expect(couldBeNumber('-4.5', true)).toBe(true);
    expect(couldBeNumber('4.5', false)).toBe(false);
    expect(couldBeNumber('12a', false)).toBe(false);
  });

  it('choice (radio): all choices visible, one per line, nothing chosen until the person chooses', () => {
    const change = vi.fn();
    const s = mount(<ChoiceRadio id="r" label="Level" choices={few(5)} value="" onChange={change} />);
    const radios = s.all<HTMLInputElement>('input[type="radio"]');
    expect(radios).toHaveLength(5);
    expect(radios.filter((r) => r.checked)).toEqual([]);
    click(radios[2]!);
    expect(change).toHaveBeenCalledWith('v3');
  });

  it('choice and multi-choice: the whole line is tappable, not only the small circle or box', () => {
    const s = mount(<ChoiceRadio id="r" label="Level" choices={few(3)} value="" onChange={nothing} />);
    for (const radio of s.all('input[type="radio"]')) expect(radio.parentElement?.tagName).toBe('LABEL');
    const m = mount(<MultiChoice id="m" label="Covers" choices={few(3)} value={[]} onChange={nothing} />);
    for (const box of m.all('input[type="checkbox"]')) expect(box.parentElement?.tagName).toBe('LABEL');
  });

  it('multi-choice: "Select all" only when there are more than 5, and it selects all', () => {
    expect(markup(<MultiChoice id="m" label="Covers" choices={few(5)} value={[]} onChange={nothing} />)).not.toContain('Select all');
    const change = vi.fn();
    const s = mount(<MultiChoice id="m" label="Covers" choices={few(6)} value={['v2']} onChange={change} />);
    click(s.one('[data-select-all]'));
    expect(change).toHaveBeenCalledWith(['v1', 'v2', 'v3', 'v4', 'v5', 'v6']);
    click(s.all('input[type="checkbox"]')[1]!);
    expect(change).toHaveBeenLastCalledWith(['v1', 'v2']);
  });

  it('yes or no: a single checkbox whose label is a statement, never a pick list', () => {
    const change = vi.fn();
    const s = mount(<YesNo id="y" label="I have read the reference material" value={false} onChange={change} />);
    expect(s.all('input[type="checkbox"]')).toHaveLength(1);
    expect(s.all('select')).toEqual([]);
    click(s.one('input'));
    expect(change).toHaveBeenCalledWith(true);
  });

  it('pick list: shows "Select…" until chosen; choices in the stated order; the device\'s own picker', () => {
    const s = mount(<PickList id="p" label="Area" choices={few(7)} value="" onChange={nothing} />);
    const options = s.all<HTMLOptionElement>('option').map((o) => o.textContent);
    expect(options[0]).toBe('Select…');
    expect(options.slice(1)).toEqual(few(7).map((c) => c.label));
    expect(s.one('select').tagName).toBe('SELECT');
  });

  it('searchable pick list: type to search, choose with the keyboard, Escape closes', () => {
    const change = vi.fn();
    const s = mount(<SearchablePickList id="s" label="Place" choices={few(14)} value={[]} onChange={change} />);
    const box = s.one('input');
    focus(box);
    expect(s.all('[role="option"]')).toHaveLength(14);
    type(box, '12');
    expect(s.all('[role="option"]').map((o) => o.textContent)).toEqual(['Choice 12']);
    key(box, 'Enter');
    expect(change).toHaveBeenCalledWith(['v12']);
    focus(box);
    type(box, 'zzz');
    expect(s.text()).toContain("No matches for 'zzz'.");
    key(box, 'Escape');
    expect(s.all('[role="listbox"]')).toEqual([]);
  });

  it('searchable pick list for several: what is chosen is shown as removable chips', () => {
    const change = vi.fn();
    const s = mount(<SearchablePickList id="s" several label="Tags" choices={few(14)} value={['v3', 'v9']} onChange={change} />);
    expect(s.all('[data-chip]').map((c) => c.textContent?.replace('×', '').trim())).toEqual(['Choice 3', 'Choice 9']);
    click(s.one('button[aria-label="Remove Choice 3"]'));
    expect(change).toHaveBeenCalledWith(['v9']);
    const box = s.one('input[role="combobox"]');
    focus(box);
    key(box, 'ArrowDown');
    key(box, 'Enter');
    expect(change).toHaveBeenLastCalledWith(['v3', 'v9', 'v2']);
  });

  it('searchable pick list for several: "Select all" above 5 choices chooses every choice, and unticked clears them', () => {
    const one = markup(<SearchablePickList id="s" label="Place" choices={few(14)} value={[]} onChange={nothing} />);
    expect(one).not.toContain('Select all'); // one choice only: nothing to select all of
    expect(markup(<SearchablePickList id="s" several label="Tags" choices={few(5)} value={[]} onChange={nothing} />)).not.toContain('Select all');
    const change = vi.fn();
    const s = mount(<SearchablePickList id="s" several label="Tags" choices={few(100)} value={['v3']} onChange={change} />);
    const all = s.one<HTMLInputElement>('[data-select-all]');
    expect(all.checked).toBe(false);
    expect(all.parentElement?.tagName).toBe('LABEL');
    click(all);
    expect(change).toHaveBeenCalledWith(few(100).map((c) => c.value)); // every choice, in the list's order
    const full = mount(<SearchablePickList id="t" several label="Tags" choices={few(100)} value={few(100).map((c) => c.value)} onChange={change} />);
    expect(full.one<HTMLInputElement>('[data-select-all]').checked).toBe(true);
    expect(full.all('[data-chip]')).toHaveLength(100);
    click(full.one('[data-select-all]'));
    expect(change).toHaveBeenLastCalledWith([]);
    const off = mount(<SearchablePickList id="u" several label="Tags" offReason="Closed" choices={few(8)} value={[]} onChange={change} />);
    expect(off.one<HTMLInputElement>('[data-select-all]').disabled).toBe(true);
  });

  it('date picker: one box in the one format; typing a date also works; states earliest and latest; never three boxes', () => {
    const change = vi.fn();
    const s = mount(<DatePicker id="d" label="Starts on" earliest="2026-01-01" latest="2027-12-31" value="2026-12-12" onChange={change} />);
    const box = s.one<HTMLInputElement>('input[type="text"]');
    expect(box.value).toBe('12 Dec 2026');
    expect(s.all('input[type="text"]')).toHaveLength(1);
    expect(s.text()).toContain('From 01 Jan 2026 to 31 Dec 2027.');
    type(box, '1/4/2027');
    blur(box);
    expect(change).toHaveBeenCalledWith('2027-04-01');
    type(box, 'not a date');
    blur(box);
    expect(s.one('[role="alert"]').textContent).toContain('"not a date" is not a date. Enter it like 12 Dec 2026.');
    expect(s.one('button').getAttribute('aria-label')).toBe('Open the calendar for Starts on');
    expect(s.all('input[type="date"]')).toHaveLength(1);
  });

  it('time: always shown with its time zone; there is no time without one', () => {
    const s = mount(<TimeField id="t" label="Opens at" zone="Asia/Kolkata" value="09:30" onChange={nothing} />);
    expect(s.one('[data-zone]').textContent).toBe('Asia/Kolkata');
    expect(s.one('input').getAttribute('aria-describedby')).toContain('t-zone');
    expect(() => markup(<TimeField id="t" label="Opens at" zone="" value="09:30" onChange={nothing} />)).toThrow(/time zone/);
  });

  it('file upload: the allowed kinds and size are stated before choosing', () => {
    expect(allowedText(KINDS, 20 * 1024 * 1024)).toBe('Word or PDF, up to 20 MB.');
    const s = mount(<FileUpload id="u" label="Document" kinds={KINDS} maxBytes={20 * 1024 * 1024} value={null} onChoose={nothing} onRemove={nothing} />);
    expect(s.text()).toContain('Word or PDF, up to 20 MB.');
    expect(s.one<HTMLInputElement>('input[type="file"]').accept).toBe('.docx,.pdf');
  });

  it('file upload: a wrong kind or size is refused in words, never silently', () => {
    expect(refuseFile({ name: 'scan.png', size: 10 }, KINDS, 1024)).toMatch(/"scan.png" was not uploaded: it is not one of the allowed kinds/);
    expect(refuseFile({ name: 'big.pdf', size: 4096 }, KINDS, 1024)).toMatch(/the most allowed is 1 KB/);
    expect(refuseFile({ name: 'Notes.PDF', size: 10 }, KINDS, 1024)).toBeNull();
  });

  it('file upload: progress while uploading; the file name, size and Remove after', () => {
    expect(markup(<FileUpload id="u" label="Document" kinds={KINDS} maxBytes={1024} value={null} progress={40} onChoose={nothing} onRemove={nothing} />)).toContain('Uploading, 40% done');
    const remove = vi.fn();
    const s = mount(<FileUpload id="u" label="Document" kinds={KINDS} maxBytes={4096} value={{ name: 'notes.pdf', bytes: 2048 }} onChoose={nothing} onRemove={remove} />);
    expect(s.text()).toContain('notes.pdf, 2 KB');
    click(s.all('button').find((b) => b.textContent === 'Remove')!);
    expect(remove).toHaveBeenCalled();
  });
});
