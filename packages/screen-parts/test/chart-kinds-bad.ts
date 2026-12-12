import type { KindId } from '../src';

/** For every chart kind, data that does not fit, with the plain words it must be refused in. */
const rows = ['One', 'Two', 'Three'];
const one = [{ name: 'A', values: [1, 2, 3] }];
const two = [...one, { name: 'B', values: [3, 2, 1] }];
const nine = Array.from({ length: 9 }, (_, i) => ({ name: `S${i}`, values: [1, 2, 3] }));

const TURNS_FLAT = [10, 11, 12, 11, 13].map((value, i) => ({ label: `D${i}`, value }));

const AB = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];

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
  radar: [{ data: { rows: ['One', 'Two'], series: [{ name: 'A', values: [1, 2] }] }, why: /at least 3 rows/ }, { data: { rows, series: [{ name: 'A', values: [1, -2, 3] }] }, why: /below zero/ }],
  parallel_coordinates: [{ data: { measures: [{ name: 'M1' }], items: [{ name: 'A', values: [1] }, { name: 'B', values: [2] }] }, why: /two to eight measures; it was given 1/ }, { data: { measures: [{ name: 'M1' }, { name: 'M2' }], items: [{ name: 'A', values: [1] }, { name: 'B', values: [2, 3] }] }, why: /"A" needs one number for each of the 2 measures/ }],
  spiral: [{ data: { rows, series: one }, why: /how many values make one turn/ }, { data: { rows, series: one, perTurn: 12 }, why: /at least one full turn: 12 values. It was given 3/ }],
  stream: [{ data: { rows, series: one }, why: /at least 2 series/ }],
  calendar: [{ data: { days: [{ date: '12/12/2026', value: 1 }] }, why: /is not a date/ }, { data: { days: [{ date: '2026-12-12', value: 1 }, { date: '2026-12-12', value: 2 }] }, why: /12 Dec 2026 is given more than once/ }, { data: { days: [{ date: '2025-01-01', value: 1 }, { date: '2026-12-12', value: 2 }] }, why: /more than a year/ }],
  timeline: [{ data: { events: [{ date: '2026-12-12', what: 'One thing' }] }, why: /at least two things/ }, { data: { events: [{ date: '2026-12-12', what: 'One' }, { date: '2026-02-30', what: 'Two' }] }, why: /is not a date/ }],
  gantt: [{ data: { tasks: [{ name: 'A', start: '2026-12-12', end: '2026-12-01' }] }, why: /ends \(01 Dec 2026\) before it starts \(12 Dec 2026\)/ }, { data: { tasks: [{ name: 'A', start: '2026-12-12' }] }, why: /needs a start date and an end date/ }],
  timetable: [{ data: { entries: [{ row: 'R', what: 'W', from: '09:00', to: '10:00' }] }, why: /always shown with its time zone/ }, { data: { zone: 'UTC', entries: [{ row: 'R', what: 'W', from: '10:00', to: '09:00' }] }, why: /ends \(09:00\) at or before it starts \(10:00\)/ }, { data: { zone: 'UTC', entries: [{ row: 'R', what: 'W', from: '9am', to: '10:00' }] }, why: /each like 09:30/ }],
  candlestick: [{ data: { periods: [{ label: 'P', open: 5, high: 4, low: 1, close: 3 }] }, why: /does not fit together/ }, { data: { periods: [{ label: 'P', open: 5, high: 6, low: 1 }] }, why: /all numbers/ }],
  ohlc: [{ data: { periods: [{ label: 'P', open: 5, high: 9, low: 6, close: 7 }] }, why: /does not fit together/ }],
  kagi: [{ data: { points: TURNS_FLAT }, why: /needs the reversal amount/ }, { data: { points: TURNS_FLAT, reversal: 50 }, why: /never move by the reversal amount \(50\)/ }, { data: { points: TURNS_FLAT.slice(0, 2), reversal: 1 }, why: /at least three values/ }],
  point_and_figure: [{ data: { points: TURNS_FLAT }, why: /needs the size of one box/ }, { data: { points: TURNS_FLAT, box: 0.01 }, why: /more than 60 boxes/ }, { data: { points: TURNS_FLAT, box: 500 }, why: /never move by a whole box/ }],
  sankey: [{ data: { nodes: AB, links: [{ from: 'a', to: 'b', value: 1 }, { from: 'b', to: 'a', value: 1 }] }, why: /go round in a loop/ }, { data: { nodes: AB, links: [{ from: 'a', to: 'b' }] }, why: /needs a value above zero/ }, { data: { nodes: AB, links: [{ from: 'a', to: 'z', value: 1 }] }, why: /not in the list of things/ }],
  parallel_sets: [{ data: { dimensions: ['One'], rows: [{ path: ['x'], value: 1 }] }, why: /two to five named features; it was given 1/ }, { data: { dimensions: ['One', 'Two'], rows: [{ path: ['x'], value: 1 }] }, why: /one category for each of the 2 features/ }],
  chord: [{ data: { nodes: Array.from({ length: 9 }, (_, i) => ({ id: `n${i}`, name: `N${i}` })), links: [{ from: 'n0', to: 'n1', value: 1 }] }, why: /at most 8 things/ }, { data: { nodes: AB, links: [{ from: 'a', to: 'a', value: 1 }] }, why: /linked to itself/ }],
  non_ribbon_chord: [{ data: { nodes: AB, links: [] }, why: /at least one link/ }],
  arc: [{ data: { nodes: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }], links: [{ from: 'a', to: 'a' }] }, why: /used for more than one thing/ }],
  network: [{ data: { nodes: [{ id: 'a', name: 'A' }], links: [] }, why: /at least two things to link/ }, { data: { nodes: Array.from({ length: 9 }, (_, i) => ({ id: `n${i}`, name: `N${i}`, group: `G${i}` })), links: [{ from: 'n0', to: 'n1' }] }, why: /at most 8 groups/ }],
  tree: [{ data: { name: 'Top' }, why: /has no parts/ }, { data: { name: 'Top', children: [{ name: 'A', children: 'x' }] }, why: /are not a list/ }],
  flow_chart: [{ data: { steps: [{ id: 's', label: 'Start' }, { id: 'd', label: 'Choose', shape: 'decision' }, { id: 'e', label: 'End' }], arrows: [{ from: 's', to: 'd' }, { from: 'd', to: 'e' }] }, why: /decision "Choose" needs at least two arrows out, each saying when/ }, { data: { steps: [{ id: 's', label: 'Start' }, { id: 'e', label: 'End' }], arrows: [{ from: 's', to: 'x' }] }, why: /is not a step/ }],
  venn: [{ data: { sets: [{ name: 'A', size: 5 }, { name: 'B', size: 9 }], shared: [] }, why: /How much A and B share is missing/ }, { data: { sets: [{ name: 'A', size: 5 }, { name: 'B', size: 9 }], shared: [{ sets: ['A', 'B'], size: 7 }] }, why: /more than the smaller of them holds/ }, { data: { sets: [{ name: 'A', size: 5 }], shared: [] }, why: /two or three sets; it was given 1/ }],
  word_cloud: [{ data: { words: [{ text: 'one', weight: 2 }, { text: 'one', weight: 3 }] }, why: /given more than once/ }, { data: { words: [{ text: 'one', weight: 0 }, { text: 'two', weight: 3 }] }, why: /needs a weight above zero/ }],
  brainstorm: [{ data: { name: 'Topic', children: Array.from({ length: 9 }, (_, i) => ({ name: `Idea ${i}` })) }, why: /at most 8/ }],
  illustration: [{ data: { picture: { src: '/p.png', width: 10, height: 10 }, notes: [{ label: 'A', text: 'B', across: 0.5, down: 0.5 }] }, why: /needs a sentence describing it/ }, { data: { picture: { src: '/p.png', describes: 'A picture.', width: 10, height: 10 }, notes: [{ label: 'A', text: 'B', across: 5, down: 0.5 }] }, why: /each from 0 to 1/ }, { data: { picture: { src: '/p.png', describes: 'A picture.', width: 10, height: 10 }, notes: [] }, why: /at least one note/ }],
  choropleth: [{ data: { regions: [{ region: 'Atlantis', value: 5 }] }, why: /"Atlantis" is not a country on this map/ }, { data: { regions: [{ region: 'India', value: 5 }, { region: '356', value: 6 }] }, why: /India is given more than once/ }, { data: { regions: [{ region: 'India' }] }, why: /value for India must be a number/ }],
  bubble_map: [{ data: { points: [{ name: 'A', lon: 200, lat: 10, value: 5 }] }, why: /"A" is not on the map: longitude runs from -180 to 180/ }, { data: { points: [{ name: 'A', lon: 20, lat: 10, value: 0 }] }, why: /needs a value above zero/ }],
  dot_map: [{ data: { points: [{ lon: 20 }] }, why: /needs its longitude and latitude as numbers/ }, { data: { points: [{ lon: 20, lat: 95 }] }, why: /latitude from -90 to 90/ }],
  connection_map: [{ data: { places: [{ id: 'a', name: 'A', lon: 1, lat: 1 }, { id: 'b', name: 'B', lon: 2, lat: 2 }], links: [{ from: 'a', to: 'c' }] }, why: /not in the list of places/ }, { data: { places: [{ id: 'a', name: 'A', lon: 1, lat: 1 }], links: [] }, why: /at least two places and one link/ }],
  flow_map: [{ data: { places: [{ id: 'a', name: 'A', lon: 1, lat: 1 }, { id: 'b', name: 'B', lon: 2, lat: 2 }], links: [{ from: 'a', to: 'b' }] }, why: /needs a value above zero/ }],
};
