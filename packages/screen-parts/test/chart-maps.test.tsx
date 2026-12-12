import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHART_SAMPLES } from '../sample/chart-samples';
import { Chart, onMap, regionFor, WORLD, WORLD_SIZE } from '../src';
import { mount } from './helpers';

const reach = { fetch: vi.fn(), xhr: vi.fn() };
beforeEach(() => { reach.fetch.mockReset(); reach.xhr.mockReset(); vi.stubGlobal('fetch', reach.fetch); vi.stubGlobal('XMLHttpRequest', class { constructor() { reach.xhr(); } }); });
afterEach(() => vi.unstubAllGlobals());

describe('the maps: boundary data held in the package, and no call to any outside service', () => {
  it('holds the world\'s country outlines, each with a name and a path that stays on the map', () => {
    expect(WORLD.length).toBe(177);
    expect(new Set(WORLD.map((r) => r.name)).size).toBe(177);
    for (const r of WORLD) {
      expect(r.name.length).toBeGreaterThan(1);
      expect(r.d.startsWith('M')).toBe(true);
      for (const m of r.d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)) { expect(Number(m[1])).toBeGreaterThanOrEqual(0); expect(Number(m[1])).toBeLessThanOrEqual(WORLD_SIZE.width); expect(Number(m[2])).toBeGreaterThanOrEqual(0); expect(Number(m[2])).toBeLessThanOrEqual(WORLD_SIZE.height); }
    }
  });
  it('the file says where the outlines came from and under what terms', () => {
    const file = fs.readFileSync(path.resolve(__dirname, '../src/charts/maps/world.ts'), 'utf8');
    expect(file).toContain('Natural Earth');
    expect(file).toContain('public domain');
    expect(file).toContain('ISC licence');
  });
  it('puts a longitude and latitude where the outlines are: the corners, the middle, and a place inside its country', () => {
    expect(onMap(-180, 90)).toEqual([0, 0]);
    expect(onMap(180, -90)).toEqual([720, 360]);
    expect(onMap(0, 0)).toEqual([360, 180]);
    const [x, y] = onMap(133, -25);
    const outline = [...regionFor('Australia')!.d.matchAll(/([\d.]+),([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(x).toBeGreaterThan(Math.min(...outline.map((p) => p[0]!)));
    expect(x).toBeLessThan(Math.max(...outline.map((p) => p[0]!)));
    expect(y).toBeGreaterThan(Math.min(...outline.map((p) => p[1]!)));
    expect(y).toBeLessThan(Math.max(...outline.map((p) => p[1]!)));
  });
  it('finds a country by its name, in any case, or by its numeric code, and nothing else', () => {
    expect(regionFor('India')?.name).toBe('India');
    expect(regionFor('  india ')?.name).toBe('India');
    expect(regionFor('356')?.name).toBe('India');
    expect(regionFor('Atlantis')).toBeUndefined();
    expect(regionFor('')).toBeUndefined();
  });
  it.each(['choropleth', 'bubble_map', 'dot_map', 'connection_map', 'flow_map'] as const)('%s: draws every outline, with no picture or tile brought in from elsewhere, and makes no call', (id) => {
    const s = mount(<Chart spec={CHART_SAMPLES[id]} />);
    expect(s.all('figure svg[role="img"] path[data-region]').length).toBe(177);
    expect(s.all('image, img, iframe, script, link').length).toBe(0);
    expect(s.host.innerHTML).not.toMatch(/https?:\/\//);
    expect(reach.fetch).not.toHaveBeenCalled();
    expect(reach.xhr).not.toHaveBeenCalled();
  });
  it('choropleth: shades only the countries given, darker for higher, and shows the lower-to-higher scale', () => {
    const s = mount(<Chart spec={{ kind: 'choropleth', title: 'Two countries', data: { regions: [{ region: 'India', value: 10 }, { region: 'Brazil', value: 90 }] } }} />);
    const shaded = s.all('figure svg[role="img"] path[data-region]').filter((p) => !p.getAttribute('class')!.includes('fill-heat-0'));
    expect(shaded.map((p) => [p.querySelector('title')?.textContent, p.getAttribute('class')!.match(/fill-heat-\d/)?.[0]])).toEqual([['Brazil · 90', 'fill-heat-5'], ['India · 10', 'fill-heat-1']]);
    expect(s.one('[data-legend="scale"]').textContent).toBe('LowerHigher');
  });
  it('bubble map: the area of a bubble carries its value; a dot map draws every dot the same', () => {
    const bubbles = mount(<Chart spec={{ kind: 'bubble_map', title: 'Two places', data: { points: [{ name: 'Big', lon: 0, lat: 0, value: 400 }, { name: 'Small', lon: 10, lat: 10, value: 100 }] } }} />);
    const [big, small] = bubbles.all('figure svg circle').map((c) => Number(c.getAttribute('r')));
    expect(big! / small!).toBeCloseTo(2, 5);
    const dots = mount(<Chart spec={CHART_SAMPLES.dot_map} />);
    expect(new Set(dots.all('figure svg circle').map((c) => c.getAttribute('r'))).size).toBe(1);
    expect(dots.all('figure svg circle')).toHaveLength(140);
  });
  it('flow map: an arrow for the direction and a thicker line for a larger flow; a connection map has neither', () => {
    const flow = mount(<Chart spec={CHART_SAMPLES.flow_map} />);
    const lines = flow.all('figure svg path[marker-end]');
    expect(lines).toHaveLength(5);
    const widths = lines.map((l) => Number(l.getAttribute('stroke-width')));
    expect(widths[0]).toBe(Math.max(...widths));
    expect(widths[3]).toBe(Math.min(...widths));
    const links = mount(<Chart spec={CHART_SAMPLES.connection_map} />);
    expect(links.all('figure svg path[marker-end]')).toEqual([]);
    expect(new Set(links.all('figure svg path[stroke-width]').map((l) => l.getAttribute('stroke-width'))).size).toBe(1);
  });
});
