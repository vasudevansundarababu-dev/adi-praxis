import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRunsIn, SkillsScreen, startSkillIfAllowed, type Skill } from '../src';
import { click, key, mount, type } from './helpers';

const SKILLS: Skill[] = [
  { id: 'a', name: 'Skill A', what: 'Does one thing.' },
  { id: 'b', name: 'Skill B', what: 'Does another thing.' },
  { id: 'c', name: 'Skill C', what: 'Does a third thing.' },
];
const screen = (runsIn: unknown, onStart = vi.fn(), skills = SKILLS) => <SkillsScreen skills={skills} runsIn={runsIn} characterSrc="/character.webp" onStart={onStart} />;

/** Every way a page can reach out. None may be touched when the product is local. */
const reach = { fetch: vi.fn(), xhr: vi.fn(), socket: vi.fn(), beacon: vi.fn(), events: vi.fn() };
beforeEach(() => {
  for (const spy of Object.values(reach)) spy.mockReset();
  vi.stubGlobal('fetch', reach.fetch);
  vi.stubGlobal('XMLHttpRequest', class { constructor() { reach.xhr(); } open() { reach.xhr(); } send() { reach.xhr(); } });
  vi.stubGlobal('WebSocket', class { constructor() { reach.socket(); } });
  vi.stubGlobal('EventSource', class { constructor() { reach.events(); } });
  Object.defineProperty(navigator, 'sendBeacon', { value: reach.beacon, configurable: true });
});
afterEach(() => vi.unstubAllGlobals());
const noCallWasMade = () => { for (const [name, spy] of Object.entries(reach)) expect(spy, name).not.toHaveBeenCalled(); };

describe('REQ-C17 the Skills screen lists all the skills, on a chat-like screen', () => {
  it('the list equals the skills available, in the same order, each with what it does', () => {
    const s = mount(screen('gcp'));
    expect(s.all('[data-skill-list] [data-skill]').map((b) => b.getAttribute('data-skill'))).toEqual(SKILLS.map((x) => x.id));
    expect(s.all('[data-skill-list] [data-skill]').map((b) => b.textContent)).toEqual(SKILLS.map((x) => `${x.name}${x.what}`));
    expect(s.text()).toContain('(3)');
    const one = mount(screen('local', vi.fn(), SKILLS.slice(0, 1)));
    expect(one.all('[data-skill]')).toHaveLength(1);
    expect(mount(screen('local', vi.fn(), [])).text()).toContain('This product has no skills yet.');
  });
  it('is a chat-like screen: a conversation, a message box and Send, with the full character image', () => {
    const s = mount(screen('gcp'));
    expect(s.one('[data-conversation]')).toBeTruthy();
    expect(s.one('textarea[data-skills-message]')).toBeTruthy();
    expect(s.one('[data-action="start-skill"]').textContent).toBe('Send');
    expect(s.one('img').getAttribute('src')).toBe('/character.webp');
    expect(s.one('img').getAttribute('alt')).toBe('The Skills character');
  });
});

describe('REQ-C18 the first check is local or GCP; when local it does nothing', () => {
  it('only the exact word "gcp" means GCP; anything else, or nothing, is local', () => {
    expect(readRunsIn('gcp')).toBe('gcp');
    for (const v of ['local', '', undefined, null, 'GCP', 'cloud', 'production', true, 1, {}]) expect(readRunsIn(v), String(v)).toBe('local');
  });

  it.each(['local', undefined, 'anything else'])('when the product says "%s": no skill can be started and no call is made', (runsIn) => {
    const start = vi.fn();
    const s = mount(screen(runsIn, start));
    expect(s.one('[data-screen="skills"]').getAttribute('data-runs-in')).toBe('local');
    expect(s.text()).toContain('This product is running on this computer, so Skills do nothing here.');
    // Every control that could start something is off, with the reason tied to it.
    for (const b of s.all<HTMLButtonElement>('[data-skill]')) { expect(b.disabled).toBe(true); expect(b.getAttribute('aria-describedby')).toBe('skills-off-why'); }
    expect(s.one<HTMLTextAreaElement>('[data-skills-message]').disabled).toBe(true);
    expect(s.one<HTMLButtonElement>('[data-action="start-skill"]').disabled).toBe(true);
    // Try everything a person could try anyway.
    for (const b of s.all('[data-skill]')) click(b);
    type(s.one('[data-skills-message]'), 'Please start');
    key(s.one('[data-skills-message]'), 'Enter');
    click(s.one('[data-action="start-skill"]'));
    s.one('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    expect(s.all('[data-skill][aria-pressed="true"]')).toEqual([]);
    expect(s.all('[data-conversation] li')).toEqual([]);
    expect(start).not.toHaveBeenCalled();
    noCallWasMade();
  });

  it('the one door a skill is started through stays shut when local, even if called directly', () => {
    const start = vi.fn();
    for (const runsIn of ['local', undefined, '', 'GCP']) expect(startSkillIfAllowed(runsIn, SKILLS[0]!, 'go', start)).toBe(false);
    expect(start).not.toHaveBeenCalled();
    noCallWasMade();
  });

  it('simply showing the screen makes no call, local or not', () => {
    mount(screen('local'));
    mount(screen('gcp'));
    noCallWasMade();
  });
});

describe('REQ-C19 in GCP the screen hands the skill on (what happens there is not built or exercised before GCP is deployed)', () => {
  it('lets a skill be chosen and hands the skill and the message to the product; the screen itself still makes no call', () => {
    const start = vi.fn();
    const s = mount(screen('gcp', start));
    expect(s.one<HTMLButtonElement>('[data-action="start-skill"]').disabled).toBe(true);
    click(s.one('[data-skill="b"]'));
    type(s.one('[data-skills-message]'), 'Set this up');
    click(s.one('[data-action="start-skill"]'));
    expect(start).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledWith(SKILLS[1], 'Set this up');
    noCallWasMade();
  });
});
