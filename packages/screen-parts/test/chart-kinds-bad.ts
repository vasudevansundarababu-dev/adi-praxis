import type { KindId } from '../src';

/** For every chart kind, data that does not fit, with the plain words it must be refused in. */
const rows = ['One', 'Two', 'Three'];
const one = [{ name: 'A', values: [1, 2, 3] }];
const two = [...one, { name: 'B', values: [3, 2, 1] }];
const nine = Array.from({ length: 9 }, (_, i) => ({ name: `S${i}`, values: [1, 2, 3] }));

export const BAD: Record<KindId, Array<{ data: unknown; why: RegExp }>> = {
  column: [{ data: { rows, series: two }, why: /needs exactly 1 series; it was given 2/ }, { data: { rows, series: [{ name: 'A', values: [1, 2] }] }, why: /has 2 values for 3 rows/ }, { data: { rows, series: [{ name: 'A', values: [1, 'x', 3] }] }, why: /not a number/ }],
  multi_set_bar: [{ data: { rows, series: one }, why: /at least 2 series; it was given 1/ }, { data: { rows, series: nine }, why: /at most 8 series/ }],
  line: [{ data: { rows: ['One'], series: [{ name: 'A', values: [1] }] }, why: /at least 2 rows; it was given 1/ }, { data: { rows, series: two, y2: {} }, why: /one scale, never two/ }],
  area: [{ data: { rows, series: two }, why: /exactly 1 series/ }],
  stacked_area: [{ data: { rows, series: [{ name: 'A', values: [1, -2, 3] }, { name: 'B', values: [1, 2, 3] }] }, why: /below zero/ }, { data: { rows, series: one }, why: /at least 2 series/ }],
  bullet: [{ data: { rows: [{ name: 'A', value: 5 }] }, why: /needs a value and a target/ }, { data: { rows: [{ name: 'A', value: 5, target: 6 }], bands: [{ name: 'x', upTo: 9 }, { name: 'y', upTo: 4 }] }, why: /rising order/ }],
  span: [{ data: { rows: [{ name: 'A', from: 9, to: 2 }] }, why: /low end \(9\) above its high end \(2\)/ }, { data: { rows: [] }, why: /needs a list of rows/ }],
  radial_bar: [{ data: { rows: Array.from({ length: 13 }, (_, i) => `R${i}`), series: [{ name: 'A', values: Array(13).fill(1) }] }, why: /at most 12 rows/ }, { data: { rows, series: [{ name: 'A', values: [1, -1, 2] }] }, why: /below zero/ }],
  radial_column: [{ data: { rows: ['One', 'Two'], series: [{ name: 'A', values: [1, 2] }] }, why: /at least 3 rows/ }],
  population_pyramid: [{ data: { rows, series: one }, why: /exactly 2 series; it was given 1/ }],
  error_bars: [{ data: { rows: [{ name: 'A', from: 1, to: 5 }] }, why: /needs its value/ }, { data: { rows: [{ name: 'A', from: 1, to: 5, value: 9 }] }, why: /outside its own low and high ends/ }],
  pie: [{ data: { parts: [{ name: 'A', value: 5 }, { name: 'B', value: -1 }] }, why: /below zero, which cannot be a part of a whole/ }, { data: { parts: [{ name: 'A', value: 0 }, { name: 'B', value: 0 }] }, why: /add up to nothing/ }, { data: { parts: Array.from({ length: 9 }, (_, i) => ({ name: `P${i}`, value: 1 })) }, why: /at most 8 parts/ }, { data: { parts: [{ name: 'A', value: 5 }] }, why: /at least two parts/ }],
  donut: [{ data: { parts: [{ name: 'A' }, { name: 'B', value: 2 }] }, why: /needs its value as a number/ }],
  marimekko: [{ data: { rows, series: one }, why: /at least 2 series/ }, { data: { rows, series: [{ name: 'A', values: [0, 0, 0] }, { name: 'B', values: [0, 0, 0] }] }, why: /add up to nothing/ }],
  dot_matrix: [{ data: { parts: [{ name: 'A', value: 2.5 }] }, why: /not a whole number of marks/ }, { data: { parts: [{ name: 'A', value: 900 }] }, why: /would need 900 marks; it shows at most 500/ }],
  pictogram: [{ data: { parts: [{ name: 'A', value: 50 }] }, why: /more than 20 figures/ }],
  proportional_area: [{ data: { parts: [{ name: 'A', value: 4 }, { name: 'B', value: 0 }] }, why: /above zero to have an area/ }],
  nightingale_rose: [{ data: { rows: ['One', 'Two'], series: [{ name: 'A', values: [1, 2] }] }, why: /at least 3 rows/ }],
  treemap: [{ data: { name: 'All', children: [{ name: 'A' }] }, why: /needs a value above zero/ }, { data: { name: 'All' }, why: /has no parts/ }, { data: { name: 'All', children: Array.from({ length: 9 }, (_, i) => ({ name: `B${i}`, value: 1 })) }, why: /at most 8, one for each series colour/ }],
  sunburst: [{ data: { name: 'All', children: [{ name: 'A', children: [{ name: 'B', children: [{ name: 'C', children: [{ name: 'D', children: [{ name: 'E', value: 1 }] }] }] }] }] }, why: /at most 4 levels/ }],
  circle_packing: [{ data: { name: 'All', children: [{ value: 3 }] }, why: /has no name/ }],
  histogram: [{ data: { groups: [{ name: 'A', values: [1, 2, 3] }] }, why: /has 3 values. This chart needs at least 5/ }, { data: { groups: [{ name: 'A', values: [1, 2, 3, 4, 5] }, { name: 'B', values: [1, 2, 3, 4, 5] }] }, why: /exactly 1 group of values; it was given 2/ }, { data: { groups: [{ name: 'A', values: [1, 2, 3, 4, 5] }], bins: 40 }, why: /whole number from 3 to 20/ }],
  box_whisker: [{ data: { groups: [{ name: 'A', values: [1, 2, 'x', 4, 5] }] }, why: /not a number/ }, { data: { groups: Array.from({ length: 9 }, (_, i) => ({ name: `G${i}`, values: [1, 2, 3, 4, 5] })) }, why: /at most 8 groups/ }],
  violin: [{ data: { groups: [{ name: 'A', values: [1, 2] }] }, why: /at least 5 to show a spread/ }],
  density: [{ data: { groups: [{ values: [1, 2, 3, 4, 5] }] }, why: /Every group needs a name/ }],
  stem_and_leaf: [{ data: { groups: [{ name: 'A', values: [12, 13.5] }] }, why: /not a whole number of zero or more/ }, { data: { groups: [{ name: 'A', values: [3, 900] }] }, why: /more than 30 tens apart/ }],
  tally: [{ data: { counts: [{ name: 'A', count: 2.5 }] }, why: /must be a whole number of zero or more/ }, { data: { counts: [{ name: 'A', count: 80 }] }, why: /counts up to 50; use a bar chart/ }],
  bubble: [{ data: { points: [{ name: 'A', x: 1, y: 2, size: 0 }], xLabel: 'X', yLabel: 'Y', sizeLabel: 'S' }, why: /must be above zero to have an area/ }, { data: { points: [{ name: 'A', x: 1, y: 2, size: 3 }] }, why: /Each of the three measures needs a name/ }],
};
