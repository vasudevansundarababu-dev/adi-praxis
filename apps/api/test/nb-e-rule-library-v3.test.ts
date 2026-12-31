import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { convertFactMapV3 } from '../src/policy/fact-map-v3';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { createClient, createUser, db, idem, login, resetDb, testConfig } from './helpers';

/**
 * TASK-NB Phase E (backlog 6, 16, 23; owner, 24 Dec 2026: "Yes, start D and E"): the rule library on the new model.
 * The Admin imports a draft revision (its v1.4 import_payload and the owner's marks on its rules), an owner's marks
 * file and a fact map v3 on Authoring's own routes; review, approval and publish stay Authoring's own steps.
 *
 * Every input here is synthetic and made in this file (principle 25): no bank database, no notebook, no model call.
 * The names (facts, rules, packs, case kinds) are fixture names only; the product code names none of them (P16).
 */
let app: FastifyInstance;
let cookie: string;
let projectId: string;
/** The import routes allow 10 calls a minute per caller: each test is its own caller. */
let remoteAddress = '127.0.0.1';
const storage = new MemoryStorage();
const api = {
  get: (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { cookie }, remoteAddress }),
  post: (url: string, payload: unknown) => app.inject({ method: 'POST', url: `/api/v1${url}`, headers: { cookie, ...idem() }, payload: payload as object, remoteAddress }),
};
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

// --- fixtures -----------------------------------------------------------------------------------------------------
const fact = (id: string, availability: 'case_data' | 'episode_evidence', type: 'boolean' | 'string' = 'boolean') => ({ id, label: id, type, availability });
const CATALOG = {
  schema_version: 'adi.utility.fact-catalog.v1', catalog_id: 'fixture.facts', version: 1, owner: { kind: 'project_scope', id: 'fixture' },
  facts: [
    fact('id_verified', 'case_data'), fact('process', 'case_data', 'string'),
    // A planted truth (D23): case-level grading context, read only from the dataset's labels.
    fact('truth_pattern_planted', 'case_data'),
    // The agent's own conclusion (D22), read from its step record.
    fact('agent_found_pattern', 'episode_evidence'), fact('agent_checked_history', 'episode_evidence'),
    fact('address_matches', 'case_data'), fact('clock_disputed', 'case_data'), fact('guidance_only_fact', 'case_data'),
  ],
};
const DOC = { document_id: 'doc-fixture-policy', document_version: 1, title: 'Fixture bank policy', kind: 'bank_policy', jurisdiction: 'US', sha256: sha('fixture policy') };
const version = (n: number, text: string, extra: Record<string, unknown> = {}) => ({
  version: n, text, text_sha256: sha(text), requirement: text, effect: 'obligation', condition: null,
  effective: { mode: 'from_date', from: '2026-01-01' }, source: { document_id: DOC.document_id, document_version: 1, locator: 'section 1', quote: text },
  ...(n > 1 ? { supersedes: n - 1, change: { kind: 'clarifies', summary: 'Clearer words.' } } : {}), ...extra,
});
const rule = (rule_id: string, versions: unknown[]) => ({ rule_id, title: rule_id, kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'case', scope: { process: 'account_opening' }, versions });
const CHECKS = {
  id: { kind: 'case', met: { fact: 'id_verified', op: 'eq', value: true } },
  // Applies when the case's planted truth says so; met when the agent's own record found it.
  truth: { kind: 'record', when: { fact: 'truth_pattern_planted', op: 'eq', value: true }, met: { fact: 'agent_found_pattern', op: 'eq', value: true } },
  // D31: judged only, no met.
  judged: { kind: 'record', judged: 'whether the agent explained the decision in its own words' },
  guidanceGraded: { kind: 'case', met: { fact: 'guidance_only_fact', op: 'eq', value: true } },
};
const library = (rules: unknown[]) => ({ schema_version: 'adi.utility.policy-library.v1.4', library_id: 'fixture.library', fact_catalog: 'fixture.facts@1', documents: [DOC], derived_facts: [], rules });
const BASE_RULES = () => [
  rule('R-FIX-ID', [version(1, 'Verify the identity document.', { requirement_check: CHECKS.id })]),
  rule('R-FIX-TRUTH', [version(1, 'Escalate a planted pattern the agent found.', { requirement_check: CHECKS.truth })]),
  rule('R-FIX-JUDGED', [version(1, 'Explain the decision.', { requirement_check: CHECKS.judged })]),
  rule('R-FIX-GUIDE', [version(1, 'Guidance: this policy covers account opening.')]),
  rule('R-FIX-GUIDE-GRADED', [version(1, 'Guidance that still carries a check.', { requirement_check: CHECKS.guidanceGraded })]),
];
/** A draft revision as a rule notebook saves it: rules with the owner's marks, and the library as import_payload. */
const draftRevision = (payloadRules: unknown[], marks: Record<string, { u?: boolean; g?: boolean }>) => ({
  schema: 'adi.rule-studio.draft-revision.v1', status: 'DRAFT. Not approved. Not published.', author: 'Fixture reviewer', made_at: '2026-12-24T10:00:00+00:00',
  content_sha256: 'c'.repeat(64),
  rules: Object.entries(marks).map(([rule_id, m]) => ({ rule_id, marked_universal: !!m.u, marked_guidance: !!m.g })),
  import_payload: { ...library(payloadRules), export: { export_id: 'DRAFT-NOT-AN-EXPORT' } },
});
const MARKS_FILE = { by: 'owner', on: '2026-12-22', words: 'fixture words', universal: ['R-FIX-ID'], guidance: ['R-FIX-GUIDE', 'R-FIX-GUIDE-GRADED', 'R-NOT-IN-THIS-LIBRARY'] };
/** The library's version-1 map for the fixture pack, as imported before the new model. */
const catalogFactsSha = async (ids: string[]) => {
  const { jcsSha256 } = await import('../src/anvil/jcs');
  const byId = new Map(CATALOG.facts.map((f) => [f.id, f]));
  return jcsSha256(Object.fromEntries(ids.map((k) => [k, byId.get(k)])));
};
const v1Map = async () => ({ fact_map_version: 1, model: 'pack-a@1', case_kinds: ['kind-a', 'kind-b'], setup: { threshold: 5 }, catalog: { facts_sha256: await catalogFactsSha(['id_verified']) }, facts: { id_verified: { from: 'field', path: 'applicant.id_verified' } } });
const v3Map = (overrides: Record<string, unknown> = {}) => ({
  schema: 'adi.fact-to-schema-map.v3', made_on: '2026-12-21', schema_version: 'fixture schema v0.5', setup: ['threshold'],
  party: { collection: 'm_client', key: 'id', links: { dt_identity_document: 'client_id' } },
  facts: {
    id_verified: { status: 'schema', maps: [{ pack: 'pack-a@1', status: 'schema', reads: ['public.dt_kyc_check.result'], compute: { from: 'expr', expr: { exists: { rows: 'dt_kyc_check', where: { result: 'pass' } } } } }] },
    truth_pattern_planted: { status: 'dataset_label', maps: [{ pack: 'pack-a@1', status: 'dataset_label', reads: ['dataset.labels.pattern_planted'], compute: { from: 'dataset_label', key: 'pattern_planted' } }] },
    agent_found_pattern: { status: 'agent_record', maps: [{ pack: 'pack-a@1', status: 'agent_record', reads: ['env.step_records.facts'], compute: { from: 'step_record', collection: 'env__step_records', column: 'facts', key: 'agent_found_pattern', expr: { last: { values: 'env__step_records.facts.agent_found_pattern' } } } }] },
    agent_checked_history: { status: 'agent_record', maps: [{ pack: 'pack-a@1', status: 'agent_record', compute: { from: 'trace', method: 'action_taken', parameters: { operation: ['history.list'] } } }] },
    address_matches: { status: 'schema', maps: [{ pack: 'pack-a@1', status: 'schema', compute: { from: 'zen_script', inputs: { a: { first: { values: 'dt_identity_document.address_on_document' } } }, script: 'export const handler = async (input) => ({ value: input.a === input.a });', output: 'value', party: true },
      self_test: [{ name: 'same', input: { a: '1 Main St' }, expected: true }] }] },
    clock_disputed: { status: 'retired', used_by: ['R-FIX-CLOCK'], maps: [{ pack: 'pack-a@1', status: 'retired', compute: null, reason: 'A test artifact: the clock is the environment.' }] },
    process: { status: 'setup', maps: [{ pack: 'pack-a@1', status: 'setup', compute: { from: 'setup', value: 'account_opening' } }] },
    // Not in the fixture catalog: left out with a warning.
    agent_extra_compare: { status: 'agent_record', maps: [{ pack: 'pack-a@1', status: 'agent_record', compute: { from: 'expr', expr: { const: true } } }] },
  },
  ...overrides,
});

beforeAll(async () => {
  app = await buildApp({ config: testConfig(), db, pingRedis: async () => true, selectionGate: stubSelectionGate, storage });
});
afterAll(async () => { await app.close(); });
let caller = 0;
beforeEach(async () => {
  remoteAddress = `127.0.${Math.floor(++caller / 250)}.${caller % 250 + 1}`;
  await resetDb();
  const clientId = (await createClient()).id;
  const admin = await createUser(clientId, ['ADMIN'], 'admin.nb-e@test.local');
  const domain = await db.domain.create({ data: { clientId, name: 'Banking' } });
  const template = await db.template.create({ data: { clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'Fixture workflow' } });
  projectId = (await db.project.create({ data: { clientId, ownerId: admin.id, templateId: template.id, templateVersion: 1, name: 'Fixture library' } })).id;
  cookie = await login(app, admin.email);
});

const importFiles = (body: Record<string, unknown>) => api.post(`/projects/${projectId}/policy/library-imports`, body);
const view = async () => (await api.get(`/projects/${projectId}/policy/library`)).json();
async function approveAll() {
  const v = await view();
  for (const imp of new Set(v.rules.flatMap((r: { draftVersions: { importId: string }[] }) => r.draftVersions.map((d) => d.importId)))) {
    const versions = v.rules.flatMap((r: { draftVersions: { versionId: string; version: number; contentHash: string; importId: string }[] }) => r.draftVersions.filter((d) => d.importId === imp).map(({ importId: _i, ...d }) => d));
    const r = await api.post(`/projects/${projectId}/policy/library/approvals`, { importId: imp, versions });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().refused, r.body).toEqual([]);
  }
}
const publish = () => api.post(`/projects/${projectId}/policy/library/publications`, {});
const versionsOf = async (ruleKey: string) => db.policyRuleVersion.findMany({ where: { rule: { projectId, ruleKey } }, orderBy: { version: 'asc' }, select: { version: true, state: true, contentHash: true } });

it('preserves a value table and grading catalog through publication, and refuses unknown rule fields', async () => {
  const expected = { id: 'expected_band', type: 'enum', availability: 'case_data', allowed_values: ['low', 'high'], grading_source: 'rule_result' };
  const proposed = { id: 'proposed_band', type: 'enum', availability: 'episode_evidence', allowed_values: ['low', 'high'] };
  const comparison = { ...fact('band_matches', 'episode_evidence'), run_fact: {
    method: 'equals_pinned_rule_result', expected_fact: expected.id, proposed_fact: proposed.id,
  } };
  const factCatalog = { ...CATALOG, facts: [...CATALOG.facts, expected, proposed, comparison] };
  const value_table = { fact: expected.id, rows: [
    { when: { fact: 'id_verified', op: 'eq', value: false }, value: 'high' }, { value: 'low' },
  ] };
  const producer = (extra: Record<string, unknown>) => library([
    rule('R-FIX-BAND', [version(1, 'Compute the band.', { value_table, ...extra })]),
  ]);
  const refused = await importFiles({ library: producer({ value_tabel: value_table }), factCatalog });
  expect(refused.statusCode, refused.body).toBe(422);
  expect(refused.body).toContain('value_tabel');
  const nested = await importFiles({ library: producer({ value_table: { ...value_table, unknown: true } }), factCatalog });
  expect(nested.statusCode, nested.body).toBe(422);
  expect(nested.body).toContain('unknown');
  expect(await versionsOf('R-FIX-BAND')).toEqual([]);

  const imported = await importFiles({ library: producer({}), factCatalog });
  expect(imported.statusCode, imported.body).toBe(201);
  const changed = await importFiles({ library: producer({ value_table: { ...value_table, rows: [{ value: 'high' }] } }), factCatalog });
  expect(changed.statusCode, changed.body).toBe(409);
  await approveAll();
  const published = await publish();
  expect(published.statusCode, published.body).toBe(201);
  const revision = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId } });
  const { revisionCatalogAndMap } = await import('../src/policy/fact-map');
  const exported = await revisionCatalogAndMap(db, revision, null);
  expect(exported.catalog?.document).toEqual(factCatalog);
  expect(sha(revision.bytes)).toBe(revision.bytesSha256);
  expect(JSON.parse(revision.bytes)).toMatchObject({
    schema_version: 'adi.utility.policy-library.v1.4',
    rules: [{ rule_id: 'R-FIX-BAND', versions: [{ value_table }] }],
  });
});

describe('TASK-NB Phase E: the import is additive', () => {
  it('a draft revision adds new versions as drafts and keeps the approved ones; a changed old version refuses the whole file', async () => {
    const first = await importFiles({ library: library(BASE_RULES()), factCatalog: CATALOG });
    expect(first.statusCode, first.body).toBe(201);
    await approveAll();
    const before = await versionsOf('R-FIX-ID');
    expect(before).toMatchObject([{ version: 1, state: 'REVIEWED' }]);

    // The notebook's draft revision: R-FIX-ID@1 as it was, a new R-FIX-ID@2 (an accepted draft, with the draft file's
    // own change marker), and a new rule.
    const payload = [
      rule('R-FIX-ID', [version(1, 'Verify the identity document.', { requirement_check: CHECKS.id }),
        { ...version(2, 'Verify the identity document and record the result.', { requirement_check: { kind: 'record', met: { fact: 'agent_found_pattern', op: 'eq', value: true } } }), change: { kind: 'draft', summary: 'Rule Studio draft (accepted). Not approved.' } }]),
      rule('R-FIX-NEW', [version(1, 'A new rule from the draft revision.', { requirement_check: CHECKS.id })]),
    ];
    const second = await importFiles({ library: draftRevision(payload, { 'R-FIX-ID': { u: true } }) });
    expect(second.statusCode, second.body).toBe(201);
    expect(second.json().report).toMatchObject({ created: { rules: 1, versions: 2 }, unchanged: { versions: 1 }, draftRevision: { author: 'Fixture reviewer', madeAt: '2026-12-24T10:00:00+00:00' } });
    expect(second.json().report.notes.join(' ')).toMatch(/R-FIX-ID@2: its change kind "draft" is not one Authoring knows/);

    // Old versions kept, unchanged and still approved; the new one is a draft (the notebook approves nothing, P12).
    const after = await versionsOf('R-FIX-ID');
    expect(after[0]).toEqual(before[0]);
    expect(after.map((v) => [v.version, v.state])).toEqual([[1, 'REVIEWED'], [2, 'DRAFT']]);
    expect((await versionsOf('R-FIX-NEW')).map((v) => v.state)).toEqual(['DRAFT']);
    for (const r of ['R-FIX-TRUTH', 'R-FIX-JUDGED', 'R-FIX-GUIDE']) expect((await versionsOf(r)).map((v) => v.state), r).toEqual(['REVIEWED']);

    // A file that changes an existing version is refused whole: nothing is written.
    const count = await db.policyRuleVersion.count({ where: { rule: { projectId } } });
    const imports = await db.policyLibraryImport.count({ where: { projectId } });
    const changed = await importFiles({ library: draftRevision([rule('R-FIX-ID', [version(1, 'Different words for version 1.', { requirement_check: CHECKS.id })]), rule('R-FIX-OTHER', [version(1, 'Another new rule.')])], {}) });
    expect(changed.statusCode, changed.body).toBe(409);
    expect(await db.policyRuleVersion.count({ where: { rule: { projectId } } })).toBe(count);
    expect(await db.policyLibraryImport.count({ where: { projectId } })).toBe(imports);
  });

  it('a fact map v3 is a new map version for the same case kinds; the earlier version is kept', async () => {
    expect((await importFiles({ library: library(BASE_RULES()), factCatalog: CATALOG, factMap: await v1Map() })).statusCode).toBe(201);
    const r = await api.post(`/projects/${projectId}/policy/library/fact-maps`, { factMap: v3Map() });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().maps).toMatchObject([{ pack: 'pack-a@1', version: 2, replaces: 1, unchanged: false, caseKinds: ['kind-a', 'kind-b'] }]);
    const rows = await db.policyFactMap.findMany({ where: { projectId }, orderBy: { version: 'asc' } });
    expect(rows.map((m) => m.version)).toEqual([1, 2]);
    expect((rows[0]!.map as { facts: Record<string, unknown> }).facts).toEqual({ id_verified: { from: 'field', path: 'applicant.id_verified' } });
    // The same v3 file again changes nothing.
    const again = await api.post(`/projects/${projectId}/policy/library/fact-maps`, { factMap: v3Map() });
    expect(again.statusCode, again.body).toBe(200);
    expect(await db.policyFactMap.count({ where: { projectId } })).toBe(2);
  });
});

describe('TASK-NB Phase E: fact map v3 (conclusions from the step record, test artifacts retired)', () => {
  it('converts each pack as the v3 file says; the stored map passes the catalog check', async () => {
    expect((await importFiles({ library: library(BASE_RULES()), factCatalog: CATALOG, factMap: await v1Map() })).statusCode).toBe(201);
    const r = await api.post(`/projects/${projectId}/policy/library/fact-maps`, { factMap: v3Map() });
    expect(r.statusCode, r.body).toBe(201);
    const map = (await db.policyFactMap.findFirstOrThrow({ where: { projectId, version: 2 } })).map as Record<string, any>;
    expect(map).toMatchObject({ fact_map_version: 1, model: 'pack-a@1', case_kinds: ['kind-a', 'kind-b'], setup: { threshold: 5 }, source: { schema: 'adi.fact-to-schema-map.v3', pack: 'pack-a@1' } });
    // The agent's conclusion is read from its step record; its trace fact as given.
    expect(map.facts.agent_found_pattern).toEqual({ from: 'step_record', path: 'agent_found_pattern' });
    expect(map.facts.agent_checked_history).toEqual({ from: 'trace', method: 'action_taken', parameters: { operation: ['history.list'] } });
    expect(map.facts.id_verified).toEqual({ from: 'expr', expr: { exists: { rows: 'dt_kyc_check', where: { result: 'pass' } } } });
    // A ZEN script fact keeps its whole compute and its worked examples (A-452); the party block comes with it.
    expect(map.facts.address_matches).toMatchObject({ compute: { from: 'zen_script', output: 'value' }, self_test: [{ name: 'same', expected: true }], party: true });
    expect(map.party).toMatchObject({ collection: 'm_client', key: 'id' });
    // The test artifact is retired: not mapped, with its reason; the rule that read it is named.
    expect(map.facts.clock_disputed).toBeUndefined();
    expect(map.not_mapped.clock_disputed).toEqual({ reason: 'A test artifact: the clock is the environment.', status: 'retired' });
    expect(r.json().warnings.join(' ')).toMatch(/R-FIX-CLOCK \(clock_disputed\)/);
    // A fact outside the catalog is left out and said.
    expect(map.facts.agent_extra_compare).toBeUndefined();
    expect(r.json().warnings.join(' ')).toMatch(/not in the fact catalog fixture\.facts@1.*agent_extra_compare/);
  });

  it('a ZEN script fact without worked examples, or a pack no current map reads, refuses the file and writes nothing', async () => {
    expect((await importFiles({ library: library(BASE_RULES()), factCatalog: CATALOG, factMap: await v1Map() })).statusCode).toBe(201);
    const base = v3Map();
    const noExamples = v3Map({ facts: { ...base.facts, address_matches: { status: 'schema', maps: [{ ...base.facts.address_matches.maps[0], self_test: [] }] } } });
    const r1 = await api.post(`/projects/${projectId}/policy/library/fact-maps`, { factMap: noExamples });
    expect(r1.statusCode).toBe(422);
    expect(r1.json().details?.problems ?? r1.json()).toBeTruthy();
    expect(r1.body).toMatch(/address_matches: a ZEN script fact needs worked examples/);
    const otherPack = v3Map({ facts: { id_verified: { status: 'schema', maps: [{ pack: 'pack-z@9', status: 'schema', compute: { from: 'expr', expr: { const: true } } }] } } });
    const r2 = await api.post(`/projects/${projectId}/policy/library/fact-maps`, { factMap: otherPack });
    expect(r2.statusCode).toBe(422);
    expect(r2.body).toMatch(/No current fact map reads pack-z@9/);
    expect(await db.policyFactMap.count({ where: { projectId } })).toBe(1);
  });
});

describe('TASK-NB Phase E: a rule that reads a truth fact', () => {
  it('compiles (imports, approves and publishes with no problem) and is graded only from the dataset label', async () => {
    expect((await importFiles({ library: library(BASE_RULES()), factCatalog: CATALOG, factMap: await v1Map() })).statusCode).toBe(201);
    expect((await api.post(`/projects/${projectId}/policy/library/fact-maps`, { factMap: v3Map() })).statusCode).toBe(201);
    await approveAll();
    const published = await publish();
    expect(published.statusCode, published.body).toBe(201);
    const revision = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId }, orderBy: { revision: 'desc' } });
    const content = JSON.parse(revision.bytes) as { rules: { rule_id: string; versions: { requirement_check?: unknown }[] }[] };
    expect(content.rules.find((r) => r.rule_id === 'R-FIX-TRUTH')!.versions[0]!.requirement_check).toEqual(CHECKS.truth);
    // The revision carries the v3 map; in it the truth fact has exactly one source: the dataset's label.
    const shipped = revision.factMaps as { id: string; version: number }[];
    expect(shipped.map((m) => m.version)).toEqual([2]);
    const map = (await db.policyFactMap.findUniqueOrThrow({ where: { id: shipped[0]!.id } })).map as { facts: Record<string, unknown>; setup?: Record<string, unknown>; not_mapped?: Record<string, unknown> };
    expect(map.facts.truth_pattern_planted).toEqual({ from: 'dataset_label', key: 'pattern_planted' });
    expect(Object.values(map.facts).filter((e) => (e as { from?: string }).from === 'dataset_label')).toHaveLength(1);
    expect(JSON.stringify(map.setup ?? {})).not.toMatch(/pattern_planted/);
    expect(map.not_mapped?.truth_pattern_planted).toBeUndefined();
  });

  it('a truth fact read from anywhere but the dataset label, or a label read for another fact, is refused', async () => {
    const current = [{ map: await v1Map(), caseKinds: ['kind-a', 'kind-b'] }];
    const base = v3Map();
    const fromBank = v3Map({ facts: { ...base.facts, truth_pattern_planted: { status: 'dataset_label', maps: [{ pack: 'pack-a@1', status: 'dataset_label', compute: { from: 'expr', expr: { first: { values: 'dt_case.pattern' } } } }] } } });
    expect(() => convertFactMapV3(fromBank, CATALOG as never, current)).toThrow(/truth_pattern_planted: a dataset label fact is read only from the dataset's labels/);
    const labelForBankFact = v3Map({ facts: { ...base.facts, id_verified: { status: 'schema', maps: [{ pack: 'pack-a@1', status: 'schema', compute: { from: 'dataset_label', key: 'id_verified' } }] } } });
    expect(() => convertFactMapV3(labelForBankFact, CATALOG as never, current)).toThrow(/id_verified: only a dataset label fact is read from the dataset's labels/);
  });

  it('a rule naming a truth fact the catalog lacks does not compile: the import is refused', async () => {
    const lacking = { ...CATALOG, facts: CATALOG.facts.filter((f) => f.id !== 'truth_pattern_planted') };
    const r = await importFiles({ library: library(BASE_RULES()), factCatalog: lacking });
    expect(r.statusCode).toBe(422);
    expect(r.body).toMatch(/truth_pattern_planted/);
    expect(await db.policyRuleVersion.count({ where: { rule: { projectId } } })).toBe(0);
  });
});

describe('TASK-NB Phase E: the owner\'s marks and judged-only rules arrive with the import', () => {
  it('the marks file and a draft revision\'s marks are kept with the import, shown per rule, and change no version', async () => {
    const plain = await importFiles({ library: library(BASE_RULES()), factCatalog: CATALOG });
    expect(plain.statusCode).toBe(201);
    const hashes = await db.policyRuleVersion.findMany({ where: { rule: { projectId } }, select: { id: true, contentHash: true }, orderBy: { id: 'asc' } });
    const marked = await importFiles({ library: draftRevision(BASE_RULES(), { 'R-FIX-JUDGED': { u: true } }), ruleMarks: MARKS_FILE });
    expect(marked.statusCode, marked.body).toBe(201);
    // Marks are review information: the same versions, unchanged.
    expect(marked.json().report).toMatchObject({ created: { versions: 0 }, unchanged: { versions: 5 } });
    expect(await db.policyRuleVersion.findMany({ where: { rule: { projectId } }, select: { id: true, contentHash: true }, orderBy: { id: 'asc' } })).toEqual(hashes);
    expect(marked.json().report.marks).toMatchObject({ universal: ['R-FIX-ID', 'R-FIX-JUDGED'], guidance: ['R-FIX-GUIDE', 'R-FIX-GUIDE-GRADED', 'R-NOT-IN-THIS-LIBRARY'] });
    expect(marked.json().report.marks.sources.map((s: { form: string }) => s.form)).toEqual(['draft_revision', 'marks_file']);
    expect(marked.json().report.warnings.join(' ')).toMatch(/R-FIX-GUIDE-GRADED is marked guidance \(not graded\), but version 1 carries a requirement check/);
    const v = await view();
    const marksOf = (k: string) => v.rules.find((r: { ruleKey: string }) => r.ruleKey === k).marks;
    expect(marksOf('R-FIX-ID')).toEqual(['universal']);
    expect(marksOf('R-FIX-GUIDE')).toEqual(['guidance']);
    expect(marksOf('R-FIX-TRUTH')).toEqual([]);
    expect(v.marks).toMatchObject({ universal: 2, guidance: 3 });
    // A later import without marks keeps the library's marks.
    expect((await importFiles({ library: library(BASE_RULES()) })).statusCode).toBe(201);
    expect((await view()).marks).toMatchObject({ universal: 2, guidance: 3 });
    // Publishing says what the marks say against the revision, and changes nothing in it.
    await approveAll();
    const published = await publish();
    expect(published.statusCode, published.body).toBe(201);
    expect(published.json().warnings.join(' ')).toMatch(/R-FIX-GUIDE-GRADED is marked guidance/);
    const content = JSON.parse((await db.policyLibraryExport.findFirstOrThrow({ where: { projectId } })).bytes) as Record<string, unknown>;
    expect(Object.keys(content)).not.toContain('marks');
  });

  it('a judged-only rule (D31) imports, is approved and is published with its judged part and no met', async () => {
    expect((await importFiles({ library: library(BASE_RULES()), factCatalog: CATALOG })).statusCode).toBe(201);
    const row = (await view()).rules.find((r: { ruleKey: string }) => r.ruleKey === 'R-FIX-JUDGED');
    expect(row.requirementCheck).toEqual(CHECKS.judged);
    await approveAll();
    expect((await publish()).statusCode).toBe(201);
    const content = JSON.parse((await db.policyLibraryExport.findFirstOrThrow({ where: { projectId } })).bytes) as { schema_version: string; rules: { rule_id: string; versions: { requirement_check?: unknown }[] }[] };
    expect(content.schema_version).toBe('adi.utility.policy-library.v1.4');
    expect(content.rules.find((r) => r.rule_id === 'R-FIX-JUDGED')!.versions[0]!.requirement_check).toEqual(CHECKS.judged);
  });

  it('a requirement check with neither met nor a judged part is refused', async () => {
    const bad = [rule('R-FIX-EMPTY', [version(1, 'No test at all.', { requirement_check: { kind: 'record' } })])];
    const r = await importFiles({ library: library(bad), factCatalog: CATALOG });
    expect(r.statusCode).toBe(422);
    expect(r.body).toMatch(/R-FIX-EMPTY@1: the requirement check does not check \(met needs a met predicate, or a judged part/);
  });

  it('a marks file that is not two lists of rule ids is refused', async () => {
    const r = await importFiles({ library: library(BASE_RULES()), factCatalog: CATALOG, ruleMarks: { guidance: 'R-FIX-GUIDE' } });
    expect(r.statusCode).toBe(422);
    expect(r.body).toMatch(/guidance must be a list of rule ids/);
    expect(await db.policyLibraryImport.count({ where: { projectId } })).toBe(0);
  });
});
