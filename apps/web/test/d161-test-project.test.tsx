import type { ProjectDto } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProjectsPage from '@/app/(console)/projects/page';
import { ForgeProjectShell } from '@/components/forge/project-shell';
import { ProjectWizard, ReviewStep, TestProjectChoice, type WizardState } from '@/components/projects/wizard';
import { project, template, text } from './helpers';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }) }));

// The server API for the projects list.
const api = vi.hoisted(() => ({ items: [] as ProjectDto[] }));
vi.mock('@/lib/api', () => ({
  apiGet: async (path: string) => (path.startsWith('/projects?') ? { status: 200, data: { items: api.items, page: 1, total: api.items.length } } : { status: 404, data: null }),
  getCurrentUser: async () => ({ id: 'u1', name: 'Pat PM', roles: ['PM'] }),
}));

beforeEach(() => {
  api.items = [];
});

const STATE: WizardState = {
  templateId: '',
  name: 'TEST UC2 US',
  description: '',
  startDate: '',
  endDate: '',
  authoringExperience: 'CLASSIC',
  reviewRoute: 'SME_PM',
  taskMode: 'AUTHORING',
  taskCount: '',
  distinctTarget: '2',
  maxPerExpert: '2',
  coverageQuotas: { cells: [], edgeCases: [] },
  tptMinutes: '60',
  hoursPerWorkerDay: '4',
  demographicFilters: [],
  jobDescriptionId: null,
  jdGenerated: true,
  testOnly: false,
};

describe('D-161: a test project is chosen on the New project screen, once, at creation', () => {
  it('before the first save: a tick box, unticked by default, that says what it does and that it is final', () => {
    const m = renderToStaticMarkup(<TestProjectChoice testOnly={false} locked={false} onChange={() => undefined} />);
    const box = (markup: string) => markup.match(/<input[^>]*name="testOnly"[^>]*>/)?.[0] ?? '';
    expect(box(m)).toContain('type="checkbox"');
    expect(box(m)).not.toContain('checked');
    expect(text(m)).toContain('This is a test project, for rehearsals and checks only.');
    expect(text(m)).toContain('the RL Gym labels them TEST and never puts them on a leaderboard.');
    expect(text(m)).toContain('You can’t change this after you save the project.');
    const ticked = renderToStaticMarkup(<TestProjectChoice testOnly locked={false} onChange={() => undefined} />);
    expect(box(ticked)).toContain('checked');
  });

  it('once saved: shown, never editable, for a test project and for a real one', () => {
    const test = text(renderToStaticMarkup(<TestProjectChoice testOnly locked onChange={() => undefined} />));
    expect(test).toContain('This is a test project, for rehearsals and checks only.');
    expect(test).toContain('This was set when the project was created and can’t be changed.');
    const real = renderToStaticMarkup(<TestProjectChoice testOnly={false} locked onChange={() => undefined} />);
    expect(real).not.toContain('type="checkbox"');
    expect(text(real)).toContain('This is not a test project: its exports count as real results.');
  });

  it('editing a saved draft opens on Basics, where the choice shows read-only', () => {
    const t = template();
    const m = renderToStaticMarkup(<ProjectWizard templates={[t]} attributes={[]} jobDescriptions={[]} project={project({ status: 'DRAFT', templateId: t.id, testOnly: true })} />);
    expect(m).toContain('data-test-project-choice');
    expect(m).not.toContain('name="testOnly"');
    expect(text(m)).toContain('This is a test project, for rehearsals and checks only.');
  });

  it('the review step lists it', () => {
    const row = (s: WizardState) => text(renderToStaticMarkup(<ReviewStep state={s} jd={null} reviewerJd={null} attributes={[]} />));
    expect(row({ ...STATE, testOnly: true })).toContain('Test project Yes: its exports are marked as test');
    expect(row(STATE)).toContain('Test project No');
  });

  it('a Test badge marks it in the project header and the projects list', async () => {
    const header = (p: ProjectDto) => renderToStaticMarkup(<ForgeProjectShell project={p} tab="dashboard" counts={{}}>{null}</ForgeProjectShell>);
    expect(header(project({ testOnly: true }))).toMatch(/data-test-project[^>]*>\s*Test\s*</);
    expect(header(project())).not.toContain('data-test-project');

    api.items = [project({ name: 'TEST UC2 US', testOnly: true }), project({ name: 'KYC Chicago' })];
    const m = renderToStaticMarkup(await ProjectsPage({ searchParams: Promise.resolve({}) }));
    const rows = m.split('<tr').filter((r) => r.includes('data-search-id'));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('data-test-project');
    expect(rows[1]).not.toContain('data-test-project');
  });
});
