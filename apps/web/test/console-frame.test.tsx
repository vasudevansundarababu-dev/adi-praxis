import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ConsoleLayout from '@/app/(console)/layout';
import PaymentsLayout from '@/app/(console)/payments/layout';
import SkillsPage from '@/app/(console)/skills/page';
import { navFor } from '@/lib/nav';

const fixture = vi.hoisted(() => ({
  location: '/',
  user: { name: 'Fixture PM', roles: ['PM'], workspaceName: 'Fixture Workspace', mustChangePassword: false },
  newFlow: true,
  apiGet: vi.fn(),
}));
vi.mock('next/navigation', () => ({ usePathname: () => fixture.location, redirect: vi.fn() }));
vi.mock('@praxis/shared/brand/praxis-mark-512.png', () => ({ default: { src: '/fixture-shield.png', width: 30, height: 30 } }));
vi.mock('@praxis/screen-parts/assets/skills-character.webp', () => ({ default: { src: '/fixture-skills.webp' } }));
vi.mock('@/lib/api', () => ({ getCurrentUser: () => fixture.user, newFlowOn: () => fixture.newFlow, apiGet: fixture.apiGet }));
vi.mock('@/components/support/support-bot', () => ({ SupportBot: () => <button>Help</button> }));

const root = path.resolve(import.meta.dirname, '../app/(console)');
const files = readdirSync(root, { recursive: true }).map(String);
const pages = files.filter((name) => path.basename(name) === 'page.tsx').map((file) => ({
  file,
  url: '/' + path.dirname(file).replace(/^\.$/, '').replace(/\[[^\]]+\]/g, 'fixture'),
}));

async function render(pathname: string, content: React.ReactNode) {
  fixture.location = pathname;
  return renderToStaticMarkup(await ConsoleLayout({ children: content }));
}

describe('REQ-E13 Authoring console frame', () => {
  beforeEach(() => {
    fixture.user.roles = ['PM'];
    fixture.newFlow = true;
    fixture.apiGet.mockResolvedValue({ status: 200, data: { items: [] } });
  });

  it('every route inherits the signed-in layout', () => {
    expect(pages.length).toBeGreaterThan(40);
    expect(files.filter((name) => path.basename(name) === 'layout.tsx').sort()).toEqual(['layout.tsx', 'payments/layout.tsx']);
  });

  it.each(pages)('renders one shared header for $url', async ({ url, file }) => {
    // Exercise the real layout with isolated route content; page tests supply their own data.
    const page = readFileSync(path.join(root, file), 'utf8');
    expect(page).not.toMatch(/<(?:header|main)\b|<PageFrame\b/);
    let content = url === '/skills' ? <SkillsPage /> : <h1>{url}</h1>;
    if (url.startsWith('/payments')) content = await PaymentsLayout({ children: content });
    const html = await render(url, content);
    expect(html.match(/<header\b/g)).toHaveLength(1);
    expect(html.match(/<main\b/g)).toHaveLength(1);
    expect(html).toContain('data-frame-part="top-menu"');
    expect(html).toContain('Fixture PM');
    expect(html).toContain('Fixture Workspace');
    expect(html).toContain('data-frame-part="skills"');
    expect(html).toContain('data-frame-part="sign-out"');
    if (url === '/skills') expect(html).toContain('data-runs-in="local"');
  });

  it.each([true, false])('keeps visible menu routes and legacy password access (new flow %s)', async (newFlow) => {
    fixture.user.roles = ['ADMIN'];
    fixture.newFlow = newFlow;
    vi.stubEnv('CONSOLE_AUTH_MODE', '');
    try {
      const html = await render('/templates/fixture/screens', <h1>Template screens</h1>);
      for (const { href } of navFor(['ADMIN'], undefined, newFlow)) {
        expect(html).toContain(`href="${href}"`);
      }
      expect(html).toContain('href="/templates" aria-current="page"');
      expect(html).toContain('href="/change-password"');
      expect(html).toContain('Dark theme');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps the inbox error and omits console password controls under single sign-in', async () => {
    vi.stubEnv('CONSOLE_AUTH_MODE', 'oidc');
    fixture.apiGet.mockResolvedValue({ status: 503, data: null });
    try {
      const html = await render('/', <h1>Home</h1>);
      expect(html).toContain('Notifications could not be loaded');
      expect(html).not.toContain('href="/change-password"');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
