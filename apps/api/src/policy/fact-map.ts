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
 */
export const FACT_MAP_MAX_FACTS = 2000;
const Entry = z.record(z.string(), z.unknown());
export const FactMapFile = z.object({
  fact_map_version: z.literal(1),
  facts: z.record(z.string().min(1).max(200), Entry),
  not_mapped: z.union([z.record(z.string(), z.unknown()), z.array(z.string())]).optional(),
  catalog: z.record(z.string(), z.unknown()).optional(),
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
    if (!unknown.length && typeof said === 'string') {
      const byId = new Map(catalog.facts.map((f) => [f.id, f]));
      const actual = jcsSha256(Object.fromEntries(Object.keys(map.facts).map((k) => [k, byId.get(k)])));
      if (actual !== said) problems.push(`The fact map was made for a different version of the fact catalog: its catalog.facts_sha256 is ${said}, but the facts it maps hash to ${actual} in ${catalog.catalog_id}@${catalog.version}. Make the map again from the current catalog.`);
    }
  }
  return { map, problems };
}

export const latestFactMap = (db: Db | Tx, projectId: string) =>
  db.policyFactMap.findFirst({ where: { projectId }, orderBy: { version: 'desc' } });

export const factMapView = (r: { version: number; sha256: string; facts: number; map: unknown; createdAt: Date }) => {
  const m = r.map as { catalog?: { facts_sha256?: unknown }; model?: unknown; not_mapped?: unknown };
  return {
    version: r.version, sha256: r.sha256, facts: r.facts,
    notMapped: Array.isArray(m.not_mapped) ? m.not_mapped.length : m.not_mapped && typeof m.not_mapped === 'object' ? Object.keys(m.not_mapped).length : 0,
    model: typeof m.model === 'string' ? m.model : null,
    catalogFactsSha256: typeof m.catalog?.facts_sha256 === 'string' ? m.catalog.facts_sha256 : null,
    at: r.createdAt.toISOString(),
  };
};

/**
 * Store a fact map for the library project: a new version, unless it is the same map as the latest (then nothing is
 * written). The next publication of the library carries it, as a new revision when only the map changed.
 */
export async function importFactMap(tx: Tx, input: { clientId: string; projectId: string; actorId: string; map: unknown; catalog: FactCatalog | null }, audit: (a: AuditInput) => Promise<void>) {
  const { map, problems } = factMapProblems(input.map, input.catalog);
  if (problems.length || !map) throw new AppError(422, 'FACT_MAP_INVALID', problems.join(' '), { problems });
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-fact-map:' + input.projectId}))`;
  const sha256 = jcsSha256(map);
  const latest = await latestFactMap(tx, input.projectId);
  if (latest?.sha256 === sha256) {
    await audit({ entityType: 'PolicyFactMap', entityId: latest.id, action: 'policy.fact_map_unchanged', after: { version: latest.version, sha256 } });
    return { ...factMapView(latest), unchanged: true };
  }
  const row = await tx.policyFactMap.create({ data: {
    clientId: input.clientId, projectId: input.projectId, version: (latest?.version ?? 0) + 1, map: map as never, sha256,
    facts: Object.keys(map.facts).length, createdById: input.actorId,
  } });
  await audit({ entityType: 'PolicyFactMap', entityId: row.id, action: 'policy.fact_map_imported', after: { version: row.version, sha256, facts: row.facts } });
  return { ...factMapView(row), unchanged: false };
}

/**
 * What a V4 export carries beside a published library revision (agreed with the RL Gym's intake, 20 Dec 2026): the
 * fact catalog the revision is written over (`name` is its pin, catalog_id@version; `document` the fact-catalog.v1
 * document; `sha256` its jcs hash), and the fact map published with the revision, if any (`map` as imported,
 * `sha256` its jcs hash). The catalog is the stored one whose pin the revision names; none is sent when it can't be
 * found, and no map when the revision has none.
 */
export async function revisionCatalogAndMap(db: Db | Tx, revision: { projectId: string; bytes: string; factMapId: string | null }) {
  const pin = (JSON.parse(revision.bytes) as { fact_catalog?: unknown }).fact_catalog;
  const rows = typeof pin === 'string' && pin ? await db.projectFactCatalog.findMany({ where: { projectId: revision.projectId }, orderBy: { version: 'desc' } }) : [];
  const catalog = rows.map((r) => FactCatalog.safeParse(r.catalog)).find((c) => c.success && `${c.data.catalog_id}@${c.data.version}` === pin);
  const map = revision.factMapId ? await db.policyFactMap.findUnique({ where: { id: revision.factMapId } }) : null;
  return {
    ...(catalog?.success ? { catalog: { name: pin as string, sha256: jcsSha256(catalog.data), document: catalog.data } } : {}),
    ...(map ? { fact_map: { sha256: map.sha256, map: map.map } } : {}),
  };
}
