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

const day = (n: number) => new Date(Date.UTC(2026, 8, 1) + n * 86_400_000).toISOString().slice(0, 10);
const PRICES = Array.from({ length: 16 }, (_, i) => { const open = 50 + Math.round(8 * Math.sin(i / 2.1) + i); const close = open + Math.round(5 * Math.cos(i * 1.3)); return { label: `Week ${i + 1}`, open, close, high: Math.max(open, close) + 2 + (i % 3), low: Math.min(open, close) - 1 - (i % 4) }; });
const TURNS = [50, 52, 55, 53, 57, 61, 58, 54, 50, 52, 49, 46, 50, 55, 59, 64, 62, 66, 61, 57, 60, 65, 70, 68].map((value, i) => ({ label: `Day ${i + 1}`, value }));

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
  radar: { kind: 'radar', title: 'Share correct on five parts, by example', data: { rows: ['Part one', 'Part two', 'Part three', 'Part four', 'Part five'], series: [{ name: 'Example A', values: [82, 64, 91, 55, 73] }, { name: 'Example B', values: [70, 78, 66, 81, 60] }], unit: '%', to: 100 } },
  parallel_coordinates: { kind: 'parallel_coordinates', title: 'Four measures for each example', data: { measures: [{ name: 'Share finished', unit: '%' }, { name: 'Minutes for each', unit: ' min' }, { name: 'Steps for each' }, { name: 'Items handled' }], items: [{ name: 'Example A', values: [82, 12, 9, 120] }, { name: 'Example B', values: [64, 18, 14, 45] }, { name: 'Example C', values: [91, 25, 7, 80] }] } },
  spiral: { kind: 'spiral', title: 'Items handled each month over three years', data: { rows: Array.from({ length: 36 }, (_, i) => `${MONTHS[i % 12]} Y${Math.floor(i / 12) + 1}`), series: [{ name: 'Items', values: Array.from({ length: 36 }, (_, i) => Math.round(30 + 18 * Math.sin((i % 12) / 1.9) + i * 0.6)) }], perTurn: 12 } },
  stream: { kind: 'stream', title: 'Items handled each month, by example, as a stream', data: { rows: MONTHS, series: three(12) } },
  calendar: { kind: 'calendar', title: 'Items handled each day for thirteen weeks', data: { days: Array.from({ length: 91 }, (_, i) => ({ date: day(i), value: i % 7 > 4 ? 0 : Math.round(12 + 9 * Math.sin(i / 3.3) + (i % 5)) })) } },
  timeline: { kind: 'timeline', title: 'What happened to one item', data: { events: [{ date: day(0), what: 'Item received' }, { date: day(2), what: 'First check done' }, { date: day(9), what: 'Sent for a second opinion' }, { date: day(15), what: 'Second opinion returned' }, { date: day(16), what: 'Closed' }] } },
  gantt: { kind: 'gantt', title: 'The plan for one piece of work', data: { tasks: [{ name: 'Gather what is needed', start: day(0), end: day(6), group: 'Prepare' }, { name: 'Agree the approach', start: day(4), end: day(10), group: 'Prepare' }, { name: 'Do the first half', start: day(11), end: day(24), group: 'Do' }, { name: 'Do the second half', start: day(22), end: day(38), group: 'Do' }, { name: 'Check the result', start: day(36), end: day(44), group: 'Check' }, { name: 'Hand over', start: day(45), end: day(47), group: 'Check' }] } },
  timetable: { kind: 'timetable', title: 'One day in three rooms', data: { zone: 'Asia/Kolkata', entries: [{ row: 'Room one', what: 'Briefing', from: '09:00', to: '10:00' }, { row: 'Room one', what: 'Review', from: '11:00', to: '13:00' }, { row: 'Room two', what: 'Workshop', from: '09:30', to: '12:30' }, { row: 'Room two', what: 'Wrap-up', from: '15:00', to: '16:00' }, { row: 'Room three', what: 'Training', from: '13:00', to: '17:00' }] } },
  candlestick: { kind: 'candlestick', title: 'A made-up index, week by week', data: { periods: PRICES } },
  ohlc: { kind: 'ohlc', title: 'A made-up index, week by week, as open, high, low and close', data: { periods: PRICES } },
  kagi: { kind: 'kagi', title: 'A made-up index, by its turns of 4 or more', data: { points: TURNS, reversal: 4 } },
  point_and_figure: { kind: 'point_and_figure', title: 'A made-up index, in boxes of 2', data: { points: TURNS, box: 2 } },
};
