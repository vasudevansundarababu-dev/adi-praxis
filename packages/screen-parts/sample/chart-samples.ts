/** One made-up, neutral example of every chart kind added from the catalogue. Used by the sample page and by the tests. */
import type { CatalogueSpec, KindId } from '../src';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const GROUPS = ['Group one', 'Group two', 'Group three', 'Group four', 'Group five'];
const wave = (n: number, base: number, swing: number, shift = 0) => Array.from({ length: n }, (_, i) => Math.round(base + swing * Math.sin((i + shift) / 1.7) + i * 1.5));
const three = (n: number) => ['Example A', 'Example B', 'Example C'].map((name, i) => ({ name, values: wave(n, 30 + i * 12, 9, i * 2) }));

const PARTS = [{ name: 'Finished', value: 46 }, { name: 'Under way', value: 28 }, { name: 'Waiting', value: 17 }, { name: 'Stopped', value: 9 }];
const TREE = { name: 'All items', children: [
  { name: 'Group one', children: [{ name: 'Kind A', value: 34 }, { name: 'Kind B', value: 21 }, { name: 'Kind C', value: 12 }] },
  { name: 'Group two', children: [{ name: 'Kind D', value: 27 }, { name: 'Kind E', value: 16 }] },
  { name: 'Group three', children: [{ name: 'Kind F', value: 19 }, { name: 'Kind G', children: [{ name: 'Sort one', value: 8 }, { name: 'Sort two', value: 6 }] }] },
  { name: 'Group four', value: 14 },
] };

/** Made-up measurements with a fixed pattern, so the page is the same every time. */
const spread = (n: number, middle: number, width: number, seed: number) => Array.from({ length: n }, (_, i) => Math.round(middle + width * Math.sin(i * 12.9898 + seed) * Math.cos(i * 4.1414 + seed * 2)));
const SPREADS = [{ name: 'Example A', values: spread(40, 30, 14, 1) }, { name: 'Example B', values: spread(40, 42, 9, 2) }, { name: 'Example C', values: spread(40, 36, 18, 3) }];

export const CHART_SAMPLES: { [K in KindId]: Extract<CatalogueSpec, { kind: K }> } = {
  column: { kind: 'column', title: 'Items handled, by group', data: { rows: GROUPS, series: [{ name: 'Items', values: [42, 58, 35, 71, 49] }] } },
  multi_set_bar: { kind: 'multi_set_bar', title: 'Items handled, by group and example', data: { rows: GROUPS.slice(0, 4), series: three(4) } },
  line: { kind: 'line', title: 'Items handled each month', data: { rows: MONTHS, series: three(12) } },
  area: { kind: 'area', title: 'Items waiting at the end of each month', data: { rows: MONTHS, series: [{ name: 'Waiting', values: wave(12, 40, 12) }] } },
  stacked_area: { kind: 'stacked_area', title: 'Items handled each month, by example, stacked', data: { rows: MONTHS, series: three(12) } },
  bullet: { kind: 'bullet', title: 'Share finished against target', data: { rows: [{ name: 'Example A', value: 78, target: 85 }, { name: 'Example B', value: 64, target: 70 }, { name: 'Example C', value: 91, target: 80 }], bands: [{ name: 'Low', upTo: 50 }, { name: 'Fair', upTo: 75 }, { name: 'High', upTo: 100 }], unit: '%', to: 100 } },
  span: { kind: 'span', title: 'Shortest and longest time for each group', data: { rows: GROUPS.map((name, i) => ({ name, from: 4 + i * 2, to: 18 + ((i * 7) % 11) })), unit: ' min' } },
  radial_bar: { kind: 'radial_bar', title: 'Share finished, by group', data: { rows: GROUPS, series: [{ name: 'Finished', values: [82, 67, 91, 54, 73] }], unit: '%', from: 0, to: 100 } },
  radial_column: { kind: 'radial_column', title: 'Items handled in each month of the year', data: { rows: MONTHS, series: [{ name: 'Items', values: wave(12, 40, 14) }] } },
  population_pyramid: { kind: 'population_pyramid', title: 'People in each age band, two places', data: { rows: ['70 and over', '60 to 69', '50 to 59', '40 to 49', '30 to 39', '20 to 29', 'Under 20'], series: [{ name: 'Place one', values: [8, 14, 19, 23, 26, 21, 17] }, { name: 'Place two', values: [11, 15, 18, 21, 24, 23, 19] }] } },
  error_bars: { kind: 'error_bars', title: 'Average time for each group, with its range', data: { rows: GROUPS.map((name, i) => ({ name, value: 12 + i * 2, from: 9 + i * 2, to: 16 + i * 2.5 })), unit: ' min' } },
  pie: { kind: 'pie', title: 'Where the 100 items stand', data: { parts: PARTS } },
  donut: { kind: 'donut', title: 'Where the 100 items stand, with the total', data: { parts: PARTS } },
  marimekko: { kind: 'marimekko', title: 'Items by group (width) and by example (height)', data: { rows: GROUPS.slice(0, 4), series: [{ name: 'Example A', values: [30, 12, 22, 8] }, { name: 'Example B', values: [20, 18, 10, 6] }, { name: 'Example C', values: [10, 9, 14, 4] }] } },
  dot_matrix: { kind: 'dot_matrix', title: 'Where the 100 items stand, one dot for each', data: { parts: PARTS } },
  pictogram: { kind: 'pictogram', title: 'People in each team', data: { parts: [{ name: 'Team one', value: 60 }, { name: 'Team two', value: 35 }, { name: 'Team three', value: 80 }], each: 5, unit: ' people' } },
  proportional_area: { kind: 'proportional_area', title: 'Items handled by each group', data: { parts: GROUPS.map((name, i) => ({ name, value: [120, 45, 80, 20, 60][i]! })) } },
  nightingale_rose: { kind: 'nightingale_rose', title: 'Items handled in each month, as a rose', data: { rows: MONTHS, series: [{ name: 'Items', values: wave(12, 40, 14) }] } },
  treemap: { kind: 'treemap', title: 'Items by group and kind', data: TREE },
  sunburst: { kind: 'sunburst', title: 'Items by group and kind, in rings', data: TREE },
  circle_packing: { kind: 'circle_packing', title: 'Items by group and kind, as circles', data: TREE },
  histogram: { kind: 'histogram', title: 'How long 60 items took', data: { groups: [{ name: 'Minutes', values: spread(60, 30, 16, 5) }], unit: ' min', bins: 8 } },
  box_whisker: { kind: 'box_whisker', title: 'Time for each item, by example', data: { groups: SPREADS, unit: ' min' } },
  violin: { kind: 'violin', title: 'Time for each item, by example, with its shape', data: { groups: SPREADS, unit: ' min' } },
  density: { kind: 'density', title: 'Where the times lie, by example', data: { groups: SPREADS, unit: ' min' } },
  stem_and_leaf: { kind: 'stem_and_leaf', title: 'Minutes for each of 30 items', data: { groups: [{ name: 'Minutes', values: spread(30, 34, 18, 7).map((v) => Math.abs(v)) }], unit: ' min' } },
  tally: { kind: 'tally', title: 'Items counted today, by group', data: { counts: [{ name: 'Group one', count: 13 }, { name: 'Group two', count: 7 }, { name: 'Group three', count: 22 }, { name: 'Group four', count: 0 }] } },
  bubble: { kind: 'bubble', title: 'Time, share finished and number of items, by group', data: { points: GROUPS.map((name, i) => ({ name, x: [12, 18, 25, 31, 22][i]!, y: [82, 64, 71, 55, 90][i]!, size: [120, 45, 80, 20, 60][i]! })), xLabel: 'Minutes for each item', yLabel: 'Share finished', sizeLabel: 'Items handled', yUnit: '%' } },
};
