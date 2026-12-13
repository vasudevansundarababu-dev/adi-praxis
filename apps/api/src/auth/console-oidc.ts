import { createHash, createHmac } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import { CompactEncrypt, compactDecrypt, createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import type { Config } from '../config';
import type { Db, Tx } from '../db';
import { newToken, sha256 } from '../lib/crypto';
import { AppError, unauthorized } from '../lib/errors';
import { CONSOLE_OIDC_COOKIE, consoleRoles, createInternalSession } from './sessions';

const ROOT = '/api/v1/auth/oidc';
const LOGIN_COOKIE = 'praxis_console_oidc_login';
export const LOGOUT_HINT_COOKIE = 'praxis_console_logout_hint';
export const LOGOUT_PATH = '/api/v1/auth/logout';

function logoutHintKey(secret: string, session: string) {
  return createHmac('sha256', secret).update('praxis-logout-hint:').update(session).digest();
}

export async function readLogoutHint(secret: string, session: string, sealed: string) {
  try {
    const { plaintext } = await compactDecrypt(sealed, logoutHintKey(secret, session), {
      keyManagementAlgorithms: ['dir'], contentEncryptionAlgorithms: ['A256GCM'],
    });
    return new TextDecoder().decode(plaintext);
  } catch {
    return undefined;
  }
}
const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

const tokenId = z.string().min(1).max(255);
const signInClaims = z.object({ sub: tokenId, sid: tokenId, nonce: tokenId });
const logoutClaims = z.object({
  jti: tokenId,
  sid: tokenId,
  sub: tokenId.optional(),
  events: z.record(z.unknown()),
});

type RealmSession = { issuer: string; clientId: string; sid: string };

// Both callback and logout lock the same row before creating or revoking a local session.
async function lockRealmSession(tx: Tx, key: RealmSession) {
  await tx.oidcRealmSession.createMany({ data: [key], skipDuplicates: true });
  return tx.oidcRealmSession.update({ where: { issuer_clientId_sid: key }, data: { sid: key.sid } });
}

export async function applyConsoleLogout(db: Db, key: RealmSession, jti: string, bodyHash: string, subject?: string) {
  await db.$transaction(async (tx) => {
    const receiptKey = { issuer: key.issuer, clientId: key.clientId, jti };
    const inserted = await tx.oidcLogoutReceipt.createMany({
      data: [{ ...receiptKey, bodyHash }], skipDuplicates: true,
    });
    if (!inserted.count) {
      const receipt = await tx.oidcLogoutReceipt.findUniqueOrThrow({ where: { issuer_clientId_jti: receiptKey } });
      if (receipt.bodyHash !== bodyHash) throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Logout delivery body changed');
      return;
    }
    const session = await lockRealmSession(tx, key);
    if (subject && session.subject && session.subject !== subject) throw unauthorized();
    const now = new Date();
    await tx.oidcRealmSession.update({
      where: { issuer_clientId_sid: key }, data: { revokedAt: session.revokedAt ?? now },
    });
    await tx.session.updateMany({
      where: { oidcIssuer: key.issuer, oidcClientId: key.clientId, oidcSid: key.sid, revokedAt: null },
      data: { revokedAt: now },
    });
  });
}

export const consoleOidcRoutes: FastifyPluginAsync<{ db: Db; config: Config }> = async (app, { db, config }) => {
  const issuer = config.OIDC_ISSUER;
  const clientId = config.OIDC_CLIENT_ID;
  const origin = config.OIDC_CONSOLE_ORIGIN;
  const provider = issuer + '/protocol/openid-connect/';
  const callback = origin + ROOT + '/callback';
  const keys = createRemoteJWKSet(new URL(provider + 'certs'));
  const cookie = { secure: config.COOKIE_SECURE, sameSite: 'lax' as const, httpOnly: true, path: '/' };
  const verify = { issuer, audience: clientId, algorithms: ['RS256'], clockTolerance: 5 };

  let bindings: Map<string, string>;
  try {
    bindings = new Map(Object.entries(z.record(z.string().uuid()).parse(JSON.parse(config.OIDC_PEOPLE))));
  } catch {
    throw new Error('OIDC_PEOPLE must map realm subject IDs to Authoring user UUIDs');
  }

  app.get('/auth/oidc/login', {
    config: { access: 'public', rateLimit: { max: config.LOGIN_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } },
  }, async (_req, reply) => {
    const browser = newToken();
    const state = newToken();
    const nonce = newToken();
    const verifier = newToken();
    await db.oidcLoginAttempt.deleteMany({ where: { expiresAt: { lte: new Date() } } });
    await db.oidcLoginAttempt.create({
      data: { browserHash: sha256(browser), state, nonce, verifier, expiresAt: new Date(Date.now() + 300_000) },
    });
    const url = new URL(provider + 'auth');
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: callback, response_type: 'code', scope: 'openid', state, nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    }).toString();
    return reply.setCookie(LOGIN_COOKIE, browser, { ...cookie, path: ROOT, maxAge: 300 }).redirect(url.href);
  });

  app.get('/auth/oidc/callback', { config: { access: 'public' } }, async (req, reply) => {
    const query = z.object({ code: z.string().min(1).max(4096), state: tokenId }).safeParse(req.query);
    const browser = req.cookies[LOGIN_COOKIE];
    if (!query.success || !browser) throw unauthorized();
    const browserHash = sha256(browser);
    const attempt = await db.oidcLoginAttempt.findUnique({ where: { browserHash } });
    if (!attempt || attempt.state !== query.data.state || attempt.expiresAt <= new Date()) throw unauthorized();
    const consumed = await db.oidcLoginAttempt.deleteMany({ where: { browserHash, state: query.data.state } });
    if (!consumed.count) throw unauthorized();
    reply.clearCookie(LOGIN_COOKIE, { ...cookie, path: ROOT });

    let claims: z.infer<typeof signInClaims>;
    let idToken: string;
    try {
      const response = await fetch(provider + 'token', {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        body: new URLSearchParams({
          grant_type: 'authorization_code', client_id: clientId, client_secret: config.OIDC_CLIENT_SECRET,
          redirect_uri: callback, code: query.data.code, code_verifier: attempt.verifier,
        }),
      });
      if (!response.ok) throw unauthorized();
      const { id_token: token } = z.object({ id_token: z.string() }).parse(await response.json());
      const { payload } = await jwtVerify(token, keys, { ...verify, requiredClaims: ['exp', 'iat'] });
      if (payload.aud !== clientId || (payload.azp !== undefined && payload.azp !== clientId) || 'events' in payload) {
        throw unauthorized();
      }
      claims = signInClaims.parse(payload);
      if (claims.nonce !== attempt.nonce) throw unauthorized();
      idToken = token;
    } catch {
      throw unauthorized();
    }

    const userId = bindings.get(claims.sub);
    if (!userId) throw unauthorized();
    const key = { issuer, clientId, sid: claims.sid };
    const local = await db.$transaction(async (tx) => {
      const session = await lockRealmSession(tx, key);
      if (session.revokedAt || (session.subject && session.subject !== claims.sub)) throw unauthorized();
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user || user.status !== 'ACTIVE' || !consoleRoles(user.roles).length) throw unauthorized();
      await tx.oidcRealmSession.update({
        where: { issuer_clientId_sid: key }, data: { subject: claims.sub },
      });
      const local = await createInternalSession(tx, {
        userId, clientId: user.clientId, ttlHours: config.SESSION_TTL_HOURS, oidc: key,
      });
      await tx.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
      return local;
    });
    const hint = await new CompactEncrypt(new TextEncoder().encode(idToken))
      .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
      .encrypt(logoutHintKey(config.OIDC_CLIENT_SECRET, local.token));
    return reply
      .setCookie(CONSOLE_OIDC_COOKIE, local.token, { ...cookie, expires: local.expiresAt })
      .setCookie(LOGOUT_HINT_COOKIE, hint, { ...cookie, path: LOGOUT_PATH, expires: local.expiresAt })
      .redirect(origin);
  });

  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_req, body, done) => done(null, body));
  app.post('/auth/oidc/backchannel-logout', { config: { access: 'public' } }, async (req, reply) => {
    if (typeof req.body !== 'string') throw unauthorized();
    const form = new URLSearchParams(req.body);
    const tokens = form.getAll('logout_token');
    if (tokens.length !== 1 || !tokens[0]) throw unauthorized();
    let claims: z.infer<typeof logoutClaims>;
    try {
      const { payload } = await jwtVerify(tokens[0], keys, { ...verify, maxTokenAge: '5m' });
      claims = logoutClaims.parse(payload);
      const event = claims.events[LOGOUT_EVENT];
      if ('nonce' in payload || !event || typeof event !== 'object' || Array.isArray(event)) throw unauthorized();
    } catch {
      throw unauthorized();
    }
    await applyConsoleLogout(db, { issuer, clientId, sid: claims.sid }, claims.jti, sha256(req.body), claims.sub);
    return reply.status(200).send();
  });
};
