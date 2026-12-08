import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GOLDEN_KYC_EXAMPLE, KYC_ACCOUNT_OPENING_PROFILE, KYC_V2_TOOLS } from '@praxis/shared';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { anvilSpecChecks } from '../src/tasks/submission';
import { createUser, db, idem, login, resetDb, testConfig } from './helpers';

/**
 * Praxis template API for Anvil (Praxis-Anvil contract, approved 12 Nov 2026, section 5). Anvil proposes; Praxis checks
 * authorability, creates a draft for an Admin to publish, and records Anvil's qualification receipts. Mocks only: no
 * network, no model.
 */
function spec(over: { workflow?: string; profileId?: string; withTemplate?: boolean } = {}) {
  const id = over.profileId ?? `anvil-form-${randomUUID().slice(0, 8)}`;
  const workflow = over.workflow ?? `Anvil proposed workflow ${id}`;
  return {
    schemaVersion: 'praxis.template_spec.v1-proposed',
    requirement: { id: 'REQ-2026-041', channel: 'enterprise-banking', summary: 'Consumer account opening benchmark (synthetic).' },
    pack: {
      schemaVersion: 'praxis.golden_pack.v1',
      source: 'Anvil proposal (synthetic)',
      profile: { ...KYC_ACCOUNT_OPENING_PROFILE, profileId: id, catalogWorkflowName: workflow, handoverName: 'Anvil proposed form' },
      ...(over.withTemplate === false ? {} : { template: { domainName: 'Banking', primaryWork: 'Author one synthetic investigation with its reference and rubric.', verificationCriteria: 'Evidence, rules, reference and rubric agree.', humanGate: 'A person decides; the agent recommends.', skills: ['KYC'], defaultTptMinutes: 90 } }),
      examples: [{ name: 'Case 1', output: { ...GOLDEN_KYC_EXAMPLE, profile: { id, version: 1 } } }],
    },
    execution: {
      capabilityCatalogVersion: 'anvil-capabilities-0',
      environment: { adapter: 'mcp_replay' },
      tools: KYC_V2_TOOLS.map((name) => ({ name, inputSchema: { type: 'object' }, outputSchema: { type: 'object' } })),
      evaluatorKinds: ['run_evidence', 'trace_check'],
      outputSchema: { type: 'object', properties: { recommendation: { type: 'string' } } },
    },
    skills: {
      authoring: { mandatory: ['KYC', 'CIP'], preferred: [], specialties: [], jurisdictions: ['US-NY'], languages: ['en'], certifications: [] },
      reviewing: { mandatory: ['KYC', 'CIP', 'Account opening'], preferred: [], specialties: [], jurisdictions: [], languages: ['en'], certifications: [] },
    },
  };
}

/** The pilot bound for these tests: 60 days ahead, so the 30-day default fits inside it. */
const BOUND = new Date(Date.now() + 60 * 86_400_000);

describe('Praxis template API for Anvil', () => {
  let app: FastifyInstance;
  let admin: string;
  let clientId: string;
  let anvilKey: string;
  const studio = new Map<string, object>();
  const studioReads: string[] = [];

  beforeAll(async () => {
    app = await buildApp({
      config: testConfig({
        ANVIL_CREDENTIAL_NOT_AFTER: BOUND.toISOString(), STUDIO_API_URL: 'http://127.0.0.1:8071', STUDIO_INBOX_KEY: 'studio-test-read',
      }),
      db, pingRedis: async () => true, selectionGate: stubSelectionGate,
      outboundFetch: async (url, init) => {
        expect(init.method).toBe('GET');
        expect(init.headers.Authorization).toBe('Bearer studio-test-read');
        studioReads.push(url);
        const content = studio.get(new URL(url).pathname);
        return { status: content ? 200 : 404, text: async () => JSON.stringify(content ?? { code: 'NOT_FOUND' }) };
      },
    });
  });
  beforeEach(async () => {
    await resetDb();
    studio.clear();
    studioReads.length = 0;
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-123', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    admin = await login(app, 'admin@test.local', 'admin-password-123');
    const issued = await app.inject({ method: 'POST', url: '/api/v1/api-clients', headers: { cookie: admin, ...idem() }, payload: { name: 'Anvil QA', kind: 'ANVIL' } });
    expect(issued.statusCode, issued.body).toBe(201);
    anvilKey = issued.json().key;
  });
  afterAll(async () => {
    await app.close();
    await db.$disconnect();
  });

  const anvil = (method: 'GET' | 'POST', url: string, payload?: object, key = anvilKey, extra: Record<string, string> = {}) =>
    app.inject({ method, url: `/api/v1/integrations/anvil/templates${url}`, headers: { authorization: `Bearer ${key}`, ...(method === 'POST' ? idem() : {}), ...extra }, ...(payload ? { payload } : {}) });

  function releaseFixture(backlink?: string, version = 7) {
    const identity = { key: 'kyc-k1', version };
    const template = { ...identity, sha256: jcsSha256(identity) };
    const unsigned = { template, compiler_version: 'studio-v3-test', release_gate_results: [] };
    const bundle_sha256 = jcsSha256(unsigned);
    const protocol = { schema_id: 'rlgym.enterprise-metrics.v1', studio_evidence_sha256: backlink ?? bundle_sha256 };
    const metric_protocol_ref = { sha256: jcsSha256(protocol) };
    const ref = { template_version_id: randomUUID(), bundle_sha256, metric_protocol_ref };
    studio.set(`/api/v1/compiled-bundles/${bundle_sha256}`, { ...unsigned, metric_protocol_ref });
    studio.set(`/api/v1/metric-protocols/${metric_protocol_ref.sha256}`, protocol);
    return { ref, template };
  }

  it('REQ-I2 REQ-I5 registers a read-only Studio template and qualifies its exact hash', async () => {
    const { ref, template } = releaseFixture();
    const once = idem();
    const received = await anvil('POST', '/proposals', ref, anvilKey, once);
    expect(received.statusCode, received.body).toBe(201);
    const proposal = received.json().data;
    expect(proposal).toMatchObject({
      status: 'published', template_sha256: template.sha256, template_version_hash: template.sha256,
      studio_template_version_id: ref.template_version_id, bundle_sha256: ref.bundle_sha256,
      metric_protocol_ref: ref.metric_protocol_ref,
    });
    const replay = await anvil('POST', '/proposals', ref, anvilKey, once);
    expect(replay.statusCode, replay.body).toBe(201);
    expect(studioReads.map((url) => new URL(url).pathname)).toEqual([
      `/api/v1/compiled-bundles/${ref.bundle_sha256}`, `/api/v1/metric-protocols/${ref.metric_protocol_ref.sha256}`,
    ]);
    const duplicate = await anvil('POST', '/proposals', ref);
    expect(duplicate.statusCode, duplicate.body).toBe(200);
    expect(duplicate.json().data.proposal_id).toBe(proposal.proposal_id);

    const patch = await app.inject({
      method: 'PATCH', url: `/api/v1/templates/${proposal.template_version_id}`,
      headers: { cookie: admin, ...idem() }, payload: { workflowName: 'Other' },
    });
    expect(patch.statusCode, patch.body).toBe(409);
    expect(patch.json().error).toBe('STUDIO_TEMPLATE_READ_ONLY');
    const input = {
      template_id: proposal.template_id, version: proposal.version, template_version_hash: template.sha256,
      status: 'QUALIFIED', receipt_id: 'fixture-qualification-1', receipt: { bundle_sha256: ref.bundle_sha256 },
    };
    const wrong = await anvil('POST', '/qualifications', { ...input, template_version_hash: '0'.repeat(64) });
    expect(wrong.statusCode, wrong.body).toBe(409);
    const qualified = await anvil('POST', '/qualifications', input);
    expect(qualified.statusCode, qualified.body).toBe(201);
    expect(qualified.json().data).toMatchObject({ template_version_hash: template.sha256, status: 'QUALIFIED' });
    const read = await anvil('GET', `/proposals/${proposal.proposal_id}`);
    expect(read.json().data).toMatchObject({ ...proposal, qualification: 'qualified' });
    const catalog = await app.inject({ method: 'GET', url: '/api/v1/templates/studio-releases', headers: { cookie: admin } });
    expect(catalog.statusCode, catalog.body).toBe(200);
    expect(catalog.json().items).toMatchObject([{
      key: template.key, version: String(template.version), bundleSha256: ref.bundle_sha256, receiptId: input.receipt_id,
    }]);
  });

  it('REQ-I2 REQ-I5 refuses pushed release content and protocol backlink mismatches', async () => {
    const invalid = releaseFixture('0'.repeat(64));
    const pushed = await anvil('POST', '/proposals', { ...invalid.ref, content: invalid.template });
    expect(pushed.statusCode, pushed.body).toBe(422);
    expect(studioReads).toEqual([]);
    const mismatch = await anvil('POST', '/proposals', invalid.ref);
    expect(mismatch.statusCode, mismatch.body).toBe(422);
    expect(mismatch.json().error).toBe('STUDIO_PROTOCOL_MISMATCH');
    expect(await db.studioTemplateRelease.count({ where: { clientId } })).toBe(0);
  });

  it('REQ-B3 REQ-R2 REQ-E5 pins a qualified release and audits a same-project rebind', async () => {
    async function register(version: number) {
      const { ref, template } = releaseFixture(undefined, version);
      const created = await anvil('POST', '/proposals', ref);
      expect(created.statusCode, created.body).toBe(201);
      const proposal = created.json().data;
      return {
        pin: { key: template.key, version, bundle_sha256: ref.bundle_sha256 },
        id: proposal.template_version_id,
        qualification: {
          template_id: proposal.template_id, version: proposal.version, template_version_hash: template.sha256,
          status: 'QUALIFIED', receipt_id: `fixture-release-${version}`, receipt: { bundle_sha256: ref.bundle_sha256 },
        },
      };
    }
    const staff = (method: 'POST' | 'PATCH' | 'GET', path: string, payload?: object) =>
      app.inject({ method, url: `/api/v1${path}`, headers: { cookie: admin, ...idem() }, ...(payload ? { payload } : {}) });
    const initial = await register(7);
    const before = await staff('POST', '/projects', { name: 'Pinned KYC', template: initial.pin });
    expect(before.statusCode, before.body).toBe(409);
    expect(before.json().error).toBe('STUDIO_TEMPLATE_NOT_QUALIFIED');
    expect((await anvil('POST', '/qualifications', initial.qualification)).statusCode).toBe(201);
    expect((await staff('GET', '/templates/studio-releases')).json().items).toContainEqual(expect.objectContaining({
      id: initial.id, key: initial.pin.key, version: '7', bundleSha256: initial.pin.bundle_sha256, qualification: 'qualified',
      template: expect.objectContaining({ id: initial.id, status: 'PUBLISHED' }),
    }));
    const wrong = await staff('POST', '/projects', { name: 'Pinned KYC', template: { ...initial.pin, bundle_sha256: '0'.repeat(64) } });
    expect(wrong.json().error).toBe('STUDIO_TEMPLATE_PIN_MISMATCH');

    const made = await staff('POST', '/projects', {
      name: 'Pinned KYC', template_key: initial.pin.key, template_version: initial.pin.version, bundle_sha256: initial.pin.bundle_sha256,
    });
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().id;
    expect(made.json().template).toEqual({ ...initial.pin, version: '7' });
    const next = await register(8);
    expect((await staff('GET', `/projects/${id}/setup/move`)).json().targets).toEqual([]);
    expect((await anvil('POST', '/qualifications', next.qualification)).statusCode).toBe(201);

    const change = `/projects/${id}/setup/move`;
    expect((await staff('GET', change)).json().targets).toEqual([{ ...next.pin, version: '8' }]);
    const noReason = await staff('POST', change, { template: next.pin });
    expect(noReason.statusCode, noReason.body).toBe(400);
    const patch = await staff('PATCH', `/projects/${id}`, { templateId: next.id });
    expect(patch.json().error).toBe('USE_PROJECT_REBIND');
    const move = await staff('POST', change, { template: next.pin, reason: 'Adopt the revised procedure.' });
    expect(move.statusCode, move.body).toBe(200);
    expect(move.json()).toEqual({ id, moved: true, template: { ...next.pin, version: '8' } });
    expect((await staff('GET', `/projects/${id}`)).json().templateId).toBe(next.id);
    expect(await db.project.count({ where: { clientId, name: 'Pinned KYC' } })).toBe(1);
    const recorded = await db.auditEvent.findFirstOrThrow({ where: { clientId, entityId: id, action: 'project.studio_template_rebound' } });
    expect(recorded.after).toMatchObject({ template: { ...next.pin, version: '8' }, reason: 'Adopt the revised procedure.' });
    expect(recorded.before).toMatchObject({ template: { ...initial.pin, version: '7' } });
  });

  it('REQ-B3 REQ-R2 REQ-S2 proposes immutable values, lists gaps and requires Admin approval', async () => {
    const { ref, template } = releaseFixture();
    const registered = await anvil('POST', '/proposals', ref);
    expect(registered.statusCode, registered.body).toBe(201);
    const { template_id, version } = registered.json().data;
    const qualified = await anvil('POST', '/qualifications', {
      template_id, version, template_version_hash: template.sha256, status: 'QUALIFIED',
      receipt_id: 'fixture-k1-values', receipt: { bundle_sha256: ref.bundle_sha256 },
    });
    expect(qualified.statusCode, qualified.body).toBe(201);
    const pm = await login(app, (await createUser(clientId, ['PM'])).email);
    const staff = (cookie: string, method: 'GET' | 'POST', route: string, payload?: object, extra?: Record<string, string>) =>
      app.inject({ method, url: `/api/v1${route}`, headers: { cookie, ...idem(), ...extra }, ...(payload ? { payload } : {}) });
    const created = await staff(pm, 'POST', '/projects', {
      name: 'KYC values project', template: { key: template.key, version: template.version, bundle_sha256: ref.bundle_sha256 },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = created.json().id;
    expect(created.json().values).toMatchObject({ state: 'missing', revision: null });
    const imports = `/projects/${id}/setup/imports`;
    const apiRoot = `/api/v1/integrations/studio/policy-libraries/${id}/revisions`;
    const submit = { proposed_by: 'skill', task_run_id: 'fixture-plan-run', sources: [{ name: 'policy.md', sha256: '0'.repeat(64) }] };

    const requires = { clause_ids: ['K1-TRIAGE', 'K-MINOR-AGE'], threshold_keys: ['adult_age_years'], reviewer_roles: ['independent-review'] };
    studio.set(`/api/v1/compiled-bundles/${ref.bundle_sha256}/project-value-requirements`, { bundle_sha256: ref.bundle_sha256, requirements_sha256: '0'.repeat(64), requirements: requires });
    expect((await staff(pm, 'POST', imports, { ...submit, values: {} })).json().error).toBe('VALUES_REQUIREMENTS_MISMATCH');
    studio.set(`/api/v1/compiled-bundles/${ref.bundle_sha256}/project-value-requirements`, { bundle_sha256: ref.bundle_sha256, requirements_sha256: jcsSha256(requires), requirements: requires });
    expect((await staff(pm, 'GET', `/projects/${id}/setup/value-requirements`)).json()).toEqual({
      bundle_sha256: ref.bundle_sha256, requirements_sha256: jcsSha256(requires), requirements: requires,
    });
    const blocked = await staff(pm, 'POST', imports, { ...submit, values: { clause_map: { 'K1-TRIAGE': 'BANK-1' } } });
    expect(blocked.statusCode, blocked.body).toBe(201);
    expect(blocked.json()).toMatchObject({ revision: 1, state: 'blocked', unmapped: ['clause:K-MINOR-AGE', 'reviewer_role:independent-review', 'threshold:adult_age_years'] });
    const denied = await staff(admin, 'POST', `/projects/${id}/setup/values/1/approve`, {});
    expect(denied.json().error).toBe('VALUES_UNMAPPED');

    const body = {
      ...submit,
      values: {
        clause_map: { 'K1-TRIAGE': 'BANK-1', 'K-MINOR-AGE': { status: 'not_applicable', reason: 'The selected process scope excludes minors.' } },
        thresholds: { adult_age_years: 18 },
        escalation_roles: { 'independent-review': 'operations-approver' },
        extra_bank_gates: [],
      },
    };
    const once = idem();
    const draft = await staff(pm, 'POST', imports, body, once);
    expect(draft.statusCode, draft.body).toBe(201);
    expect(draft.json()).toMatchObject({ revision: 2, sha256: jcsSha256(body.values), state: 'draft', approved_by: null });
    expect((await staff(pm, 'POST', imports, body, once)).json()).toEqual(draft.json());
    expect(await db.projectValuesRevision.count({ where: { projectId: id } })).toBe(2);
    const studioRead = () => app.inject({ method: 'GET', url: `${apiRoot}/2`, headers: { authorization: `Bearer ${anvilKey}` } });
    expect((await studioRead()).json()).not.toHaveProperty('values');

    const approval = `/projects/${id}/setup/values/2/approve`;
    expect((await staff(pm, 'POST', approval, {})).statusCode).toBe(403);
    const approved = await staff(admin, 'POST', approval, {});
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json()).toMatchObject({ state: 'approved', approved_by: expect.any(String) });
    const read = await studioRead();
    expect(read.statusCode, read.body).toBe(200);
    expect(read.headers['x-policy-library-sha256']).toBe(jcsSha256(body.values));
    expect(read.json()).toMatchObject({ ...approved.json(), project_id: id, bundle_sha256: ref.bundle_sha256, values: body.values });
    expect((await staff(pm, 'GET', `/projects/${id}`)).json().values).toEqual(approved.json());
    const row = await db.projectValuesRevision.findFirstOrThrow({ where: { projectId: id, revision: 2 } });
    await expect(db.projectValuesRevision.update({ where: { id: row.id }, data: { values: {} } })).rejects.toThrow(/append.only/i);
  });

  it('REQ-I5 REQ-R2 opens a review-only project before qualification and blocks export without sign-off', async () => {
    const { ref, template } = releaseFixture();
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Synthetic SME' } });
    const candidate = await db.candidate.create({ data: { clientId, smeUserId: sme.id, specialties: [], jurisdictions: [], skills: [] } });
    const staff = (method: 'GET' | 'POST', path: string, payload?: object) =>
      app.inject({ method, url: `/api/v1${path}`, headers: { cookie: admin, ...idem() }, ...(payload ? { payload } : {}) });
    const invalid = await staff('POST', '/projects', { name: 'Invalid scope', review_only: { ...ref, sme_user_ids: [randomUUID()], reason: 'Review fixture.' } });
    expect(invalid.json().error).toBe('REVIEW_ONLY_SME_SCOPE_INVALID');
    const created = await staff('POST', '/projects', { name: 'Review only', review_only: { ...ref, sme_user_ids: [sme.id], reason: 'Approve the fixture SME scope.' } });
    expect(created.statusCode, created.body).toBe(201);
    const p = created.json();
    expect(p.benchmark_binding).toMatchObject({ state: 'review_only', bundle_sha256: ref.bundle_sha256 });
    const task = await db.taskInstance.findFirstOrThrow({ where: { projectId: p.id } });
    expect(task.assignedToId).toBe(candidate.id);
    expect(await db.templateProposal.count({ where: { templateId: p.templateId } })).toBe(0);
    expect((await staff('POST', `/projects/${p.id}/submit`, {})).json().error).toBe('STUDIO_REVIEW_ONLY');
    const refused = await staff('POST', `/projects/${p.id}/rlgym-exports`, {});
    expect(refused.json()).toMatchObject({ error: 'NOT_EXPORTABLE', message: expect.stringContaining('restricted to SME review') });

    const registered = await anvil('POST', '/proposals', ref);
    expect(registered.statusCode, registered.body).toBe(201);
    expect(registered.json().data.template_version_id).toBe(p.templateId);
    const { template_id, version } = registered.json().data;
    const qualified = await anvil('POST', '/qualifications', {
      template_id, version, template_version_hash: template.sha256,
      status: 'QUALIFIED', receipt_id: 'no-signoff-qualification', receipt: {},
    });
    expect(qualified.statusCode, qualified.body).toBe(201);
    const current = await staff('GET', `/projects/${p.id}`);
    expect(current.json().benchmark_binding.state).toBe('review_only');
    const history = await staff('GET', `/projects/${p.id}/setup/review-bindings`);
    expect(history.json().items).toMatchObject([{
      state: 'review_only', bundle_sha256: ref.bundle_sha256, approved_sme_ids: [sme.id], reason: 'Approve the fixture SME scope.',
    }]);
  });

  it('an ANVIL key expires (default 30 days); other keys, sessions, expired and revoked keys are refused', async () => {
    const row = await db.apiClient.findFirstOrThrow({ where: { kind: 'ANVIL' } });
    expect(row.expiresAt!.getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);
    expect((await anvil('GET', '/contracts')).statusCode).toBe(200);
    const pm = await login(app, (await createUser(clientId, ['PM'])).email);
    expect((await app.inject({ method: 'GET', url: '/api/v1/integrations/anvil/templates/contracts', headers: { cookie: pm } })).statusCode).toBe(403);
    const rl = (await app.inject({ method: 'POST', url: '/api/v1/api-clients', headers: { cookie: admin, ...idem() }, payload: { name: 'RL', kind: 'RL_GYM' } })).json().key;
    expect((await anvil('GET', '/contracts', undefined, rl)).statusCode).toBe(403);
    await db.apiClient.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await anvil('GET', '/contracts')).statusCode).toBe(401);
    await db.apiClient.update({ where: { id: row.id }, data: { expiresAt: null } });
    expect((await app.inject({ method: 'POST', url: `/api/v1/api-clients/${row.id}/revoke`, headers: { cookie: admin, ...idem() } })).statusCode).toBe(200);
    expect((await anvil('GET', '/contracts')).statusCode).toBe(401);
  });

  it('owner, 11 Nov (Anvil Q7): an ANVIL key never outlives the pilot bound and stops when its issuing Admin loses access', async () => {
    const issue = (a: FastifyInstance, hours?: number) => a.inject({ method: 'POST', url: '/api/v1/api-clients', headers: { cookie: admin, ...idem() }, payload: { name: 'Anvil QA 2', kind: 'ANVIL', ...(hours ? { expiresInHours: hours } : {}) } });
    // Asking for 90 days is cut to the bound.
    const long = await issue(app, 2160);
    expect(long.statusCode).toBe(201);
    expect(new Date(long.json().expiresAt).getTime()).toBe(BOUND.getTime());
    const row = await db.apiClient.findUniqueOrThrow({ where: { id: long.json().id } });
    const issuer = await db.user.findUniqueOrThrow({ where: { email: 'admin@test.local' } });
    expect(row.issuedById).toBe(issuer.id);
    // No bound configured, or a bound already passed: no Anvil key is issued (other kinds still are).
    for (const cfg of [{}, { ANVIL_CREDENTIAL_NOT_AFTER: new Date(Date.now() - 1000).toISOString() }] as Record<string, string>[]) {
      const other = await buildApp({ config: testConfig(cfg), db, pingRedis: async () => true, selectionGate: stubSelectionGate });
      const r = await issue(other);
      expect(r.statusCode).toBe(409);
      expect(r.json().error).toBe('ANVIL_CREDENTIAL_BOUND');
      expect((await other.inject({ method: 'POST', url: '/api/v1/api-clients', headers: { cookie: admin, ...idem() }, payload: { name: 'RL', kind: 'RL_GYM' } })).statusCode).toBe(201);
      await other.close();
    }
    // The issuing Admin loses the Admin role, then is disabled: the key is refused on every call; restored, it works.
    expect((await anvil('GET', '/contracts')).statusCode).toBe(200);
    await db.user.update({ where: { id: issuer.id }, data: { roles: ['PM'] } });
    expect((await anvil('GET', '/contracts')).statusCode).toBe(401);
    await db.user.update({ where: { id: issuer.id }, data: { roles: ['ADMIN'], status: 'DISABLED' } });
    expect((await anvil('GET', '/contracts')).statusCode).toBe(401);
    await db.user.update({ where: { id: issuer.id }, data: { status: 'ACTIVE' } });
    expect((await anvil('GET', '/contracts')).statusCode).toBe(200);
    // A key with no recorded issuer (issued before this rule) is refused.
    await db.apiClient.updateMany({ where: { kind: 'ANVIL' }, data: { issuedById: null } });
    expect((await anvil('GET', '/contracts')).statusCode).toBe(401);
  });

  it('contracts list the schemas, limits and codes; paid calls are off', async () => {
    const c = (await anvil('GET', '/contracts')).json();
    expect(c.data).toMatchObject({ template_spec_schema_versions: ['praxis.anvil.template-spec.v1', 'praxis.template_spec.v1-proposed'], pack_schema_version: 'praxis.golden_pack.v1', paid_calls: false });
    expect(c.data.error_codes).toContain('TP_TOOL_SCHEMA_MISSING');
    expect(c.meta.request_id).toBeTruthy();
  });

  it('validate: authorable proposal with staffing counts; an incomplete one gets every Anvil fix; nothing is stored', async () => {
    const ok = await anvil('POST', '/validate', spec());
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().data).toMatchObject({ valid: true, status: 'template_authorable', errors: [], paid_calls: false });
    expect(ok.json().data.praxis_requirements[0]).toMatchObject({ code: 'PR_RECRUITMENT_NEEDED', counts: { eligibleAuthors: 0 } });

    const bad = spec({ withTemplate: false });
    bad.skills.reviewing.mandatory = [];
    bad.execution.tools = bad.execution.tools.slice(1);
    bad.execution.evaluatorKinds = [];
    const r = await anvil('POST', '/validate', bad);
    expect(r.statusCode).toBe(422);
    const codes = r.json().data.errors.map((e: { code: string }) => e.code);
    expect(codes).toEqual(expect.arrayContaining(['TP_SKILLS_MISSING', 'TP_TOOL_SCHEMA_MISSING', 'TP_EVALUATOR_KIND_UNKNOWN', 'TP_TEMPLATE_MISSING']));
    expect(r.json().data.errors.every((e: { owner: string; fix: string; pointer: string }) => e.owner === 'anvil' && e.fix && e.pointer)).toBe(true);
    expect(await db.templateProposal.count()).toBe(0);
    expect(await db.uploadedProfile.count()).toBe(0);
  });

  it('proposal -> draft (idempotent) -> Admin publishes -> Anvil qualifies the exact hash -> Anvil-ready; revocation is a new row', async () => {
    const body = spec();
    const key = { 'idempotency-key': `anvil-${randomUUID()}` };
    const p = await anvil('POST', '/proposals', body, anvilKey, key);
    expect(p.statusCode, p.body).toBe(201);
    const d = p.json().data;
    expect(d).toMatchObject({ status: 'draft_created', template_version: 1, profile_id: body.pack.profile.profileId });
    // Same key, same body: replayed, nothing duplicated. Same key, different body: refused.
    expect((await anvil('POST', '/proposals', body, anvilKey, key)).json().data.proposal_id).toBe(d.proposal_id);
    expect((await anvil('POST', '/proposals', { ...body, requirement: { id: 'REQ-OTHER' } }, anvilKey, key)).statusCode).toBe(409);
    expect(await db.templateProposal.count()).toBe(1);

    const draft = await db.template.findUniqueOrThrow({ where: { id: d.template_id } });
    expect(draft).toMatchObject({ status: 'DRAFT', profileId: body.pack.profile.profileId, skills: ['KYC', 'CIP'] });
    expect((draft.anvilSpec as { requirement: { id: string } }).requirement.id).toBe('REQ-2026-041');
    expect((await anvil('GET', `/proposals/${d.proposal_id}`)).json().data).toMatchObject({ status: 'draft_created', template_version_hash: null });
    expect((await app.inject({ method: 'GET', url: `/api/v1/templates/${draft.id}/anvil`, headers: { cookie: admin } })).json()).toMatchObject({ proposedByAnvil: true, qualification: 'none', anvilReady: false, requirementId: 'REQ-2026-041' });

    // Nothing goes live from the API: the Praxis Admin publishes.
    expect((await app.inject({ method: 'POST', url: `/api/v1/templates/${draft.id}/publish`, headers: { cookie: admin, ...idem() } })).statusCode).toBe(200);
    const status = (await anvil('GET', `/proposals/${d.proposal_id}`)).json().data;
    expect(status.status).toBe('published');
    const hash = status.template_version_hash as string;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);

    const receipt = { anvil_revision: 'test', profile: 'praxis-authored-v1', checks: 12 };
    expect((await anvil('POST', '/qualifications', { template_id: draft.id, template_version_hash: '0'.repeat(64), status: 'QUALIFIED', receipt_id: 'RCPT-1', receipt })).statusCode).toBe(409);
    const q = await anvil('POST', '/qualifications', { template_id: draft.id, template_version_hash: hash, status: 'QUALIFIED', receipt_id: 'RCPT-1', receipt });
    expect(q.statusCode, q.body).toBe(201);
    expect((await app.inject({ method: 'GET', url: `/api/v1/templates/${draft.id}/anvil`, headers: { cookie: admin } })).json()).toMatchObject({ qualification: 'qualified', anvilReady: true, receiptId: 'RCPT-1', versionHash: hash });

    expect((await anvil('POST', '/qualifications', { template_id: draft.id, template_version_hash: hash, status: 'REVOKED', receipt_id: 'RCPT-1-REVOKE', receipt })).statusCode).toBe(201);
    expect((await app.inject({ method: 'GET', url: `/api/v1/templates/${draft.id}/anvil`, headers: { cookie: admin } })).json()).toMatchObject({ qualification: 'revoked', anvilReady: false });
    await expect(db.$executeRawUnsafe(`UPDATE "TemplateQualification" SET status = 'QUALIFIED'`)).rejects.toThrow();
    expect(await db.auditEvent.count({ where: { action: { in: ['template_proposal.received', 'template.anvil_qualified', 'template.anvil_qualification_revoked'] } } })).toBe(3);
  });

  it('a change to an existing workflow becomes its next version; a second open draft is refused', async () => {
    const first = spec();
    const p1 = (await anvil('POST', '/proposals', first)).json().data;
    await app.inject({ method: 'POST', url: `/api/v1/templates/${p1.template_id}/publish`, headers: { cookie: admin, ...idem() } });
    const change = spec({ workflow: first.pack.profile.catalogWorkflowName, withTemplate: false });
    const p2 = await anvil('POST', '/proposals', change);
    expect(p2.statusCode, p2.body).toBe(201);
    expect(p2.json().data).toMatchObject({ template_version: 2, status: 'draft_created' });
    const again = await anvil('POST', '/proposals', spec({ workflow: first.pack.profile.catalogWorkflowName, withTemplate: false }));
    expect(again.statusCode).toBe(409);
    expect(again.json().error ?? again.json().code).toBeTruthy();
  });

  it('tasks on an Anvil-proposed template use only its evaluator kinds and described tools', () => {
    const anvilSpec = { execution: { evaluatorKinds: ['run_evidence'], tools: [{ name: 'identity.check' }] } };
    const anchors = { passCondition: 'Names both parties.', partialCredit: 'Names one party.', failCondition: 'Names neither.' };
    const good = { sections: { S7: { criteria: [{ id: 'C01', evaluatorKind: 'run_evidence', weight: 60.5, ...anchors }, { id: 'C02', evaluatorKind: 'run_evidence', weight: 39.5, ...anchors }] }, S3: { recordedResponses: [{ id: 'R1', tool: 'identity.check' }] } } };
    expect(anvilSpecChecks(anvilSpec, good).every((c) => c.ok)).toBe(true);
    const bad = { sections: { S7: { criteria: [{ id: 'C01' }, { id: 'C02', evaluatorKind: 'llm_judge' }] }, S3: { recordedResponses: [{ id: 'R1', tool: 'funds.transfer' }] } } };
    const r = anvilSpecChecks(anvilSpec, bad);
    expect(r.find((c) => c.id === 'anvil.evaluator-kinds')).toMatchObject({ ok: false, message: expect.stringContaining('C01, C02') });
    expect(r.find((c) => c.id === 'anvil.tools')).toMatchObject({ ok: false, message: expect.stringContaining('R1 (funds.transfer)') });
  });

  it('owner, 11 Nov (Anvil Q4): weights above 0 with at most two decimals total exactly 100; every criterion states 5, 2 and 0', () => {
    const anvilSpec = { execution: { evaluatorKinds: ['run_evidence'], tools: [] } };
    const a = { evaluatorKind: 'run_evidence', passCondition: 'Full.', partialCredit: 'Partial.', failCondition: 'Fail.' };
    const check = (criteria: object[], id: string) => anvilSpecChecks(anvilSpec, { sections: { S7: { criteria } } }).find((c) => c.id === id)!;
    expect(check([{ id: 'C01', weight: 100, ...a }], 'anvil.criteria-weights').ok).toBe(true);
    expect(check([{ id: 'C01', weight: 100, ...a }, { id: 'C02', weight: 0, ...a }], 'anvil.criteria-weights')).toMatchObject({ ok: false, message: expect.stringContaining('C02') });
    expect(check([{ id: 'C01', weight: 33.333, ...a }, { id: 'C02', weight: 66.667, ...a }], 'anvil.criteria-weights')).toMatchObject({ ok: false, message: expect.stringContaining('C01, C02') });
    expect(check([{ id: 'C01', weight: 99.99, ...a }], 'anvil.criteria-weights')).toMatchObject({ ok: false, message: 'Weights must total exactly 100 (now 99.99)' });
    expect(check([], 'anvil.criteria-weights').ok).toBe(false);
    expect(check([{ id: 'C01', weight: 100, ...a, failCondition: ' ' }, { id: 'C02', weight: 0.01, passCondition: 'Full.' }], 'anvil.criteria-anchors')).toMatchObject({ ok: false, message: expect.stringContaining('C01, C02') });
    expect(check([{ id: 'C01', weight: 100, ...a }], 'anvil.criteria-anchors').ok).toBe(true);
  });
});
