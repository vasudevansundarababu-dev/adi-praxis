// Builds src/charts/maps/world.ts, the world's country outlines the map kinds draw on.
// Run by hand when the outlines need refreshing:  node scripts/build-world.mjs
// Source: Natural Earth 1:110m Admin 0 countries, version 4.1.0 (public domain), as redistributed in the
// "world-atlas" package (ISC licence), decoded with "topojson-client" (ISC licence). Nothing is fetched: both are
// read from node_modules. The outlines are drawn flat, longitude across and latitude down (the plate carree),
// two units to a degree, so a place's longitude and latitude can be put on the map with the same sum.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { feature } from 'topojson-client';

const require = createRequire(import.meta.url);
const atlas = JSON.parse(readFileSync(require.resolve('world-atlas/countries-110m.json'), 'utf8'));
const countries = feature(atlas, atlas.objects.countries).features;
const point = ([lon, lat]) => `${Math.round((lon + 180) * 20) / 10},${Math.round((90 - lat) * 20) / 10}`;
const ring = (r) => `M${r.map(point).join('L')}Z`;
const path = (g) => (g.type === 'Polygon' ? g.coordinates : g.coordinates.flat()).map(ring).join('');
const rows = countries.filter((c) => c.geometry).map((c) => ({ id: String(c.id ?? ''), name: c.properties.name, d: path(c.geometry) })).sort((a, b) => a.name.localeCompare(b.name));
const out = `/**
 * The world's country outlines, for the map kinds of the Chart widget. BUILT BY scripts/build-world.mjs; do not edit by hand.
 *
 * Source: Natural Earth, 1:110m Admin 0 countries, version 4.1.0. Natural Earth is in the public domain
 * (naturalearthdata.com/about/terms-of-use). Taken from the "world-atlas" package, version ${require('world-atlas/package.json').version} (ISC licence).
 * The names and borders are Natural Earth's own, unchanged; they are not a statement by this product about any border.
 *
 * Each outline is a path on a flat map 720 wide and 360 high: across = (longitude + 180) x 2, down = (90 - latitude) x 2.
 * \`id\` is the country's ISO 3166-1 numeric code where Natural Earth gives one.
 */
export interface MapRegion { id: string; name: string; d: string }
export const WORLD_SIZE = { width: 720, height: 360 } as const;
export const WORLD: MapRegion[] = ${JSON.stringify(rows).replace(/\},\{/g, '},\n  {').replace('[{', '[\n  {').replace(/\}\]$/, '},\n]')};
`;
writeFileSync(new URL('../src/charts/maps/world.ts', import.meta.url), out);
console.log(`${rows.length} countries, ${Math.round(out.length / 1024)} KB`);
