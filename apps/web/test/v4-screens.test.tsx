import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { V4ScreenFrame, type ScreenView } from '../components/templates/v4-screens';

const template = { key: 'fixture', version: 1 };
const setup: ScreenView = {
  template: { template, setup_needs: [{ id: 'review_queue', kind: 'queue' }] },
  current: {
    definition: {
      schema_version: 'adi.utility.screen-definition.v1', template, screen: 'project_setup', version: 1, default: true,
      tabs: [{ id: 'queue', label: 'Queues', what_to_do: 'Identify the queues.' }],
      fields: [{ field: 'review_queue', tab: 'queue', order: 1, label: 'Review queue' }],
    },
    review: [],
  },
  fit: [],
};

it('REQ-E05 preview and Project Setup present the same stored revision and controls', () => {
  const preview = renderToStaticMarkup(<V4ScreenFrame view={setup} />);
  const actual = renderToStaticMarkup(<V4ScreenFrame view={setup} readOnly />);
  for (const html of [preview, actual]) {
    expect(html).toContain('data-definition-version="1"');
    expect(html).toContain('Review queue');
    expect(html).toContain('Identify the queues.');
    expect(html).toContain('data-widget="pick-from-list"');
  }
});

it('REQ-E03 REQ-E05 renders the same standard message when there are zero setup needs', () => {
  const view = { template: { template, setup_needs: [] }, current: null, fit: [] };
  const preview = renderToStaticMarkup(<V4ScreenFrame view={view} />);
  expect(preview).toEqual(renderToStaticMarkup(<V4ScreenFrame view={view} readOnly />));
  expect(preview).toContain('There is nothing to set up for this template.');
  expect(preview).toContain('data-widget="message"');
  expect(preview).not.toContain('data-renderer');
});
