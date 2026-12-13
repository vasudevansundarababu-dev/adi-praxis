import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AddSmeForm, AssignTaskForm, V4AssignScreen, V4People } from '@/components/forge/v4-assignment';
import type { AssignableData, AssignablePerson, AssignmentReadiness } from '@/lib/forge-console';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const ready: AssignmentReadiness = { setupReady: true, screenReady: true, reason: null };
const person: AssignablePerson = {
  source: 'SOURCING', sourcedPersonId: 'person', candidateId: null, firstName: 'Fixture', lastName: 'Expert', email: 'expert@example.test',
  role: 'SME', assessed: true, matchingSkills: [], reviewableTaskIds: [],
};
const data: AssignableData = {
  reviewRoute: 'SME_PM', requiredWorkers: 1, smePlacesUsed: 0, smePlacesFull: false, projectSkills: [],
  openTasks: [{ taskId: 'task', label: 'Service request', status: 'CREATED' }], reviewableTasks: [], people: [person],
};

describe('REQ-E13 common people and assignment widgets', () => {
  it('renders people as a searchable shared table, with the SME add action and shared form', () => {
    const people = renderToStaticMarkup(<V4People projectId="project" readiness={ready} people={[]} tasks={[]}
      withoutTask={{ openTasks: 1, items: [{ ...person, sourcedPersonId: 'person' }] }} />);
    expect(people).toContain('data-widget="table"');
    expect(people).toContain('data-table-search');
    expect(people).toContain('Add SME');
    expect(people).toContain('Fixture Expert');
    expect(people).toContain('Waiting for assignment');
    const add = renderToStaticMarkup(<AddSmeForm projectId="project" onAdded={() => undefined} />);
    expect(add).toContain('data-widget="form"');
    for (const field of ['firstName', 'lastName', 'email']) expect(add).toContain(`id="add-sme-${field}"`);
  });

  it('gives the reason and opens Project Setup while withholding the task action', () => {
    const readiness = { ...ready, setupReady: false, reason: 'Confirm Project Setup for the current template version before assigning a task.' };
    const render = (checks: AssignmentReadiness) => renderToStaticMarkup(<V4AssignScreen projectId="project" projectName="Fixture Project" data={{ ...data, readiness: checks }} codes={{ task: 'T01' }} />);
    const blocked = render(readiness);
    expect(blocked).toContain('data-widget="readiness-card"');
    expect(blocked).toContain('data-widget="message"');
    expect(blocked).toContain('Confirm Project Setup for the current template version');
    expect(blocked).toContain('href="/projects/project?tab=setup"');
    expect(blocked).not.toContain('data-row-action="Choose task"');
    expect(render(ready)).toContain('data-row-action="Choose task"');
  });

  it('uses a shared searchable task picker for the selected person', () => {
    const html = renderToStaticMarkup(<AssignTaskForm projectId="project" person={person} data={data} codes={{ task: 'T01' }} onAssigned={() => undefined} />);
    expect(html).toContain('Fixture Expert');
    expect(html).toContain('data-widget="pick-from-list"');
    expect(html).toContain('role="combobox"');
    expect(html).toMatch(/<button[^>]+disabled[^>]*>Assign task<\/button>/);
  });
});
