import { describe, expect, it, vi } from 'vitest';
import { CHART_SAMPLES } from '../sample/chart-samples';
import { Chart, chartTable, checkChart, KINDS, legendNames, Refused, SeriesColourKey, type ChartSpec, type KindId } from '../src';
import { click, markup, mount } from './helpers';
import { BAD } from './chart-kinds-bad';

const ids = Object.keys(KINDS) as KindId[];
const spec = (id: KindId) => CHART_SAMPLES[id] as ChartSpec;

/** Every chart kind added from the catalogue is held to the same rules of guidelines 5.13, by the same tests. */
describe('REQ-C14 every chart kind added from the catalogue', () => {
  it('has a made-up example and at least one example of data it must refuse', () => {
    expect(Object.keys(CHART_SAMPLES).sort()).toEqual([...ids].sort());
    expect(Object.keys(BAD).sort()).toEqual([...ids].sort());
    for (const id of ids) expect(BAD[id].length, id).toBeGreaterThan(0);
  });

  it.each(ids)('%s: says what data it needs, in plain words', (id) => {
    expect(KINDS[id].id).toBe(id);
    expect(KINDS[id].needs.length).toBeGreaterThan(20);
    expect(KINDS[id].name.length).toBeGreaterThan(3);
  });

  it.each(ids)('%s: draws, with its title, and the same every time', (id) => {
    const s = mount(<Chart spec={spec(id)} />);
    expect(s.one('figure').getAttribute('data-kind')).toBe(id);
    expect(s.one('figcaption').textContent).toBe(spec(id).title);
    expect(s.all('figure svg[role="img"], figure [data-text-plot]').length).toBeGreaterThan(0);
    expect(s.all('figure svg[role="img"] *, figure [data-text-plot] *').length).toBeGreaterThan(3);
    expect(markup(<Chart spec={structuredClone(spec(id))} />)).toBe(markup(<Chart spec={spec(id)} />));
    expect(s.host.innerHTML).not.toMatch(/NaN|undefined|Infinity/);
  });

  it.each(ids)('%s: carries its table (or, with no natural table, a plain list) holding the same data', (id) => {
    const s = mount(<Chart spec={spec(id)} />);
    const t = chartTable(spec(id));
    if ('list' in t) {
      expect(t.list.length).toBeGreaterThan(0);
      expect(s.all('[data-chart-list] li').map((l) => l.textContent)).toEqual(t.list);
    } else {
      expect(t.rows.length).toBeGreaterThan(0);
      expect(s.all('[data-chart-table] thead th').map((c) => c.textContent)).toEqual(t.head);
      expect(s.all('[data-chart-table] tbody tr').map((r) => [...r.children].map((c) => c.textContent))).toEqual(t.rows);
      for (const row of t.rows) expect(row).toHaveLength(t.head.length);
    }
    const oneClick = mount(<Chart spec={spec(id)} table="one_click" />);
    expect(oneClick.all('details [data-chart-table], details [data-chart-list]')).toHaveLength(1);
  });

  it.each(ids)('%s: a legend when there is more than one series, and none for one', (id) => {
    const names = legendNames(spec(id));
    const s = mount(<Chart spec={spec(id)} />);
    expect(s.all('ul[data-legend] li').map((l) => l.textContent)).toEqual(names);
    expect(names.length === 1).toBe(false);
    expect(names.length).toBeLessThanOrEqual(8);
  });

  it.each(ids)('%s: colours come from the theme only; a status colour is never a series', (id) => {
    // The thickness of a line that carries a value is geometry, set as a number on the line; it is not a colour.
    const html = markup(<Chart spec={spec(id)} />).replace(/ stroke-width="[\d.]+"/g, '');
    expect(html).not.toMatch(/(?:fill|stroke|bg)-(?:good|attention|problem|neutral|proposed)\b/);
    expect(html).not.toMatch(/#[0-9a-fA-F]{6}\b|rgb\(|style="/);
    const used = [...html.matchAll(/(?:fill|stroke|bg)-([a-z]+(?:-[a-z]+)*(?:-\d)?)/g)].map((m) => m[1]!.replace(/-\d$/, ''));
    for (const u of used) expect(['series', 'heat', 'ink', 'muted', 'line', 'panel', 'page', 'none', 'on-heat', 'action'], `${id}: ${u}`).toContain(u);
  });

  it.each(ids)('%s: the value is in words on the page, so nothing depends on hovering', (id) => {
    const s = mount(<Chart spec={spec(id)} />);
    const t = chartTable(spec(id));
    const words = 'list' in t ? t.list.join(' ') : t.rows.flat().join(' ');
    expect(words.length).toBeGreaterThan(10);
    expect(s.text()).toContain('list' in t ? t.list[0] : t.rows[0]![0]);
  });

  it.each(ids.flatMap((id) => BAD[id].map((b, i) => [id, i, b.why] as const)))('%s refuses data that does not fit (%i): %s', (id, i) => {
    const bad = { kind: id, title: spec(id).title, data: BAD[id][i]!.data };
    expect(() => checkChart(bad)).toThrow(Refused);
    expect(() => checkChart(bad)).toThrow(BAD[id][i]!.why);
    expect(() => checkChart(bad)).toThrow(`What a ${KINDS[id].name} needs:`);
    expect(() => markup(<Chart spec={bad as unknown as ChartSpec} />)).toThrow(Refused);
  });

  it.each(ids)('%s: refuses a missing title, and nothing at all for data, without breaking', (id) => {
    expect(() => checkChart({ kind: id, title: ' ', data: spec(id).data })).toThrow(/title/);
    for (const nothing of [null, undefined, {}, [], 'text', 7]) expect(() => checkChart({ kind: id, title: 'A title', data: nothing }), String(nothing)).toThrow(Refused);
  });
});

/** The fixes from the check of checkpoint 5, carried into every new kind. */
describe('REQ-C14 every new kind: one string in each title, its values reachable by tap and keyboard, colour by name', () => {
  it.each(ids)('%s: no React warning about a title, and every title is one string', (id) => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const s = mount(<Chart spec={spec(id)} />);
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('<title>'))).toEqual([]);
    warn.mockRestore();
    for (const t of s.all('svg title')) expect(t.childNodes.length).toBeLessThanOrEqual(1);
  });
  it.each(ids)('%s: every mark that carries a value can be reached by the Tab key and read in words when tapped or focused', (id) => {
    const s = mount(<Chart spec={spec(id)} />);
    const marks = s.all('[data-value]');
    const titled = s.all('svg title').length;
    if (titled === 0) { expect(marks).toEqual([]); return; }
    expect(marks.length).toBeGreaterThan(0);
    for (const m of marks) { expect(m.getAttribute('tabindex')).toBe('0'); expect(m.getAttribute('aria-label') ?? m.getAttribute('data-value')).toBe(m.getAttribute('data-value')); }
    click(marks[0]!);
    expect(s.one('[data-chart-readout]').textContent).toBe(marks[0]!.getAttribute('data-value'));
  });
  it('the same name keeps the same colour across two kinds when the screen gives its key', () => {
    const multi = { kind: 'multi_set_bar', title: 'Bars', data: { rows: ['R'], series: [{ name: 'Beta', values: [2] }, { name: 'Alpha', values: [1] }] } } as ChartSpec;
    const pie = { kind: 'pie', title: 'Pie', data: { parts: [{ name: 'Alpha', value: 1 }, { name: 'Beta', value: 2 }] } } as ChartSpec;
    const s = mount(<SeriesColourKey names={['Alpha', 'Beta']}><Chart spec={multi} /><Chart spec={pie} /></SeriesColourKey>);
    const fillOfName = (figure: Element, name: string) => [...figure.querySelectorAll('[data-value]')].find((m) => m.getAttribute('data-value')!.startsWith(name))!.getAttribute('class')!.match(/fill-series-\d/)![0];
    const [a, b] = s.all('figure');
    expect(fillOfName(a!, 'Beta')).toBe('fill-series-2');
    expect(fillOfName(b!, 'Beta')).toBe('fill-series-2');
    expect(fillOfName(a!, 'Alpha')).toBe(fillOfName(b!, 'Alpha'));
  });
});
