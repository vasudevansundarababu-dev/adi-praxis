import { describe, expect, it } from 'vitest';
import { roundUp } from '../src/charts/kit';
import { stackLayers } from '../src/charts/kinds/compare';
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
});
