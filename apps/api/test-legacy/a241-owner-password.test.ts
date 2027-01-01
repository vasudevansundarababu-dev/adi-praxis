import { randomUUID } from 'node:crypto';
import { proxyApi } from '@praxis/shared/api-proxy';
import { seed } from '../prisma/seed';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { MemoryStorage } from '../src/candidate/storage';
import { sha256 } from '../src/lib/crypto';
import { pilotUc1OwnerPasswordScope } from '../src/routes/pilot-uc1-owner-password';
import { createUser, db, login, resetDb, testConfig } from '../test/helpers';

const ADMIN = 'uc1-owner@test.local';
const BUNDLE = 'a'.repeat(64);
const TEMPLATE = 'b'.repeat(64);
const FORM = '/api/v1/pilot/uc1/owner-password';
const HOST = '127.0.0.1:18242';
const ORIGIN = `http://${HOST}`;

describe('A241 private UC1 owner enrollment', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let ownerCookie: string;
  let otherCookie: string;
  let clientId: string;
  let smeId: string;
  let taskId: string;
  let projectId: string;
  let reviewProjectId: string;
  let preservedTaskId: string;

  beforeAll(async () => {
    await resetDb();
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: ADMIN, SEED_ADMIN_PASSWORD: 'isolated-admin-password', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    await db.client.update({ where: { id: clientId }, data: { settings: { forge: { newFlow: true, candidateSignIn: 'ONLINE' } } } });
    const owner = await db.user.findUniqueOrThrow({ where: { email: ADMIN } });
    const other = await createUser(clientId, ['ADMIN']);
    const domain = await db.domain.create({ data: { clientId, name: 'Synthetic AML skill' } });
    const template = await db.template.create({ data: {
      clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'Isolated UC1 template', version: 3,
      status: 'PUBLISHED', taskModes: ['AUTHORING'], anvilSpec: {
        requirement: { utility_template: { schema_version: 'adi.utility.template.v3', template_sha256: TEMPLATE } },
      },
    } });
    projectId = (await db.project.create({ data: {
      clientId, templateId: template.id, templateVersion: 3, ownerId: other.id, name: 'Fixture ordinary UC1', status: 'ACTIVE',
    } })).id;
    const nativeVersion = '58815992-ee74-4912-abef-61c1494f70cb';
    await db.studioTemplateRelease.create({ data: {
      clientId, templateId: template.id, studioTemplateVersionId: nativeVersion, templateKey: 'aml-uc1',
      templateVersion: '3', templateSha256: TEMPLATE, bundleSha256: BUNDLE, metricProtocolSha256: 'c'.repeat(64),
    } });
    await db.templateQualification.create({ data: {
      clientId, templateId: template.id, templateVersionHash: TEMPLATE, status: 'QUALIFIED',
      receiptId: 'local-test-receipt', receipt: {}, apiClientId: randomUUID(),
    } });
    const values = { clause_map: { scope: 'scope-rule' } };
    const valuesRow = await db.projectValuesRevision.create({ data: {
      clientId, projectId, templateId: template.id, revision: 1, sha256: jcsSha256(values), requirementsSha256: 'd'.repeat(64),
      values, unmapped: [], sources: [], proposerId: owner.id, proposedBy: 'admin',
    } });
    await db.projectValuesApproval.create({ data: { clientId, revisionId: valuesRow.id, approvedById: owner.id } });
    const policyBytes = JSON.stringify({ export: { project_id: projectId, library_revision: 1 } });
    await db.policyLibraryExport.create({ data: {
      clientId, projectId, revision: 1, exportId: 'isolated-export', contentSha256: sha256(policyBytes),
      bytes: policyBytes, bytesSha256: sha256(policyBytes), publishedRole: 'ADMIN', rules: 1, versions: 1, createdById: owner.id,
    } });
    smeId = (await db.smeUser.create({ data: { clientId, contactEmail: ADMIN, identityStatus: 'VERIFIED' } })).id;
    taskId = randomUUID();
    reviewProjectId = (await db.project.create({ data: {
      clientId, templateId: template.id, templateVersion: 3, ownerId: other.id, name: 'Fixture preserved review project',
    } })).id;
    const anotherSme = await db.smeUser.create({ data: { clientId } });
    const anotherCandidate = await db.candidate.create({ data: { clientId, smeUserId: anotherSme.id } });
    preservedTaskId = (await db.taskInstance.create({ data: {
      clientId, projectId: reviewProjectId, taskType: 'AUTHORING', status: 'ASSIGNED', assignedToId: anotherCandidate.id,
    } })).id;
    const reviewSlots = await db.coverageSlot.createManyAndReturn({ data: Array.from({ length: 50 }, (_, position) => ({
      clientId, projectId: reviewProjectId, position, coverageTags: {}, brief: 'Historic slot',
    })) });
    await db.taskInstance.createMany({ data: reviewSlots.map(slot => ({
      clientId, projectId: reviewProjectId, slotId: slot.id, taskType: 'AUTHORING',
    })) });
    const config = testConfig({ API_PORT: '18242', PILOT_UC1_OWNER_PASSWORD_SCOPE: JSON.stringify({
      client_id: clientId, owner_user_id: owner.id, sme_user_id: smeId, owner_email: ADMIN, project_id: projectId,
      task_id: taskId, studio_template_version_id: nativeVersion, template_version: '3', bundle_sha256: BUNDLE,
      values_sha256: valuesRow.sha256, policy_library_sha256: sha256(policyBytes),
      expires_at: new Date(Date.now() + 3600000).toISOString(),
    }) });
    app = await buildApp({ db, config, storage: new MemoryStorage(), pingRedis: async () => true, resolveClientId: async () => clientId,
      studioTaskAuthoring: {
        view: async () => ({ bundle_sha256: BUNDLE, types: ['triage'], common: [], output: [] }),
        compile: async () => { throw new Error('The blank task must not be compiled or submitted.'); },
      },
    });
    const loginRequest = new Request('http://127.0.0.1:3102/api/v1/auth/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: ADMIN, password: 'isolated-admin-password' }),
    });
    const proxied = await proxyApi(loginRequest, ORIGIN, async (url, init) => {
      expect(new URL(String(url)).origin).toBe(ORIGIN);
      const native = await app.inject({
        method: 'POST', url: '/api/v1/auth/login',
        payload: Buffer.from(init!.body as ArrayBuffer), headers: { 'content-type': 'application/json' },
      });
      return new Response(native.body, { status: native.statusCode, headers: {
        'set-cookie': native.headers['set-cookie'] as string,
      } });
    });
    expect(proxied.status).toBe(200);
    const cookie = proxied.headers.get('set-cookie')!;
    expect(/(?:^|;\s*)Path=\//i.test(cookie)).toBe(true);
    expect(/(?:^|;\s*)HttpOnly(?:;|$)/i.test(cookie)).toBe(true);
    expect(/(?:^|;\s*)Domain=/i.test(cookie)).toBe(false);
    ownerCookie = cookie.split(';')[0]!;
    otherCookie = await login(app, other.email);
  });

  afterAll(async () => { await app?.close(); await db.$disconnect(); });

  function request(method: 'GET' | 'POST', cookie: string, opts: { origin?: string; host?: string; key?: string; remoteAddress?: string } = {}) {
    return app.inject({
      method, url: FORM, remoteAddress: opts.remoteAddress,
      headers: { host: opts.host ?? HOST, cookie, ...(method === 'POST' ? { origin: opts.origin ?? ORIGIN, 'idempotency-key': opts.key ?? randomUUID() } : {}) },
      ...(method === 'POST' ? { payload: {} } : {}),
    });
  }

  it('refuses anonymous, another admin, another Host, and cross-origin issuance', async () => {
    expect((await request('GET', '')).statusCode).toBe(401);
    expect((await request('GET', otherCookie)).statusCode).toBe(403);
    expect((await request('GET', ownerCookie, { remoteAddress: '192.0.2.10' })).statusCode).toBe(403);
    expect((await request('POST', ownerCookie, { host: '127.0.0.1:9999' })).statusCode).toBe(403);
    expect((await request('POST', ownerCookie, { origin: 'http://127.0.0.1:3102' })).statusCode).toBe(403);
    expect(await db.candidatePasswordToken.count()).toBe(0);
  });

  it('is off by default and refuses non-pilot startup configuration', () => {
    expect(pilotUc1OwnerPasswordScope('', 'production', 4000)).toBeNull();
    expect(() => pilotUc1OwnerPasswordScope('{}', 'production', 18242)).toThrow('local pilot only');
    expect(() => pilotUc1OwnerPasswordScope('{}', 'local', 4000)).toThrow('local pilot only');
  });

  it('fails closed without a current exact active project and Online mode, or with a stray slot', async () => {
    await db.project.update({ where: { id: projectId }, data: { status: 'PAUSED' } });
    expect((await request('POST', ownerCookie)).statusCode).toBe(409);
    await db.project.update({ where: { id: projectId }, data: { status: 'ACTIVE' } });
    await db.client.update({ where: { id: clientId }, data: { settings: { forge: { newFlow: true, candidateSignIn: 'OFFLINE' } } } });
    expect((await request('POST', ownerCookie)).statusCode).toBe(409);
    await db.client.update({ where: { id: clientId }, data: { settings: { forge: { newFlow: true, candidateSignIn: 'ONLINE' } } } });
    const stray = await db.coverageSlot.create({ data: { clientId, projectId, coverageTags: {}, brief: 'Isolated stray slot' } });
    expect((await request('POST', ownerCookie)).statusCode).toBe(409);
    await db.coverageSlot.delete({ where: { id: stray.id } });
    expect(await db.candidatePasswordToken.count()).toBe(0);
    expect(await db.taskInstance.count({ where: { projectId } })).toBe(0);
  });

  it('delivers once privately and uses the native password setter without persisting plaintext', async () => {
    const page = await request('GET', ownerCookie);
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['content-security-policy']).toContain('script-src');
    expect(page.body).toContain('UC1 SME password');
    expect(page.body).toContain(taskId);
    expect(await db.candidatePasswordToken.count()).toBe(0);
    expect(await db.taskInstance.count({ where: { projectId } })).toBe(0);
    const key = randomUUID();
    const issued = await request('POST', ownerCookie, { key });
    expect(issued.statusCode).toBe(201);
    expect(issued.headers.location).toBeUndefined();
    expect(issued.headers['cache-control']).toBe('no-store');
    const { token, task_id } = issued.json<{ token: string; task_id: string }>();
    expect(task_id).toBe(taskId);
    const record = await db.candidatePasswordToken.findFirstOrThrow({ where: { smeUserId: smeId } });
    expect(record.tokenHash).toBe(sha256(token));
    expect(record.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
    expect((await request('POST', ownerCookie, { key })).body.includes(token)).toBe(false);
    expect((await request('POST', ownerCookie)).statusCode).toBe(409);
    const serialized = JSON.stringify(await db.idempotencyKey.findUniqueOrThrow({ where: { actorId_key: { actorId: (await db.user.findUniqueOrThrow({ where: { email: ADMIN } })).id, key } } }));
    expect(serialized.includes(token)).toBe(false);
    expect(JSON.stringify(await db.auditEvent.findMany({ where: { action: 'candidate.pilot_owner_password_issued' } })).includes(token)).toBe(false);
    const payload = { token, password: 'private-isolated-phrase-219' };
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/password/set', payload })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/password/set', payload })).statusCode).toBe(400);
    expect((await request('POST', ownerCookie)).statusCode).toBe(409);
    const signIn = await app.inject({ method: 'POST', url: '/api/v1/auth/password', payload: {
      email: ADMIN, password: payload.password, adultAttested: true,
    } });
    expect(signIn.statusCode).toBe(200);
    const candidate = signIn.cookies.find(row => row.name === 'praxis_candidate');
    const headers = { cookie: `praxis_candidate=${candidate!.value}`, 'idempotency-key': randomUUID() };
    const home = await app.inject({ method: 'GET', url: '/api/v1/me/forge/home', headers });
    expect(home.statusCode).toBe(200);
    expect(home.json().authorTasks.map((row: { taskId: string }) => row.taskId)).toEqual([taskId]);
    const editUrl = `/api/v1/me/tasks/${taskId}`;
    expect((await app.inject({ method: 'GET', url: editUrl, headers })).statusCode).toBe(409);
    const terms = await app.inject({ method: 'GET', url: '/api/v1/me/forge/terms', headers });
    expect(terms.statusCode).toBe(200);
    const hashes = Object.fromEntries(terms.json().terms.map((row: { key: string; sha256: string }) => [row.key, row.sha256]));
    const accepted = await app.inject({ method: 'POST', url: '/api/v1/me/forge/terms', headers, payload: { hashes, syntheticOnly: true } });
    expect(accepted.statusCode).toBe(200);
    const editor = await app.inject({ method: 'GET', url: editUrl, headers });
    expect(editor.statusCode).toBe(200);
    expect(editor.json()).toMatchObject({ id: taskId, readOnly: false, output: null, studioV3: true, authConsent: false,
      studio: { bundle_sha256: BUNDLE, releaseView: { bundle_sha256: BUNDLE } },
    });
    expect(await db.taskInstance.count({ where: { projectId } })).toBe(1);
    expect(await db.coverageSlot.count({ where: { projectId } })).toBe(0);
    expect(await db.taskInstance.count({ where: { projectId: reviewProjectId, status: 'CREATED' } })).toBe(50);
    expect(await db.coverageSlot.count({ where: { projectId: reviewProjectId } })).toBe(50);
    expect(await db.taskInstance.findUnique({ where: { id: preservedTaskId }, select: { status: true, revision: true } }))
      .toEqual({ status: 'ASSIGNED', revision: 0 });
  });
});
