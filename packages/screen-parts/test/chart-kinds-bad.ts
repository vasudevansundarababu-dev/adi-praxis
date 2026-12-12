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
};
