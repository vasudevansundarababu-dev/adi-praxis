import { describe, expect, it, vi } from 'vitest';
import { FAMILY, newestFirst, PageFrame, StatusPill, type Notification, type PageFrameProps } from '../src';
import { before, click, mount } from './helpers';

const NOTES: Notification[] = [
  { id: 'old', text: 'An older thing', href: '#old', at: '2026-12-10T09:00:00Z', when: '10 Dec 2026' },
  { id: 'new', text: 'The newest thing', href: '#new', at: '2026-12-12T09:00:00Z', when: '12 Dec 2026' },
  { id: 'mid', text: 'A middle thing', href: '#mid', at: '2026-12-11T09:00:00Z', when: '11 Dec 2026' },
];
/** The four products, as each would supply its own name, menu and person. The frame holds none of this. */
const PRODUCTS = [
  { name: 'Studio', menu: ['Templates', 'Environments', 'Admin'], skills: true },
  { name: 'Authoring', menu: ['Home', 'Projects', 'Templates', 'People'], skills: true },
  { name: 'RL Gym', menu: ['Home', 'Projects', 'Runs', 'Admin'], skills: true },
  { name: 'SME app', menu: ['My tasks', 'My reviews', 'Help'], skills: false },
] as const;
const frame = (p: (typeof PRODUCTS)[number], extra: Partial<PageFrameProps> = {}) => (
  <PageFrame
    product={{ name: p.name, homeHref: '/home' }}
    who={{ workspace: 'example-workspace', person: 'Example Person', role: 'Admin' }}
    menu={p.menu.map((label, i) => ({ label, href: `/${i}`, current: i === 1 }))}
    notifications={NOTES}
    skills={p.skills ? { href: '/skills' } : undefined}
    signOut={{ href: '/sign-out' }}
    head={{ back: { label: 'Projects', href: '/projects' }, title: 'Page title', pill: <StatusPill look="good">Complete</StatusPill>, actions: <button type="button">Main action</button> }}
    {...extra}
  >
    <p>Content</p>
  </PageFrame>
);

describe('REQ-C02 one page frame on every page', () => {
  it.each(PRODUCTS)('as $name: branding, who and where, top menu, notifications, sign out, page head, one column', (p) => {
    const s = mount(frame(p));
    const brand = s.one('[data-frame-part="branding"] a');
    expect(brand.textContent).toBe(`${FAMILY}|${p.name}`);
    expect(brand.getAttribute('href')).toBe('/home');
    const who = s.one('[data-frame-part="who-and-where"]').textContent;
    expect(who).toBe('Workspace example-workspace · Example Person · Admin');
    expect(s.all('[data-frame-part="top-menu"] a').map((a) => a.textContent)).toEqual([...p.menu]);
    expect(s.all('[data-frame-part="top-menu"] a[aria-current="page"]').map((a) => a.textContent)).toEqual([p.menu[1]]);
    expect(s.one('[data-frame-part="notifications"]').getAttribute('aria-label')).toBe('Notifications, 3 new');
    expect(s.one('[data-notification-count]').textContent).toBe('3');
    expect(s.one('[data-frame-part="sign-out"]').textContent).toBe('Sign out');
    const head = s.one('[data-frame-part="page-head"]');
    expect(head.querySelector('a')?.textContent).toContain('Projects');
    expect(head.querySelector('h1')?.textContent).toBe('Page title');
    expect(head.querySelector('[data-widget="status-pill"]')?.textContent).toBe('Complete');
    expect(head.textContent).toContain('Main action');
    expect(s.one('main').className).toContain('mx-auto');
    expect(s.one('main').className).toContain('max-w-6xl');
    expect(s.one('[data-frame-part="content"]').textContent).toBe('Content');
  });

  it('the parts are in the same order for every product: brand, menu, notifications, then sign out far right; the head is below the bar', () => {
    const orders = PRODUCTS.map((p) => {
      const s = mount(frame(p));
      const parts = ['branding', 'top-menu', 'notifications', 'sign-out', 'page-head', 'content'].map((n) => s.one(`[data-frame-part="${n}"]`));
      for (let i = 0; i < parts.length - 1; i++) expect(before(parts[i]!, parts[i + 1]!), `${p.name} part ${i}`).toBe(true);
      expect(s.one('header').contains(s.one('[data-frame-part="page-head"]'))).toBe(false);
      return s.one('main').className;
    });
    expect(new Set(orders).size).toBe(1);
  });

  it('notifications open a list, newest first, each linking to what it is about', () => {
    expect(newestFirst(NOTES).map((n) => n.id)).toEqual(['new', 'mid', 'old']);
    const s = mount(frame(PRODUCTS[1]));
    expect(s.all('#frame-notifications')).toEqual([]);
    click(s.one('[data-frame-part="notifications"]'));
    expect(s.all('#frame-notifications a').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([['The newest thing', '#new'], ['A middle thing', '#mid'], ['An older thing', '#old']]);
  });

  it('sign out is always there and is the last thing in the bar', () => {
    const out = vi.fn();
    const s = mount(frame(PRODUCTS[0], { signOut: { onSignOut: out } }));
    const bar = s.one('[data-frame-part="notifications"]').parentElement!;
    expect(bar.lastElementChild?.getAttribute('data-frame-part')).toBe('sign-out');
    click(s.one('[data-frame-part="sign-out"]'));
    expect(out).toHaveBeenCalled();
  });

  it('REQ-F13 on a phone: brand and the person\'s name stay; the menu folds into one menu button; notifications and sign out stay one tap away', () => {
    const s = mount(frame(PRODUCTS[3]));
    expect(s.one('[data-frame-part="top-menu"]').className).toMatch(/(^| )hidden /);
    const button = s.one('[data-frame-part="menu-button"]');
    expect(button.getAttribute('data-phone-form')).toBe('menu-folds-into-one-button');
    expect(button.className).toContain('md:hidden');
    expect(s.all('#frame-phone-menu')).toEqual([]);
    click(button);
    expect(s.all('#frame-phone-menu a').map((a) => a.textContent)).toEqual(['My tasks', 'My reviews', 'Help']);
    for (const part of ['notifications', 'menu-button', 'sign-out']) expect(s.one(`[data-frame-part="${part}"]`).className).toContain('min-h-11');
    expect(s.one('[data-frame-part="sign-out"]').className).not.toMatch(/hidden/);
    expect(s.one('[data-frame-part="notifications"]').className).not.toMatch(/hidden/);
  });
});

describe('REQ-C16 the Skills icon in Studio, the RL Gym and Authoring', () => {
  it.each(PRODUCTS.filter((p) => p.skills))('$name: the orange character, in a simple flat form, next to notifications', (p) => {
    const s = mount(frame(p));
    const skills = s.one('[data-frame-part="skills"]');
    expect(skills.getAttribute('aria-label')).toBe('Skills');
    expect(skills.getAttribute('href')).toBe('/skills');
    expect(s.one('[data-frame-part="notifications"]').nextElementSibling).toBe(skills);
    const icon = skills.querySelector('svg[data-skills-icon]')!;
    expect(icon.getAttribute('class')).toContain('size-6');
    expect(icon.querySelectorAll('.fill-skills').length).toBeGreaterThan(0);
    expect(icon.querySelectorAll('linearGradient, radialGradient, filter, image').length).toBe(0);
    expect(icon.innerHTML).not.toContain('ember');
  });

  it('the SME app has no Skills icon; the purple character stays its help icon', () => {
    const s = mount(frame(PRODUCTS[3]));
    expect(s.all('[data-frame-part="skills"]')).toEqual([]);
    expect(s.all('[data-skills-icon]')).toEqual([]);
  });
});
