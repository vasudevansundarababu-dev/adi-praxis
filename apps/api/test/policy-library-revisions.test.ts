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
const storage = new MemoryStorage();
const studioReads = new Map<string, object>();
const mockStudio = async (url: string) => {
  const pathname = new URL(url).pathname;
  const content = studioReads.get(pathname);
  if (pathname.endsWith('/policy-fact-catalog') && content) {
    return { status: 200, text: async () => jcs(content), headers: new Headers({ 'X-ADI-Content-SHA256': jcsSha256(content) }) };
  }
  return { status: content ? 200 : 404, text: async () => JSON.stringify(content ?? {}) };
};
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
  app = await buildApp({
    config: testConfig({ ANVIL_CREDENTIAL_NOT_AFTER: new Date(Date.now() + 30 * 86_400_000).toISOString(),
      STUDIO_API_URL: 'http://127.0.0.1:8071', STUDIO_INBOX_KEY: 'fixture-policy-read' }),
    db, pingRedis: async () => true, selectionGate: stubSelectionGate, storage, outboundFetch: mockStudio,
  });
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb();
  studioReads.clear();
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

  it('A-137 REQ-I5 refuses scoped source intake for an ordinary session', async () => {
    const response = await api.post(`/projects/${projectId}/policy/pilot-source-intakes`, {
      intake_sha256: 'a'.repeat(64), file_base64: Buffer.from(TEXT).toString('base64'),
    });
    expect(response.statusCode, response.body).toBe(403);
  });

  it('A-157 REQ-I5 refuses the K1 workbook intake for an ordinary session', async () => {
    const response = await api.post(`/projects/${projectId}/policy/pilot-workbook-intakes`, {
      file_base64: Buffer.from(TEXT).toString('base64'),
    });
    expect(response.statusCode, response.body).toBe(403);
  });

  it.each(['first', 'uc1', 'aml-uc3-public', 'fresh-k1'] as const)('A-137 A-141 A-154 A-155 A-174 REQ-I5 verifies exact native sources and publishes an append-only delegated policy (%s)', async (variant) => {
    const supplement = variant === 'uc1';
    const publicDefault = variant === 'aml-uc3-public';
    const freshK1 = variant === 'fresh-k1';
    const family = supplement ? 'aml-uc1' : publicDefault ? 'aml-uc3' : freshK1 ? 'kyc-k1' : 'kyc-k2';
    const pack = family.startsWith('aml-') ? 'aml@3' : 'kyc@3';
    const publicAuthority = {
      label: 'industry practice default, pending SME confirmation',
      url: 'https://www.govinfo.gov/content/pkg/CFR-2025-title31-vol3/pdf/CFR-2025-title31-vol3-sec1020-320.pdf',
      section: '31 CFR 1020.320(b)(3)', retrieved_on: '2026-12-08',
    };
    const text = publicDefault ? 'Synthetic text for the official source route contract.\nApply a scoped calendar deadline to a covered bank report.' : TEXT;
    const archivedCatalog = freshK1 ? checkPackages().get('kyc-judgment-openenv.facts@1')!.fact_catalog : { schema_version: 'adi.utility.fact-catalog.v1', catalog_id: 'aml-test.facts', version: 1,
      owner: { kind: 'environment_version', id: 'archived-fixture' }, facts: [] };
    type BasePublication = { revision: number; sha256: string; library: { rules: unknown[] } };
    let base: BasePublication | undefined;
    if (supplement || freshK1) {
      if (supplement) expect((await api.put(`/projects/${projectId}/policy/fact-catalog`, archivedCatalog)).statusCode).toBe(201);
      await approved('R-BASE', 1);
      const publication = await publish();
      expect(publication.statusCode, publication.body).toBe(201);
      base = publication.json<BasePublication>();
      await db.project.update({ where: { id: projectId }, data: { status: 'ARCHIVED' } });
    }
    const admin = await createUser(clientId, ['ADMIN']);
    const automation = await createUser(clientId, ['ADMIN']);
    await db.user.update({ where: { id: automation.id }, data: { name: 'Automation (delegated by Vasudevan, 2026-12-08 02:14 UTC, pilot)' } });
    const auth = await login(app, admin.email);
    const injectStaff = (method: 'POST' | 'PUT', path: string, payload: object) => app.inject({
      method, url: `/api/v1${path}`, headers: { cookie: auth, ...idem() }, payload,
    });
    const identity = { key: family, version: 9 };
    const template = { ...identity, sha256: jcsSha256(identity) };
    const unsigned = { template, compiler_version: 'studio-v3-test', release_gate_results: [] };
    const bundle = jcsSha256(unsigned);
    const protocol = { schema_id: 'rlgym.enterprise-metrics.v1', studio_evidence_sha256: bundle };
    const ref = { template_version_id: randomUUID(), bundle_sha256: bundle, metric_protocol_ref: { sha256: jcsSha256(protocol) } };
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Synthetic policy fixture SME' } });
    await db.candidate.create({ data: { clientId, smeUserId: sme.id, specialties: [], jurisdictions: [], skills: [] } });
    studioReads.set(`/api/v1/compiled-bundles/${bundle}`, { ...unsigned, metric_protocol_ref: ref.metric_protocol_ref });
    studioReads.set(`/api/v1/metric-protocols/${ref.metric_protocol_ref.sha256}`, protocol);
    const review = await injectStaff('POST', '/projects', {
      name: 'Exact review fixture project', review_only: { ...ref, reason: 'Policy review fixture', sme_user_ids: [sme.id] },
    });
    expect(review.statusCode, review.body).toBe(201);
    const reviewId = review.json().id;
    const factProjectionPath = `/api/v1/compiled-bundles/${bundle}/policy-fact-catalog`;
    const projected = {
      schema_version: 'studio.policy-fact-projection.v1', bundle_sha256: bundle, pack_ref: pack,
      fields: [{ path: 'entity.covered_report', alias: 'entity__covered_report', type: 'boolean', pack_ref: pack }], unsupported_paths: [],
    };
    const projectedSha = jcsSha256(projected);
    const studioCatalog = {
      catalog_id: `studio.bundle.${bundle}.facts`, schema_version: 'adi.utility.fact-catalog.v1', version: 1,
      owner: { kind: 'environment_version', id: bundle },
      facts: [{ id: 'entity__covered_report', type: 'boolean', availability: 'case_data', source: {
        studio_field_path: 'entity.covered_report', pack_ref: pack, bundle_sha256: bundle,
      } }],
    };
    const intake = {
      source_class: publicDefault ? 'public_a141' : supplement ? 'owner_aml_v4' : 'owner_kyc_sop_v2',
      file_name: 'test-policy.txt', format: 'txt', title: 'Exact approved synthetic source',
      jurisdiction: 'US', effective_from: '2026-01-01', raw_sha256: sha(text), text_sha256: sha(text),
      ...(publicDefault ? { public_authority: publicAuthority } : {}),
    };
    const archivePin = { source_project_id: projectId, catalog_id: archivedCatalog.catalog_id,
      version: archivedCatalog.version, catalog_sha256: jcsSha256(archivedCatalog) };
    const open = (trusted?: object, source = intake, enableIntake = true, derivedFrom = (supplement || freshK1) ? archivePin : undefined, permitSourceCopy = false) => buildApp({
      config: testConfig({
        APP_ENV: 'local', DELEGATED_PILOT_ACTOR_ENABLED: 'true',
        DELEGATED_PILOT_ACTOR_GRANT: JSON.stringify({ actor_id: automation.id, owner_id: admin.id, tenant_id: clientId, grant_id: 'A-116',
          operations: ['POST /projects/:projectId/policy/library-exports/pilot-source-publications', ...(enableIntake ? ['POST /projects/:projectId/policy/pilot-source-intakes'] : []),
            'PUT /projects/:projectId/policy/fact-catalog', 'POST /projects/:projectId/policy/pilot-workbook-intakes',
            'POST /projects/:projectId/policy/library-exports/source-link',
          ],
          targets: [{ project_id: reviewId, family, bundle_sha256: bundle, stage: 'review_only', sme_user_ids: [sme.id],
            policy_publication: trusted, policy_source_intakes: [source], policy_fact_catalog: { projection_sha256: projectedSha,
              ...(derivedFrom ? { derived_from: derivedFrom } : {}),
            },
            ...(permitSourceCopy && base ? { source_policy: { source_project_id: projectId, revision: base.revision, export_sha256: base.sha256 } } : {}),
          }],
        }),
        STUDIO_API_URL: 'http://127.0.0.1:8071', STUDIO_INBOX_KEY: 'fixture-policy-read',
      }),
      db, storage, pingRedis: async () => true, selectionGate: stubSelectionGate, outboundFetch: mockStudio,
    });
    const upload = async (server: FastifyInstance, trustedSource: typeof intake, test: (post: (
      overrides?: Record<string, unknown>, key?: ReturnType<typeof idem>, id?: string,
    ) => PromiseLike<{ statusCode: number; body: string; json: () => any }>) => Promise<void>) => {
      try {
        const session = await login(server, automation.email);
        await test((overrides = {}, key = idem(), id = reviewId) => server.inject({
          method: 'POST', url: `/api/v1/projects/${id}/policy/pilot-source-intakes`, headers: { cookie: session, ...key },
          payload: { intake_sha256: jcsSha256(trustedSource), file_base64: Buffer.from(text).toString('base64'), ...overrides },
        }));
      } finally { await server.close(); }
    };
    {
      const delegated = await open(undefined, intake, true, undefined, freshK1);
      try {
        const session = await login(delegated, automation.email);
        expect((await delegated.inject({ method: 'POST', url: `/api/v1/projects/${reviewId}/policy/pilot-workbook-intakes`,
          headers: { cookie: session, ...idem() }, payload: { file_base64: Buffer.from(TEXT).toString('base64') },
        })).json().error).toBe('DELEGATED_PILOT_REFUSED');
        const putCatalog = (payload = studioCatalog) => delegated.inject({
          method: 'PUT', url: `/api/v1/projects/${reviewId}/policy/fact-catalog`, headers: { cookie: session, ...idem() }, payload,
        });
        expect((await putCatalog()).json().error).toBe('POLICY_FACT_PROJECTION_UNAVAILABLE');
        studioReads.set(factProjectionPath, { ...projected, bundle_sha256: 'a'.repeat(64) });
        expect((await putCatalog()).json().error).toBe('POLICY_FACT_PROJECTION_MISMATCH');
        studioReads.set(factProjectionPath, projected);
        expect((await putCatalog({ ...studioCatalog, facts: [] })).json().error).toBe('POLICY_FACT_CATALOG_MISMATCH');
        if (freshK1 && base) {
          const unverified = await open(undefined, intake, true, { ...archivePin, catalog_sha256: '0'.repeat(64) });
          try {
            const unverifiedSession = await login(unverified, automation.email);
            const wrongLineage = await unverified.inject({
              method: 'PUT', url: `/api/v1/projects/${reviewId}/policy/fact-catalog`,
              headers: { cookie: unverifiedSession, ...idem() }, payload: studioCatalog,
            });
            expect(wrongLineage.json().error).toBe('POLICY_FACT_CATALOG_LINEAGE_MISMATCH');
          } finally { await unverified.close(); }
          const copied = await delegated.inject({ method: 'POST', url: `/api/v1/projects/${reviewId}/policy/library-exports/source-link`,
            headers: { cookie: session, ...idem() }, payload: { source_project_id: projectId, revision: base.revision, export_sha256: base.sha256 } });
          expect(copied.json().error).toBe('POLICY_K1_FRESH_SOURCE_REQUIRED');
        }
        expect(await db.projectFactCatalog.count({ where: { projectId: reviewId } })).toBe(0);
        const saved = await putCatalog();
        expect(saved.statusCode, saved.body).toBe(201);
        expect(saved.json()).toMatchObject({ version: 1, projection_sha256: projectedSha,
          catalog_sha256: jcsSha256(studioCatalog), approval_provenance: { actor_kind: 'delegated_automation', delegated_by: admin.id },
        });
        expect((await putCatalog()).json()).toMatchObject({ version: 1, unchanged: true, catalog_sha256: jcsSha256(studioCatalog) });
      } finally { await delegated.close(); }
    }
    await upload(await open(undefined, intake, false), intake, async (post) => {
      expect((await post()).statusCode).toBe(403);
    });
    const wrongText = { ...intake, text_sha256: 'a'.repeat(64) };
    await upload(await open(undefined, wrongText), wrongText, async (post) => {
      expect((await post()).json().error).toBe('POLICY_SOURCE_INTAKE_MISMATCH');
    });
    const wrongType = { ...intake, format: 'docx' };
    await upload(await open(undefined, wrongType), wrongType, async (post) => {
      expect((await post()).json().error).toBe('POLICY_SOURCE_INTAKE_MISMATCH');
    });
    expect(await db.policyDocumentVersion.count({ where: { projectId: reviewId } })).toBe(0);
    let nativeId = '';
    await upload(await open(), intake, async (post) => {
      expect((await post({ intake_sha256: 'a'.repeat(64) })).statusCode).toBe(403);
      expect((await post({ file_base64: Buffer.from('a different document').toString('base64') })).json().error).toBe('POLICY_SOURCE_INTAKE_MISMATCH');
      expect((await post({ title: 'Untrusted supplied metadata' })).statusCode).toBe(400);
      const offScope = await post({}, idem(), projectId);
      expect(offScope.json().error).toBe((supplement || freshK1) ? 'ARCHIVED_SCHEMA' : 'DELEGATED_PILOT_REFUSED');
      const key = idem();
      const fresh = await post({}, key);
      expect(fresh.statusCode, fresh.body).toBe(201);
      const receipt = fresh.json();
      nativeId = receipt.document_version_id;
      expect(receipt).toMatchObject({ project_id: reviewId, bundle_sha256: bundle, intake_sha256: jcsSha256(intake),
        raw_sha256: sha(text), text_sha256: sha(text), document_version: 1, created: true,
        approval_provenance: { actor_kind: 'delegated_automation', delegated_by: admin.id, scope: 'authoring.policy_source.intake' },
      });
      expect((await post({}, key)).json()).toEqual(receipt);
      const recovered = await post();
      expect(recovered.statusCode, recovered.body).toBe(200);
      expect(recovered.json()).toEqual({ ...receipt, created: false });
      expect(await db.auditEvent.count({ where: { clientId, actorId: automation.id, entityId: nativeId, action: 'policy.pilot_source_ingested' } })).toBe(1);
    });
    const nativeDoc = await db.policyDocumentVersion.findUniqueOrThrow({ where: { id: nativeId }, include: { document: true } });
    expect(await db.policyDocumentVersion.count({ where: { projectId: reviewId } })).toBe(1);
    expect(nativeDoc.document).toMatchObject({ libraryKind: publicDefault ? 'official_text' : 'bank_policy', title: intake.title });
    const actualText = JSON.parse((await storage.get(nativeDoc.textStorageKey)).toString('utf8')).text as string;
    const requirements = { clause_ids: supplement ? ['base', 'new'] : ['new'], threshold_keys: [], reviewer_roles: [] };
    const requirementsSha = jcsSha256(requirements);
    const quote = publicDefault ? text.split('\n')[1]! : line(2);
    const manifest = {
      schema_version: 'adi.forge.pilot-source-policy.v1',
      family, project_id: reviewId, bundle_sha256: bundle, requirements_sha256: requirementsSha,
      clauses: { ...(supplement ? { base: 'R-BASE' } : {}), new: 'R-NEW' },
      blocking_gaps: [],
      ...(base && supplement ? { base: { source_project_id: projectId, revision: base.revision, export_sha256: base.sha256 } } : {}),
      rules: [{
        rule_id: 'R-NEW', document_version_id: nativeDoc.id, raw_sha256: nativeDoc.sha256, text_sha256: sha(actualText),
        locator: publicDefault ? publicAuthority.section : 'line 3', start_char: actualText.indexOf(quote), quote,
        ...(publicDefault ? { public_default: { ...publicAuthority, owner_gap_ref: 'RPT-TIME-US', clause_id: 'new', covered_report_fact_id: 'entity__covered_report' } } : {}),
        body: { ...BASE, title: publicDefault ? `US bank SAR clock (${publicAuthority.label})` : 'Source fixture rule',
          requirement: publicDefault ? `${quote} (${publicAuthority.label})` : quote,
          condition: publicDefault ? { fact: 'entity__covered_report', op: 'eq', value: true } : null,
          library: publicDefault ? { ...LIB, issuer: 'federal', kind: 'regulation' } : LIB,
        },
      }],
    };
    studioReads.set(`/api/v1/compiled-bundles/${bundle}/project-value-requirements`, {
      bundle_sha256: bundle, requirements_sha256: requirementsSha, requirements,
    });
    const post = async (trusted: object, test: (fire: (digest: string, key?: ReturnType<typeof idem>) => PromiseLike<{ statusCode: number; body: string; json: () => any }>) => Promise<void>) => {
      const delegated = await open(trusted);
      try {
        const session = await login(delegated, automation.email);
        const fire = (manifestSha256: string, key = idem()) => delegated.inject({
          method: 'POST', url: `/api/v1/projects/${reviewId}/policy/library-exports/pilot-source-publications`,
          headers: { cookie: session, ...key }, payload: { manifest_sha256: manifestSha256 },
        });
        await test(fire);
      } finally { await delegated.close(); }
    };
    await post({ ...manifest, blocking_gaps: ['missing controlling policy'] }, async (fire) => {
      expect((await fire(jcsSha256({ ...manifest, blocking_gaps: ['missing controlling policy'] }))).statusCode).toBe(409);
    });
    const wrongRaw = { ...manifest, rules: [{ ...manifest.rules[0], raw_sha256: 'a'.repeat(64) }] };
    await post(wrongRaw, async (fire) => {
      expect((await fire(jcsSha256(wrongRaw))).statusCode).toBe(409);
    });
    const wrongSpan = { ...manifest, rules: [{ ...manifest.rules[0], start_char: manifest.rules[0]!.start_char + 1 }] };
    await post(wrongSpan, async (fire) => {
      expect((await fire(jcsSha256(wrongSpan))).json().error).toBe(publicDefault ? 'POLICY_PUBLIC_SOURCE_MISMATCH' : 'POLICY_OWNER_SOURCE_MISMATCH');
    });
    const missingClause = { ...manifest, clauses: {} };
    await post(missingClause, async (fire) => {
      expect((await fire(jcsSha256(missingClause))).json().error).toBe('POLICY_SOURCE_RULES_INCOMPLETE');
    });
    if (publicDefault) {
      const unscoped = { ...manifest, rules: [{ ...manifest.rules[0]!, body: { ...manifest.rules[0]!.body, condition: null } }] };
      await post(unscoped, async (fire) => {
        expect((await fire(jcsSha256(unscoped))).json().error).toBe('POLICY_PUBLIC_SOURCE_MISMATCH');
      });
    }
    if (freshK1 && base) {
      const copied = { ...manifest, base: { source_project_id: projectId, revision: base.revision, export_sha256: base.sha256 } };
      await post(copied, async (fire) => expect((await fire(jcsSha256(copied))).json().error).toBe('POLICY_K1_FRESH_SOURCE_REQUIRED'));
    }
    if (supplement && base) {
      await db.project.update({ where: { id: projectId }, data: { testOnly: true } });
      await post(manifest, async (fire) => {
        expect((await fire(jcsSha256(manifest))).json().error).toBe('POLICY_TEST_SOURCE_REFUSED');
      });
      await db.project.update({ where: { id: projectId }, data: { testOnly: false } });
    }
    expect(await db.policyRule.count({ where: { projectId: reviewId } })).toBe(0);
    expect(await db.policyLibraryExport.count({ where: { projectId: reviewId } })).toBe(0);
    await post(manifest, async (fire) => {
      expect((await fire('0'.repeat(64))).statusCode).toBe(403);
      const key = idem();
      const receipt = await fire(jcsSha256(manifest), key);
      expect(receipt.statusCode, receipt.body).toBe(201);
      expect(receipt.json()).toMatchObject({ state: 'published', rules: supplement ? 2 : 1,
        manifest_sha256: jcsSha256(manifest), approval_provenance: { actor_kind: 'delegated_automation', delegated_by: admin.id } });
      expect((await fire(jcsSha256(manifest), key)).json()).toEqual(receipt.json());
      expect((await fire('0'.repeat(64), key)).statusCode).toBe(422);
      const audit = await db.auditEvent.findFirstOrThrow({ where: { clientId, action: 'policy.pilot_source_published', actorId: automation.id } });
      expect(audit.after).toMatchObject({ manifest_sha256: jcsSha256(manifest), bundle_sha256: bundle,
        source_pins: [{ raw_sha256: nativeDoc.sha256, text_sha256: sha(actualText), locator: publicDefault ? publicAuthority.section : 'line 3' }] });
      const observed = await db.policyLibraryExport.findUniqueOrThrow({ where: { projectId_revision: { projectId: reviewId, revision: 1 } } });
      expect(sha(observed.bytes)).toBe(receipt.json().sha256);
      expect(JSON.parse(observed.bytes).fact_catalog).toBe(`${studioCatalog.catalog_id}@1`);
      expect(JSON.parse(observed.bytes).rules.map((rule: {rule_id: string}) => rule.rule_id)).toEqual(supplement ? ['R-BASE','R-NEW'] : ['R-NEW']);
      if (publicDefault) {
        expect(receipt.json().public_defaults).toEqual([{ rule_id: 'R-NEW', raw_sha256: sha(text), ...manifest.rules[0]!.public_default }]);
        expect(JSON.parse(observed.bytes).rules[0].versions[0].requirement).toBe(`${quote} (${publicAuthority.label})`);
        expect(JSON.parse(observed.bytes).documents[0].capture).toMatchObject({ source_url: publicAuthority.url, downloaded_on: publicAuthority.retrieved_on, sha256: sha(text) });
      }
      if (base) {
        const original = await db.policyLibraryExport.findUniqueOrThrow({ where: { projectId_revision: { projectId, revision: base.revision } } });
        expect(original.bytes).toBe(jcs(base.library));
        if (supplement) expect(JSON.parse(observed.bytes).rules[0]).toEqual(base.library.rules[0]);
        else expect(JSON.parse(observed.bytes).rules.map((rule: { rule_id: string }) => rule.rule_id)).toEqual(['R-NEW']);
        if (freshK1) {
          expect(receipt.json().catalog_derived_from).toEqual(archivePin);
          expect(receipt.json().derived_from).toBeUndefined();
          const savedArchive = await db.projectFactCatalog.findFirstOrThrow({ where: { projectId, version: 1 } });
          expect(savedArchive.catalog).toEqual(archivedCatalog);
        }
      }
    });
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
