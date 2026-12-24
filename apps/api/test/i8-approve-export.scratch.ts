import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { jcs, jcsSha256 } from '../src/anvil/jcs';
import type { FetchLike } from '../src/anvil/rlgym-client';
import { createCandidateSession, createInternalSession, CANDIDATE_SESSION_COOKIE, CONSOLE_OIDC_COOKIE } from '../src/auth/sessions';
import { procedureItems } from '../src/benchmark-v3/v4-task-authoring';
import { MemoryStorage } from '../src/candidate/storage';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { withForge } from '../src/forge/settings';
import { sha256, stableStringify } from '../src/lib/crypto';

/**
 * I8 approve and export, on a disposable scratch database. The template is the neutral release fixture
 * (no use case, template or bank name); the SME's submission goes through I7's own routes.
 */
const fixture = JSON.parse(readFileSync(new URL('../../../contracts/studio-shared/fixtures/shared/release-handoff/valid/valid.json', import.meta.url), 'utf8'));
const clientId = randomUUID();
const tenant = randomUUID();
const credential = 'studio-v4-release-' + 'c'.repeat(64);
const gymCredential = 'c4-anvil-export-' + 'd'.repeat(64);
const forgeCredential = 'fixture-forge-export-peer';
const gymWorkspace = 'fixture-workspace';
const issuer = 'http://127.0.0.1:8280/realms/adi-v3-build';
const origin = 'http://authoring.localhost:19102';
const env = {
  NODE_ENV: 'test', APP_ENV: 'local', CONSOLE_AUTH_MODE: 'oidc',
  DATABASE_URL: 'postgresql://fixture@127.0.0.1:55442/praxis_authoring_v3_build',
  REDIS_URL: 'redis://127.0.0.1:56389', API_PORT: '19142', OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: 'authoring-build', OIDC_CLIENT_SECRET: 'fixture', OIDC_CONSOLE_ORIGIN: origin,
  STUDIO_RELEASE_PEER_SHA256: sha256(credential), STUDIO_RELEASE_PEER_CLIENT_ID: clientId, STUDIO_TENANT_ID: tenant,
  C4_ANVIL_EXPORT_PEER_SHA256: sha256(gymCredential), C4_ANVIL_EXPORT_PEER_CLIENT_ID: clientId,
  RLGYM_API_URL: 'http://127.0.0.1:8212', RLGYM_WORKSPACE: gymWorkspace, RLGYM_FORGE_CLIENT_KEY: forgeCredential,
};
const target = new URL(process.env.I3_AUTHORING_SCRATCH_URL ?? 'postgresql://fixture@127.0.0.1:55442/missing');
if (!process.env.I3_AUTHORING_SCRATCH_URL || target.protocol !== 'postgresql:' || target.hostname !== '127.0.0.1' ||
    !target.port || ['5432', '5442', '5542', '55441', '55443'].includes(target.port) ||
    !/^\/i3_authoring_[a-f0-9]+$/.test(target.pathname) || target.search || target.hash) {
  throw new Error('Use a disposable scratch database on an isolated loopback port.');
}
const config = loadConfig(env);
const db = createDb(target.toString());
const key = () => ({ 'idempotency-key': randomUUID() });
let app: FastifyInstance;
let templateId: string;
const pushes: { path: string; bytes: string; digest: string }[] = [];
let gymRefuses: string | null = null;
const gymFetch: FetchLike = async (path, init) => {
  expect(init.method).toBe('POST');
  expect(init.headers.Authorization).toBe(`Bearer ${forgeCredential}`);
  const digest = init.headers['X-ADI-Content-SHA256']!;
  expect(init.headers['Idempotency-Key']).toBe(digest);
  const saved = await db.benchmarkV3Export.findUniqueOrThrow({ where: { clientId_sha256: { clientId, sha256: digest } } });
  expect(init.body).toBe(jcs(saved.body));
  pushes.push({ path, bytes: init.body!, digest });
  if (gymRefuses) return { status: 422, text: async () => JSON.stringify({ error: { code: 'VALIDATION_FAILED', message: gymRefuses } }) };
  return { status: 202, text: async () => '{"data":{"state":"receiving"}}' };
};
const SME_EMAIL = `fixture.sme.${clientId}@example.test`;

async function consoleUser(roles: ('ADMIN' | 'PM')[], name: string, email = `${randomUUID()}@example.test`) {
  const user = await db.user.create({ data: { clientId, name, email, roles, passwordHash: 'fixture' } });
  const { token } = await createInternalSession(db, { clientId, userId: user.id, ttlHours: 1, oidc: { issuer, clientId: 'authoring-build', sid: randomUUID() } });
  return { user, headers: { cookie: `${CONSOLE_OIDC_COOKIE}=${token}`, origin } };
}
let admin: Awaited<ReturnType<typeof consoleUser>>;
let pm: Awaited<ReturnType<typeof consoleUser>>;
let otherPm: Awaited<ReturnType<typeof consoleUser>>;
let smeAsAdmin: Awaited<ReturnType<typeof consoleUser>>;

beforeAll(async () => {
  await db.client.create({ data: { id: clientId, name: `I8 fixture ${clientId}`, settings: withForge({}, { newFlow: true, candidateSignIn: 'OFFLINE' }) } });
  admin = await consoleUser(['ADMIN'], 'Fixture Admin');
  pm = await consoleUser(['PM'], 'Fixture PM');
  otherPm = await consoleUser(['PM'], 'Other PM');
  smeAsAdmin = await consoleUser(['ADMIN'], 'Fixture SME console', SME_EMAIL);
  app = await buildApp({ config, db, logger: false, rlgymFetch: gymFetch, pingRedis: async () => true, storage: new MemoryStorage(), selectionGate: { check: async () => ({ ok: true, enrollmentId: null, snapshot: {} }) } });
  await app.ready();
  const { digest: _d, ...body } = structuredClone(fixture);
  body.release.id = randomUUID();
  body.release.tenant = tenant;
  body.template.key = 'i8-neutral-fixture';
  body.compiled.template.template.key = 'i8-neutral-fixture';
  body.compiled.template.setup_needs = body.compiled.template.setup_needs.filter((n: { id: string }) => n.id === 'reviewer_role');
  const intake = await app.inject({ method: 'POST', url: '/api/v1/integrations/studio/v4-releases', headers: { authorization: `Bearer ${credential}`, ...key() }, payload: { ...body, digest: jcsSha256(body) } });
  expect(intake.statusCode, intake.body).toBe(201);
  templateId = intake.json().template_version_id;
  expect((await app.inject({ method: 'POST', url: `/api/v1/templates/${templateId}/publish`, headers: { ...admin.headers, ...key() } })).statusCode).toBe(200);
});
afterAll(async () => { await app?.close(); await db.$disconnect(); });

/** A project owned by the PM, with one SME task submitted through I7's routes (Offline: sign-off and signed sheet). */
async function submittedTask(project?: { id: string; name: string }) {
  const p = project ?? await db.project.create({ data: { clientId, ownerId: pm.user.id, templateId, templateVersion: 1, name: `Fixture ${randomUUID().slice(0, 8)}`, status: 'IN_PROGRESS' } });
  const sme = await db.smeUser.findFirst({ where: { clientId, contactEmail: SME_EMAIL } })
    ?? await db.smeUser.create({ data: { clientId, displayName: 'Fixture SME', contactEmail: SME_EMAIL, identityStatus: 'VERIFIED' } });
  const candidate = await db.candidate.findFirst({ where: { smeUserId: sme.id } }) ?? await db.candidate.create({ data: { clientId, smeUserId: sme.id, country: 'US' } });
  if (!await db.projectAssignment.findFirst({ where: { projectId: p.id, candidateId: candidate.id } })) {
    await db.projectAssignment.create({ data: { clientId, projectId: p.id, candidateId: candidate.id } });
  }
  const { token } = await createCandidateSession(db, { clientId, smeUserId: sme.id, ttlHours: 1 });
  const cookie = `${CANDIDATE_SESSION_COOKIE}=${token}`;
  const task = await db.taskInstance.create({ data: { clientId, projectId: p.id, taskType: 'AUTHORING', assignedToId: candidate.id, status: 'ASSIGNED' } });
  const base = `/api/v1/me/tasks/${task.id}`;
  const send = (method: 'POST' | 'PUT', url: string, payload: unknown) => app.inject({ method, url: `${base}${url}`, headers: { cookie, ...key() }, payload: payload as object });
  const sheet = async () => {
    const boundary = `----i8${randomUUID()}`;
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="verifiedBy"\r\n\r\nFixture Verifier\r\n--${boundary}\r\nContent-Disposition: form-data; name="verification"\r\n\r\nChecked.\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="signed.pdf"\r\nContent-Type: application/pdf\r\n\r\n`), SHEET, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return app.inject({ method: 'POST', url: `${base}/v4/signed-sheet`, headers: { cookie, ...key(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
  };
  const submit = async () => {
    const v = (await app.inject({ method: 'GET', url: base, headers: { cookie } })).json();
    const procedure = Object.fromEntries(procedureItems(fixture.compiled.template).map((i) => [i.id, `Our rule for ${i.subject}.`]));
    const output = {
      limit_rule_used: 'The project limit rule.', review_needed_when: 'always', notes: 'Fixture note.',
      how_kinds_are_recognised: [{ case_kind: 'standard request', recognised_by: 'It comes from the main queue.' }, { case_kind: 'request on behalf of another', recognised_by: 'It names a second party.' }],
    };
    const saved = await send('PUT', '/v4', { expectedRevision: v.revision, output, procedure });
    expect(saved.statusCode, saved.body).toBe(200);
    let revision = saved.json().revision;
    if (!saved.json().signOff) {
      const signed = await send('POST', '/v4/sign-off', { expectedRevision: revision, confirm: true });
      expect(signed.statusCode, signed.body).toBe(200);
      revision = signed.json().revision;
    }
    if (!v.signedSheet) {
      const attached = await sheet();
      expect(attached.statusCode, attached.body).toBe(201);
      revision = attached.json().revision;
    }
    const done = await send('POST', '/submit', { expectedRevision: revision, syntheticDeclaration: true });
    expect(done.statusCode, done.body).toBe(200);
  };
  await submit();
  return { project: p, task, submit };
}
const SHEET = Buffer.from('%PDF-1.4 fixture signed sheet');

const url = (p: { id: string }, path: string) => `/api/v1/projects/${p.id}${path}`;
const view = (p: { id: string }, taskId: string, who = pm) => app.inject({ method: 'GET', url: url(p, `/forge-tasks/${taskId}`), headers: who.headers });
const decide = (p: { id: string }, taskId: string, who: typeof pm, body: object) => app.inject({ method: 'POST', url: url(p, `/tasks/${taskId}/decision`), headers: { ...who.headers, ...key() }, payload: body });
const exportState = (p: { id: string }, who = pm) => app.inject({ method: 'GET', url: url(p, '/v4-export'), headers: who.headers });
const exportNow = (p: { id: string }, who = pm) => app.inject({ method: 'POST', url: url(p, '/v4-exports'), headers: { ...who.headers, ...key() }, payload: {} });

async function confirmSetup(p: { id: string }) {
  const setup = (await app.inject({ method: 'GET', url: url(p, '/setup'), headers: pm.headers })).json();
  const expected = { expectedRevision: setup.revision, declaration: setup.declaration, templateId: setup.templateId };
  const saved = await app.inject({ method: 'PUT', url: url(p, '/setup/draft'), headers: { ...pm.headers, ...key() }, payload: { ...expected, entries: { reviewer_role: 'Review officer' } } });
  expect(saved.statusCode, saved.body).toBe(200);
  const next = (await app.inject({ method: 'GET', url: url(p, '/setup'), headers: pm.headers })).json();
  const confirmed = await app.inject({ method: 'POST', url: url(p, '/setup/confirm'), headers: { ...pm.headers, ...key() }, payload: { expectedRevision: next.revision, declaration: next.declaration, templateId: next.templateId } });
  expect(confirmed.statusCode, confirmed.body).toBe(200);
}

async function libraryRevision(projectId: string, revision: number, publishedRole: 'ADMIN' | 'DRAFT') {
  const exportId = `fixture-library-${revision}`;
  const bytes = jcs({
    library_id: `project-${projectId}.library`, rules: [],
    export: { project_id: projectId, library_revision: revision, export_id: exportId },
  });
  return db.policyLibraryExport.create({ data: {
    clientId, projectId, revision, exportId, contentSha256: sha256(bytes), bytes, bytesSha256: sha256(bytes),
    rules: 0, versions: 0, publishedRole, createdById: admin.user.id,
  } });
}

describe('I8 approve or return a submitted V4 task', () => {
  it('shows the task as submitted, refuses its own SME and other projects, returns with a reason, and approves', async () => {
    const { project, task, submit } = await submittedTask();
    const shown = await view(project, task.id);
    expect(shown.statusCode, shown.body).toBe(200);
    const v = shown.json();
    expect(v).toMatchObject({ status: 'SUBMITTED', canDecide: true, canSendBack: false, checklistRequired: false, output: null });
    expect(v.v4).toMatchObject({ version: 1, check: { problems: [] }, submittedOnBehalf: true, signOff: { confirms: 'procedure', onBehalf: true }, signedSheet: { verification: { by: 'Fixture Verifier' } } });
    expect(v.v4.screen.tabs.length).toBeGreaterThan(0);
    expect(v.v4.procedure.every((i: { value: string }) => i.value.startsWith('Our rule'))).toBe(true);
    const sheet = await app.inject({ method: 'GET', url: url(project, `/tasks/${task.id}/v4/signed-sheet`), headers: pm.headers });
    expect(sheet.statusCode).toBe(200);
    expect(sheet.rawPayload.equals(SHEET)).toBe(true);

    const body = { decision: 'APPROVE', expectedVersion: 1, expectedRevision: v.expectedRevision, comments: [] };
    // The task's own SME, by email, cannot decide; nor can a PM who does not own the project.
    expect((await view(project, task.id, smeAsAdmin)).json()).toMatchObject({ canDecide: false, waitingFor: 'PM' });
    expect((await decide(project, task.id, smeAsAdmin, body)).statusCode).toBe(403);
    expect((await decide(project, task.id, otherPm, body)).statusCode).toBe(404);
    expect((await decide(project, task.id, pm, { ...body, decision: 'REWORK' })).statusCode).toBe(400);
    expect((await decide(project, task.id, pm, { ...body, decision: 'REJECT', rejectReason: 'OTHER', comments: [{ section: 'S1', text: 'No.' }] })).statusCode).toBe(400);
    expect((await decide(project, task.id, pm, { ...body, expectedVersion: 2 })).statusCode).toBe(409);

    const returned = await decide(project, task.id, pm, { ...body, decision: 'REWORK', comments: [{ section: 'S1', text: 'Name the limit rule your bank uses.' }] });
    expect(returned.statusCode, returned.body).toBe(200);
    expect(await db.taskInstance.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: 'REWORK', reviewerId: pm.user.id });
    expect(await db.auditEvent.count({ where: { entityId: task.id, action: 'task.rework_requested', actorId: pm.user.id } })).toBe(1);

    await submit();
    const again = (await view(project, task.id, admin)).json();
    expect(again).toMatchObject({ status: 'SUBMITTED', canDecide: true, expectedVersion: 2 });
    const approved = await decide(project, task.id, admin, { ...body, expectedVersion: 2, expectedRevision: again.expectedRevision });
    expect(approved.statusCode, approved.body).toBe(200);
    const review = await db.taskReview.findFirstOrThrow({ where: { taskInstanceId: task.id }, orderBy: { createdAt: 'desc' } });
    expect(review).toMatchObject({ decision: 'ACCEPT', reviewerId: admin.user.id, submissionVersion: 2 });
    expect((await view(project, task.id, admin)).json()).toMatchObject({ status: 'ACCEPTED', canDecide: false, v4: { approved: true } });
    expect((await decide(project, task.id, admin, { ...body, expectedVersion: 2, expectedRevision: again.expectedRevision + 1 })).statusCode).toBe(409);
  });

  it('the owning PM approves too', async () => {
    const { project, task } = await submittedTask();
    const v = (await view(project, task.id)).json();
    const r = await decide(project, task.id, pm, { decision: 'APPROVE', expectedVersion: 1, expectedRevision: v.expectedRevision, comments: [] });
    expect(r.statusCode, r.body).toBe(200);
    expect(await db.auditEvent.count({ where: { entityId: task.id, action: 'task.accepted', actorId: pm.user.id } })).toBe(1);
  });
});

describe('I8 export to the RL Gym', () => {
  it('REQ-A06 pushes committed canonical bytes, discovers saved exports, and displays the Gym receipt', async () => {
    const { project, task } = await submittedTask();
    const second = await submittedTask(project);
    const state = (await exportState(project)).json();
    expect(state.canExport).toBe(false);
    expect(state.reasons.join(' ')).toMatch(/Confirm Project Setup for template version 1/);
    expect(state.reasons.join(' ')).toMatch(/2 of 2 tasks are not approved/);
    expect((await exportNow(project)).statusCode).toBe(409);
    for (const t of [task, second.task]) {
      const v = (await view(project, t.id, admin)).json();
      expect((await decide(project, t.id, admin, { decision: 'APPROVE', expectedVersion: 1, expectedRevision: v.expectedRevision, comments: [] })).statusCode).toBe(200);
    }
    const noSetup = await exportNow(project);
    expect(noSetup.statusCode).toBe(409);
    expect(noSetup.json().message).toMatch(/Confirm Project Setup/);
    await confirmSetup(project);
    expect((await exportNow(project, otherPm)).statusCode).toBe(404);

    const other = await db.project.create({ data: {
      clientId, ownerId: pm.user.id, templateId, templateVersion: 1, name: 'Other fixture project', status: 'IN_PROGRESS',
    } });
    await libraryRevision(other.id, 2, 'ADMIN');
    await libraryRevision(project.id, 2, 'DRAFT');
    const setBrief = (revision: number, libraryProjectId: string) => db.v4ProjectSetupBrief.create({ data: {
      projectId: project.id, revision, templateId, confirmed: true, actorId: pm.user.id, actorName: 'Fixture PM',
      content: { library: { projectId: libraryProjectId, libraryId: `project-${libraryProjectId}.library` } },
    } });
    await setBrief(1, other.id);
    const pushCount = pushes.length;
    expect((await exportState(project)).json()).toMatchObject({
      canExport: false, reasons: expect.arrayContaining(['Publish this project’s own rule library before exporting.']),
    });
    const noLibrary = await exportNow(project);
    expect(noLibrary.statusCode, noLibrary.body).toBe(409);
    expect(noLibrary.json().message).toMatch(/Publish this project’s own rule library/);

    const own = await libraryRevision(project.id, 1, 'ADMIN');
    const wrongSetup = await exportNow(project);
    expect(wrongSetup.statusCode, wrongSetup.body).toBe(409);
    expect(wrongSetup.json().message).toMatch(/Re-open Setup, select this project’s own rule library/);
    expect(pushes).toHaveLength(pushCount);
    expect(await db.benchmarkV3Export.count({ where: { projectId: project.id } })).toBe(0);
    await setBrief(2, project.id);
    const exported = await exportNow(project);
    expect(exported.statusCode, exported.body).toBe(201);
    const row = await db.benchmarkV3Export.findUniqueOrThrow({ where: { clientId_sha256: { clientId, sha256: exported.json().export_sha256 } } });
    expect(jcsSha256(row.body)).toBe(row.sha256);
    expect(row.body).toMatchObject({ rule_library: { source_project_id: project.id, revision: own.revision, sha256: own.bytesSha256 } });
    expect(pushes).toContainEqual({
      path: `http://127.0.0.1:8212/api/v1/workspaces/${gymWorkspace}/v4-export-arrivals/${project.id}/${row.sha256}`,
      bytes: jcs(row.body), digest: row.sha256,
    });
    expect(exported.json().delivery_error).toBeNull();
    const body = row.body as Record<string, any>;
    expect(body).toMatchObject({
      schema_version: 'adi.forge.project-export.v4',
      project_id: project.id,
      project_name: project.name,
      template: { template_id: templateId, version: 1, key: 'i8-neutral-fixture' },
    });
    expect(body.setup).toMatchObject({ confirmed: { template_version: 1 }, entries: { reviewer_role: { value: 'Review officer' } } });
    expect(body.setup.entries_sha256).toBe(jcsSha256(body.setup.entries));
    expect(body.tasks).toHaveLength(2);
    expect(body.tasks[0]).toMatchObject({ submission_version: 1, submission: { kind: 'studio_v4_task' }, approval: { by: admin.user.id } });
    expect(body.tasks[0].submission_sha256).toBe(jcsSha256(body.tasks[0].submission));
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/coverage/i);
    expect(text).not.toMatch(/aml-uc|kyc-k\d/i);
    expect(text).not.toMatch(/policy_library|sme_signoffs/);
    // The same export again is the same record; it is listed with its number and who exported it.
    const repeat = await exportNow(project);
    expect(repeat.statusCode).toBe(200);
    expect(repeat.json()).toMatchObject({ export_sha256: row.sha256, unchanged: true });
    const listed = (await exportState(project)).json();
    expect(listed).toMatchObject({ canExport: true, fitWarning: 'Studio has not sent environment fit status yet.', reasons: [], exports: [{ number: 1, sha256: row.sha256, by: 'Fixture PM', tasks: 2, received: null }] });
    expect(await db.auditEvent.count({ where: { entityId: row.id, action: 'project.v4_exported', actorId: pm.user.id } })).toBe(1);

    const peer = { authorization: `Bearer ${gymCredential}` };
    const discover = (workspace: string, headers = peer) =>
      app.inject({ method: 'GET', url: `/api/v1/integrations/anvil/exports/v4?workspace=${workspace}`, headers });
    expect((await discover('different-workspace')).statusCode).toBe(403);
    expect((await discover(gymWorkspace, { authorization: 'Bearer wrong-fixture-credential' })).statusCode).toBe(401);
    expect((await discover(gymWorkspace)).json()).toEqual({ items: [{ project_id: project.id, export_sha256: row.sha256 }], next: null });
    const saved = await app.inject({ method: 'GET', url: `/api/v1/integrations/anvil/exports/projects/${project.id}/${row.sha256}`, headers: peer });
    expect(saved.headers['x-adi-content-sha256']).toBe(row.sha256);
    expect(saved.body).toBe(jcs(row.body));
    expect((await app.inject({
      method: 'GET', url: `/api/v1/integrations/anvil/exports/projects/${project.id}/${row.sha256}/tasks/${task.id}/human-verification`, headers: peer,
    })).statusCode).toBe(403);

    const receiptPost = (receipt: object, id: string, bytes = jcs(receipt)) => {
      const digest = jcsSha256(receipt);
      return app.inject({
        method: 'POST', url: '/api/v1/integrations/rl-gym/export-receipts',
        headers: { ...peer, 'idempotency-key': id, 'x-adi-content-sha256': digest },
        payload: { export_sha256: row.sha256, receipt_id: id, receipt_sha256: digest, receipt_bytes: bytes },
      });
    };
    const refused = { export_sha256: row.sha256, receipt_id: randomUUID(), state: 'refused', code: 'HASH_MISMATCH', message: 'Fixture refusal.' };
    expect((await receiptPost(refused, refused.receipt_id, jcs(refused) + ' ')).statusCode).toBe(409);
    expect((await receiptPost(refused, refused.receipt_id)).statusCode).toBe(201);
    expect((await exportState(project)).json().exports[0]).toMatchObject({ received: 'refused', refusal: refused.message, receiptId: refused.receipt_id });
    // 20 Dec 2026: Export again says the RL Gym's refusal, from its answer to the push or the export's latest receipt.
    const again = await exportNow(project);
    expect(again.json()).toMatchObject({ unchanged: true, delivery_error: null, refusal: refused.message });
    gymRefuses = 'The V4 export does not match the Authoring wire format';
    expect((await exportNow(project)).json()).toMatchObject({ unchanged: true, delivery_error: null, refusal: gymRefuses });
    gymRefuses = null;
    const receipt = { export_sha256: row.sha256, receipt_id: randomUUID(), state: 'imported' };
    expect((await receiptPost(receipt, receipt.receipt_id)).statusCode).toBe(201);
    expect((await receiptPost(receipt, receipt.receipt_id)).statusCode).toBe(201);
    expect((await receiptPost({ ...receipt, state: 'unchanged' }, receipt.receipt_id)).statusCode).toBe(422);
    const late = { ...refused, receipt_id: randomUUID() };
    expect((await receiptPost(late, late.receipt_id)).statusCode).toBe(200);
    expect((await exportState(project)).json().exports[0]).toMatchObject({ received: 'imported', receiptId: receipt.receipt_id, refusal: null });
    expect(await db.benchmarkV3ExportReceipt.count({ where: { exportId: row.id } })).toBe(2);
  });

  it('is refused again once the setup changes after it was confirmed', async () => {
    const { project, task } = await submittedTask();
    const v = (await view(project, task.id, admin)).json();
    await decide(project, task.id, admin, { decision: 'APPROVE', expectedVersion: 1, expectedRevision: v.expectedRevision, comments: [] });
    await confirmSetup(project);
    await libraryRevision(project.id, 1, 'ADMIN');
    expect((await exportState(project)).json().canExport).toBe(true);
    const setup = (await app.inject({ method: 'GET', url: url(project, '/setup'), headers: pm.headers })).json();
    const changed = await app.inject({ method: 'PUT', url: url(project, '/setup/draft'), headers: { ...pm.headers, ...key() }, payload: { expectedRevision: setup.revision, declaration: setup.declaration, templateId: setup.templateId, entries: { reviewer_role: 'Senior review officer' } } });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await exportNow(project)).statusCode).toBe(409);
  });

  it('does not resend an old cross-project export on a command replay', async () => {
    const { project } = await submittedTask();
    const body = { schema_version: 'adi.forge.project-export.v4', rule_library: { source_project_id: randomUUID() } };
    const digest = jcsSha256(body);
    const saved = await db.benchmarkV3Export.create({ data: {
      clientId, projectId: project.id, gymProjectId: `prj_${project.id.replaceAll('-', '')}`,
      workspace: gymWorkspace, sha256: digest, body, requestedById: pm.user.id,
    } });
    const target = url(project, '/v4-exports');
    const headers = key();
    await db.idempotencyKey.create({ data: {
      clientId, actorId: pm.user.id, key: headers['idempotency-key'], method: 'POST', path: '/projects/:id/v4-exports',
      requestHash: sha256(stableStringify({ method: 'POST', url: target, body: {} })),
      responseStatus: 201, responseBody: { export_sha256: digest }, expiresAt: new Date(Date.now() + 60_000),
    } });
    const pushCount = pushes.length;
    const result = await app.inject({ method: 'POST', url: target, headers: { ...pm.headers, ...headers }, payload: {} });
    expect(result.statusCode, result.body).toBe(409);
    expect(result.json().message).toMatch(/Create a fresh export with this project’s own published rule library/);
    expect(pushes).toHaveLength(pushCount);
    expect(await db.benchmarkV3Export.findUnique({ where: { id: saved.id } })).toEqual(saved);
  });

  it('REQ-A06 explains missing peer settings while preserving the saved Export', async () => {
    const { project, task } = await submittedTask();
    const v = (await view(project, task.id, admin)).json();
    await decide(project, task.id, admin, { decision: 'APPROVE', expectedVersion: 1, expectedRevision: v.expectedRevision, comments: [] });
    await confirmSetup(project);
    await libraryRevision(project.id, 1, 'ADMIN');
    const disconnected = await buildApp({
      config: loadConfig({ ...env, RLGYM_FORGE_CLIENT_KEY: '', C4_ANVIL_EXPORT_PEER_SHA256: '', C4_ANVIL_EXPORT_PEER_CLIENT_ID: '' }),
      db, logger: false, pingRedis: async () => true, storage: new MemoryStorage(),
    });
    try {
      const response = await disconnected.inject({
        method: 'POST', url: url(project, '/v4-exports'), headers: { ...pm.headers, ...key() }, payload: {},
      });
      expect(response.statusCode, response.body).toBe(201);
      expect(response.json().delivery_error).toMatch(/RLGYM_FORGE_CLIENT_KEY/);
      expect(await db.benchmarkV3Export.count({ where: { projectId: project.id } })).toBe(1);
      const discovery = await disconnected.inject({
        method: 'GET', url: `/api/v1/integrations/anvil/exports/v4?workspace=${gymWorkspace}`,
        headers: { authorization: `Bearer ${gymCredential}` },
      });
      expect(discovery.statusCode).toBe(503);
      expect(discovery.json().message).toMatch(/C4_ANVIL_EXPORT_PEER_SHA256/);
    } finally {
      await disconnected.close();
    }
  });
});

describe('I8 no second approval for one use case (F7.1)', () => {
  it('the review code names no use case', () => {
    const review = readFileSync(new URL('../src/forge/review.ts', import.meta.url), 'utf8');
    expect(review).not.toMatch(/aml-uc1|Uc1/);
    for (const file of ['../src/benchmark-v3/v4-review-export.ts', '../src/routes/v4-export.ts']) {
      expect(readFileSync(new URL(file, import.meta.url), 'utf8')).not.toMatch(/aml-uc|kyc-k\d|uc1/i);
    }
  });
});
