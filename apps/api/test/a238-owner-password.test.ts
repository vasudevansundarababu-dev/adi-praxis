import { randomUUID } from 'node:crypto';
import { proxyApi } from '@praxis/shared/api-proxy';
import { seed } from '../prisma/seed';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { sha256 } from '../src/lib/crypto';
import { pilotUc2OwnerPasswordScope } from '../src/routes/pilot-uc2-owner-password';
import { createUser, db, login, resetDb, testConfig } from './helpers';

const ADMIN = 'uc2-owner@test.local';
const BUNDLE = 'a'.repeat(64);
const FORM = '/api/v1/pilot/uc2/owner-password';
const HOST = '127.0.0.1:18242';
const ORIGIN = `http://${HOST}`;

describe('A238 private UC2 owner enrollment', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let ownerCookie: string;
  let otherCookie: string;
  let clientId: string;
  let smeId: string;
  let taskId: string;
  let projectId: string;
  let sourceId: string;

  beforeAll(async () => {
    await resetDb();
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: ADMIN, SEED_ADMIN_PASSWORD: 'isolated-admin-password', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    await db.client.update({ where: { id: clientId }, data: { settings: { forge: { newFlow: true, candidateSignIn: 'ONLINE' } } } });
    const owner = await db.user.findUniqueOrThrow({ where: { email: ADMIN } });
    const other = await createUser(clientId, ['ADMIN']);
    const domain = await db.domain.create({ data: { clientId, name: 'Synthetic AML skill' } });
    const template = await db.template.create({ data: {
      clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'Isolated UC2 template', version: 2, primaryWork: 'Fixture work',
      verificationCriteria: 'Fixture verification', humanGate: 'Fixture reviewer', taskModes: ['AUTHORING'],
    } });
    projectId = (await db.project.create({ data: {
      clientId, templateId: template.id, templateVersion: 2, ownerId: owner.id, name: 'Fixture UC2 review',
    } })).id;
    const nativeVersion = '88108abe-80cd-4035-ae67-9b1d4adbbd8c';
    await db.studioTemplateRelease.create({ data: {
      clientId, templateId: template.id, studioTemplateVersionId: nativeVersion,
      templateKey: 'aml-uc2', templateVersion: '2', templateSha256: 'b'.repeat(64), bundleSha256: BUNDLE,
      metricProtocolSha256: 'c'.repeat(64),
    } });
    smeId = (await db.smeUser.create({ data: { clientId, contactEmail: ADMIN, identityStatus: 'VERIFIED' } })).id;
    const candidate = await db.candidate.create({ data: { clientId, smeUserId: smeId } });
    const binding = await db.projectStudioBindingEvent.create({ data: {
      clientId, projectId, templateId: template.id, bundleSha256: BUNDLE, state: 'review_only', smeUserIds: [smeId], reason: 'Isolated fixture scope',
    } });
    taskId = (await db.taskInstance.create({ data: {
      clientId, projectId, taskType: 'AUTHORING', status: 'ASSIGNED', assignedToId: candidate.id,
      input: { studio_review_bundle_sha256: BUNDLE, studio_review_binding_id: binding.id },
    } })).id;
    sourceId = (await db.sourcedPerson.create({ data: {
      clientId, projectId, firstName: 'Fixture', lastName: 'Owner', role: 'SME', emailNorm: ADMIN,
      smeUserId: smeId, submittedById: owner.id, assignedAt: new Date(),
    } })).id;
    const config = testConfig({ API_PORT: '18242', PILOT_UC2_OWNER_PASSWORD_SCOPE: JSON.stringify({
      client_id: clientId, owner_user_id: owner.id, sme_user_id: smeId, owner_email: ADMIN, project_id: projectId,
      task_id: taskId, studio_template_version_id: nativeVersion, template_version: '2', bundle_sha256: BUNDLE, expires_at: new Date(Date.now() + 3600000).toISOString(),
    }) });
    app = await buildApp({ db, config, storage: new MemoryStorage(), pingRedis: async () => true, resolveClientId: async () => clientId });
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
    expect(pilotUc2OwnerPasswordScope('', 'production', 4000)).toBeNull();
    expect(() => pilotUc2OwnerPasswordScope('{}', 'production', 18242)).toThrow('local pilot only');
    expect(() => pilotUc2OwnerPasswordScope('{}', 'local', 4000)).toThrow('local pilot only');
  });

  it('fails closed without an active exact assignment, pinned binding or Online mode', async () => {
    await db.sourcedPerson.update({ where: { id: sourceId }, data: { releasedAt: new Date() } });
    expect((await request('POST', ownerCookie)).statusCode).toBe(409);
    await db.sourcedPerson.update({ where: { id: sourceId }, data: { releasedAt: null } });
    await db.taskInstance.update({ where: { id: taskId }, data: { input: { studio_review_bundle_sha256: 'f'.repeat(64) } } });
    expect((await request('POST', ownerCookie)).statusCode).toBe(409);
    const binding = await db.projectStudioBindingEvent.findFirstOrThrow({ where: { projectId } });
    await db.taskInstance.update({ where: { id: taskId }, data: { input: {
      studio_review_bundle_sha256: BUNDLE, studio_review_binding_id: binding.id,
    } } });
    await db.client.update({ where: { id: clientId }, data: { settings: { forge: { newFlow: true, candidateSignIn: 'OFFLINE' } } } });
    expect((await request('POST', ownerCookie)).statusCode).toBe(409);
    await db.client.update({ where: { id: clientId }, data: { settings: { forge: { newFlow: true, candidateSignIn: 'ONLINE' } } } });
    expect(await db.candidatePasswordToken.count()).toBe(0);
  });

  it('delivers once privately and uses the native password setter without persisting plaintext', async () => {
    const page = await request('GET', ownerCookie);
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.headers['content-security-policy']).toContain('script-src');
    expect(page.body).toContain('UC2 SME password');
    expect(await db.candidatePasswordToken.count()).toBe(0);
    const key = randomUUID();
    const issued = await request('POST', ownerCookie, { key });
    expect(issued.statusCode, issued.body).toBe(201);
    expect(issued.headers.location).toBeUndefined();
    expect(issued.headers['cache-control']).toBe('no-store');
    const { token } = issued.json<{ token: string }>();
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
    expect((await app.inject({ method: 'POST', url: '/api/v1/auth/password', payload: { email: ADMIN, password: payload.password, adultAttested: true } })).statusCode).toBe(200);
    expect(await db.taskInstance.count({ where: { projectId } })).toBe(1);
  });
});
