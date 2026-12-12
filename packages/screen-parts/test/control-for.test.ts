import { describe, expect, it } from 'vitest';
import { controlFor, FIELD_KINDS, Refused } from '../src';

describe('REQ-C04 each kind of field always gets the same control', () => {
  it.each([
    ['short_text', 0, 'text_box'],
    ['long_text', 0, 'long_text_box'],
    ['number', 0, 'number_box'],
    ['date', 0, 'date_picker'],
    ['time', 0, 'time'],
    ['date_time', 0, 'date_picker_and_time'],
    ['yes_no', 0, 'yes_no'],
    ['list', 0, 'table_with_row_form'],
    ['record', 0, 'grouped_fields'],
    ['document', 0, 'document_library'],
    ['reference', 0, 'pick_from_list'],
    ['one_of', 2, 'choice_radio'],
    ['one_of', 5, 'choice_radio'],
    ['one_of', 6, 'pick_list'],
    ['one_of', 10, 'pick_list'],
    ['one_of', 11, 'searchable_pick_list'],
    ['one_of', 200, 'searchable_pick_list'],
    ['several_of', 1, 'multi_choice'],
    ['several_of', 10, 'multi_choice'],
    ['several_of', 11, 'searchable_multi_pick'],
  ] as const)('%s with %i choices is always %s', (kind, choices, control) => {
    expect(controlFor(kind, choices)).toBe(control);
    expect(controlFor(kind, choices)).toBe(control);
  });

  it('covers every kind a template may declare', () => {
    for (const kind of FIELD_KINDS) expect(() => controlFor(kind, 3)).not.toThrow();
  });
});

describe('REQ-C12 a kind no control covers is refused, with the reason', () => {
  it.each(['json', 'code', 'object', 'html', '', 'slider', 'Short_Text'])('refuses "%s"', (kind) => {
    expect(() => controlFor(kind)).toThrow(Refused);
    expect(() => controlFor(kind)).toThrow(/no standard control covers it/);
  });
});
