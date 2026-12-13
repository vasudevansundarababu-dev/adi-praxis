import { describe, expect, it } from 'vitest';
import type { C1Template } from '@praxis/screen-parts/definition';
import { carryScreen, defaultScreen, reviewDraft, screenFit } from '../src/benchmark-v3/v4-screens';
import { entryProblems, taskScreenEntries } from '../src/benchmark-v3/v4-screen-entries';

const first: C1Template = {
  template: { key: 'screen-fixture', version: 1 },
  capture: [
    { id: 'summary', kind: 'short_text', required: true },
    { id: 'details', kind: 'long_text', required: true },
    { id: 'reference_code', kind: 'short_text', required: false },
  ],
};
const setup: C1Template = {
  template: { key: 'setup-fixture', version: 1 },
  setup_needs: [
    { id: 'choices', kind: 'value', value_kind: 'one_of', choices: ['One', 'Two'] },
    { id: 'procedure', kind: 'document' },
    { id: 'operating_rule', kind: 'rule' },
    { id: 'review_queue', kind: 'queue' },
    { id: 'reviewer_role', kind: 'role' },
    { id: 'accepted_items', kind: 'accepted_document' },
  ],
};

describe('I4 definition and entry rules', () => {
  it('REQ-E02 uses the pinned C1 schema and refuses values, widgets and styling', () => {
    const definition = defaultScreen(first, 'sme_task')!;
    expect(screenFit(definition, first)).toEqual([]);
    for (const added of [{ value: 'private' }, { widget: 'text_box' }, { colour: 'blue' }]) {
      const invalid = { ...definition, fields: [{ ...definition.fields[0], ...added }, ...definition.fields.slice(1)] };
      expect(screenFit(invalid, first)).not.toEqual([]);
    }
  });

  it('REQ-E03 generates deterministic, fitting defaults from each approved setup kind', () => {
    const screen = defaultScreen(setup, 'project_setup')!;
    expect(screen).toEqual(defaultScreen(setup, 'project_setup'));
    expect(screen.tabs.map((tab) => tab.id)).toEqual(['document', 'rule', 'queue', 'role', 'accepted_document', 'value']);
    expect(screenFit(screen, setup)).toEqual([]);
    expect(defaultScreen(first, 'project_setup')).toBeNull();
  });

  it('REQ-E06 keeps surviving layout and flags only additions, removals and changed declarations', () => {
    const prior = carryScreen(first, 'sme_task')!;
    prior.definition.fields[0] = { ...prior.definition.fields[0]!, label: 'Short description', tab: 'understand' };
    prior.definition.approved = { by: { name: 'Fixture Person', email: 'reviewer@example.test' }, at: '2026-12-13T00:00:00Z' };
    const successor: C1Template = {
      template: { ...first.template, version: 2 },
      capture: [
        first.capture![0]!,
        { ...first.capture![1]!, required: false },
        { id: 'next_step', kind: 'short_text', required: false },
      ],
    };
    const next = carryScreen(successor, 'sme_task', { template: first, revision: prior })!;
    expect(next.review.filter((item) => item.changed).map((item) => item.field)).toEqual(['details', 'next_step', 'reference_code']);
    expect(next.review[0]?.inherited?.approval).toEqual(prior.definition.approved);
    expect(next.definition.fields[0]).toMatchObject({ field: 'summary', label: 'Short description', tab: 'understand' });
    expect(next.definition.approved).toBeUndefined();
    expect(screenFit(next.definition, successor)).toEqual([]);
    expect(screenFit(next.definition, first)).not.toEqual([]);
    expect(screenFit({ ...next.definition, fields: next.definition.fields.slice(1) }, successor).join(' ')).toMatch(/required field/);
  });

  it('REQ-E06 flags same-version wording and placement edits for review', () => {
    const current = carryScreen(first, 'sme_task')!;
    current.definition.approved = { by: { name: 'Fixture Person', email: 'reviewer@example.test' }, at: '2026-12-13T00:00:00Z' };
    current.review = current.definition.fields.map(({ field }) => ({ field, changed: false }));
    const draft = structuredClone(current.definition);
    const row = draft.fields[0]!;
    row.label = 'Description';
    row.tab = 'understand';
    const review = reviewDraft(current, draft);
    expect(review.filter((item) => item.changed).map((item) => item.field)).toEqual(['summary']);
    expect(review[1]?.inherited?.approval).toEqual(current.definition.approved);
  });

  it('REQ-E07 validates nested field IDs and keeps entries when a field moves', () => {
    const template = { ...first, capture: [...first.capture!, {
      id: 'record', kind: 'record', required: false, parts: [{ id: 'count', kind: 'number', required: true }],
    }] };
    const original = defaultScreen(template, 'sme_task')!;
    const moved = { ...original, version: 2, fields: original.fields.map((field) =>
      field.field === 'summary' ? { ...field, tab: 'understand', order: 1 } : field) };
    const saved = { summary: 'Work summary', record: { count: '4' } };
    expect(entryProblems(template.capture, saved)).toEqual([]);
    expect(entryProblems(template.capture, { ...saved, record: { ghost: '4' } })).toHaveLength(1);
    expect(screenFit(moved, template)).toEqual([]);
    expect(taskScreenEntries(JSON.parse(JSON.stringify({ screenEntries: saved })))).toEqual(saved);
  });
});
