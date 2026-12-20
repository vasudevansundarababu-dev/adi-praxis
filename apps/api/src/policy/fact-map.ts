import { z } from 'zod';
import { FactCatalog } from '@praxis/shared';
import { jcsSha256 } from '../anvil/jcs';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';
import type { AuditInput } from '../platform/audit';

/**
 * 20 Dec 2026: a library's fact map, which says where each catalog fact's value comes from. There is one format,
 * agreed by Studio's case generator and the RL Gym's grader: `fact_map_version` 1; `facts` keyed by catalog fact,
 * each entry an object (`from` and its settings: `expr` trees, `field`, `derivation`, `setup`, with `party: true` read
 * once per party); optional `model`, `catalog`, `setup`, `party` and `not_mapped` blocks. Authoring only checks that
 * the map names catalog facts and stores it as given, with its canonical hash: what an entry means is for Studio and
 * the RL Gym (principle 9). Nothing here names a bank, model pack or use case.
 *
 * Owner, 20 Dec 2026: a map also lists the template case kinds it serves (`case_kinds`). One library can serve
 * templates on different case models, so it holds one current map per set of case kinds, and a project's export
 * takes, automatically, the one map whose case kinds cover all of its template's (no Setup control, no PM step).
 */
export const FACT_MAP_MAX_FACTS = 2000;
const Entry = z.record(z.string(), z.unknown());
export const FactMapFile = z.object({
  fact_map_version: z.literal(1),
  facts: z.record(z.string().min(1).max(200), Entry),
  not_mapped: z.union([z.record(z.string(), z.unknown()), z.array(z.string())]).optional(),
  catalog: z.record(z.string(), z.unknown()).optional(),
  case_kinds: z.array(z.string().min(1).max(200)).min(1).max(50),
}).passthrough();
export type FactMapFile = z.infer<typeof FactMapFile>;

const notMappedIds = (m: FactMapFile) => (Array.isArray(m.not_mapped) ? m.not_mapped : Object.keys(m.not_mapped ?? {}));

/** What stops a fact map being stored against the catalog, in plain words. */
export function factMapProblems(raw: unknown, catalog: FactCatalog | null): { map: FactMapFile | null; problems: string[] } {
  const parsed = FactMapFile.safeParse(raw);
  if (!parsed.success) return { map: null, problems: parsed.error.issues.slice(0, 5).map((i) => `Fact map ${i.path.join('.') || 'file'}: ${i.message}`) };
  const map = parsed.data;
  const problems: string[] = [];
  if (!catalog) problems.push('Import the fact catalog before its fact map.');
  if (new Set(map.case_kinds).size !== map.case_kinds.length) problems.push('The fact map lists a case kind twice in case_kinds.');
  const count = Object.keys(map.facts).length;
  if (!count) problems.push('The fact map maps no facts.');
  if (count > FACT_MAP_MAX_FACTS) problems.push(`The fact map has ${count} facts; at most ${FACT_MAP_MAX_FACTS}.`);
  if (catalog) {
    const ids = new Set(catalog.facts.map((f) => f.id));
    const unknown = [...Object.keys(map.facts), ...notMappedIds(map)].filter((f) => !ids.has(f));
    if (unknown.length) problems.push(`The fact map names ${unknown.length} fact${unknown.length === 1 ? '' : 's'} that the fact catalog ${catalog.catalog_id}@${catalog.version} doesn't have: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ', …' : ''}.`);
    // The same check the RL Gym makes on the export (agreed 20 Dec): the map's `catalog.facts_sha256` is the jcs hash
    // of {fact id: catalog entry} over the facts it maps. A map made for an earlier catalog is caught here, at import.
    const said = map.catalog?.facts_sha256;
    if (typeof said !== 'string' || !/^[0-9a-f]{64}$/.test(said)) problems.push('The fact map doesn\'t say which fact catalog it was made for: add catalog.facts_sha256, the jcs SHA-256 of {fact id: catalog entry} over the facts it maps.');
    else if (!unknown.length) {
      const byId = new Map(catalog.facts.map((f) => [f.id, f]));
      const actual = jcsSha256(Object.fromEntries(Object.keys(map.facts).map((k) => [k, byId.get(k)])));
      if (actual !== said) problems.push(`The fact map was made for a different version of the fact catalog: its catalog.facts_sha256 is ${said}, but the facts it maps hash to ${actual} in ${catalog.catalog_id}@${catalog.version}. Make the map again from the current catalog.`);
    }
  }
  return { map, problems };
}

export const caseKindsOf = (map: { case_kinds: string[] }) => [...new Set(map.case_kinds)].sort();
const keyOf = (kinds: string[]) => [...kinds].sort().join('\n');
const words = (kinds: string[]) => kinds.join(', ');

/** The library's current fact maps: the latest version for each set of case kinds, newest first. */
export async function currentFactMaps(db: Db | Tx, projectId: string) {
  const rows = await db.policyFactMap.findMany({ where: { projectId }, orderBy: { version: 'desc' } });
  const seen = new Set<string>();
  return rows.filter((r) => { const k = keyOf(r.caseKinds); if (seen.has(k)) return false; seen.add(k); return true; });
}

export const factMapView = (r: { version: number; sha256: string; facts: number; map: unknown; caseKinds: string[]; createdAt: Date }) => {
  const m = r.map as { catalog?: { facts_sha256?: unknown }; model?: unknown; not_mapped?: unknown };
  return {
    version: r.version, sha256: r.sha256, facts: r.facts, caseKinds: r.caseKinds,
    notMapped: Array.isArray(m.not_mapped) ? m.not_mapped.length : m.not_mapped && typeof m.not_mapped === 'object' ? Object.keys(m.not_mapped).length : 0,
    model: typeof m.model === 'string' ? m.model : null,
    catalogFactsSha256: typeof m.catalog?.facts_sha256 === 'string' ? m.catalog.facts_sha256 : null,
    at: r.createdAt.toISOString(),
  };
};

/**
 * Store a fact map for the library project: a new version, unless it is the same map as a current one (then nothing
 * is written). A map for the same case kinds replaces the current one; a map that shares some case kinds with another
 * current map is refused, so that a template's case kinds are never served by two maps. The next publication of the
 * library carries the current maps, as a new revision when only a map changed.
 */
export async function importFactMap(tx: Tx, input: { clientId: string; projectId: string; actorId: string; map: unknown; catalog: FactCatalog | null }, audit: (a: AuditInput) => Promise<void>) {
  const { map, problems } = factMapProblems(input.map, input.catalog);
  if (problems.length || !map) throw new AppError(422, 'FACT_MAP_INVALID', problems.join(' '), { problems });
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-fact-map:' + input.projectId}))`;
  const sha256 = jcsSha256(map);
  const kinds = caseKindsOf(map);
  const current = await currentFactMaps(tx, input.projectId);
  const same = current.find((r) => r.sha256 === sha256);
  if (same) {
    await audit({ entityType: 'PolicyFactMap', entityId: same.id, action: 'policy.fact_map_unchanged', after: { version: same.version, sha256 } });
    return { ...factMapView(same), unchanged: true, replaces: null as number | null };
  }
  const clashes = current.filter((r) => keyOf(r.caseKinds) !== keyOf(kinds) && r.caseKinds.some((k) => kinds.includes(k)));
  if (clashes.length) {
    const said = clashes.map((c) => `Fact map version ${c.version} already serves ${words(kinds.filter((k) => c.caseKinds.includes(k)))} (its case kinds: ${words(c.caseKinds)}).`);
    throw new AppError(422, 'FACT_MAP_CASE_KINDS_TAKEN', `${said.join(' ')} A map for exactly the same case kinds replaces one; otherwise list other case kinds.`);
  }
  const replaced = current.find((r) => keyOf(r.caseKinds) === keyOf(kinds)) ?? null;
  const latest = await tx.policyFactMap.findFirst({ where: { projectId: input.projectId }, orderBy: { version: 'desc' }, select: { version: true } });
  const row = await tx.policyFactMap.create({ data: {
    clientId: input.clientId, projectId: input.projectId, version: (latest?.version ?? 0) + 1, map: map as never, caseKinds: kinds, sha256,
    facts: Object.keys(map.facts).length, createdById: input.actorId,
  } });
  await audit({ entityType: 'PolicyFactMap', entityId: row.id, action: 'policy.fact_map_imported', after: { version: row.version, sha256, facts: row.facts, caseKinds: kinds, replaces: replaced?.version ?? null } });
  return { ...factMapView(row), unchanged: false, replaces: replaced?.version ?? null };
}

/**
 * The current maps that don't fit the catalog a publication is written over (review of PR #170): a revision never
 * pairs a catalog with a map made for another version of it. Each in plain words, naming the map.
 */
export function mapsOffCatalog(maps: { version: number; map: unknown }[], catalog: FactCatalog | null): string[] {
  return maps.flatMap((m) => {
    const { problems } = factMapProblems(m.map, catalog);
    return problems.length ? [`Fact map version ${m.version} does not fit the fact catalog this revision is written over${catalog ? ` (${catalog.catalog_id}@${catalog.version})` : ''}: ${problems.join(' ')} Import the map again, made from this catalog.`] : [];
  });
}

/** What a published revision records of its fact maps. */
export type PublishedFactMap = { id: string; version: number; sha256: string; caseKinds: string[] };
export const publishedFactMaps = (v: unknown): PublishedFactMap[] => (Array.isArray(v) ? v as PublishedFactMap[] : []);
/** The same set of maps, whatever the order. */
export const factMapsKey = (maps: { sha256: string }[]) => maps.map((m) => m.sha256).sort().join(',');

/** A template's case kinds, from its published release (the compiled template's `case_kinds`). */
export function templateCaseKinds(handoff: unknown): string[] {
  const t = (handoff as { compiled?: { template?: { case_kinds?: unknown } } } | null)?.compiled?.template?.case_kinds;
  return Array.isArray(t) ? [...new Set(t.map((k) => String((k as { name?: unknown })?.name ?? '')).filter(Boolean))].sort() : [];
}

/**
 * The fact map a project's export ships: the one map of the library revision whose case kinds cover all of the
 * template's. None when no map does, or when more than one does; then the reason, in words naming the case kinds.
 */
export function pickFactMap(maps: PublishedFactMap[], kinds: string[], revision: number): { map: PublishedFactMap | null; notice: string | null } {
  const covering = maps.filter((m) => kinds.every((k) => m.caseKinds.includes(k)));
  if (covering.length === 1) return { map: covering[0]!, notice: null };
  const tail = 'The export goes without a fact map, and the RL Gym shows the facts as unmapped.';
  if (!covering.length) return { map: null, notice: `No fact map for the case kinds ${words(kinds) || '(none)'} in library revision ${revision}. ${tail}` };
  return { map: null, notice: `More than one fact map in library revision ${revision} serves the case kinds ${words(kinds)} (versions ${covering.map((m) => m.version).join(', ')}). ${tail}` };
}

/**
 * What a V4 export carries beside a published library revision (agreed with the RL Gym's intake, 20 Dec 2026): the
 * fact catalog the revision is written over (`name` is its pin, catalog_id@version; `document` the fact-catalog.v1
 * document; `sha256` its jcs hash), and the fact map picked for the project's template (`map` as imported, `sha256`
 * its jcs hash). The catalog is the stored one whose pin the revision names; none is sent when it can't be found,
 * and no map when none was picked.
 */
export async function revisionCatalogAndMap(db: Db | Tx, revision: { projectId: string; bytes: string }, picked: { id: string } | null) {
  const pin = (JSON.parse(revision.bytes) as { fact_catalog?: unknown }).fact_catalog;
  const rows = typeof pin === 'string' && pin ? await db.projectFactCatalog.findMany({ where: { projectId: revision.projectId }, orderBy: { version: 'desc' } }) : [];
  const catalog = rows.map((r) => FactCatalog.safeParse(r.catalog)).find((c) => c.success && `${c.data.catalog_id}@${c.data.version}` === pin);
  const map = picked ? await db.policyFactMap.findUnique({ where: { id: picked.id } }) : null;
  return {
    ...(catalog?.success ? { catalog: { name: pin as string, sha256: jcsSha256(catalog.data), document: catalog.data } } : {}),
    ...(map ? { fact_map: { sha256: map.sha256, map: map.map } } : {}),
  };
}
