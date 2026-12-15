import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CalibrationLabelling, CalibrationList, type CalibrationView } from '@/components/forge/calibration';
import { a11yProblems } from './a11y';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));

/** M4: the SME labels narratives for the wording judge, blind, on the standard widgets. */
const VIEW: CalibrationView = {
  id: '0f1e8a3c-1111-4222-8333-944455556666', title: 'Wording check set v1', kind: 'label', project: 'Scratch project',
  points: [{ id: 'P1', text: 'The narrative names the alert.' }, { id: 'P2', text: 'The narrative states the decision.' }],
  total: 3, labelled: 1,
  next: { itemId: 'b2c3', number: 2, narrative: 'On the alert: ALERT-1 was reviewed.' },
  done: [{ itemId: 'a1b2', number: 1, labels: { P1: true, P2: false }, via: 'screen', source: 'Missing point P2' }],
};

describe('M4 calibration screens', () => {
  it('shows one narrative with a Met / Not met choice per point, nothing chosen, and no source for it', () => {
    const html = renderToStaticMarkup(<CalibrationLabelling initial={VIEW} />);
    expect(html).toContain('Narrative 2 of 3');
    expect(html).toContain('On the alert: ALERT-1 was reviewed.');
    expect(html.match(/data-control="choice_radio"/g)?.length).toBe(2);
    expect(html).not.toMatch(/checked=""/);
    // Where an item came from shows only once it is labelled.
    expect(html).toContain('Missing point P2');
    expect(html).toContain('Export to Excel');
    expect(html).toContain('Import labels');
    expect(a11yProblems(html)).toEqual([]);
  });

  it('says when a set is finished', () => {
    const html = renderToStaticMarkup(<CalibrationLabelling initial={{ ...VIEW, next: null, labelled: 3 }} />);
    expect(html).toContain('Every narrative in this set is labelled.');
  });

  it('lists labelling work in the standard table', () => {
    const html = renderToStaticMarkup(<CalibrationList items={[{ id: VIEW.id, title: VIEW.title, kind: 'cross_check', project: 'Scratch project', total: 3, labelled: 1 }]} />);
    expect(html).toContain('Second opinion');
    expect(html).toContain('Started');
    expect(a11yProblems(html)).toEqual([]);
  });
});
