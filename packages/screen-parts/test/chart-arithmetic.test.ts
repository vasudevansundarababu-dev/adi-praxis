import { describe, expect, it } from 'vitest';
import { roundUp } from '../src/charts/kit';
import { stackLayers } from '../src/charts/kinds/compare';
import { CHART_SAMPLES } from '../sample/chart-samples';
import { flowRows, networkPlaces, placeWords } from '../src/charts/kinds/links';
import { figureColumns, kagiLines } from '../src/charts/kinds/price';
import { binValues, density, fiveNumbers, quantile, stemsAndLeaves } from '../src/charts/kinds/stats';

/** The sums behind the chart kinds, checked against answers worked out by hand. */
describe('REQ-C14 the arithmetic behind the chart kinds', () => {
  it('a scale ends on a round figure at or above the highest value', () => {
    expect([71, 58, 191, 0.3, 100, 1234].map(roundUp)).toEqual([80, 80, 200, 0.4, 100, 2000]);
  });
  it('stacked layers sit on one another; a stream is centred on a middle line', () => {
    const data = { rows: ['a', 'b'], series: [{ name: 'A', values: [2, 4] }, { name: 'B', values: [6, 4] }] };
    expect(stackLayers(data)).toEqual([[[0, 2], [0, 4]], [[2, 8], [4, 8]]]);
    expect(stackLayers(data, true)).toEqual([[[-4, -2], [-4, 0]], [[-2, 4], [0, 4]]]);
  });
  it('the five numbers of a box plot: lowest, quarters, middle, highest', () => {
    expect(fiveNumbers([1, 2, 3, 4, 5, 6, 7, 8, 9])).toEqual({ lowest: 1, lowerQuarter: 3, middle: 5, upperQuarter: 7, highest: 9 });
    expect(quantile([10, 20], 0.5)).toBe(15);
    expect(fiveNumbers([4, 4, 4, 4, 4]).middle).toBe(4);
  });
  it('a histogram counts every value once, into equal bins', () => {
    const bins = binValues([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 5);
    expect(bins.map((b) => b.count)).toEqual([2, 2, 2, 2, 3]);
    expect(bins.map((b) => [b.from, b.to])).toEqual([[0, 2], [2, 4], [4, 6], [6, 8], [8, 10]]);
    expect(binValues([5, 5, 5, 5, 5]).reduce((a, b) => a + b.count, 0)).toBe(5);
  });
  it('a density curve is highest where the values are thickest and covers about the whole', () => {
    const curve = density([10, 10, 10, 11, 9, 30], 0, 40, 80);
    const peak = curve.reduce((a, c) => (c.height > a.height ? c : a));
    expect(peak.at).toBeGreaterThan(8);
    expect(peak.at).toBeLessThan(12);
    const area = curve.reduce((a, c) => a + c.height * 0.5, 0);
    expect(area).toBeGreaterThan(0.9);
    expect(area).toBeLessThan(1.1);
  });
  it('stems and leaves: the tens and the last digit, in order, with empty stems kept', () => {
    expect(stemsAndLeaves([23, 5, 21, 40, 29])).toEqual([{ stem: 0, leaves: [5] }, { stem: 1, leaves: [] }, { stem: 2, leaves: [1, 3, 9] }, { stem: 3, leaves: [] }, { stem: 4, leaves: [0] }]);
  });
  it('Kagi: a new line only after a turn of the reversal amount; thick above the last top, thin below the last bottom', () => {
    // Rises 10 to 16, falls to 12, rises to 20 (past the top of 16), falls to 9 (past the bottom of 12).
    expect(kagiLines([10, 13, 16, 15, 12, 14, 20, 15, 9], 3)).toEqual([
      { column: 0, from: 10, to: 16, thick: true },
      { column: 1, from: 16, to: 12, thick: true },
      { column: 2, from: 12, to: 20, thick: true },
      { column: 3, from: 20, to: 12, thick: true },
      { column: 3, from: 12, to: 9, thick: false },
    ]);
    // A turn smaller than the reversal amount is ignored.
    expect(kagiLines([10, 14, 13, 15], 3)).toEqual([{ column: 0, from: 10, to: 15, thick: true }]);
    expect(kagiLines([10, 11, 10, 11], 5)).toEqual([]);
    // A chart that starts by falling starts thin, and turns thick when it climbs past its last top.
    expect(kagiLines([20, 15, 18, 14, 25], 3).map((l) => l.thick)).toEqual([false, false, false, false, true]);
  });
  it('point and figure: a box at a time, and a new column only after a turn of three boxes', () => {
    // Boxes of 1. Climbs 10 to 14, dips to 12 (two boxes: ignored), climbs to 15, falls to 11 (four boxes: a new column).
    expect(figureColumns([10, 12, 14, 12, 15, 11], 1)).toEqual([{ rising: true, low: 10, high: 15 }, { rising: false, high: 14, low: 11 }]);
    expect(figureColumns([10, 10.4, 10.9], 1)).toEqual([]);
    expect(figureColumns([20, 18, 21], 1)).toEqual([{ rising: false, low: 18, high: 20 }, { rising: true, low: 19, high: 21 }]);
    expect(figureColumns([10, 14, 12], 1, 2)).toEqual([{ rising: true, low: 10, high: 14 }, { rising: false, high: 13, low: 12 }]);
  });
  it('a network is laid out the same way every time, inside the picture, with no two things on one spot', () => {
    const first = networkPlaces(CHART_SAMPLES.network.data);
    expect(networkPlaces(structuredClone(CHART_SAMPLES.network.data))).toEqual(first);
    expect(first).toHaveLength(12);
    for (const p of first) { expect(p.x).toBeGreaterThanOrEqual(30); expect(p.x).toBeLessThanOrEqual(530); expect(p.y).toBeGreaterThanOrEqual(30); expect(p.y).toBeLessThanOrEqual(310); }
    expect(new Set(first.map((p) => `${Math.round(p.x / 8)}:${Math.round(p.y / 8)}`)).size).toBe(12);
  });
  it('a word cloud places every word, the heaviest largest and in the middle, and no word over another', () => {
    const placed = placeWords(CHART_SAMPLES.word_cloud.data);
    expect(placed).toHaveLength(CHART_SAMPLES.word_cloud.data.words.length);
    expect(placed[0]!.text).toBe('review');
    expect(placed[0]!.size).toBe(Math.max(...placed.map((p) => p.size)));
    expect(Math.abs(placed[0]!.x - 280)).toBeLessThan(2);
    const box = (p: (typeof placed)[number]) => [p.x - (p.text.length * p.size * 0.6) / 2, p.y - p.size, p.x + (p.text.length * p.size * 0.6) / 2, p.y] as const;
    for (const a of placed) for (const b of placed) if (a !== b) { const [p, q] = [box(a), box(b)]; expect(p[0] < q[2] && p[2] > q[0] && p[1] < q[3] && p[3] > q[1], `${a.text} over ${b.text}`).toBe(false); }
  });
  it('a flow chart puts each step one row below the step that first leads to it, and a loop back does not move it', () => {
    const rows = flowRows(CHART_SAMPLES.flow_chart.data);
    expect(Object.fromEntries(rows)).toEqual({ start: 0, check: 1, ok: 2, ask: 3, do: 3, end: 4 });
  });
});
