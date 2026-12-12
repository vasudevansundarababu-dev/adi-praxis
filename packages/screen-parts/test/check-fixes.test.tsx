import { describe, expect, it, vi } from 'vitest';
import { ChoiceRadio, dateProblem, DatePicker, isAnswered, isJudged, JudgementControl, numberProblem, NumberBox, ReadinessCard, ScreenRenderer, SearchablePickList, tabMarks, TextBox, type ScreenDefinition, type ScreenRendererProps, type TemplateField } from '../src';
import { blur, click, focus, key, markup, mount, settle, type } from './helpers';

/** The defects the checker (Codex) found in checkpoint 5, one block each, numbered as in the coordinator's list. */

const few = (n: number) => Array.from({ length: n }, (_, i) => ({ value: `v${i + 1}`, label: `Choice ${i + 1}` }));
const nothing = () => undefined;
const DEF: ScreenDefinition = {
  template: { key: 'example', version: 1 }, screen: 'sme_task', version: 1, isDefault: true,
  tabs: [{ id: 'one', label: 'One', line: 'Do the first thing.' }, { id: 'two', label: 'Two', line: 'Do the second thing.' }],
  fields: [
    { fieldId: 'agree', tab: 'one', order: 1, label: 'I agree' },
    { fieldId: 'level', tab: 'one', order: 2, label: 'Level' },
    { fieldId: 'steps', tab: 'one', order: 3, label: 'Steps' },
    { fieldId: 'title', tab: 'one', order: 4, label: 'Title' },
    { fieldId: 'opens', tab: 'two', order: 1, label: 'Opens at' },
    { fieldId: 'when', tab: 'two', order: 2, label: 'When' },
    { fieldId: 'contact', tab: 'two', order: 3, label: 'Who to ask' },
    { fieldId: 'starts', tab: 'two', order: 4, label: 'Starts on' },
    { fieldId: 'amount', tab: 'two', order: 5, label: 'Amount' },
  ],
};
const FIELDS: TemplateField[] = [
  { id: 'agree', kind: 'yes_no', required: true },
  { id: 'level', kind: 'one_of', required: true, choices: few(3), defaultValue: 'v2' },
  { id: 'steps', kind: 'list', parts: [{ id: 'step', kind: 'short_text', required: true }] },
  { id: 'title', kind: 'short_text' },
  { id: 'opens', kind: 'time', required: true },
  { id: 'when', kind: 'date_time', required: true },
  { id: 'contact', kind: 'record', parts: [{ id: 'role', kind: 'short_text', required: true }, { id: 'hours', kind: 'number' }] },
  { id: 'starts', kind: 'date', earliest: '2026-01-01', latest: '2026-12-31' },
  { id: 'amount', kind: 'number', min: 1, max: 100 },
];
const props = (extra: Partial<ScreenRendererProps> = {}): ScreenRendererProps => ({ definition: DEF, fields: FIELDS, entered: {}, onEnter: nothing, zone: 'Asia/Kolkata', state: 'unsaved', onSave: nothing, onSubmit: nothing, ...extra });
const byId = (id: string) => FIELDS.find((f) => f.id === id)!;

describe('1. a yes or no answered No is an answer', () => {
  it('false counts as answered; nothing at all does not', () => {
    expect(isAnswered(byId('agree'), false)).toBe(true);
    expect(isAnswered(byId('agree'), true)).toBe(true);
    expect(isAnswered(byId('agree'), undefined)).toBe(false);
  });
  it('a required yes or no answered No does not hold Submit back', () => {
    const entered = { agree: false, opens: { time: '09:00', zone: 'Asia/Kolkata' }, when: { date: '2026-12-12', time: '09:00', zone: 'Asia/Kolkata' } };
    const s = mount(<ScreenRenderer {...props({ entered })} />);
    expect(s.one<HTMLButtonElement>('[data-action="submit"]').disabled).toBe(false);
    expect(tabMarks(DEF, FIELDS, entered)[0]!.mark).toBe('complete');
  });
});

describe('2. a radio group\'s default counts as chosen', () => {
  it('the default shows as chosen and the required check counts it', () => {
    expect(isAnswered(byId('level'), undefined)).toBe(true);
    const s = mount(<ScreenRenderer {...props({ entered: { agree: true } })} />);
    expect(s.all<HTMLInputElement>('[data-field="level"] input').filter((r) => r.checked).map((r) => r.value)).toEqual(['v2']);
    expect(s.text()).not.toContain('"Level" is not filled in');
  });
  it('without a default, an untouched radio group is not answered', () => {
    expect(isAnswered({ ...byId('level'), defaultValue: undefined }, undefined)).toBe(false);
  });
});

describe('3. fields appear in the order the definition asks, across kinds', () => {
  it('a list placed between two simple fields stays between them', () => {
    const s = mount(<ScreenRenderer {...props()} />);
    const order = s.all('[data-field]').map((f) => f.getAttribute('data-field')).filter((f) => !f!.includes('.'));
    expect(order).toEqual(['agree', 'level', 'steps', 'title']);
  });
  it('on the second tab the record sits third, as placed', () => {
    const s = mount(<ScreenRenderer {...props({ tab: 'two' })} />);
    expect(s.all('[data-field]').map((f) => f.getAttribute('data-field')).filter((f) => !f!.includes('.'))).toEqual(['opens', 'when', 'contact', 'starts', 'amount']);
  });
});

describe('4. a time always carries its zone, and a date with time needs both', () => {
  it('a time is handed back with the zone', () => {
    const enter = vi.fn();
    const s = mount(<ScreenRenderer {...props({ tab: 'two', onEnter: enter })} />);
    type(s.one('#opens'), '14:02');
    expect(enter).toHaveBeenCalledWith('opens', { time: '14:02', zone: 'Asia/Kolkata' });
  });
  it('a date with time is handed back with the zone, and counts only with both parts', () => {
    const enter = vi.fn();
    const s = mount(<ScreenRenderer {...props({ tab: 'two', onEnter: enter, entered: { when: { date: '2026-12-12', time: '', zone: 'Asia/Kolkata' } } })} />);
    type(s.one('[id="when.time"]'), '09:30');
    expect(enter).toHaveBeenLastCalledWith('when', { date: '2026-12-12', time: '09:30', zone: 'Asia/Kolkata' });
    expect(isAnswered(byId('when'), { date: '2026-12-12', time: '', zone: 'Asia/Kolkata' })).toBe(false);
    expect(isAnswered(byId('when'), { date: '', time: '09:30', zone: 'Asia/Kolkata' })).toBe(false);
    expect(isAnswered(byId('when'), { date: '2026-12-12', time: '09:30', zone: 'Asia/Kolkata' })).toBe(true);
    expect(s.one('[data-field="when"] [role="alert"]').textContent).toBe('Give the time as well as the date.');
  });
  it('a time stored without its zone is not an answer', () => {
    expect(isAnswered(byId('opens'), '14:02')).toBe(false);
  });
});

describe('5. a typed date or number that cannot stand shows its error, beside the field and in the list at the top', () => {
  it('a date outside the earliest and latest is an error', () => {
    expect(dateProblem('2025-12-31', '2026-01-01', '2026-12-31')).toBe('31 Dec 2025 is before the earliest date allowed, 01 Jan 2026.');
    expect(dateProblem('2027-01-01', '2026-01-01', '2026-12-31')).toBe('01 Jan 2027 is after the latest date allowed, 31 Dec 2026.');
    expect(dateProblem('2026-06-01', '2026-01-01', '2026-12-31')).toBeNull();
    const s = mount(<DatePicker id="d" label="Starts on" earliest="2026-01-01" latest="2026-12-31" value="2027-03-01" onChange={nothing} />);
    expect(s.one('[role="alert"]').textContent).toBe('01 Mar 2027 is after the latest date allowed, 31 Dec 2026.');
  });
  it('a date that cannot be read reaches the list at the top', async () => {
    const s = mount(<ScreenRenderer {...props({ tab: 'two' })} />);
    type(s.one('#starts'), 'someday');
    blur(s.one('#starts'));
    await settle();
    expect(s.all('[data-error-list] a').map((a) => a.textContent)).toContain('Starts on: "someday" is not a date. Enter it like 12 Dec 2026.');
    expect(s.one<HTMLButtonElement>('[data-action="submit"]').disabled).toBe(true);
  });
  it('a number: a bare minus, a lone point and an out-of-range value are errors; a mixed paste is not taken and says so', async () => {
    expect(numberProblem('-')).toMatch(/not a whole number yet/);
    expect(numberProblem('4.', { decimals: true })).toMatch(/not a number yet/);
    expect(numberProblem('500', { min: 1, max: 100 })).toBe('500 is outside what is allowed. Between 1 and 100.');
    expect(numberProblem('50', { min: 1, max: 100 })).toBeNull();
    const change = vi.fn();
    const s = mount(<NumberBox id="n" label="Amount" value="12" onChange={change} />);
    type(s.one('input'), '12ab34');
    expect(change).not.toHaveBeenCalled();
    expect(s.one('[role="alert"]').textContent).toBe('"12ab34" was not entered: it is not a number. Nothing was changed.');
    const r = mount(<ScreenRenderer {...props({ tab: 'two', entered: { amount: '500' } })} />);
    await settle();
    expect(r.all('[data-error-list] a').map((a) => a.textContent)).toContain('Amount: 500 is outside what is allowed. Between 1 and 100.');
  });
});

describe('6. the searchable pick list works by touch, keyboard and assistive technology', () => {
  it('an ordinary press (click) on a choice chooses it; there is no mouse-only path', () => {
    const change = vi.fn();
    const s = mount(<SearchablePickList id="s" label="Place" choices={few(12)} value={[]} onChange={change} />);
    focus(s.one('input'));
    click(s.all('[role="option"]')[3]!);
    expect(change).toHaveBeenCalledWith(['v4']);
    expect(s.host.innerHTML).not.toMatch(/onmousedown/i);
  });
  it('the list stays open while a choice is being pressed, and closes when focus leaves the control', () => {
    const s = mount(<><SearchablePickList id="s" label="Place" choices={few(12)} value={[]} onChange={nothing} /><button type="button" id="elsewhere">Elsewhere</button></>);
    focus(s.one('input'));
    expect(s.all('[role="listbox"]')).toHaveLength(1);
    s.one('#elsewhere').focus();
    s.one('input').dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: s.one('#elsewhere') }));
    return settle().then(() => expect(s.all('[role="listbox"]')).toEqual([]));
  });
  it('a chip\'s Remove is a full-size touch target on a phone', () => {
    const s = mount(<SearchablePickList id="s" several label="Tags" choices={few(12)} value={['v3']} onChange={nothing} />);
    expect(s.one('button[aria-label="Remove Choice 3"]').className).toMatch(/(^| )size-11( |$)/);
  });
  it('the keyboard still works: arrows and Enter', () => {
    const change = vi.fn();
    const s = mount(<SearchablePickList id="s" label="Place" choices={few(12)} value={[]} onChange={change} />);
    focus(s.one('input'));
    key(s.one('input'), 'ArrowDown');
    key(s.one('input'), 'Enter');
    expect(change).toHaveBeenCalledWith(['v2']);
  });
});

describe('7. only Correct, Change with its replacement, or Exclude with its reason count as judged', () => {
  it('the rule', () => {
    expect(isJudged({ choice: 'correct', reason: '' })).toBe(true);
    expect(isJudged({ choice: 'change', reason: '' })).toBe(false);
    expect(isJudged({ choice: 'change', reason: '' }, { replacementGiven: true })).toBe(true);
    expect(isJudged({ choice: 'exclude', reason: '' })).toBe(false);
    expect(isJudged({ choice: 'exclude', reason: 'It names a real person.' })).toBe(true);
    expect(isJudged({ choice: 'maybe', reason: 'anything' })).toBe(false);
    expect(isJudged({ choice: '', reason: '' })).toBe(false);
  });
  it('on the screen: Change is not judged until the replacement exists, and says why', () => {
    const widget = (replacementGiven: boolean) => <JudgementControl id="j" what="Step 2" value="Check" source="Page 3" judgement={{ choice: 'change', reason: '' }} onJudge={nothing} replacementGiven={replacementGiven} changeField={<TextBox id="c" label="Step 2" value="" onChange={nothing} />} />;
    const s = mount(widget(false));
    expect(s.one('[data-widget="judgement"]').getAttribute('data-judged')).toBe('false');
    expect(s.one('[data-not-judged-why]').textContent).toBe('Change does not count until you give the value to use in its place.');
    s.rerender(widget(true));
    expect(s.one('[data-widget="judgement"]').getAttribute('data-judged')).toBe('true');
  });
});

describe('10. lists, records and documents carry the Proposed mark, the error and the greyed reason like any control', () => {
  const docs = { ...DEF, fields: [...DEF.fields, { fieldId: 'papers', tab: 'one', order: 5, label: 'Papers' }] };
  const fields = [...FIELDS, { id: 'papers', kind: 'document' }];
  it.each([['steps', 'one'], ['contact', 'two'], ['papers', 'one']])('%s', (id, tab) => {
    const accept = vi.fn();
    const s = mount(<ScreenRenderer {...props({ definition: docs, fields, tab, proposed: [id], onAccept: accept, errors: { [id]: 'Something here needs fixing.' }, offReasons: { [id]: 'Off until the task is assigned to you.' } })} />);
    const shell = s.one(`fieldset[data-field="${id}"]`);
    expect(shell.querySelector('legend')?.textContent).toContain(DEF.fields.find((f) => f.fieldId === id)?.label ?? 'Papers');
    expect(shell.querySelector('[data-widget="status-pill"]')?.textContent).toBe('Proposed');
    expect(shell.querySelector(`#${id}-error`)?.textContent).toBe('Something here needs fixing.');
    expect(shell.querySelector(`#${id}-reason`)?.textContent).toBe('Off until the task is assigned to you.');
    expect((shell as HTMLFieldSetElement).disabled).toBe(true);
    expect(shell.querySelector('[data-action="main"]')).toBeNull();
  });
});

describe('11. a link in the error list reaches its field, on another tab and inside a composite field', () => {
  it('opens the field\'s tab and puts focus in it', async () => {
    const s = mount(<ScreenRenderer {...props({ errors: { starts: 'Choose a date.' } })} />);
    expect(s.one('[role="tab"][aria-selected="true"]').getAttribute('data-tab')).toBe('one');
    click(s.one('[data-error-list] a'));
    await settle();
    expect(s.one('[role="tab"][aria-selected="true"]').getAttribute('data-tab')).toBe('two');
    expect(document.activeElement?.id).toBe('starts');
  });
  it('reaches a part of a record by its own id, and names the part', async () => {
    const s = mount(<ScreenRenderer {...props({ errors: { 'contact.role': 'Give the role.' } })} />);
    expect(s.one('[data-error-list] a').textContent).toBe('Who to ask · Role: Give the role.');
    click(s.one('[data-error-list] a'));
    await settle();
    expect(document.activeElement?.id).toBe('contact.role');
    expect(s.one('[id="contact.role-error"]').textContent).toBe('Give the role.');
  });
  it('the link does not jump the page by its address; it is followed by the screen', () => {
    const s = mount(<ScreenRenderer {...props({ errors: { title: 'Give a title.' } })} />);
    const e = new MouseEvent('click', { bubbles: true, cancelable: true });
    s.one('[data-error-list] a').dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});

describe('13. a readiness line with nowhere to go is not a dead link', () => {
  it('says there is nothing to open', () => {
    const s = mount(<ReadinessCard title="Readiness" lines={[{ id: 'a', label: 'Basics', done: true }, { id: 'b', label: 'Steps', done: false, href: '#b' }]} />);
    expect(s.one('[data-readiness-line="a"] [data-nothing-to-open]').textContent).toBe('Nothing to open');
    expect(s.all('[data-readiness-line="a"] a, [data-readiness-line="a"] button')).toEqual([]);
    expect(s.one('[data-readiness-line="b"] a').getAttribute('href')).toBe('#b');
  });
});

describe('help steps from the project wording are shown', () => {
  it('as a numbered list under the help', () => {
    const html = markup(<ChoiceRadio id="r" label="Level" help="Choose one." helpSteps={['Read the case.', 'Choose the level.']} choices={few(3)} value="" onChange={nothing} />);
    expect(html).toContain('<ol data-help-steps');
    expect(html).toContain('<li>Read the case.</li><li>Choose the level.</li>');
  });
});
