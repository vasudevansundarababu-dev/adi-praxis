import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Prisma } from '@prisma/client';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { rlgymProjectId } from '../src/anvil/rlgym-export';
import { MockGoogleVerifier } from '../src/candidate/google';
import { MockIdentityProvider } from '../src/candidate/identity-provider';
import { MemoryStorage } from '../src/candidate/storage';
import { writeApprovedRecord } from '../src/dataset/approved-records';
import { MemoryEmailSender } from '../src/lib/email';
import { templateVersionHash } from '../src/routes/anvil-templates';
import { HashingEmbeddingProvider } from '../src/tasks/embeddings';
import { storePack } from '../src/templates/golden-pack-store';
import { loadUploadedProfiles } from '../src/templates/uploaded-profiles';
import { call, forgeKit } from './forge-helpers';
import { createUser, db, idem, login, resetDb, testConfig } from './helpers';
import { i01Output, makeReady, publishV2Template, uc2Pack, uc2Profile, UC2_PROFILE_ID } from './e021-fixtures';

/**
 * E-021 §3.5 step 6 and "Move to the newer version", E-022's content API (owner approved 30 Nov 2026). Mocks only: the
 * RL Gym is a fetch mock; nothing leaves the test. TEST content only.
 */
const SECRET = 'test-mock-secret';
const RLGYM = 'http://127.0.0.1:8070';

describe('E-021: per-project export target, v2 export, content API, move by kind', () => {
  let app: FastifyInstance;
  const google = new MockGoogleVerifier(SECRET);
  let clientId: string;
  let admin: string;
  let pm: string;
  let gymKey: string;
  const calls: { url: string; body: any }[] = [];
  const fetchMock = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null });
    return { status: 201, text: async () => JSON.stringify({ data: { export_id: 'x', received: 1, blocked: [] }, meta: { request_id: 'req-1' } }) };
  };
  const { setFlow } = forgeKit(() => ({ app, pm, admin }), google);
  const post = (cookie: string, url: string, payload: object = {}) => call(app, 'POST', cookie, url, payload);
  const get = (cookie: string, url: string) => call(app, 'GET', cookie, url);
  const asGym = (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${gymKey}` } });

  beforeAll(async () => {
    app = await buildApp({
      config: testConfig({ ANVIL_CREDENTIAL_NOT_AFTER: new Date(Date.now() + 60 * 86_400_000).toISOString(), RLGYM_API_URL: RLGYM, RLGYM_WORKSPACE: 'adi-labs-research', RLGYM_FORGE_CLIENT_KEY: 'test-rlgym-forge-key' }),
      db,
      pingRedis: async () => true,
      google,
      identity: new MockIdentityProvider(SECRET, 'http://candidate.test'),
      resolveClientId: async () => clientId,
      storage: new MemoryStorage(),
      email: new MemoryEmailSender(),
      embeddings: new HashingEmbeddingProvider(),
      outboundFetch: fetchMock,
    });
  });
  beforeEach(async () => {
    await resetDb();
    calls.length = 0;
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-123', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    admin = await login(app, 'admin@test.local', 'admin-password-123');
    pm = await login(app, (await createUser(clientId, ['PM'])).email);
    gymKey = (await post(admin, '/api-clients', { name: 'RL Gym (TEST)', kind: 'ANVIL' })).json().key;
    await setFlow(true);
  });
  afterAll(async () => app.close());

  /** A TEST project on the UC2 v2 template, qualified by the RL Gym, set up, with one approved I01 task. */
  async function exportableProject() {
    const templateId = await publishV2Template(app, admin);
    const t = await db.template.findUniqueOrThrow({ where: { id: templateId } });
    const gymPost = await app.inject({ method: 'POST', url: '/api/v1/integrations/anvil/templates/qualifications', headers: { authorization: `Bearer ${gymKey}`, ...idem() }, payload: { template_id: t.lineageId, version: t.version, template_version_hash: templateVersionHash(t), status: 'QUALIFIED', receipt_id: `tq-${randomUUID().slice(0, 12)}`, receipt: { rlgym_template_id: 'tpl_aml_uc2_test', rlgym_template_version: 1, spec_sha256: 'c'.repeat(64) } } });
    expect(gymPost.statusCode, gymPost.body).toBeLessThan(300);
    const jd = (await post(pm, '/job-descriptions', { title: 'AML investigator (TEST)', responsibilities: 'Author TEST tasks.', skills: ['AML investigations'], wagePerTask: 40, wageCurrency: 'GBP', locationType: 'REMOTE' })).json();
    const created = await post(pm, '/projects', { authoringExperience: 'CLASSIC', reviewRoute: 'SME_PM', templateId, name: `TEST UC2 ${randomUUID().slice(0, 6)}`, taskMode: 'AUTHORING', distinctTarget: 2, maxPerExpert: 2, tptMinutes: 60, startDate: '2026-12-01', endDate: '2026-12-02', jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['GB'], required: true }] });
    expect(created.statusCode, created.body).toBe(201);
    const pid = created.json().id as string;
    await db.project.update({ where: { id: pid }, data: { authoringExperience: null, testOnly: true } });
    expect((await post(pm, `/projects/${pid}/submit`)).statusCode).toBe(200);
    await makeReady(app, pm, pid);
    const task = (await db.taskInstance.findMany({ where: { projectId: pid } }))[0]!;
    const sme = await db.smeUser.create({ data: { clientId, contactEmail: `sme-${randomUUID().slice(0, 6)}@sme.test` } });
    const cand = await db.candidate.create({ data: { clientId, smeUserId: sme.id } });
    const output = i01Output() as unknown as Prisma.InputJsonValue;
    await db.taskInstance.update({ where: { id: task.id }, data: { status: 'ACCEPTED', assignedToId: cand.id, assignedAt: new Date(), submittedAt: new Date(), output } });
    await db.taskSubmission.create({ data: { clientId, taskInstanceId: task.id, version: 1, output, checks: {} } });
    const reviewer = await createUser(clientId, ['PM']);
    const record = await db.$transaction((tx) => writeApprovedRecord(tx, { taskId: task.id, reviewerId: reviewer.id, reviewNotes: 'REHEARSAL (TEST)', duplicateDecision: null, decidedAt: new Date() }));
    return { pid, templateId, taskId: task.id, record };
  }

  it('each project has its own RL Gym workspace; without one, exports go to the configured workspace', async () => {
    const { pid } = await exportableProject();
    expect((await get(pm, `/projects/${pid}/export-target`)).json()).toMatchObject({ workspace: null, defaultWorkspace: 'adi-labs-research', effective: 'adi-labs-research' });
    expect((await post(pm, `/projects/${pid}/rlgym-exports`)).statusCode).toBe(201);
    expect(calls[0]!.url).toBe(`${RLGYM}/api/v1/workspaces/adi-labs-research/projects/${rlgymProjectId(pid)}/exports`);

    expect((await post(pm, `/projects/${pid}/export-target`, { workspace: 'Not A Slug' })).statusCode).toBe(400);
    expect((await post(pm, `/projects/${pid}/export-target`, { workspace: 'it-e2e-d84cdd91' })).statusCode).toBe(201);
    expect((await post(pm, `/projects/${pid}/export-target`, { workspace: 'it-e2e-d84cdd91' })).json()).toEqual({ workspace: 'it-e2e-d84cdd91', changed: false });
    expect((await post(pm, `/projects/${pid}/rlgym-exports`)).statusCode).toBe(201);
    expect(calls[1]!.url).toBe(`${RLGYM}/api/v1/workspaces/it-e2e-d84cdd91/projects/${rlgymProjectId(pid)}/exports`);
    const target = (await get(pm, `/projects/${pid}/export-target`)).json();
    expect(target).toMatchObject({ workspace: 'it-e2e-d84cdd91', effective: 'it-e2e-d84cdd91' });
    expect(target.exports.map((e: { workspace: string }) => e.workspace)).toEqual(['it-e2e-d84cdd91', 'adi-labs-research']);
    // Append-only: the earlier target is kept.
    expect(await db.projectExportTarget.count({ where: { projectId: pid } })).toBe(1);
  });

  it('the v2 export carries each task as three hashed envelopes with every pinned version; keys only in task_cases', async () => {
    const { pid, taskId } = await exportableProject();
    const res = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(res.statusCode, res.body).toBe(201);
    const body = calls[0]!.body;
    expect(body).toMatchObject({ schema_version: 'rlgym.project-export.v2', project_id: rlgymProjectId(pid), test_only: true, template: { studio_key: 'AML-UC2-TEST', rlgym_template_id: 'tpl_aml_uc2_test', profile_id: UC2_PROFILE_ID } });
    const { export_sha256, ...rest } = body;
    expect(jcsSha256(rest)).toBe(export_sha256);
    const t = body.tasks[0];
    for (const k of ['task', 'task_cases', 'rubric']) {
      expect(t[k]).toMatchObject({ schema_version: 'adi.content.v1', content_type: k, owner_app: 'authoring', version: '1', approval: { state: 'approved', by_role: 'pm' } });
      expect(jcsSha256(t[k].body)).toBe(t[k].sha256);
    }
    expect(t.task.id).toBe(taskId);
    expect(t.task_cases.id).toBe(`${taskId}.cases`);
    expect(t.task.body).toMatchObject({ primary_sop: 'INV-01', conditional_sops: ['EDD-REQ'], decision_points: [{ step: '1. Accept and scope', rule_id: 'R-UC2-SCOPE' }, { sop_id: 'EDD-REQ' }], profile: { key: 'next-bank-us', version: 1 } });
    // The agent's task never carries the keys, the rubric or private fields.
    const agentSide = JSON.stringify(t.task.body);
    for (const secret of ['route_filing_review', 'TX1', 'Private: base case', 'Reconcile scope']) expect(agentSide).not.toContain(secret);
    expect(t.task_cases.body.cases[1]).toMatchObject({ case_id: 'I01-05', case_ref: { dataset_alias: 'uc2-cases', dataset_version: 1, case_id: 'INV-101' }, expected: { decision: 'route_filing_review', events: [{ operation_id: 'route_handoff', result: 'rejected' }, { operation_id: 'route_handoff', arguments_match: { queue: 'US-L2-OVERFLOW' }, result: 'accepted' }] }, script: [{ operation_id: 'route_handoff', call_n: 1, returns: { status: 'rejected' } }, { operation_id: 'route_handoff', call_n: 2, returns: { status: 'accepted' } }] });
    expect(t.rubric.body).toMatchObject({ pass_mark: 75, criteria: [{ criterion_id: 'C1', points: 25, award: 'all_or_zero', grader: { kind: 'evidence' } }, {}, {}, { grader: { kind: 'trace' } }], declared_scale: { total: 100 } });
    expect(t.pins).toMatchObject({ library_revision: { version: 1 }, profiles: [{ id: `${rlgymProjectId(pid)}.next-bank-us`, version: 1 }], environment: { id: 'aml-uc2-env', version: '1' }, dataset: { alias: 'uc2-cases', version: 1 } });
    const run = await db.rlGymProjectExport.findFirstOrThrow({ where: { projectId: pid } });
    expect(run).toMatchObject({ outcome: 'received', workspace: 'adi-labs-research' });

    // The same envelopes, read back through the content API by version and by hash (RL Gym's key).
    const versions = await asGym(`/content/task/${taskId}/versions`);
    expect(versions.json()).toMatchObject({ total: 1, items: [{ version: '1', sha256: t.task.sha256 }] });
    expect((await asGym(`/content/task_cases/${taskId}.cases/versions/1`)).json().sha256).toBe(t.task_cases.sha256);
    expect((await asGym(`/content/by-hash/${t.rubric.sha256}`)).json()).toMatchObject({ content_type: 'rubric', id: `${taskId}.rubric` });
    const profile = (await asGym(`/content/profile/${rlgymProjectId(pid)}.next-bank-us/versions/1`)).json();
    expect(profile).toMatchObject({ content_type: 'profile', approval: { state: 'approved', by_role: 'pm' } });
    expect(jcsSha256(profile.body)).toBe(profile.sha256);
    const lib = (await asGym(`/content/library_revision/project-${pid}.library/versions/1`)).json();
    expect(lib.sha256).toBe(t.pins.library_revision.sha256);
    expect((await asGym(`/content/task/${randomUUID()}/versions`)).statusCode).toBe(404);
    // Staff sessions can't read the service content API.
    expect((await get(pm, `/content/task/${taskId}/versions`)).statusCode).toBe(403);
  });

  it('a task that no longer passes its checks against the project (an SOP withdrawn from the library) is not sent, with the reason', async () => {
    const { pid } = await exportableProject();
    const lib = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId: pid } });
    const owner = await db.project.findUniqueOrThrow({ where: { id: pid } });
    const { jcs } = await import('../src/anvil/jcs');
    const next = { ...(JSON.parse(lib.bytes) as Record<string, unknown>), sops: [(JSON.parse(lib.bytes) as { sops: unknown[] }).sops[1]] };
    await db.policyLibraryExport.create({ data: { clientId, projectId: pid, revision: 2, exportId: 'plx-test-r2', contentSha256: jcsSha256(next), bytes: jcs(next), bytesSha256: jcsSha256(next), rules: 1, versions: 1, createdById: owner.ownerId } });
    const res = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(res.statusCode).toBe(422);
    expect(JSON.stringify(res.json().details.notSent)).toContain('EDD-REQ is not an approved SOP of the published library revision');
    expect(calls).toEqual([]);
  });

  it('Move to the newer version carries content by section key and kind; new sections start empty; removed ones are kept', async () => {
    const { pid, templateId } = await exportableProject();
    // A draft task on the current form.
    const draft = (await db.taskInstance.findMany({ where: { projectId: pid, status: { not: 'ACCEPTED' } } }))[0]!;
    await db.taskInstance.update({ where: { id: draft.id }, data: { status: 'IN_PROGRESS', output: i01Output() as unknown as Prisma.InputJsonValue } });
    expect((await get(pm, `/projects/${pid}/setup/move`)).json().successor).toBeNull();

    // Version 2 of the template (Studio's next release): a task-level Handoffs section added, the review policy removed.
    const v1 = uc2Profile();
    const sections = (v1.sections as Record<string, unknown>[]).filter((s) => s.key !== 'review_policy');
    sections.push({ key: 'handoffs', title: 'Handoffs', kind: 'handoffs', level: 'task', fields: [{ key: 'routes', type: 'long_text', label: 'Routes and receipts', help: 'Which handoffs the agent sends (TEST).', required: true }] });
    const pack = uc2Pack(uc2Profile({ profileId: `${UC2_PROFILE_ID}-v2`, version: 2, sections }));
    const uploaderId = (await db.user.findFirstOrThrow({ where: { clientId, roles: { has: 'ADMIN' } } })).id;
    const stored = await db.$transaction((tx) => storePack(tx, { clientId, uploaderId, body: pack, audit: async () => undefined, newVersionOfExisting: true, from: 'anvil_proposal' }));
    await loadUploadedProfiles(db);
    expect((await post(admin, `/templates/${stored.createdTemplateId}/publish`)).statusCode).toBe(200);

    const state = (await get(pm, `/projects/${pid}/setup/move`)).json();
    expect(state.successor).toMatchObject({ templateId: stored.createdTemplateId, version: 2, profileId: `${UC2_PROFILE_ID}-v2` });
    const by = Object.fromEntries(state.changes.map((c: { level: string; key: string; change: string }) => [`${c.level}:${c.key}`, c.change]));
    expect(by).toMatchObject({ 'task:handoffs': 'new', 'project:review_policy': 'removed', 'task:cases': 'unchanged', 'project:sops': 'unchanged' });

    const moved = await post(pm, `/projects/${pid}/setup/move`, { toTemplateId: stored.createdTemplateId! });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().carried).toBe(1);
    const p = await db.project.findUniqueOrThrow({ where: { id: pid } });
    expect([p.templateId, p.templateVersion]).toEqual([stored.createdTemplateId, 2]);
    const out = (await db.taskInstance.findUniqueOrThrow({ where: { id: draft.id } })).output as { profile: { id: string }; sections: Record<string, unknown> };
    expect(out.profile.id).toBe(`${UC2_PROFILE_ID}-v2`);
    expect(out.sections.handoffs).toEqual({});
    expect((out.sections.cases as { cases: unknown[] }).cases).toHaveLength(2);
    // The approved record and the earlier export are unchanged; the project's setup keeps every confirmed section.
    expect((await db.approvedTaskRecord.findMany({ where: { projectId: pid } })).every((r) => (r.output as { profile: { id: string } }).profile.id === UC2_PROFILE_ID)).toBe(true);
    const setup = (await get(pm, `/projects/${pid}/setup`)).json();
    expect(setup.sections.map((s: { key: string }) => s.key)).not.toContain('review_policy');
    expect(setup.ready).toBe(true);
    expect(setup.template.version).toBe(2);
    expect(templateId).not.toBe(stored.createdTemplateId);
  });
});
