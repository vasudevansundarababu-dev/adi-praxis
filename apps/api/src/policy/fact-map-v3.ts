import type { FactCatalog } from '@praxis/shared';
import { jcsSha256 } from '../anvil/jcs';
import type { Tx } from '../db';
import { AppError } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { currentFactMaps, importFactMap } from './fact-map';

/**
 * TASK-NB Phase E (backlog 6, 16, 23): the rule library's fact map v3 (`adi.fact-to-schema-map.v3`), whose facts read
 * the new Synthetic Bank (Fineract, Data Tables, satellites, environment), arrives on Authoring's own "Import a fact
 * map". The file is a design file with one map per model pack; the RL Gym reads fact_map_version 1. Authoring turns
 * each pack into a version-1 map exactly as the v3 file's own section 6.7 says, and stores it like any fact map: a new
 * version for the same case kinds, the old versions kept (additive). What an entry means stays Studio's and the RL
 * Gym's (principle 9): entries are carried as the file gives them; only these are decided here:
 * - an `agent_record` step-record entry is `{from: step_record, path: <key>}` (the agent's own conclusion, from its
 *   step record); other agent_record entries (expressions over the step records, trace, rule statuses) as given;
 * - a `dataset_label` fact is read only from the dataset's labels, `{from: dataset_label, key}` (D23): any other
 *   source for it, or a label read for any other fact, refuses the file;
 * - a ZEN script fact keeps its whole compute and its worked examples (`self_test`, A-452): one without examples
 *   refuses the file (they are run in ZEN by the RL Gym, not here);
 * - retired (test artifacts), not_canonical and gap facts are `not_mapped`, with their reason, so the rules that need
 *   them stay blocked and say why.
 * Which case kinds a pack serves is not in the v3 file: they are the case kinds of the library's current map that
 * reads the same pack (its `model`). Setup values come from that map too. Nothing here names a bank, pack, fact or
 * use case (principle 16).
 */
export const FACT_MAP_V3_SCHEMA = 'adi.fact-to-schema-map.v3';

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** Episode evidence in the fact catalog (C2): what the agent's run supplies, not the case data. */
const EPISODE = 'episode_evidence';
const LABEL = 'dataset_label';

export const isFactMapV3 = (raw: unknown) => record(raw) && raw.schema === FACT_MAP_V3_SCHEMA;

export interface ConvertedPack { pack: string; caseKinds: string[]; map: Row; mapped: number; notMapped: number }
export interface Conversion { packs: ConvertedPack[]; notes: string[]; warnings: string[] }

/** Every problem refuses the whole file (nothing is written); warnings are shown and kept. Pure. */
export function convertFactMapV3(raw: unknown, catalog: FactCatalog | null, current: { map: unknown; caseKinds: string[] }[]): Conversion {
  if (!isFactMapV3(raw) || !record((raw as Row).facts)) throw new AppError(422, 'FACT_MAP_INVALID', `This is not a ${FACT_MAP_V3_SCHEMA} file: it has no facts.`);
  const file = raw as Row;
  const facts = file.facts as Row;
  if (!catalog) throw new AppError(422, 'FACT_MAP_INVALID', 'Import the fact catalog before its fact map.');
  const problems: string[] = [];
  const notes: string[] = [];
  const warnings: string[] = [];
  const byId = new Map(catalog.facts.map((f) => [f.id, f]));
  const packs = [...new Set(Object.values(facts).flatMap((f) => (record(f) && Array.isArray(f.maps) ? f.maps : []).map((m) => (record(m) ? m.pack : null)).filter((p): p is string => typeof p === 'string' && !!p)))].sort();
  if (!packs.length) problems.push('The v3 fact map names no model pack.');
  const sha256 = jcsSha256(file);
  const out: ConvertedPack[] = [];
  const outsideCatalog = new Set<string>();
  const retiredRules = new Map<string, Set<string>>();
  const caseDataFromRun = new Set<string>();
  for (const pack of packs) {
    const serving = current.filter((c) => record(c.map) && c.map.model === pack);
    if (serving.length !== 1) {
      problems.push(serving.length
        ? `More than one current fact map reads ${pack}, so the case kinds its v3 map serves are not clear.`
        : `No current fact map reads ${pack}, so Authoring can't tell which case kinds its v3 map serves. Import a fact map for those case kinds first.`);
      continue;
    }
    const base = serving[0]!;
    const entries: Row = {};
    const notMapped: Row = {};
    let party = false;
    for (const [fact, f] of Object.entries(facts)) {
      if (!record(f) || !Array.isArray(f.maps)) { problems.push(`${fact}: no maps.`); continue; }
      const maps = f.maps.filter((m): m is Row => record(m) && (m.pack === pack || m.pack === null || m.pack === undefined));
      if (!maps.length) continue;
      if (maps.length > 1) { problems.push(`${fact}: more than one map for ${pack}.`); continue; }
      const m = maps[0]!;
      const status = str(m.status) || str(f.status);
      const compute = record(m.compute) ? m.compute : null;
      const from = compute ? str(compute.from) : '';
      // D23: the planted truth is read from the dataset's labels and from nowhere else.
      const labelled = status === LABEL || str(f.status) === LABEL;
      if (labelled && (from !== LABEL || !str(compute?.key))) { problems.push(`${fact}: a dataset label fact is read only from the dataset's labels ({from: ${LABEL}, key}).`); continue; }
      if (!labelled && from === LABEL) { problems.push(`${fact}: only a dataset label fact is read from the dataset's labels (its status is ${status || 'none'}).`); continue; }
      if (!byId.has(fact)) { outsideCatalog.add(fact); continue; }
      if (!from) {
        notMapped[fact] = { reason: str(m.reason) || str(m.gap) || `No source (${status || 'no status'}).`, status };
        if (status === 'retired') for (const r of Array.isArray(f.used_by) ? f.used_by : []) if (typeof r === 'string') retiredRules.set(r, (retiredRules.get(r) ?? new Set()).add(fact));
        continue;
      }
      let entry: Row;
      if (from === 'step_record') entry = { from, path: str(compute!.key) || fact };
      else if (from === 'zen_script') {
        const examples = m.self_test;
        if (!Array.isArray(examples) || !examples.length || !examples.every((x) => record(x) && (record(x.input) || record(x.inputs)) && 'expected' in x)) {
          problems.push(`${fact}: a ZEN script fact needs worked examples (self_test: each with its input and expected output).`);
          continue;
        }
        const { party: p, customer_when_no_party: c, ...script } = compute!;
        entry = { compute: script, self_test: examples, ...(p || m.party || f.party ? { party: true } : {}), ...(c || m.customer_when_no_party ? { customer_when_no_party: true } : {}) };
      } else if (from === LABEL) entry = { from, key: str(compute!.key) };
      else entry = { ...compute! };
      if (entry.party) party = true;
      if (status === 'agent_record' && byId.get(fact)!.availability !== EPISODE) caseDataFromRun.add(fact);
      entries[fact] = entry;
    }
    const setup = record(base.map) && record(base.map.setup) ? base.map.setup : undefined;
    const names = Array.isArray(file.setup) ? file.setup.filter((n): n is string => typeof n === 'string') : [];
    const missing = names.filter((n) => !setup || !(n in setup));
    if (missing.length) warnings.push(`${pack}: the v3 map names Setup values its current map does not hold: ${missing.join(', ')}.`);
    const map: Row = {
      fact_map_version: 1,
      about: `Fact map v3 for ${pack}, made by Authoring at import from ${FACT_MAP_V3_SCHEMA} (its section 6.7).`,
      model: pack,
      case_kinds: base.caseKinds,
      catalog: { catalog_id: catalog.catalog_id, version: catalog.version, facts_sha256: jcsSha256(Object.fromEntries(Object.keys(entries).map((k) => [k, byId.get(k)]))) },
      ...(setup ? { setup } : {}),
      ...(party && record(file.party) ? { party: file.party } : {}),
      ...(record(file.roles) ? { roles: file.roles } : {}),
      ...(record(file.served_case) ? { served_case: file.served_case } : {}),
      facts: entries,
      ...(Object.keys(notMapped).length ? { not_mapped: notMapped } : {}),
      source: { schema: FACT_MAP_V3_SCHEMA, made_on: str(file.made_on) || null, schema_version: str(file.schema_version) || null, sha256, pack },
    };
    out.push({ pack, caseKinds: base.caseKinds, map, mapped: Object.keys(entries).length, notMapped: Object.keys(notMapped).length });
  }
  if (problems.length) throw new AppError(422, 'FACT_MAP_INVALID', `The v3 fact map can't be imported: ${problems.length} problem${problems.length === 1 ? '' : 's'}. ${problems.slice(0, 5).join(' ')}`, { problems });
  for (const p of out) notes.push(`${p.pack}: ${p.mapped} facts mapped, ${p.notMapped} listed as not mapped with their reason, for the case kinds ${p.caseKinds.join(', ')}.`);
  if (outsideCatalog.size) warnings.push(`${outsideCatalog.size} fact${outsideCatalog.size === 1 ? ' is' : 's are'} not in the fact catalog ${catalog.catalog_id}@${catalog.version}, so ${outsideCatalog.size === 1 ? 'it is' : 'they are'} left out (the catalog needs ${outsideCatalog.size === 1 ? 'it' : 'them'}): ${[...outsideCatalog].sort().join(', ')}.`);
  if (caseDataFromRun.size) warnings.push(`${caseDataFromRun.size} agent-record fact${caseDataFromRun.size === 1 ? ' is' : 's are'} case data in the fact catalog, but read from the agent's run: ${[...caseDataFromRun].sort().join(', ')}. The catalog should call ${caseDataFromRun.size === 1 ? 'it' : 'them'} ${EPISODE}.`);
  if (retiredRules.size) warnings.push(`${retiredRules.size} rule${retiredRules.size === 1 ? ' reads' : 's read'} a retired fact (a test artifact, not mapped), so ${retiredRules.size === 1 ? 'it stays' : 'they stay'} blocked until a new version drops it: ${[...retiredRules].sort(([a], [b]) => a.localeCompare(b)).map(([r, f]) => `${r} (${[...f].join(', ')})`).join('; ')}.`);
  return { packs: out, notes, warnings };
}

/**
 * Import a fact map file: version 1 as before, or a v3 file, converted per pack and stored as one map per pack in the
 * same transaction (all or nothing). Returns what each stored map is.
 */
export async function importFactMapFile(tx: Tx, input: { clientId: string; projectId: string; actorId: string; map: unknown; catalog: FactCatalog | null }, audit: (a: AuditInput) => Promise<void>) {
  if (!isFactMapV3(input.map)) return { v3: null, maps: [await importFactMap(tx, input, audit)] };
  const conversion = convertFactMapV3(input.map, input.catalog, await currentFactMaps(tx, input.projectId));
  const maps = [];
  for (const p of conversion.packs) maps.push({ pack: p.pack, ...(await importFactMap(tx, { ...input, map: p.map }, audit)) });
  await audit({ entityType: 'Project', entityId: input.projectId, action: 'policy.fact_map_v3_imported', after: {
    sha256: jcsSha256(input.map), packs: maps.map((m) => ({ pack: m.pack, version: m.version, sha256: m.sha256, unchanged: m.unchanged, replaces: m.replaces })), warnings: conversion.warnings.length,
  } });
  return { v3: { notes: conversion.notes, warnings: conversion.warnings }, maps };
}
