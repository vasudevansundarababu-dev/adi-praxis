import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { createInternalSession, CONSOLE_OIDC_COOKIE } from '../src/auth/sessions';
import { routeAccessList } from '../src/auth/rbac';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { sha256 } from '../src/lib/crypto';

const fixture = JSON.parse(readFileSync(new URL(
  '../../../contracts/studio-shared/fixtures/shared/release-handoff/valid/valid.json', import.meta.url,
), 'utf8'));
const clientId = randomUUID();
const tenant = randomUUID();
const credential = 'studio-v4-release-' + 'a'.repeat(64);
const issuer = 'http://127.0.0.1:8280/realms/adi-v3-build';
const origin = 'http://authoring.localhost:19102';
const consoleClient = 'authoring-build';
const intake = '/api/v1/integrations/studio/v4-releases';
const peer = { authorization: `Bearer ${credential}` };
const env = {
  NODE_ENV: 'test', APP_ENV: 'local', CONSOLE_AUTH_MODE: 'oidc',
  // Satisfy C4's startup configuration check. The injected database below is the only connection.
  DATABASE_URL: 'postgresql://fixture@127.0.0.1:55442/praxis_authoring_v3_build',
  REDIS_URL: 'redis://127.0.0.1:56389', API_PORT: '19142', OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: consoleClient, OIDC_CLIENT_SECRET: 'fixture', OIDC_CONSOLE_ORIGIN: origin,
  STUDIO_RELEASE_PEER_SHA256: sha256(credential), STUDIO_RELEASE_PEER_CLIENT_ID: clientId,
  STUDIO_TENANT_ID: tenant,
};
const target = new URL(process.env.I3_AUTHORING_SCRATCH_URL ?? 'postgresql://fixture@127.0.0.1:55442/missing');
if (!process.env.I3_AUTHORING_SCRATCH_URL || target.protocol !== 'postgresql:' ||
    target.hostname !== '127.0.0.1' || target.port !== '55442' ||
    !/^\/i3_authoring_[a-f0-9]+$/.test(target.pathname) || target.search || target.hash) {
  throw new Error('Use a disposable I3 scratch database on port 55442.');
}
const config = loadConfig(env);
const db = createDb(target.toString());
let app: FastifyInstance;
let admin: { cookie: string; origin: string };
let pm: { cookie: string; origin: string };
let adminId: string;
const key = (value = randomUUID()) => ({ 'idempotency-key': value });

function handoff(version: number, studioTenant = tenant) {
  const { digest: _digest, ...body } = structuredClone(fixture);
  body.release.id = randomUUID();
  body.release.tenant = studioTenant;
  body.template.version = version;
  body.compiled.template.template.version = version;
  return { ...body, digest: jcsSha256(body) };
}

async function actor(role: 'ADMIN' | 'PM') {
  const user = await db.user.create({ data: {
    clientId, name: `Fixture ${role}`, email: `${randomUUID()}@example.test`, roles: [role], passwordHash: 'fixture',
  } });
  const { token } = await createInternalSession(db, {
    clientId, userId: user.id, ttlHours: 1,
    oidc: { issuer, clientId: consoleClient, sid: randomUUID() },
  });
  return { user, headers: { cookie: `${CONSOLE_OIDC_COOKIE}=${token}`, origin } };
}

beforeAll(async () => {
  await db.client.create({ data: { id: clientId, name: 'I3 fixture' } });
  const authority = await actor('ADMIN');
  admin = authority.headers;
  adminId = authority.user.id;
  pm = (await actor('PM')).headers;
  app = await buildApp({ config, db, logger: false, pingRedis: async () => true });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db.$disconnect();
});

describe('I3 Studio build peer and Authoring publication', () => {
  it('REQ-E01 confines the peer to exactly intake and receipt readback', async () => {
    const paths = [
      { method: 'POST' as const, url: `/api/v1/templates/${randomUUID()}/publish` },
      { method: 'POST' as const, url: '/api/v1/integrations/anvil/templates/proposals' },
      { method: 'GET' as const, url: '/healthz' },
      { method: 'GET' as const, url: '/docs' },
      { method: 'GET' as const, url: '/api/v1/openapi.json' },
      { method: 'GET' as const, url: '/api/v1/templates' },
      { method: 'OPTIONS' as const, url: intake },
    ];
    for (const route of paths) {
      const response = await app.inject({ ...route, headers: { ...admin, ...peer, ...key() } });
      expect(response.statusCode, route.url).toBe(403);
    }
    expect(routeAccessList(app).filter((route) => route.access === 'studioReleasePeer').map(({ method, url }) => [method, url]))
      .toEqual([['POST', intake], ['GET', `${intake}/:id/receipt`]]);
    expect((await app.inject({ method: 'POST', url: intake, headers: { ...admin, ...key() }, payload: fixture })).statusCode)
      .toBe(401);
    expect((await app.inject({ method: 'POST', url: intake, headers: { ...peer, ...key() }, payload: handoff(1, randomUUID()) })).statusCode)
      .toBe(403);
    expect(() => loadConfig({ ...env, APP_ENV: 'production' })).toThrow(/isolated build/);
  });

  it('REQ-E01 REQ-D10 accepts two waiting versions, publishes once as the Admin, and replays the original mapping', async () => {
    const first = handoff(1);
    const second = handoff(2);
    const stable = key();
    const deliver = (payload: object, repeat = stable) => app.inject({
      method: 'POST', url: intake, headers: { ...peer, ...repeat }, payload,
    });
    const received = await deliver(first);
    expect(received.statusCode, received.body).toBe(201);
    const id = received.json().template_version_id;
    const next = await deliver(second, key());
    expect(next.statusCode, next.body).toBe(201);
    const nextId = next.json().template_version_id;
    expect(await db.template.findUnique({ where: { id } })).toMatchObject({ status: 'DRAFT', version: 1, clientId });
    expect(await db.template.findUnique({ where: { id: nextId } })).toMatchObject({ status: 'DRAFT', version: 2, clientId });
    const receiptUrl = `${intake}/${first.release.id}/receipt?template_version_id=${id}`;
    const read = (url = receiptUrl) => app.inject({ method: 'GET', url, headers: peer });
    expect((await read()).statusCode).toBe(204);
    expect((await read(receiptUrl.replace(id, nextId))).statusCode).toBe(404);
    expect((await app.inject({ method: 'HEAD', url: receiptUrl, headers: peer })).statusCode).toBe(403);
    expect((await deliver(handoff(1), key())).statusCode).toBe(409);
    expect((await deliver(second)).statusCode).toBe(422);

    const publish = (actorHeaders = admin) => app.inject({
      method: 'POST', url: `/api/v1/templates/${id}/publish`, headers: { ...actorHeaders, ...key() },
    });
    expect((await publish(pm)).statusCode).toBe(403);
    const results = await Promise.all([publish(), publish()]);
    expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409]);
    const signed = (await read()).json();
    expect(signed).toMatchObject({
      release: { id: first.release.id, digest: first.digest },
      authoring: { template_version_id: id },
      published: { by: { id: adminId, name: 'Fixture ADMIN' } },
    });
    expect(results.find((result) => result.statusCode === 200)?.json())
      .toMatchObject({ publishedBy: 'Fixture ADMIN', publishedAt: signed.published.at });
    expect(await db.auditEvent.count({ where: { entityId: id, action: 'template.published', actorId: adminId } })).toBe(1);
    expect((await deliver(first)).json()).toEqual({ template_version_id: id });
    expect((await deliver(first, key())).json()).toEqual({ template_version_id: id });
    expect((await read()).json()).toEqual(signed);
  });
});
