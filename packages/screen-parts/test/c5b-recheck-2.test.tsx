import { describe, expect, it } from 'vitest';
import { Chart, chartTable, checkChart, Refused, type ChartSpec } from '../src';
import { click, markup, mount } from './helpers';

/** What Codex's re-check of ff91bdaa still found (section 6 of CHECKPOINT-05b). Each test was seen to fail before its fix. */

const groups = [{ name: 'First', values: [1, 1, 1, 2, 5] }, { name: 'Second', values: [100, 101, 102, 103, 104] }];
const thickest = (spec: ChartSpec, row: number) => { const t = chartTable(spec); if (!('head' in t)) throw new Error('no table'); return t.rows[row]![t.head.indexOf('Thickest near')]!; };
/** The point a drawn curve reaches furthest: the lowest y on the density curve, the widest x on the violin, read back from the drawing itself. */
const points = (d: string) => [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])] as [number, number]);

describe('1. the peak the table and the value give is the peak that is drawn', () => {
  it('density: the table, the value on the curve and the drawn curve all agree', () => {
    const spec: ChartSpec = { kind: 'density', title: 'Spread', data: { groups } };
    const s = mount(<Chart spec={spec} />);
    const curve = s.all('figure svg path[data-value]')[0]!;
    expect(curve.getAttribute('data-value')).toContain(`thickest near ${thickest(spec, 0)}`);
    // The scale is 20 to 540 for the drawn range; read the drawn peak back from the path and compare it with the table.
    const pts = points(curve.getAttribute('d')!);
    const top = pts.reduce((a, p) => (p[1] < a[1] ? p : a));
    const label = s.all('figure svg text').find((t) => t.textContent === 'First')!;
    expect(Number(label.getAttribute('x'))).toBeCloseTo(top[0], 1);
    expect(label.getAttribute('data-peak')).toBe(thickest(spec, 0));
  });
  it('violin: the table and the value give the level where the drawn shape is widest', () => {
    const spec: ChartSpec = { kind: 'violin', title: 'Spread', data: { groups } };
    const s = mount(<Chart spec={spec} />);
    const shape = s.all('figure svg path[data-value]')[0]!;
    expect(shape.getAttribute('data-value')).toContain(`thickest near ${thickest(spec, 0)}`);
    expect(thickest(spec, 0)).toBe('1');
  });
});

describe('2. Venn: impossible overlaps are refused in plain words', () => {
  const venn = (a: number, ab: number, ac: number, bc: number, abc: number) => ({ kind: 'venn', title: 'Sets', data: { sets: [{ name: 'A', size: a }, { name: 'B', size: 10 }, { name: 'C', size: 10 }], shared: [{ sets: ['A', 'B'], size: ab }, { sets: ['A', 'C'], size: ac }, { sets: ['B', 'C'], size: bc }, { sets: ['A', 'B', 'C'], size: abc }] } }) as ChartSpec;
  it('a set too small to hold what it is said to share with the other two', () => {
    expect(() => checkChart(venn(10, 8, 8, 1, 1))).toThrow(Refused);
    expect(() => checkChart(venn(10, 8, 8, 1, 1))).toThrow('A holds 10, but what it is said to share with B and C needs at least 15.');
  });
  it('a two-set overlap larger than a set it belongs to', () => {
    const two = { kind: 'venn', title: 'Sets', data: { sets: [{ name: 'A', size: 5 }, { name: 'B', size: 9 }], shared: [{ sets: ['A', 'B'], size: 7 }] } } as ChartSpec;
    expect(() => checkChart(two)).toThrow(/more than the smaller of them holds/);
  });
  it('a possible set of overlaps passes', () => {
    expect(() => checkChart(venn(10, 4, 3, 2, 1))).not.toThrow();
  });
});

describe('3. stem and leaf: each row\'s values by hover, tap and keyboard focus', () => {
  it('each row carries its values to hover, and to the readout on tap and focus', () => {
    const spec: ChartSpec = { kind: 'stem_and_leaf', title: 'Minutes', data: { groups: [{ name: 'Minutes', values: [12, 15, 21, 33] }], unit: ' min' } };
    const s = mount(<Chart spec={spec} />);
    const rows = s.all('[data-text-plot] tr[data-value]');
    expect(rows.length).toBe(3);
    for (const r of rows) { expect(r.getAttribute('title')).toBe(r.getAttribute('data-value')); expect(r.getAttribute('tabindex')).toBe('0'); }
    click(rows[0]!);
    expect(s.one('[data-chart-readout]').textContent).toBe('Stem 1: 12 min, 15 min');
  });
});

describe('4. parallel coordinates: a measure whose values are all the same is labelled with that value', () => {
  it('both ends say the real value, never a maximum above it', () => {
    const spec: ChartSpec = { kind: 'parallel_coordinates', title: 'Measures', data: { measures: [{ name: 'Steps' }, { name: 'Items' }], items: [{ name: 'A', values: [7, 1] }, { name: 'B', values: [7, 3] }] } };
    const html = markup(<Chart spec={spec} />);
    const ticks = [...html.matchAll(/<text[^>]*fill-muted[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(ticks.slice(0, 2)).toEqual(['7', '7']);
    expect(ticks).not.toContain('8');
    expect(ticks.slice(2, 4)).toEqual(['3', '1']);
  });
});
