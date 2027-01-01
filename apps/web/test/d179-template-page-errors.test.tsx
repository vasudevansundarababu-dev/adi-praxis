import { HarborBlueprint } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import TemplatePage from '@/app/(console)/templates/[id]/page';
import { template, text } from './helpers';

/** D-179: the template page says what failed instead of "not found"; details that fail leave the page and Publish working. */
const s = vi.hoisted(() => ({
  roles: ['ADMIN'] as string[],
  template: { status: 200, data: null as unknown },
  details: { status: 200, data: null as unknown },
  notFound: new Error('NEXT_NOT_FOUND'),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => '/templates',
  useSearchParams: () => new URLSearchParams(),
  notFound: () => {
    throw s.notFound;
  },
}));
vi.mock('@/lib/mc/server', () => ({
  mcServer: {
    template: async () => s.template,
    blueprint: async () => s.details,
    versions: async () => ({ status: 200, data: { items: [] } }),
    presets: async () => ({ status: 200, data: { items: [] } }),
    directory: async () => ({ status: 500, data: null }),
  },
}));
vi.mock('@/lib/api', () => ({
  apiGet: async () => ({ status: 404, data: null }),
  getCurrentUser: async () => ({ id: 'u1', name: 'Platform Admin', roles: s.roles }),
}));

const ID = '0b7c2f4e-5d1a-4c3b-9e8f-1a2b3c4d5e6f';
const render = async () => renderToStaticMarkup(await TemplatePage({ params: Promise.resolve({ id: ID }) }));

beforeEach(() => {
  s.roles = ['ADMIN'];
  s.template = { status: 200, data: template({ id: ID, status: 'DRAFT', workflowName: 'AML UC1 · Alert Triage (L1) · US-A2 (TEST)' }) };
  s.details = { status: 200, data: { blueprint: HarborBlueprint.parse({ catalog: { skills: ['AML L1 alert triage'] } }) } };
});

describe('D-179: the template page says what failed instead of "not found"', () => {
  it('an Admin whose version details fail to load still sees the draft, its Publish button and what failed', async () => {
    s.details = { status: 500, data: null };
    const m = await render();
    expect(text(m)).toContain('AML UC1 · Alert Triage (L1) · US-A2 (TEST)');
    expect(m).toMatch(/<button[^>]*>Publish<\/button>/);
    expect(m).toContain('data-details-error="500"');
    expect(text(m)).toContain('Could not load this version’s details (500). Try again in a moment. The actions above still work.');
    expect(m).toContain(`href="/projects/new?templateId=${ID}"`);
  });

  it('a PM sees what failed and Create project, without the Admin’s actions sentence', async () => {
    s.roles = ['PM'];
    s.template = { status: 200, data: template({ id: ID, status: 'PUBLISHED' }) };
    s.details = { status: 500, data: null };
    const t = text(await render());
    expect(t).toContain('Could not load this version’s details (500). Try again in a moment.');
    expect(t).not.toContain('The actions above still work.');
    expect(t).toContain('Create project');
  });

  it('a template that is not there (404) is still "not found"', async () => {
    s.template = { status: 404, data: null };
    await expect(TemplatePage({ params: Promise.resolve({ id: ID }) })).rejects.toBe(s.notFound);
  });

  it('any other failure of the template itself says so, with its status', async () => {
    s.template = { status: 500, data: null };
    const m = await render();
    expect(m).toContain('data-template-error="500"');
    expect(text(m)).toContain('Could not load this template (500). Try again in a moment.');
  });

  it('when everything loads, the details show as before and no error does', async () => {
    const m = await render();
    expect(text(m)).toContain('AML L1 alert triage');
    expect(m).not.toContain('data-details-error');
    expect(m).not.toContain('role="alert"');
  });

  it('shows the final decisions on the read-only template detail', async () => {
    s.template = { status: 200, data: {
      ...template({ id: ID, status: 'PUBLISHED' }),
      conditionalSteps: [{ name: 'Read supplementary evidence', skipWhen: ['Return incomplete', 'Decline'] }],
    } };
    const m = text(await render());
    expect(m).toContain('Skip when the final decision is');
    expect(m).toContain('Read supplementary evidence');
    expect(m).toContain('Return incomplete, Decline');
  });
});
