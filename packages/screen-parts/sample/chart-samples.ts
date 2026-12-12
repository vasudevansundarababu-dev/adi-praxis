/** One made-up, neutral example of every chart kind added from the catalogue. Used by the sample page and by the tests. */
import type { CatalogueSpec, KindId } from '../src';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const GROUPS = ['Group one', 'Group two', 'Group three', 'Group four', 'Group five'];
const wave = (n: number, base: number, swing: number, shift = 0) => Array.from({ length: n }, (_, i) => Math.round(base + swing * Math.sin((i + shift) / 1.7) + i * 1.5));
const three = (n: number) => ['Example A', 'Example B', 'Example C'].map((name, i) => ({ name, values: wave(n, 30 + i * 12, 9, i * 2) }));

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
};
