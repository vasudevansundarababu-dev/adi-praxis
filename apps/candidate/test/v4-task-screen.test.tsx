import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { GROUPS, GROUP_WORDS, type C1TemplateField } from '@praxis/screen-parts/definition';
import { V4TaskScreen, type V4TaskView } from '../components/work/v4-task-screen';

function fixture(capture: C1TemplateField[]): V4TaskView {
  const template = { key: 'fixture', version: 1 };
  return {
    id: 'fixture', studioV4: true, projectName: 'Fixture project', revision: 0, entries: {}, readOnly: false, savedAt: null,
    screen: {
      template: { template, capture }, fit: [], current: {
        definition: {
          schema_version: 'adi.utility.screen-definition.v1', template, version: 1, default: true, screen: 'sme_task',
          tabs: GROUPS.map((group) => ({ id: group, group, label: GROUP_WORDS[group], what_to_do: 'Read the guidance.' })),
          fields: capture.map((field, i) => ({ field: field.id, tab: 'author', order: i + 1, label: field.id })),
        },
      },
    },
  };
}

it('REQ-F02 renders the four ordered groups for empty and populated SME captures', () => {
  for (const capture of [[], [{ id: 'notes', required: false, kind: 'short_text' }]]) {
    const html = renderToStaticMarkup(<V4TaskScreen task={fixture(capture)} />);
    const positions = GROUPS.map((group) => html.indexOf(`data-tab="${group}"`));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  }
});

it('REQ-F05 REQ-F13 mounts the contextual help and the fixed mobile action bar in the SME frame', () => {
  const html = renderToStaticMarkup(<V4TaskScreen task={fixture([])} />);
  expect(html).toContain('data-widget="floating-help"');
  expect(html).toContain('data-help-fab');
  expect(html).toContain('data-phone-form="fixed-at-bottom"');
});

it('REQ-E10 renders project wording in the assigned SME screen', () => {
  const task = fixture([{ id: 'notes', required: false, kind: 'short_text' }]);
  const definition = task.screen.current!.definition;
  definition.fields[0]!.tab = 'understand';
  task.screen.wording = {
    schema_version: 'adi.utility.project-wording.v1', project: { id: 'fixture-project' },
    definition: { template: definition.template, screen: definition.screen, version: definition.version },
    fields: [{ field: 'notes', label: 'Bank notes', help: 'Use the bank procedure.', help_steps: ['Read the reference.'], examples: ['Example note'], placeholder: 'Enter notes here' }],
  };
  const html = renderToStaticMarkup(<V4TaskScreen task={task} />);
  expect(html).toContain('Bank notes');
  expect(html).toContain('Use the bank procedure.');
  expect(html).toContain('Read the reference.');
  expect(html).toContain('placeholder="Enter notes here"');
});
