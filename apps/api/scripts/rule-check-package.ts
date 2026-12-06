import { readFileSync, writeFileSync } from 'node:fs';
import { FactCatalog } from '@praxis/shared';
import { jcs, jcsSha256 } from '../src/anvil/jcs';

/**
 * E-012 §3.4 (owner, 28 Nov 2026): writes the rule-check package Authoring checks every rule against before the expert
 * sees it (adi.studio.rule-check-package.v1, as proposed to Studio on 29 Nov). Studio owns the package; until Studio
 * publishes it, Authoring keeps a copy made with this script from the fact catalog Studio's dry run uses
 * (kyc-judgment-openenv.facts@1, 24 facts, read from project 605fed3e on 29 Nov 2026).
 *
 *   pnpm --filter @praxis/api exec tsx scripts/rule-check-package.ts <catalog.json> <out.json> [packageVersion] [studio-c2-catalog.json]
 */
const [catalogPath, outPath, versionArg, studioC2Path] = process.argv.slice(2);
if (!catalogPath || !outPath) throw new Error('usage: rule-check-package.ts <catalog.json> <out.json> [packageVersion] [studio-c2-catalog.json]');
const live = FactCatalog.parse(JSON.parse(readFileSync(catalogPath, 'utf8')));
// The project's stored copy has lost C2's cardinality and descriptions (29 Nov 2026: citizenship and document_kinds are
// "many" in Studio's C2). Studio's own fields win where the live copy lacks them; nothing else is changed.
const c2 = studioC2Path ? FactCatalog.parse(JSON.parse(readFileSync(studioC2Path, 'utf8'))) : null;
const catalog = { ...live, facts: live.facts.map((f) => {
  const s = c2?.facts.find((x) => x.id === f.id);
  return s ? { ...f, ...(f.cardinality === undefined && s.cardinality ? { cardinality: s.cardinality } : {}), ...(f.description === undefined && s.description ? { description: s.description } : {}) } : f;
}) };

const STATES: Record<string, string> = {
  Alabama: 'AL', Alaska: 'AK', Arizona: 'AZ', Arkansas: 'AR', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', 'District of Columbia': 'DC', Florida: 'FL', Georgia: 'GA', Hawaii: 'HI', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maine: 'ME', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Mississippi: 'MS', Missouri: 'MO', Montana: 'MT', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', 'North Dakota': 'ND', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC', 'South Dakota': 'SD', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Vermont: 'VT', Virginia: 'VA', Washington: 'WA', 'West Virginia': 'WV', Wisconsin: 'WI', Wyoming: 'WY', 'Puerto Rico': 'PR',
};
// Prefixed state codes ("US-CA") are the library's jurisdiction form; the cases carry the two letters.
const stateAliases = { ...STATES, ...Object.fromEntries(Object.values(STATES).map((c) => [`US-${c}`, c])) };
const COUNTRIES: Record<string, string> = {
  'United States': 'US', 'United States of America': 'US', USA: 'US', 'U.S.': 'US', 'U.S.A.': 'US', America: 'US',
  Canada: 'CA', Mexico: 'MX', 'United Kingdom': 'GB', UK: 'GB', 'Great Britain': 'GB', Germany: 'DE', France: 'FR', India: 'IN', China: 'CN', Japan: 'JP', Brazil: 'BR', Australia: 'AU', Philippines: 'PH', 'South Korea': 'KR', Vietnam: 'VN', Colombia: 'CO', 'El Salvador': 'SV', Guatemala: 'GT', Honduras: 'HN', 'Dominican Republic': 'DO', Cuba: 'CU', Italy: 'IT', Spain: 'ES', Ireland: 'IE', Nigeria: 'NG',
};

const body = {
  schema_version: 'adi.studio.rule-check-package.v1',
  package_id: 'kyc-judgment-openenv.rule-check',
  package_version: Number(versionArg ?? 1),
  published_at: '2026-11-29T00:00:00.000Z',
  publisher: 'authoring-copy',
  library_format: 'adi.utility.policy-library.v1.1',
  fact_catalog: catalog,
  value_codes: {
    governing_state: { pattern: '^[A-Z]{2}$', expected: 'a two-letter state code, such as CA', aliases: stateAliases },
    citizenship: { pattern: '^[A-Z]{2}$', expected: 'an ISO country code, such as US', aliases: COUNTRIES },
    residency: { pattern: '^[A-Z]{2}$', expected: 'an ISO country code, such as US', aliases: COUNTRIES },
  },
};
const pkg = { ...body, package_sha256: jcsSha256(body) };
writeFileSync(outPath, `${jcs(pkg)}\n`);
console.log(JSON.stringify({ out: outPath, package_sha256: pkg.package_sha256, facts: catalog.facts.length }));
