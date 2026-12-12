import { describe, expect, it } from 'vitest';
import { Chart, CHART_KINDS, chartTable, checkChart, heatStep, legendNames, Refused, scaleOf, type ChartSpec } from '../src';
import { markup, mount } from './helpers';

const series = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `Thing ${i + 1}`, values: [10 + i, 20 + i, 30 + i] }));
const rowsData = (n: number) => ({ rows: ['Row one', 'Row two', 'Row three'], series: series(n), unit: '%' });
const SPECS: Record<(typeof CHART_KINDS)[number], ChartSpec> = {
  bars: { kind: 'bars', title: 'Amounts by row', data: rowsData(3) },
  dot_plot: { kind: 'dot_plot', title: 'Shares by row', data: rowsData(3) },
  scatter: { kind: 'scatter', title: 'One measure against another', data: { points: [{ name: 'Thing 1', x: 1, y: 10 }, { name: 'Thing 2', x: 2, y: 30 }], xLabel: 'Minutes', yLabel: 'Share', yUnit: '%' } },
  stacked_bar: { kind: 'stacked_bar', title: 'Parts of a whole', data: rowsData(3) },
  heat_map: { kind: 'heat_map', title: 'Rows by columns', data: { rows: ['Row one', 'Row two'], columns: ['Col one', 'Col two', 'Col three'], values: [[10, 50, 90], [30, null, 70]], unit: '%' } },
};

describe('REQ-C14 charts: five kinds only, one scale, a legend for more than one series, a table with every chart', () => {
  it('has exactly five kinds', () => {
    expect([...CHART_KINDS]).toEqual(['bars', 'dot_plot', 'scatter', 'stacked_bar', 'heat_map']);
  });

  it.each(CHART_KINDS)('%s: has its title, its drawing and its table with the same numbers', (kind) => {
    const s = mount(<Chart spec={SPECS[kind]} />);
    expect(s.one('figure').getAttribute('data-kind')).toBe(kind);
    expect(s.one('figcaption').textContent).toBe(SPECS[kind].title);
    expect(s.all('svg[role="img"]')).toHaveLength(1);
    const cells = s.all('[data-chart-table] tbody tr').map((r) => [...r.children].map((c) => c.textContent));
    expect(cells).toEqual(chartTable(SPECS[kind]).rows);
    expect(cells.length).toBeGreaterThan(0);
  });

  it.each(['bars', 'dot_plot', 'stacked_bar', 'scatter'] as const)('%s: a legend when there is more than one series, in the same order', (kind) => {
    const s = mount(<Chart spec={SPECS[kind]} />);
    expect(s.all('[data-legend] li').map((l) => l.textContent)).toEqual(legendNames(SPECS[kind]));
    expect(legendNames(SPECS[kind]).length).toBeGreaterThan(1);
  });

  it('no legend for a single series', () => {
    expect(markup(<Chart spec={{ kind: 'bars', title: 'One thing', data: rowsData(1) }} />)).not.toContain('data-legend');
  });

  it('colours come from the theme in a fixed order: the same place always has the same colour', () => {
    const s = mount(<Chart spec={{ kind: 'bars', title: 'Eight things', data: rowsData(8) }} />);
    const swatches = s.all('[data-legend] li span').map((x) => x.className.match(/bg-series-\d/)?.[0]);
    expect(swatches).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `bg-series-${n}`));
    const firstRow = s.all('svg rect').slice(0, 8).map((r) => r.getAttribute('class')?.match(/fill-series-\d/)?.[0]);
    expect(firstRow).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => `fill-series-${n}`));
    expect(s.host.innerHTML).not.toMatch(/fill-(good|attention|problem|neutral|proposed)/);
  });

  it('the value is on each mark (shown on hover) and also in words beside it, so nothing depends on hovering', () => {
    const s = mount(<Chart spec={SPECS.bars} />);
    expect(s.all('svg title')[0]?.textContent).toBe('Thing 1 · Row one · 10%');
    expect(s.all('svg text').map((t) => t.textContent)).toContain('10%');
  });

  it('one scale: every series in a chart is drawn against the same ends', () => {
    expect(scaleOf([10, 55, 90])).toEqual({ from: 0, to: 90 });
    expect(scaleOf([10, 55, 90], 0, 100)).toEqual({ from: 0, to: 100 });
    const s = mount(<Chart spec={{ kind: 'bars', title: 'Same scale', data: { rows: ['Only row'], series: [{ name: 'A', values: [50] }, { name: 'B', values: [100] }], from: 0, to: 100 } }} />);
    const [a, b] = s.all('svg rect').map((r) => Number(r.getAttribute('width')));
    expect(b! / a!).toBeCloseTo(2, 5);
  });

  it('refuses a sixth kind, a second scale, a chart without a title, and more things than there are series colours', () => {
    expect(() => checkChart({ kind: 'pie', title: 'A pie', data: {} })).toThrow(Refused);
    expect(() => checkChart({ kind: 'line', title: 'A line', data: {} })).toThrow(/five kinds only/);
    expect(() => checkChart({ kind: 'bars', title: 'Two scales', data: { ...rowsData(2), y2: {} } })).toThrow(/one scale, never two/);
    expect(() => checkChart({ kind: 'bars', title: ' ', data: rowsData(2) })).toThrow(/title/);
    expect(() => checkChart({ kind: 'bars', title: 'Nine', data: rowsData(9) })).toThrow(/at most 8/);
    expect(() => markup(<Chart spec={{ kind: 'pie', title: 'A pie', data: rowsData(2) } as unknown as ChartSpec} />)).toThrow(Refused);
  });

  it('heat map: five steps of one colour, and a cell with nothing says so', () => {
    expect([0, 20, 40, 60, 80, 100].map((v) => heatStep(v, 0, 100))).toEqual([1, 2, 3, 4, 5, 5]);
    expect(heatStep(null, 0, 100)).toBe(0);
    const s = mount(<Chart spec={SPECS.heat_map} />);
    expect(s.all('svg title').map((t) => t.textContent)).toContain('Row two · Col two · not applicable');
    expect(s.one('[data-legend="scale"]').textContent).toBe('LowerHigher');
  });

  it('the table is directly below, or one click away', () => {
    expect(markup(<Chart spec={SPECS.bars} />)).not.toContain('<details');
    const s = mount(<Chart spec={SPECS.bars} table="one_click" />);
    expect(s.one('details summary').textContent).toBe('Show the table');
    expect(s.one('details [data-chart-table]')).toBeTruthy();
  });

  it('there is no combined or composite figure: the table holds only the numbers given', () => {
    const t = chartTable(SPECS.bars);
    expect(t.head).toEqual(['', 'Thing 1', 'Thing 2', 'Thing 3']);
    expect(t.rows.flat().join(' ')).not.toMatch(/total|average|overall|score/i);
  });
});
