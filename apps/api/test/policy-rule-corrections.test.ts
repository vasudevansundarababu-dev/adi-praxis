import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { createClient, createUser, db, idem, login, resetDb, testConfig } from './helpers';

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
function encoding(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(encoding).join(', ')}]`;
  if (value && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row).sort().map((key) => `${JSON.stringify(key)}: ${encoding(row[key])}`).join(', ')}}`;
  }
  return JSON.stringify(value);
}

let app: FastifyInstance;
let projectId: string;
let adminCookie: string;
let pmCookie: string;
let adminName: string;
let deliveries: Record<string, unknown>[];
let nextReply: number;
let caller = 1;
const key = 'R-FIXTURE';
const source = { document_id: 'fixture-policy', document_version: 1, locator: 'section 1', quote: 'Check the color.' };
const makeVersion = (version: number) => ({
  version, text: 'Check the color.', condition: null, source, effect: 'obligation',
  effective: { mode: 'from_date', from: '2026-01-01' },
  requirement_check: { kind: 'case', met: { fact: 'color', op: 'eq', value: 'blue' } },
});
const url = () => `/api/v1/projects/${projectId}/policy/rule-corrections`;
const post = (resource: string, payload: object) => app.inject({
  method: 'POST', url: `/api/v1/projects/${projectId}/policy/${resource}`,
  headers: { cookie: adminCookie, ...idem() }, remoteAddress: `127.0.20.${caller}`, payload,
});
const publish = () => post('library/publications', {});

beforeAll(async () => {
  app = await buildApp({
    config: testConfig({ RLGYM_API_URL: 'http://127.0.0.1:49277', RLGYM_WORKSPACE: 'fixture', RLGYM_FORGE_CLIENT_KEY: 'a'.repeat(40) }),
    db, storage: new MemoryStorage(), selectionGate: stubSelectionGate, pingRedis: async () => true,
    logger: { level: 'error' },
    rlgymFetch: async (target, init) => {
      expect(target).toContain('/rule-corrections/');
      const envelope = JSON.parse(init.body ?? '');
      deliveries.push(envelope);
      return {
        status: nextReply,
        text: async () => JSON.stringify(nextReply === 200
          ? { data: { state: 'published', sha256: envelope.bundle.sha256, compiled: [`${key}@2`], suite_versions: [{ version: 2 }] } }
          : { error: { code: 'VALIDATION_FAILED', message: 'The dataset becomes unsolvable.' } }),
      };
    },
  });
});
afterAll(async () => { await app.close(); });

beforeEach(async () => {
  await resetDb();
  caller++;
  deliveries = [];
  nextReply = 200;
  const { id: clientId } = await createClient();
  const [admin, pm] = await Promise.all([createUser(clientId, ['ADMIN']), createUser(clientId, ['PM'])]);
  adminName = admin.name;
  adminCookie = await login(app, admin.email);
  pmCookie = await login(app, pm.email);
  const domain = await db.domain.create({ data: { clientId, name: 'Fixture' } });
  const template = await db.template.create({ data: { clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'Fixture' } });
  const p = await db.project.create({ data: { clientId, ownerId: pm.id, templateId: template.id, templateVersion: 1, name: 'Fixture' } });
  projectId = p.id;
  const imported = await post('library-imports', {
    library: {
      schema_version: 'adi.utility.policy-library.v1.4', library_id: 'fixture.library', fact_catalog: 'fixture.facts@1',
      documents: [{
        document_id: source.document_id, document_version: source.document_version,
        sha256: sha(source.quote), title: 'Fixture policy', kind: 'bank_policy', jurisdiction: 'US',
      }],
      rules: [{ rule_id: key, title: key, kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'case',
        scope: { process: 'other' }, versions: [makeVersion(1)] }],
    },
    factCatalog: {
      schema_version: 'adi.utility.fact-catalog.v1', catalog_id: 'fixture.facts', version: 1,
      owner: { kind: 'project_scope', id: 'fixture' },
      facts: [{ id: 'color', type: 'enum', allowed_values: ['blue', 'green'], label: 'Color', availability: 'case_data' }],
    },
  });
  expect(imported.statusCode, imported.body).toBe(201);
  const draft = await db.policyRuleVersion.findFirstOrThrow({ where: { rule: { projectId } } });
  const approved = await post('library/approvals', { importId: imported.json().importId,
    versions: [{ versionId: draft.id, version: 1, contentHash: draft.contentHash }] });
  expect(approved.json().refused, approved.body).toEqual([]);
  const published = await publish();
  expect(published.statusCode, published.body).toBe(201);
  await db.benchmarkV3Export.create({ data: {
    projectId, clientId, gymProjectId: `prj_${projectId.replaceAll('-', '')}`, workspace: 'fixture',
    sha256: '3'.repeat(64), body: { schema_version: 'adi.forge.project-export.v4' }, requestedById: admin.id,
  } });
});

function bundle(extra: Record<string, unknown> = {}) {
  const body = {
    schema: 'adi.rule-correction.draft', marked: 'Correction', library_id: 'fixture.library', owner_words: 'Éclaircir.',
    rules: [{ rule_id: key, supersedes: 1, version: {
      ...makeVersion(2), supersedes: 1, change: { kind: 'clarifies', summary: 'Clearer wording.' },
    } }],
    evidence: { rlgym_head: 'a'.repeat(40), bank_cases: 2, files: ['b'.repeat(64)],
      rules: { [key]: { logic: 10, examples: 4, cases: 2 } } },
    changed_results: {}, ...extra,
  };
  return { ...body, sha256: sha(encoding(body)) };
}

const submit = (body: ReturnType<typeof bundle>, cookie = adminCookie, authorization?: string) => app.inject({
  method: 'POST', url: url(), payload: body, remoteAddress: `127.0.20.${caller}`,
  headers: { cookie, 'idempotency-key': body.sha256, ...(authorization ? { authorization } : {}) },
});
const versionCount = () => db.policyRuleVersion.count({ where: { rule: { projectId } } });

describe('notebook rule corrections', () => {
  it('publishes the confirmed set once under the session Admin with no additional task, import or export', async () => {
    const body = bundle({ changed_results: { [key]: {
      confirmed: { by: adminName, words: 'I confirm this exact result.', at: '2026-12-31T00:00:00+00:00', changes_sha256: 'c'.repeat(64) },
      tried: 2, applied_before: 1, applied_now: 2,
      cases: [{ case: 'fixture-1', before: 'not_applicable', after: 'satisfied' }],
    } } });
    expect((await submit(body, pmCookie)).statusCode).toBe(403);
    expect((await submit(body, '', 'Bearer fixture')).statusCode).toBe(401);
    expect((await submit(body, adminCookie, 'Bearer fixture')).statusCode).toBe(403);
    const sent = await submit(body);
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json()).toMatchObject({ marked: 'correction, results changed', published_by: { name: adminName }, library_revision: 2 });
    expect((await submit(body)).json()).toEqual(sent.json());
    expect((await app.inject({ url: `${url()}/${body.sha256}`, headers: { cookie: adminCookie } })).json()).toEqual(sent.json());
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ bundle: { changed_results: body.changed_results }, source_revision: 1 });
    expect(await versionCount()).toBe(2);
    expect(await db.policyLibraryImport.count({ where: { projectId } })).toBe(1);
    expect(await db.benchmarkV3Export.count({ where: { projectId } })).toBe(1);
    const stale = await submit(bundle({ owner_words: 'An older set.' }));
    expect(stale.statusCode).toBe(422);
    expect(stale.json().reason).toMatch(/current published version/);
  });

  it('rolls back refusals and resumes the same set after an unavailable delivery', async () => {
    const first = bundle();
    nextReply = 422;
    expect((await submit(first)).json()).toMatchObject({ state: 'refused', reason: 'The dataset becomes unsolvable.' });
    expect(await versionCount()).toBe(1);
    expect(await db.policyLibraryExport.count({ where: { projectId } })).toBe(1);
    const retry = bundle({ owner_words: 'Second fixture.' });
    nextReply = 503;
    expect((await submit(retry)).statusCode).toBe(503);
    expect((await publish()).statusCode).toBe(409);
    expect(await versionCount()).toBe(1);
    nextReply = 200;
    const sent = await submit(retry);
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json()).toMatchObject({ state: 'published', marked: 'correction', library_revision: 2 });
  });
});
