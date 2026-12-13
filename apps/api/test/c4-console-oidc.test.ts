import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consoleOidcRoutes, LOGOUT_HINT_COOKIE, LOGOUT_PATH } from '../src/auth/console-oidc';
import { checkAccess, rbacPlugin } from '../src/auth/rbac';
import { CONSOLE_OIDC_COOKIE, consoleRoles, resolveInternalSession } from '../src/auth/sessions';
import { loadConfig } from '../src/config';
import type { Db } from '../src/db';
import { authRoutes } from '../src/routes/auth';
import { runCandidateCommand, runCommand, type CommandContext } from '../src/platform/command';

const issuer = 'http://127.0.0.1:8280/realms/adi-v3-build';
const clientId = 'authoring-build';
const origin = 'http://authoring.localhost:19102';
const userId = '10000000-0000-4000-a000-000000000001';
const env = {
  APP_ENV: 'local',
  NODE_ENV: 'test',
  API_PORT: '19142',
  DATABASE_URL: 'postgresql://fixture@127.0.0.1:55442/praxis_authoring_v3_build',
  REDIS_URL: 'redis://127.0.0.1:56389',
  CONSOLE_AUTH_MODE: 'oidc',
  OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: clientId,
  OIDC_CLIENT_SECRET: 'fixture',
  OIDC_CONSOLE_ORIGIN: origin,
  OIDC_PEOPLE: JSON.stringify({ 'fixture-person': userId }),
};
const sessionKey = { issuer, clientId };
const logoutPath = '/api/v1/auth/oidc/backchannel-logout';
const loginPath = '/api/v1/auth/oidc/login';
const candidate = { id: 'fixture-sme', clientId: 'fixture-tenant', displayName: 'Fixture SME', accountStatus: 'ACTIVE' };
const user = { id: userId, clientId: candidate.clientId, name: 'Fixture PM', status: 'ACTIVE', roles: ['PM', 'REVIEWER'], mustChangePassword: true };

afterEach(() => vi.unstubAllGlobals());

function store() {
  const receipts = new Map<string, { bodyHash: string }>();
  const realm = { subject: null, revokedAt: null };
  let attempt: { state: string; nonce: string; verifier: string; expiresAt: Date } | undefined;
  const tx = {
    oidcLoginAttempt: {
      create: vi.fn(async ({ data }) => { attempt = data; }),
      findUnique: vi.fn(async () => attempt),
      deleteMany: vi.fn(async ({ where }) => {
        if (!where.browserHash || !attempt) return { count: 0 };
        attempt = undefined;
        return { count: 1 };
      }),
    },
    oidcRealmSession: {
      createMany: vi.fn(),
      update: vi.fn(async ({ data }) => Object.assign(realm, data)),
    },
    oidcLogoutReceipt: {
      createMany: vi.fn(async ({ data: [entry] }) => {
        if (receipts.has(entry.jti)) return { count: 0 };
        receipts.set(entry.jti, entry);
        return { count: 1 };
      }),
      findUniqueOrThrow: vi.fn(async ({ where }) => receipts.get(where.issuer_clientId_jti.jti)),
    },
    user: { findUnique: vi.fn(async () => user), update: vi.fn() },
    session: {
      create: vi.fn(),
      updateMany: vi.fn(async (_args: unknown) => ({ count: 1 })),
      findUnique: vi.fn(async ({ include }) => ({
        id: 'app-session', audience: include.smeUser ? 'CANDIDATE' : 'INTERNAL',
        user, smeUser: candidate, expiresAt: new Date(Date.now() + 30_000),
        oidcIssuer: issuer, oidcClientId: clientId, oidcSid: 'realm-session',
      })),
    },
    idempotencyKey: { findUnique: vi.fn(), create: vi.fn() },
    auditEvent: { create: vi.fn(async (_args: { data: unknown }) => undefined) },
  };
  const transaction = vi.fn(async (operation) => operation(tx));
  return { db: { ...tx, $transaction: transaction } as unknown as Db, tx, transaction };
}

async function appFor(db: Db) {
  const app = Fastify();
  app.setSerializerCompiler(serializerCompiler);
  app.setValidatorCompiler(validatorCompiler);
  app.setErrorHandler((err, _req, reply) => {
    const failure = err as { statusCode?: number };
    return reply.code(failure.statusCode ?? 500).send();
  });
  await app.register(cookie);
  await app.register(rbacPlugin, { db, consoleOidc: { ...sessionKey, origin } });
  await app.register(consoleOidcRoutes, { db, config: loadConfig(env), prefix: '/api/v1' });
  await app.register(authRoutes, { db, config: loadConfig(env), prefix: '/api/v1' });
  return app;
}

async function provider() {
  const key = await generateKeyPair('RS256', { extractable: true });
  const publicKey = { ...await exportJWK(key.publicKey), kid: 'test-key', alg: 'RS256' };
  const sign = (payload: Record<string, unknown>) =>
    new SignJWT(payload).setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(issuer).setAudience(clientId).setIssuedAt().setExpirationTime('5m').sign(key.privateKey);
  const exchange = vi.fn();
  const transport = vi.fn(async (url, init) => {
    if (String(url) === issuer + '/protocol/openid-connect/certs') return Response.json({ keys: [publicKey] });
    expect(String(url)).toBe(issuer + '/protocol/openid-connect/token');
    return exchange(init);
  });
  vi.stubGlobal('fetch', transport);
  return { sign, exchange, transport };
}

describe('C4 Authoring', () => {
  it('REQ-A08 refuses inherited pilot endpoints in OIDC mode', () => {
    expect(loadConfig(env).API_PORT).toBe(19142);
    for (const mismatch of [
      { OIDC_ISSUER: issuer.replace('8280', '8180') },
      { DATABASE_URL: env.DATABASE_URL.replace('55442', '5442') },
      { REDIS_URL: env.REDIS_URL.replace('56389', '6379') },
      { DELEGATED_PILOT_ACTOR_ENABLED: 'true' },
      { DELEGATED_PILOT_ACTOR_GRANT: 'fixture' },
      { PILOT_UC1_OWNER_PASSWORD_SCOPE: 'false' },
      { OIDC_CLIENT_SECRET: '' },
    ]) expect(() => loadConfig({ ...env, ...mismatch })).toThrow(/isolated build settings/);
  });

  it('REQ-B04 uses PKCE and a one-time browser state with no forced Keycloak prompt', async () => {
    const { db, tx } = store();
    const { sign, exchange } = await provider();
    const app = await appFor(db);
    try {
      const login = await app.inject(loginPath);
      expect(login.statusCode).toBe(302);
      const loginCookie = login.cookies[0]!;
      const url = new URL(login.headers.location!);
      expect(url.searchParams.get('code_challenge_method')).toBe('S256');
      expect(url.searchParams.has('prompt')).toBe(false);
      const nonce = url.searchParams.get('nonce');
      const token = await sign({ sub: 'fixture-person', sid: 'realm-session', nonce });
      exchange.mockResolvedValue(Response.json({ id_token: token }));
      const callback = '/api/v1/auth/oidc/callback?code=fixture-code&state=';
      const cookies = { [loginCookie.name]: loginCookie.value };
      expect((await app.inject({ url: callback + 'different-state', cookies })).statusCode).toBe(401);
      expect(exchange).not.toHaveBeenCalled();
      const accepted = await app.inject({ url: callback + url.searchParams.get('state'), cookies });
      expect(accepted.statusCode).toBe(302);
      expect(accepted.cookies.some((c) => c.name === CONSOLE_OIDC_COOKIE)).toBe(true);
      expect(tx.session.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        userId, oidcIssuer: issuer, oidcClientId: clientId, oidcSid: 'realm-session',
      }) });
      expect((await app.inject({ url: callback + url.searchParams.get('state'), cookies })).statusCode).toBe(401);
      expect(exchange).toHaveBeenCalledTimes(1);

      const session = accepted.cookies.find((c) => c.name === CONSOLE_OIDC_COOKIE)!;
      const hint = accepted.cookies.find((c) => c.name === LOGOUT_HINT_COOKIE)!;
      expect(hint).toMatchObject({ path: LOGOUT_PATH, httpOnly: true });
      expect(hint.value).not.toContain(token);
      const signOut = await app.inject({
        method: 'POST', url: LOGOUT_PATH, headers: { origin },
        cookies: { [session.name]: session.value, [hint.name]: hint.value },
      });
      expect(signOut.statusCode).toBe(200);
      expect(tx.session.updateMany).toHaveBeenCalledWith({
        where: { id: 'app-session', revokedAt: null }, data: { revokedAt: expect.any(Date) },
      });
      const endSession = new URL(signOut.json().redirect);
      expect(endSession.href.split('?')[0]).toBe(issuer + '/protocol/openid-connect/logout');
      expect(endSession.searchParams.get('post_logout_redirect_uri')).toBe(origin + '/login');
      expect(endSession.searchParams.get('id_token_hint')).toBe(token);
    } finally {
      await app.close();
    }
  });

  it('REQ-B04 applies a signed logout once and refuses altered and unverified deliveries', async () => {
    const { db, tx, transaction } = store();
    const { sign } = await provider();
    const app = await appFor(db);
    try {
      const event = { 'http://schemas.openid.net/event/backchannel-logout': {} };
      const good = await sign({ sid: 'realm-session', jti: 'delivery', events: event });
      const bad = await sign({ sid: 'realm-session', jti: 'invalid', events: event, nonce: 'wrong-kind' });
      const post = (token: string, suffix = '') => app.inject({
        method: 'POST', url: logoutPath, headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams({ logout_token: token }).toString() + suffix,
      });
      expect((await post(bad)).statusCode).toBe(401);
      const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const unsigned = [encode({ alg: 'none' }), encode({ iss: issuer, aud: clientId, sid: 'realm-session',
        jti: 'unsigned', iat: Math.floor(Date.now() / 1000), events: event }), ''].join('.');
      expect((await post(unsigned)).statusCode).toBe(401);
      expect(transaction).not.toHaveBeenCalled();
      expect((await post(good)).statusCode).toBe(200);
      expect((await post(good)).statusCode).toBe(200);
      expect((await post(good, '&extra=changed')).statusCode).toBe(409);
      expect(tx.session.updateMany).toHaveBeenCalledTimes(1);
      expect(tx.session.updateMany.mock.calls[0]).toEqual([{
        where: { oidcIssuer: issuer, oidcClientId: clientId, oidcSid: 'realm-session', revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      }]);
    } finally {
      await app.close();
    }
  });

  it('REQ-B05 maps Authoring Admin and PM and keeps the local password identity separate', async () => {
    const { db } = store();
    expect(consoleRoles(['ADMIN', 'PM', 'REVIEWER'])).toEqual(['ADMIN', 'PM']);
    const person = await resolveInternalSession(db, 'fixture-token', sessionKey);
    expect(person).toMatchObject({ roles: ['PM'], mustChangePassword: false });
    expect(checkAccess(['PM', 'ADMIN'], person)).toBe('ok');
    expect(checkAccess(['ADMIN'], person)).toBe(403);
    expect(await resolveInternalSession(db, 'fixture-token')).toBeNull();
  });

  it('REQ-A05 and REQ-F01 record the signed-in PM and the separate SME audience', async () => {
    const { db, tx } = store();
    const app = await appFor(db);
    const write = async ({ audit }: Pick<CommandContext, 'audit'>) => {
      await audit({ entityType: 'Task', entityId: 'fixture-task', action: 'fixture.write' });
      return { status: 200, body: {} };
    };
    app.post('/fixture/console', { config: { access: ['PM', 'ADMIN'] } }, (req, reply) => runCommand(db, req, reply, write));
    app.post('/fixture/sme', { config: { access: 'candidate' } }, (req, reply) => runCandidateCommand(db, req, reply, write));
    try {
      const consoleWrite = { method: 'POST' as const, url: '/fixture/console', cookies: { [CONSOLE_OIDC_COOKIE]: 'fixture-token' } };
      expect((await app.inject(consoleWrite)).statusCode).toBe(403);
      expect((await app.inject({ ...consoleWrite, headers: { origin, 'idempotency-key': 'fixture-pm-write' } })).statusCode).toBe(200);
      expect((await app.inject({
        method: 'POST', url: '/fixture/sme', cookies: { praxis_candidate: 'fixture-sme-token' },
        headers: { 'idempotency-key': 'fixture-sme-write' },
      })).statusCode).toBe(200);
      expect(tx.auditEvent.create.mock.calls.map(([x]) => x.data)).toEqual([
        expect.objectContaining({ actorId: userId, actorName: user.name, actorRole: 'pm', skillName: null, skillInvocationRef: null }),
        expect.objectContaining({ actorId: candidate.id, actorName: candidate.displayName, actorRole: 'sme', skillName: null, skillInvocationRef: null }),
      ]);
    } finally {
      await app.close();
    }
  });
});
