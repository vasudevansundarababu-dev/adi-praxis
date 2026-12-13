// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectDemographic } from '@praxis/shared';
import { UnassessedCriteria } from '@/components/forge/assign-screen';
import { JdRequirements } from '@/components/projects/generated-jd';
import { JdProposal, JdTextFields } from '@/components/projects/jd-proposal';
import { ProjectDemographicsEditor, ProjectDemographicsFields } from '@/components/projects/project-demographics';
import { projectDetailRows } from '@/components/projects/summary';

const criterion: ProjectDemographic = {
  id: '9b1944ca-dff8-4f9f-b0d3-918bb8434655', label: 'Sample review', requirement: 'Review a sample worksheet', required: true, kind: 'yes_no',
};

describe('G3h project creation and matching', () => {
  it('shows project-defined demographics on the project details, as frozen at submit', () => {
    const p = { demographicFilters: [], demographicsSnapshot: { attributes: [], projectCriteria: [criterion] }, projectDemographics: [] } as never;
    const rows = projectDetailRows({ ...(p as object), domainName: 'D', workflowName: 'W', templateVersion: 1, taskMode: 'AUTHORING' } as never, [], []);
    expect(rows.find(([k]) => k === 'Demographics')?.[1]).toBe('Sample review (required)');
  });

  it('binds Priority and Value kind to the saved row', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => root.render(<ProjectDemographicsFields criteria={[criterion]} onChange={() => {}} />));
    expect((host.querySelector(`[id="${criterion.id}-priority"]`) as HTMLSelectElement).value).toBe('required');
    expect((host.querySelector(`[id="${criterion.id}-kind"]`) as HTMLSelectElement).value).toBe('yes_no');
    await act(async () => root.unmount());
  });

  it('REQ-I4 shows project-level inputs and saves only when there are edits', () => {
    const fields = renderToStaticMarkup(<ProjectDemographicsFields criteria={[criterion]} onChange={() => {}} />);
    expect(fields).toContain('Add project demographic');
    expect(fields).toContain('What it asks or requires');
    expect(fields).toContain('Yes or no');
    expect(fields).toContain(criterion.requirement);
    const editor = renderToStaticMarkup(<ProjectDemographicsEditor id="project" initial={{ revision: 1, criteria: [criterion], editable: false }} />);
    expect(editor).toContain('Not assessed');
    expect(editor).not.toContain('Save demographics');
  });

  it('covers typed and AI entry independently of template skills', () => {
    const html = renderToStaticMarkup(<>
      <JdProposal source={() => ({})} onKeep={() => {}} />
      <JdTextFields value={{ title: 'Contributor', responsibilities: 'Review samples.' }} onChange={() => {}} />
      <JdRequirements jd={{ mandatorySkills: [], minExperienceYears: 0, educationLevel: '', demographicProfile: [] }} />
    </>);
    expect(html).toContain('Write with AI');
    expect(html).toContain('Responsibilities');
    expect(html).toContain('Review samples.');
    expect(html).not.toContain('Ask an Admin');
    expect(html).not.toContain('Proposed job description');
  });

  it('REQ-I4 discards without applying text and keeps edited proposed text only after Keep', async () => {
    const proposal = { proposalId: criterion.id, title: 'Proposed title', responsibilities: 'Proposed work.' };
    const fetchMock = vi.fn(async (_url: string) => ({ ok: true, status: 200, json: async () => proposal }));
    const onKeep = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const mount = document.createElement('div');
    document.body.append(mount);
    const root = createRoot(mount);
    const button = (label: string) => Array.from(mount.querySelectorAll('button')).find((node) => node.textContent === label)!;
    try {
      await act(async () => root.render(<JdProposal source={() => ({ projectDemographics: [criterion] })} onKeep={onKeep} />));
      await act(async () => button('Write with AI').click());
      expect(mount.textContent).toContain('Proposed job description');
      expect(onKeep).not.toHaveBeenCalled();
      await act(async () => button('Discard').click());
      expect(mount.textContent).not.toContain('Proposed job description');
      expect(onKeep).not.toHaveBeenCalled();

      await act(async () => button('Write with AI').click());
      const title = mount.querySelector('input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(title, 'Edited title');
        title.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => button('Keep').click());
      expect(onKeep).toHaveBeenCalledExactlyOnceWith({ ...proposal, title: 'Edited title' });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls.every(([url]) => url === '/api/v1/projects/job-description/propose')).toBe(true);
    } finally {
      await act(async () => root.unmount());
      mount.remove();
      vi.unstubAllGlobals();
    }
  });

  it('shows an unmapped criterion with a manual review state', () => {
    const html = renderToStaticMarkup(<UnassessedCriteria criteria={{
      countries: null, countryRequired: false, minYears: null, yearsRequired: false, notAssessed: [criterion],
    }} />);
    expect(html).toContain('Not assessed');
    expect(html).toContain(criterion.requirement);
  });
});
