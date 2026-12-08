import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { jcs, jcsSha256 } from '../src/anvil/jcs';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { buildPolicyLibrary } from '../src/policy/library-export';
import { diffWords, revisionDiff } from '../src/policy/library-revisions';
import { checkPackages } from '../src/policy/rule-check';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { createClient, createUser, db, idem, login, resetDb, testConfig } from './helpers';

/**
 * E-012 §3.1 (owner, 28 Nov 2026): "Publish library revision" (PM or Admin) makes an immutable, hashed, numbered revision
 * with who and when; the revisions list shows the change from the revision before; Studio pulls a revision by number
 * (GET /integrations/studio/policy-libraries/{project}/revisions/{n}) and checks its hash. Synthetic text only.
 */
let app: FastifyInstance;
let cookie: string;
let clientId: string;
let projectId: string;
let documentVersionId: string;
const sha = (b: string) => createHash('sha256').update(Buffer.from(b, 'utf8')).digest('hex');
const api = {
  get: (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { cookie } }),
  post: (url: string, payload: unknown) => app.inject({ method: 'POST', url: `/api/v1${url}`, headers: { cookie, ...idem() }, payload: payload as object }),
  put: (url: string, payload: unknown) => app.inject({ method: 'PUT', url: `/api/v1${url}`, headers: { cookie, ...idem() }, payload: payload as object }),
};
const TEXT = ['Synthetic bank rules', 'Each applicant must give a taxpayer ID.', 'Keep a copy of each identity document.', 'Remote applicants must pass a video check.'].join('\n');
const BASE = { requirementType: 'obligation', visibility: 'agent_visible', applicability: { universal: true, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: null }, prerequisites: [], precedence: [], exceptions: { kind: 'none', items: [] }, effective: { from: '2026-01-01', to: null, conditionText: null }, evidenceNeeds: [], verificationHint: null, uncertainty: [], condition: null };
const LIB = { kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'case', scope: { process: 'account_opening' } };
const line = (n: number) => TEXT.split('\n')[n]!;

beforeAll(async () => {
  // Service keys need a pilot end in the future (the existing rule for ANVIL keys).
  app = await buildApp({ config: testConfig({ ANVIL_CREDENTIAL_NOT_AFTER: new Date(Date.now() + 30 * 86_400_000).toISOString() }), db, pingRedis: async () => true, selectionGate: stubSelectionGate, storage: new MemoryStorage() });
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb();
  clientId = (await createClient()).id;
  const pm = await createUser(clientId, ['PM'], 'pm.revisions@test.local');
  await db.user.update({ where: { id: pm.id }, data: { name: 'Priya Menon' } });
  const domain = await db.domain.create({ data: { clientId, name: 'Banking' } });
  const template = await db.template.create({ data: { clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'KYC judgment' } });
  projectId = (await db.project.create({ data: { clientId, ownerId: pm.id, templateId: template.id, templateVersion: 1, name: 'KYC judgment' } })).id;
  cookie = await login(app, pm.email);
  expect((await api.put(`/projects/${projectId}/policy/fact-catalog`, checkPackages().get('kyc-judgment-openenv.facts@1')!.fact_catalog)).statusCode).toBe(201);
  const d = await api.post(`/projects/${projectId}/policy/documents/text`, { title: 'Synthetic bank rules', text: TEXT, format: 'txt', granularity: 'line', jurisdiction: 'US', effectiveFrom: '2026-01-01' });
  expect(d.statusCode, d.body).toBe(201);
  documentVersionId = d.json().version.id;
  const documentId = (await db.policyDocumentVersion.findUniqueOrThrow({ where: { id: documentVersionId } })).documentId;
  expect((await api.put(`/projects/${projectId}/policy/documents/${documentId}/library`, { kind: 'bank_policy' })).statusCode).toBe(200);
});

async function approved(key: string, n: number) {
  const r = await api.post(`/projects/${projectId}/policy/rules`, { documentVersionId, ruleKey: key, body: { ...BASE, title: key, requirement: line(n), library: LIB }, citations: [{ fieldPath: 'requirement', role: 'supports', quote: line(n) }] });
  expect(r.statusCode, r.body).toBe(201);
  const a = await api.put(`/projects/${projectId}/policy/rules/${r.json().ruleId}/applied`, { applied: true, expectedContentHash: r.json().contentHash });
  expect(a.statusCode, a.body).toBe(200);
}
const publish = () => api.post(`/projects/${projectId}/policy/library-exports`, {});

/** A Studio (ANVIL) key for a client, made by that client's Admin the usual way. */
async function studioKey(forClient = clientId) {
  const admin = await createUser(forClient, ['ADMIN']);
  const res = await app.inject({ method: 'POST', url: '/api/v1/api-clients', headers: { cookie: await login(app, admin.email), ...idem() }, payload: { name: 'Studio', kind: 'ANVIL' } });
  expect(res.statusCode, res.body).toBe(201);
  return { authorization: `Bearer ${res.json().key as string}` };
}

describe('E-012 §3.1: library revisions', () => {
  it('REQ-I5 projects only the exact sourced fixture draft through the C1 builder without approving it', async () => {
    const quote = line(1);
    const draft = await api.post(`/projects/${projectId}/policy/rules`, {
      documentVersionId, ruleKey: 'R-TIN', body: { ...BASE, title: 'Taxpayer ID', requirement: quote, library: LIB },
      citations: [{ fieldPath: 'requirement', role: 'supports', quote }],
    });
    expect(draft.statusCode, draft.body).toBe(201);
    const source = await db.policyDocumentVersion.findUniqueOrThrow({ where: { id: documentVersionId } });
    const pin = { versionId: draft.json().versionId, contentHash: draft.json().contentHash, sourceSha256: source.sha256 };
    const fixture = { approver: 'g3-r-fixture-admin' as const, at: new Date('2026-12-07T12:00:00Z') };
    const build = (sourceSha256: string) => buildPolicyLibrary(db, clientId, projectId, {
      fixtureReview: { ...fixture, rules: new Map([['R-TIN', { ...pin, sourceSha256 }]]) },
    });
    const verified = await build(source.sha256);
    expect(verified.problems).toEqual([]);
    expect(verified.content.rules[0]?.versions[0]?.approval).toMatchObject({ approved_by: fixture.approver });
    const bad = await build('f'.repeat(64));
    expect(bad.problems).toContain('R-TIN: exact latest sourced draft version required for fixture review.');
    expect((await publish()).statusCode).toBe(422);
    expect((await db.policyRuleVersion.findUniqueOrThrow({ where: { id: pin.versionId } })).state).toBe('DRAFT');
  });

  it('publishing makes the next numbered revision; the list shows who, when, the full hash, the rule count and the change', async () => {
    await approved('R-TIN', 1);
    await approved('R-COPY', 2);
    const r1 = await publish();
    expect(r1.statusCode, r1.body).toBe(201);
    // Nothing changed: no new revision.
    const again = await publish();
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ revision: 1, unchanged: true });
    await approved('R-VIDEO', 3);
    const r2 = await publish();
    expect(r2.json()).toMatchObject({ revision: 2, rules: 3 });
    const list = (await api.get(`/projects/${projectId}/policy/library-exports`)).json().items;
    expect(list.map((x: { revision: number }) => x.revision)).toEqual([2, 1]);
    expect(list[0]).toMatchObject({ revision: 2, rules: 3, byName: 'Priya Menon', sha256: r2.json().sha256, diff: { added: ['R-VIDEO'], removed: [], changed: [] }, diffWords: 'Rules: 1 added.' });
    expect(list[1]).toMatchObject({ revision: 1, rules: 2, diff: null, diffWords: 'First revision.' });
    expect(list[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    // The publisher's role at the time, so the content API's approval of a revision never changes later (D-153).
    expect((await db.policyLibraryExport.findMany({ where: { projectId }, orderBy: { revision: 'asc' }, select: { publishedRole: true } })).map((x) => x.publishedRole)).toEqual(['PM', 'PM']);
  });

  it('a revision is never edited or removed (enforced in the database)', async () => {
    await approved('R-TIN', 1);
    expect((await publish()).statusCode).toBe(201);
    const row = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId } });
    await expect(db.policyLibraryExport.update({ where: { id: row.id }, data: { rules: 99 } })).rejects.toThrow();
    await expect(db.policyLibraryExport.delete({ where: { id: row.id } })).rejects.toThrow();
    expect((await db.policyLibraryExport.findFirstOrThrow({ where: { id: row.id } })).rules).toBe(1);
  });

  it('REQ-I5 returns the published qualification pin and immutable content by SHA within the project', async () => {
    const headers = await studioKey();
    const read = (path: string, auth = headers) => app.inject({ method: 'GET', url: `/api/v1/integrations/studio/policy-library${path}?project_id=${projectId}`, headers: auth });
    expect((await read('')).statusCode).toBe(404);
    await approved('R-TIN', 1);
    expect((await read('')).statusCode).toBe(404);
    const published = (await publish()).json();
    const pin = await read('');
    expect(pin.statusCode, pin.body).toBe(200);
    expect(pin.json()).toEqual({ library_version: 1, sha256: published.sha256, clause_ids: ['R-TIN'] });
    await approved('R-COPY', 2);
    const second = (await publish()).json();
    expect((await read('')).json()).toEqual({ library_version: 2, sha256: second.sha256, clause_ids: ['R-COPY', 'R-TIN'] });
    const contents = await read(`/${published.sha256}`);
    expect(contents.statusCode, contents.body).toBe(200);
    expect(contents.body).toBe(jcs(published.library));
    expect(contents.headers['x-adi-content-sha256']).toBe(sha(contents.body));
    expect((await read(`/${published.sha256}`, await studioKey((await createClient()).id))).statusCode).toBe(404);
    expect((await read(`/${'0'.repeat(64)}`)).statusCode).toBe(404);
  });

  it.each(['1.1', '1.2', '1.3'])('REQ-I5 A61 links exact reviewed v%s bytes to an isolated draft', async (version) => {
    await approved('R-TIN', 1);
    const source = (await publish()).json();
    const sourceProject = await db.project.findUniqueOrThrow({ where: { id: projectId } });
    if (version !== '1.1') {
      const before = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId } });
      const { export: previous, ...content } = source.library;
      const added = version === '1.2' ? { sops: [{ sop_id: 'SOP-1', version: 1 }] } : {
        sops: [], regulations: [{ id: 'REG-1' }], tables: [{ key: 'bank-routing' }],
      };
      const body = { ...content, ...added, schema_version: `adi.utility.policy-library.v${version}` };
      const library = { ...body, export: { ...previous, library_revision: 2, export_id: 'source-r2' } };
      const bytes = jcs(library);
      await db.policyLibraryExport.create({ data: {
        clientId, projectId, revision: 2, exportId: 'source-r2', bytes, bytesSha256: sha(bytes),
        contentSha256: jcsSha256(body), rules: before.rules, versions: before.versions, publishedRole: 'ADMIN',
        createdById: before.createdById,
      } });
      Object.assign(source, { library, sha256: sha(bytes) });
    }
    const target = await db.project.create({ data: {
      clientId, ownerId: sourceProject.ownerId, name: 'Review-only target',
      templateId: sourceProject.templateId, templateVersion: sourceProject.templateVersion,
    } });
    const admin = await createUser(clientId, ['ADMIN']);
    const adminCookie = await login(app, admin.email);
    const otherAdminCookie = await login(app, (await createUser((await createClient()).id, ['ADMIN'])).email);
    const pin = { source_project_id: projectId, revision: source.library.export.library_revision as number, export_sha256: source.sha256 as string };
    const link = (payload = pin, actorCookie = adminCookie, idempotency = idem()) => app.inject({
      method: 'POST', url: `/api/v1/projects/${target.id}/policy/library-exports/source-link`,
      headers: { cookie: actorCookie, ...idempotency }, payload,
    });
    expect((await link()).statusCode).toBe(409);
    await db.projectStudioBindingEvent.create({ data: {
      clientId, projectId: target.id, templateId: target.templateId, bundleSha256: 'a'.repeat(64),
      state: 'review_only', reason: 'Review the exact target bundle', smeUserIds: [],
    } });
    expect((await link(pin, cookie)).statusCode).toBe(403);
    expect((await link(pin, otherAdminCookie)).statusCode).toBe(404);
    expect((await link({ ...pin, export_sha256: 'b'.repeat(64) })).statusCode).toBe(409);
    const headers = idem();
    const linked = await link(pin, adminCookie, headers);
    expect(linked.statusCode, linked.body).toBe(201);
    expect((await link(pin, adminCookie, headers)).json()).toEqual(linked.json());
    expect(linked.json()).toMatchObject({ revision: 1, state: 'draft', derived_from: pin, rules: 1 });
    const saved = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId: target.id } });
    expect(saved.publishedRole).toBe('DRAFT');
    expect(saved.bytesSha256).toBe(sha(saved.bytes));
    expect(saved.bytesSha256).not.toBe(source.sha256);
    const { export: sourceExport, library_id: sourceId, ...sourceContent } = source.library;
    const { export: targetExport, library_id: targetId, ...targetContent } = JSON.parse(saved.bytes);
    expect(sourceExport.project_id).toBe(projectId);
    expect(sourceId).not.toBe(targetId);
    expect(targetExport.project_id).toBe(target.id);
    expect(targetContent).toEqual(sourceContent);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { entityId: saved.id, action: 'policy.library_source_linked' } });
    expect(audit.after).toMatchObject({ derived_from: pin, sha256: saved.bytesSha256, bundle_sha256: 'a'.repeat(64) });
    const authorization = await studioKey();
    for (const route of [
      `/integrations/studio/policy-library?project_id=${target.id}`,
      `/integrations/studio/policy-library/${saved.bytesSha256}?project_id=${target.id}`,
      `/integrations/studio/policy-libraries/${target.id}/revisions/1`,
      `/content/by-hash/${saved.bytesSha256}`,
    ]) {
      expect((await app.inject({ method: 'GET', url: `/api/v1${route}`, headers: authorization })).statusCode, route).toBe(404);
    }
    expect(await db.policyLibraryExport.count({ where: { projectId: target.id } })).toBe(1);
  });

  it('Studio pulls a revision by number with its key: the exact bytes, their SHA-256 in a header; other clients and people get nothing', async () => {
    await approved('R-TIN', 1);
    const pub = (await publish()).json();
    const key = await studioKey();
    const res = await app.inject({ method: 'GET', url: `/api/v1/integrations/studio/policy-libraries/${projectId}/revisions/1`, headers: key });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['x-policy-library-sha256']).toBe(pub.sha256);
    // adi.authoring.library-revision.v1: Studio checks the project, the revision and that the library hashes (JCS) to library_sha256.
    const env = res.json();
    expect(env).toMatchObject({ schema_version: 'adi.authoring.library-revision.v1', project_id: projectId, revision: 1, revision_id: pub.exportId, library_sha256: pub.sha256, published_at: expect.any(String), library: { schema_version: 'adi.utility.policy-library.v1.1', export: { library_revision: 1, project_id: projectId } } });
    expect(env.published_by).toMatch(/^[0-9a-f-]{36}$/);
    expect(jcsSha256(env.library)).toBe(pub.sha256);
    expect(sha(jcs(env.library))).toBe(pub.sha256);
    const list = await app.inject({ method: 'GET', url: `/api/v1/integrations/studio/policy-libraries/${projectId}/revisions`, headers: key });
    expect(list.json()).toMatchObject({ project_id: projectId, revisions: [{ revision: 1, sha256: pub.sha256, rules: 1 }] });
    expect((await app.inject({ method: 'GET', url: `/api/v1/integrations/studio/policy-libraries/${projectId}/revisions/2`, headers: key })).statusCode).toBe(404);
    // Another client's key, no key, and a person's session: refused.
    const other = await studioKey((await createClient()).id);
    expect((await app.inject({ method: 'GET', url: `/api/v1/integrations/studio/policy-libraries/${projectId}/revisions/1`, headers: other })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/v1/integrations/studio/policy-libraries/${projectId}/revisions/1` })).statusCode).toBe(401);
    expect([401, 403]).toContain((await api.get(`/integrations/studio/policy-libraries/${projectId}/revisions/1`)).statusCode);
  });
});

describe('the diff between revisions (pure)', () => {
  it('added, removed, changed (new versions), documents and the fact catalog', () => {
    const a = { fact_catalog: 'c@1', documents: [{ document_id: 'd', document_version: 1 }], rules: [{ rule_id: 'A', versions: [{ version: 1, text_sha256: 'x' }] }, { rule_id: 'B', versions: [{ version: 1 }] }] };
    const b = { fact_catalog: 'c@2', documents: [{ document_id: 'd', document_version: 2 }], rules: [{ rule_id: 'A', versions: [{ version: 1, text_sha256: 'x' }, { version: 3, text_sha256: 'y' }] }, { rule_id: 'C', versions: [{ version: 1 }] }] };
    const d = revisionDiff(a, b);
    expect(d).toEqual({ added: ['C'], removed: ['B'], changed: [{ ruleId: 'A', versions: [3] }], documentsChanged: true, factCatalogChanged: true });
    expect(diffWords(d)).toBe('Rules: 1 added, 1 changed, 1 removed. Also: documents changed, fact catalog changed.');
    expect(diffWords(revisionDiff(a, a))).toBe('No rule changes.');
  });
});
