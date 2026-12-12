import { describe, expect, it } from 'vitest';
import { CHART_SAMPLES } from '../sample/chart-samples';
import { Chart, chartTable, checkChart, FIRST_FIVE, KINDS, Refused, type ChartSpec, type KindId } from '../src';
import { click, markup, mount } from './helpers';

/** What Codex's check of C5b found (section 6 of CHECKPOINT-05b). Each test was seen to fail before its fix. */

const ids = Object.keys(KINDS) as KindId[];
const spec = (id: KindId) => CHART_SAMPLES[id] as ChartSpec;
const FIVE: ChartSpec[] = [
  { kind: 'bars', title: 'Amounts', data: { rows: ['One', 'Two'], series: [{ name: 'A', values: [1, 2] }, { name: 'B', values: [3, 4] }] } },
  { kind: 'dot_plot', title: 'Shares', data: { rows: ['One'], series: [{ name: 'A', values: [1] }, { name: 'B', values: [2] }] } },
  { kind: 'scatter', title: 'Two measures', data: { points: [{ name: 'A', x: 1, y: 2 }, { name: 'B', x: 3, y: 4 }], xLabel: 'Across', yLabel: 'Up' } },
  { kind: 'stacked_bar', title: 'Parts', data: { rows: ['One'], series: [{ name: 'A', values: [2] }, { name: 'B', values: [3] }] } },
  { kind: 'heat_map', title: 'Grid', data: { rows: ['One'], columns: ['X', 'Y'], values: [[1, null]] } },
];
const every: Array<[string, ChartSpec]> = [...FIVE.map((s) => [s.kind, s] as [string, ChartSpec]), ...ids.map((id) => [id, spec(id)] as [string, ChartSpec])];

describe('1 and 6. on a phone, and printed narrow, the companion table is cards, never a table that scrolls sideways', () => {
  it.each(every)('%s', (_, s) => {
    const html = mount(<Chart spec={s} />);
    const t = chartTable(s);
    if ('list' in t) return;
    const wide = html.one('[data-desktop-form="chart-table"]');
    expect(wide.className).toMatch(/(^| )hidden /);
    expect(wide.className).toContain('sm:block');
    const cards = html.all('[data-phone-form="chart-cards"] [data-chart-card]');
    expect(cards).toHaveLength(t.rows.length);
    cards.forEach((card, i) => {
      const pairs = [...card.querySelectorAll('div')].map((d) => [d.querySelector('dt')?.textContent ?? '', d.querySelector('dd')?.textContent ?? '']);
      expect(pairs).toEqual(t.head.map((h, j) => [h || 'Name', t.rows[i]![j]!]));
    });
    expect(html.one('[data-phone-form="chart-cards"]').className).toContain('sm:hidden');
    expect(html.one('[data-phone-form="chart-cards"]').className).not.toContain('overflow-x');
  });
});

describe('2. every new kind has values that can be reached by tap and by keyboard', () => {
  it.each(ids)('%s', (id) => {
    const s = mount(<Chart spec={spec(id)} />);
    const marks = s.all('[data-value]');
    expect(marks.length, id).toBeGreaterThan(0);
    for (const m of marks) expect(m.getAttribute('tabindex')).toBe('0');
    click(marks[0]!);
    expect(s.one('[data-chart-readout]').textContent).toBe(marks[0]!.getAttribute('data-value'));
  });
  it('the readout points to the list, not a table, where the companion is a list', () => {
    const s = mount(<Chart spec={spec('brainstorm')} />);
    expect(s.one('[data-chart-readout]').textContent).toContain('also in the list');
  });
});

describe('3. a legend whenever a drawing colours more than one series or group', () => {
  it.each(ids)('%s', (id) => {
    const html = markup(<Chart spec={spec(id)} />);
    const drawing = html.slice(html.indexOf('data-chart-drawing'), html.indexOf('data-chart-readout'));
    const colours = new Set([...drawing.matchAll(/(?:fill|stroke)-series-(\d)/g)].map((m) => m[1]));
    const legend = (html.match(/<ul data-legend[^]*?<\/ul>/)?.[0].match(/<li/g) ?? []).length;
    if (colours.size > 1) expect(legend, `${id}: ${colours.size} colours`).toBeGreaterThanOrEqual(colours.size);
  });
});

describe('4. the companion holds the same data as the drawing', () => {
  it('density: the table gives where each group is thickest, as the drawing shows', () => {
    const t = chartTable(spec('density'));
    expect('head' in t && t.head).toContain('Thickest near');
  });
  it('violin: the table gives where each group is thickest, as the shape shows', () => {
    const t = chartTable(spec('violin'));
    expect('head' in t && t.head).toContain('Thickest near');
  });
  it('flow chart: every step is in the table, even one no arrow reaches, with its shape', () => {
    const data = { steps: [{ id: 'a', label: 'Start', shape: 'start' as const }, { id: 'b', label: 'Do it', shape: 'step' as const }, { id: 'c', label: 'Set aside', shape: 'step' as const }], arrows: [{ from: 'a', to: 'b' }] };
    const t = chartTable({ kind: 'flow_chart', title: 'Flow', data } as ChartSpec);
    const words = JSON.stringify(t);
    expect(words).toContain('Set aside');
    expect(words).toContain('Start');
    expect(words).toMatch(/start/i);
  });
  it('connection and flow maps: every place is in the table with where it is, even one with no link', () => {
    for (const kind of ['connection_map', 'flow_map'] as const) {
      const d = structuredClone(CHART_SAMPLES[kind].data);
      d.places.push({ id: 'alone', name: 'Place on its own', lon: 10, lat: 10 });
      const words = JSON.stringify(chartTable({ kind, title: 'Map', data: d } as ChartSpec));
      expect(words, kind).toContain('Place on its own');
      expect(words, kind).toContain('10.0° N, 10.0° E');
    }
  });
  it.each(['sankey', 'chord', 'non_ribbon_chord', 'arc', 'network'] as const)('%s: a thing with no link is still in the table', (kind) => {
    const d = structuredClone(CHART_SAMPLES[kind].data);
    d.nodes.push({ id: 'alone', name: 'On its own' });
    expect(JSON.stringify(chartTable({ kind, title: 'Links', data: d } as ChartSpec))).toContain('On its own');
  });
  it('network: each person\'s group is in the table, as their colour shows', () => {
    const words = JSON.stringify(chartTable(spec('network')));
    expect(words).toContain('Desk one');
  });
});

describe('5. data that does not fit is refused in plain words, never drawn wrong', () => {
  const zero = (v: unknown): unknown => (typeof v === 'number' ? 0 : Array.isArray(v) ? v.map(zero) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, ['lon', 'lat', 'x', 'y', 'across', 'down', 'width', 'height', 'perTurn', 'bins', 'reversal', 'box', 'each'].includes(k) ? x : zero(x)])) : v);
  it.each(ids)('%s: every amount zero is either refused or drawn without broken numbers', (id) => {
    const bad = { ...spec(id), data: zero(spec(id).data) } as ChartSpec;
    let refused = false;
    try { checkChart(bad); } catch (e) { expect(e).toBeInstanceOf(Refused); refused = true; }
    if (!refused) expect(markup(<Chart spec={bad} />), id).not.toMatch(/NaN|Infinity/);
  });
  it('an all-zero stream is refused', () => {
    expect(() => checkChart({ ...spec('stream'), data: zero(spec('stream').data) })).toThrow(/nothing to draw/);
  });
  it('Venn: what all three share cannot be more than what any two of them share', () => {
    const d = structuredClone(CHART_SAMPLES.venn.data);
    d.shared = d.shared.map((s) => (s.sets.length === 3 ? { ...s, size: 15 } : s));
    expect(() => checkChart({ kind: 'venn', title: 'Venn', data: d })).toThrow(/share 15, which is more than/);
  });
  it.each(FIRST_FIVE)('%s: an empty or wrongly shaped record is refused', (kind) => {
    for (const data of [{}, { rows: 'x' }, { points: [{}] }, { rows: ['One'], columns: ['X'], values: [['a']] }]) {
      expect(() => checkChart({ kind, title: 'A title', data }), JSON.stringify(data)).toThrow(Refused);
    }
  });
});
