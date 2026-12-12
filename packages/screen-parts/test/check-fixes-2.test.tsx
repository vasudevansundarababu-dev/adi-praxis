import { afterEach, describe, expect, it, vi } from 'vitest';
import { Chart, colourIndex, FloatingHelp, helpClearance, SeriesColourKey, SidePanel, TextBox, type ChartSpec } from '../src';
import { click, focus, key, mount, settle } from './helpers';

/** The defects the checker (Codex) found in checkpoint 5, continued. */

const CHARTS: ChartSpec[] = [
  { kind: 'bars', title: 'Amounts', data: { rows: ['Row one', 'Row two'], series: [{ name: 'Alpha', values: [1, 2] }, { name: 'Beta', values: [3, 4] }], unit: '%' } },
  { kind: 'dot_plot', title: 'Shares', data: { rows: ['Row one'], series: [{ name: 'Alpha', values: [10] }, { name: 'Beta', values: [20] }] } },
  { kind: 'scatter', title: 'Two measures', data: { points: [{ name: 'Alpha', x: 1, y: 2 }, { name: 'Beta', x: 3, y: 4 }], xLabel: 'Across', yLabel: 'Up' } },
  { kind: 'stacked_bar', title: 'Parts', data: { rows: ['Row one'], series: [{ name: 'Alpha', values: [2] }, { name: 'Beta', values: [3] }] } },
  { kind: 'heat_map', title: 'Grid', data: { rows: ['Row one'], columns: ['One', 'Two'], values: [[1, null]] } },
];

describe('8. charts: one string in each title; a value reachable by tap and by keyboard; the same name keeps the same colour', () => {
  afterEach(() => vi.restoreAllMocks());
  it.each(CHARTS.map((c) => [c.kind, c] as const))('%s: no React warning about the titles, and every title is one string', (_, spec) => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const s = mount(<Chart spec={spec} />);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('<title>'))).toEqual([]);
    for (const t of s.all('svg title')) expect(t.childNodes).toHaveLength(1);
  });
  it.each(CHARTS.map((c) => [c.kind, c] as const))('%s: every mark can be reached by the Tab key and read aloud, and its value shows in words when tapped or focused', (_, spec) => {
    const s = mount(<Chart spec={spec} />);
    const marks = s.all('[data-value]');
    expect(marks.length).toBeGreaterThan(0);
    for (const m of marks) { expect(m.getAttribute('tabindex')).toBe('0'); expect(m.getAttribute('aria-label')).toBe(m.getAttribute('data-value')); }
    expect(s.one('[data-chart-readout]').textContent).toContain('Tap a mark');
    click(marks[0]!);
    expect(s.one('[data-chart-readout]').textContent).toBe(marks[0]!.getAttribute('data-value'));
    focus(marks[marks.length - 1]!);
    expect(s.one('[data-chart-readout]').textContent).toBe(marks[marks.length - 1]!.getAttribute('data-value'));
  });
  it('the same name has the same colour in two charts that list it in different orders, given the screen\'s key', () => {
    const one: ChartSpec = { kind: 'bars', title: 'First', data: { rows: ['R'], series: [{ name: 'Alpha', values: [1] }, { name: 'Beta', values: [2] }] } };
    const two: ChartSpec = { kind: 'bars', title: 'Second', data: { rows: ['R'], series: [{ name: 'Beta', values: [2] }, { name: 'Alpha', values: [1] }] } };
    const s = mount(<SeriesColourKey names={['Alpha', 'Beta']}><Chart spec={one} /><Chart spec={two} /></SeriesColourKey>);
    const colourOf = (figure: Element, name: string) => [...figure.querySelectorAll('[data-legend] li')].find((l) => l.textContent === name)!.querySelector('span')!.className.match(/bg-series-\d/)![0];
    const [a, b] = s.all('figure');
    expect(colourOf(a!, 'Alpha')).toBe(colourOf(b!, 'Alpha'));
    expect(colourOf(a!, 'Beta')).toBe(colourOf(b!, 'Beta'));
    expect(colourOf(a!, 'Alpha')).not.toBe(colourOf(a!, 'Beta'));
    const mark = (figure: Element, name: string) => [...figure.querySelectorAll('[data-value]')].find((m) => m.getAttribute('data-value')!.startsWith(name))!.getAttribute('class')!.match(/fill-series-\d/)![0];
    expect(mark(a!, 'Beta')).toBe(mark(b!, 'Beta'));
    expect(mark(b!, 'Beta')).toBe('fill-series-2');
  });
  it('the key also works as a prop, and a name not in the key falls back to its place in the chart', () => {
    expect(colourIndex('Beta', 0, ['Alpha', 'Beta'])).toBe(1);
    expect(colourIndex('Gamma', 2, ['Alpha', 'Beta'])).toBe(2);
    expect(colourIndex('Alpha', 0, null)).toBe(0);
    const s = mount(<Chart spec={{ kind: 'bars', title: 'Only Beta', data: { rows: ['R'], series: [{ name: 'Beta', values: [1] }] } }} colourKey={['Alpha', 'Beta']} />);
    expect(s.one('[data-value]').getAttribute('class')).toContain('fill-series-2');
  });
});

describe('9. the full-screen row panel on a phone keeps focus inside and gives it back on close', () => {
  const phone = (matches: boolean) => vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('min-width') ? !matches : matches, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
  afterEach(() => vi.unstubAllGlobals());
  const panel = (close: () => void) => <SidePanel title="Edit step" onClose={close}><TextBox id="a" label="First" value="" onChange={() => undefined} /><TextBox id="b" label="Second" value="" onChange={() => undefined} /></SidePanel>;
  it('on a phone: focus moves in, Tab wraps from the last to the first, Shift+Tab from the first to the last, Escape closes', () => {
    phone(true);
    const close = vi.fn();
    const s = mount(<button type="button" id="opener">Edit</button>);
    s.one('#opener').focus();
    const p = mount(panel(close));
    expect(document.activeElement?.getAttribute('data-action')).toBe('back');
    p.one('#b').focus();
    key(p.one('#b'), 'Tab');
    expect(document.activeElement?.getAttribute('data-action')).toBe('back');
    p.one<HTMLElement>('[data-action="back"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    expect(document.activeElement?.id).toBe('b');
    key(p.one('#b'), 'Escape');
    expect(close).toHaveBeenCalled();
    expect(p.one('[data-side-panel]').getAttribute('aria-modal')).toBe('true');
  });
  it('on closing, at any width, focus goes back to where it was', async () => {
    phone(false);
    const s = mount(<button type="button" id="opener">Edit</button>);
    s.one('#opener').focus();
    const p = mount(panel(() => undefined));
    p.one('#a').focus();
    p.rerender(<span />);
    await settle();
    expect(document.activeElement?.id).toBe('opener');
  });
  it('on a desktop it does not hold focus: Tab is left alone', () => {
    phone(false);
    const p = mount(panel(() => undefined));
    p.one('#b').focus();
    const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    p.one('#b').dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });
});

describe('12. the floating help never sits on the Save bar or the field being typed in, measured on the screen', () => {
  const base = { viewportHeight: 740, viewportWidth: 360, icon: { width: 72, height: 72, right: 12 }, resting: 80 };
  const bar = { top: 650, bottom: 740, left: 0, right: 360 };
  it('clears a fixed Save bar by its measured height, however tall the bar has grown', () => {
    expect(helpClearance({ ...base, bar, barFixed: true, field: null })).toBe(740 - 650 + 8);
    expect(helpClearance({ ...base, bar: { ...bar, top: 600 }, barFixed: true, field: null })).toBe(148);
    expect(helpClearance({ ...base, bar, barFixed: false, field: null })).toBe(80);
  });
  it('moves above a focused field that it would cover, and steps aside when there is no room above', () => {
    const lift = helpClearance({ ...base, bar, barFixed: true, field: { top: 560, bottom: 608, left: 16, right: 344 } });
    expect(lift).toBe(740 - 560 + 8);
    const iconBottom = 740 - lift!;
    expect(iconBottom).toBeLessThanOrEqual(560 - 8);
    expect(helpClearance({ ...base, bar, barFixed: true, field: { top: 20, bottom: 608, left: 16, right: 344 } })).toBeNull();
  });
  it('stays where it is when the field is elsewhere on the screen, or beside it with room', () => {
    expect(helpClearance({ ...base, bar, barFixed: true, field: { top: 100, bottom: 148, left: 16, right: 344 } })).toBe(98);
    expect(helpClearance({ ...base, viewportWidth: 1280, bar: null, barFixed: false, field: { top: 600, bottom: 648, left: 100, right: 700 } })).toBe(80);
  });
  it('on the screen: the measured height is set on the icon; with no room the icon steps aside until the field loses focus', async () => {
    vi.stubGlobal('innerHeight', 740);
    vi.stubGlobal('innerWidth', 360);
    const s = mount(<><TextBox id="t" label="Text" value="" onChange={() => undefined} /><div data-inclusion="save-submit" data-place="bottom" className="fixed" /><FloatingHelp context={{ screen: 'Task' }} /></>);
    s.one('[data-place="bottom"]').getBoundingClientRect = () => ({ top: 650, bottom: 740, left: 0, right: 360, width: 360, height: 90, x: 0, y: 650, toJSON: () => ({}) });
    s.one('[data-place="bottom"]').setAttribute('style', 'position: fixed');
    s.one('#t').getBoundingClientRect = () => ({ top: 20, bottom: 700, left: 16, right: 344, width: 328, height: 680, x: 16, y: 20, toJSON: () => ({}) });
    window.dispatchEvent(new Event('resize'));
    await settle();
    expect(s.one<HTMLElement>('[data-help-fab]').style.bottom).toBe('98px');
    focus(s.one('#t'));
    await settle();
    expect(s.one('[data-widget="floating-help"]').getAttribute('data-help-clear')).toBe('stepped-aside');
    expect(s.one('[data-help-icon]').className).toBe('hidden');
    vi.unstubAllGlobals();
  });
});
