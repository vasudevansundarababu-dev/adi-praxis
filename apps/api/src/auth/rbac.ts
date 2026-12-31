import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { Db } from '../db';
import { AppError, forbidden, unauthorized } from '../lib/errors';
import { sha256 } from '../lib/crypto';
import { ErrorDto } from '@praxis/shared';
import type { AccessPolicy, ApiClientActor, CandidateActor, PartnerActor } from './actor';
import { delegatedPilotGrant, isDelegatedPilotAccount, type DelegatedPilotAccess } from './delegated-pilot';
import { JWT_BEARER, type ServiceIdentityVerifier } from '../anvil/service-identity';
import { CANDIDATE_SESSION_COOKIE, CONSOLE_OIDC_COOKIE, PARTNER_SESSION_COOKIE, resolveCandidateSession, resolveInternalSession, resolvePartnerSession, resolvePartnerToken, SESSION_COOKIE } from './sessions';

/** Pure RBAC decision, shared by the hook and unit tests. */
export function checkAccess(policy: AccessPolicy, actor: FastifyRequest['actor'], candidate: CandidateActor | null = null, apiClient: ApiClientActor | null = null, partner: PartnerActor | null = null): 'ok' | 401 | 403 {
  if (policy === 'studioReleasePeer') return 401; // exclusively authenticated by the outer peer hook
  if (policy === 'public') return 'ok';
  if (policy === 'candidate') return candidate ? 'ok' : 401;
  if (policy === 'partner') return partner?.type === 'PARTNER_USER' ? 'ok' : 401;
  if (typeof policy === 'object' && 'partnerScope' in policy) {
    if (partner?.type !== 'PARTNER_CLIENT') return 401;
    return partner.scopes.includes(policy.partnerScope) ? 'ok' : 403;
  }
  if (typeof policy === 'object' && 'apiClient' in policy) {
    if (actor) return actor.roles.some((r) => policy.roles.includes(r)) ? 'ok' : 403;
    if (apiClient) return apiClient.kind === policy.apiClient ? 'ok' : 403;
    return 401;
  }
  if (!actor) return 401;
  if (policy === 'authenticated') return 'ok';
  return actor.roles.some((r) => (policy as readonly string[]).includes(r)) ? 'ok' : 403;
}

/** Resolves `Authorization: Bearer <key>` to an active API client. Keys are stored only as SHA-256 hashes. */
type Deny = (reason: string, extra?: Record<string, unknown>) => void;

async function resolveApiClient(db: Db, header: string | undefined, identity?: ServiceIdentityVerifier, pilotStop?: Date | null, keylessAnvil = false, deny: Deny = () => {}): Promise<ApiClientActor | null> {
  const jwt = header?.match(JWT_BEARER);
  let c;
  if (jwt) {
    // Keyless (K6, 12 Nov 2026): a raw Google identity token for the pinned Anvil account, checked on every request,
    // then its grant row: not revoked, not expired, and never after the pilot stop.
    if (!identity) return deny('anvil_keyless_not_configured'), null;
    const who = await identity.verify(jwt[1]!);
    if (!who) return deny('anvil_identity_rejected'), null;
    c = await db.apiClient.findUnique({ where: { serviceAccount: who.email } });
    if (!c || c.kind !== 'ANVIL') return deny('anvil_grant_missing'), null;
    if (c.revokedAt) return deny('anvil_grant_revoked', { grantId: c.id }), null;
    if (c.expiresAt && c.expiresAt <= new Date()) return deny('anvil_grant_expired', { grantId: c.id }), null;
    if (!pilotStop || pilotStop <= new Date()) return deny('anvil_pilot_stopped', { grantId: c.id }), null;
  } else {
    const m = header?.match(/^Bearer\s+(\S{20,200})$/);
    if (!m) return null;
    c = await db.apiClient.findUnique({ where: { keyHash: sha256(m[1]!) } });
    if (c?.serviceAccount) return null; // a keyless grant never authenticates by key
    // No legacy fallback (K6): once keyless Anvil is configured, an ANVIL API key never authenticates.
    if (c?.kind === 'ANVIL' && keylessAnvil) return deny('anvil_static_key_refused', { apiClientId: c.id }), null;
  }
  if (!c || c.revokedAt || (c.expiresAt && c.expiresAt <= new Date())) return null;
  // Owner, 11 Nov 2026 (Anvil Q7): an ANVIL key works only while the Admin who issued it is still an active Admin.
  if (c.kind === 'ANVIL' && !c.serviceAccount) {
    const issuer = c.issuedById ? await db.user.findFirst({ where: { id: c.issuedById, clientId: c.clientId } }) : null;
    if (!issuer || issuer.status !== 'ACTIVE' || !issuer.roles.includes('ADMIN')) return null;
  }
  return { type: 'SERVICE', apiClientId: c.id, clientId: c.clientId, kind: c.kind };
}

/** Every route with its declared access, per app (D-088: the SME app's proxy allowlist is checked against it). */
export interface RouteAccess {
  method: string;
  url: string;
  access: AccessPolicy;
}
const ROUTE_ACCESS = new WeakMap<object, RouteAccess[]>();
export const routeAccessList = (app: FastifyInstance): RouteAccess[] => ROUTE_ACCESS.get(app) ?? [];

/**
 * Resolves the session on every request and enforces each route's declared access policy.
 * A route without `config.access` fails at registration, so no endpoint can ship without RBAC.
 */
type ExportPeer = { sha256: string; clientId: string; workspace: string };
const EXPORT_PEER_ROUTES = new Set([
  'GET /api/v1/integrations/anvil/exports/v4',
  'GET /api/v1/integrations/anvil/exports/projects/:projectId/:exportSha256',
  'POST /api/v1/integrations/rl-gym/export-receipts',
  'POST /api/v1/integrations/rl-gym/pins-released',
  'POST /api/v1/integrations/rl-gym/rule-drafts',
  'POST /api/v1/integrations/rl-gym/setup-fix-requests',
  'POST /api/v1/integrations/rl-gym/setup-send-backs',
  'POST /api/v1/integrations/rl-gym/data-request-refinements',
  // M4: the RL Gym pushes calibration batches and reads the SME's labels back over the same link.
  'POST /api/v1/integrations/rl-gym/calibration-batches',
  'GET /api/v1/integrations/rl-gym/calibration-batches/:batchId/labels',
  // M4: Gemini (through Authoring) writes calibration narratives for the Claude judge.
  'POST /api/v1/integrations/rl-gym/calibration-narratives',
]);

function resolveExportPeer(req: FastifyRequest, peer: ExportPeer | undefined): ApiClientActor | null {
  const token = req.headers.authorization?.match(/^Bearer (c4-anvil-export-[a-f0-9]{64})$/i)?.[1];
  if (!token) return null;
  if (!EXPORT_PEER_ROUTES.has(`${req.method} ${req.routeOptions.url}`)) throw forbidden();
  if (!peer) throw new AppError(503, 'ANVIL_EXPORT_LINK_MISSING', 'Authoring requires C4_ANVIL_EXPORT_PEER_SHA256 and C4_ANVIL_EXPORT_PEER_CLIENT_ID.');
  if (!timingSafeEqual(Buffer.from(sha256(token), 'hex'), Buffer.from(peer.sha256, 'hex'))) throw unauthorized();
  return { type: 'SERVICE', kind: 'ANVIL', apiClientId: `c4-anvil-export:${peer.clientId}`, clientId: peer.clientId, exportWorkspace: peer.workspace };
}

export const rbacPlugin = fp(async (app: FastifyInstance, opts: { db: Db; anvilIdentity?: ServiceIdentityVerifier; anvilPilotStop?: Date | null; exportPeer?: ExportPeer; pilot?: DelegatedPilotAccess; consoleOidc?: { issuer: string; clientId: string; origin: string } }) => {
  app.decorateRequest('actor', null);
  app.decorateRequest('pilotGrant', null);
  app.decorateRequest('candidate', null);
  app.decorateRequest('apiClient', null);
  app.decorateRequest('partner', null);

  const routes: RouteAccess[] = [];
  ROUTE_ACCESS.set(app, routes);
  app.addHook('onRoute', (route) => {
    const access = (route.config as { access?: AccessPolicy } | undefined)?.access;
    if (route.method === 'HEAD' || route.url.startsWith('/docs')) return;
    if (!access) {
      throw new Error(`Route ${route.method} ${route.url} has no access policy (config.access)`);
    }
    for (const method of Array.isArray(route.method) ? route.method : [route.method]) if (method !== 'HEAD') routes.push({ method, url: route.url, access });
    const security: Record<string, string[]>[] = access === 'public' ? []
      : access === 'studioReleasePeer' ? [{ serviceToken: [] }]
      : access === 'candidate' ? [{ candidateSession: [] }]
      : access === 'partner' ? [{ partnerSession: [] }]
      : typeof access === 'object' && 'partnerScope' in access ? [{ partnerOAuth: [access.partnerScope] }]
      : typeof access === 'object' && 'apiClient' in access ? [{ session: [] }, { serviceToken: [] }]
      : [{ session: [] }];
    route.schema = { ...route.schema, security, ...(access !== 'public' ? {
      response: { 401: ErrorDto, 403: ErrorDto, ...(route.schema?.response as Record<string, unknown> | undefined) },
    } : {}) };
  });

  app.addHook('onRequest', async (req) => {
    const policy = req.routeOptions.config?.access;
    if (policy === 'studioReleasePeer') {
      if (!req.studioReleasePeer) throw unauthorized();
      return;
    }
    // Partner audiences (M10) never read internal or candidate credentials, and vice versa.
    if (policy === 'partner') {
      const pt = req.cookies[PARTNER_SESSION_COOKIE];
      req.partner = pt ? await resolvePartnerSession(opts.db, pt) : null;
    } else if (policy && typeof policy === 'object' && 'partnerScope' in policy) {
      req.partner = await resolvePartnerToken(opts.db, req.headers.authorization);
    }
    const partnerPolicy = policy === 'partner' || (!!policy && typeof policy === 'object' && 'partnerScope' in policy);
    // Each audience only ever reads its own cookie.
    if (!partnerPolicy && (policy === 'candidate' || policy === 'public')) {
      const ct = req.cookies[CANDIDATE_SESSION_COOKIE];
      req.candidate = ct ? await resolveCandidateSession(opts.db, ct) : null;
    }
    if (!partnerPolicy && policy !== 'candidate') {
      const oidc = opts.consoleOidc;
      const token = req.cookies[oidc ? CONSOLE_OIDC_COOKIE : SESSION_COOKIE];
      req.actor = token ? await resolveInternalSession(opts.db, token, oidc) : null;
      if (oidc && req.actor && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== oidc.origin) {
        throw forbidden();
      }
      if (oidc && req.method === 'POST' && [
        '/api/v1/auth/change-password', '/api/v1/users/:id/password-reset',
      ].includes(req.routeOptions.url ?? '')) {
        throw new AppError(404, 'NOT_FOUND', 'Console passwords are managed in Keycloak');
      }
    }

    if (policy && typeof policy === 'object' && 'apiClient' in policy && !req.actor) {
      req.apiClient = (policy.apiClient === 'ANVIL' && !opts.anvilIdentity ? resolveExportPeer(req, opts.exportPeer) : null) ?? await resolveApiClient(opts.db, req.headers.authorization, policy.apiClient === 'ANVIL' ? opts.anvilIdentity : undefined, opts.anvilPilotStop, !!opts.anvilIdentity,
        // Nonsecret denial reason for QA evidence and support; never the token.
        (reason, extra) => req.log.warn({ reason, requestId: req.id, route: req.routeOptions.url, ...extra }, 'service credential refused'));
      if (req.apiClient?.kind === 'ANVIL') req.log.info({ apiClientId: req.apiClient.apiClientId, requestId: req.id, route: req.routeOptions.url }, 'anvil service call accepted');
    }

    if (!policy) return; // 404s and swagger-ui static assets
    const result = checkAccess(policy, req.actor, req.candidate, req.apiClient, req.partner);
    if (result === 401) throw unauthorized();
    if (result === 403) throw forbidden();
    // A temporary password from an Admin must be replaced before anything else (enforced here, not only on screen).
    const temporary = (policy !== 'public' && req.actor?.mustChangePassword) || (req.partner?.type === 'PARTNER_USER' && req.partner.mustChangePassword);
    if (temporary && !req.routeOptions.config?.allowTemporaryPassword) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Choose a new password before you continue.');
    }
    const pilot = opts.pilot;
    const actor = req.actor;
    if (actor && isDelegatedPilotAccount(actor, pilot?.config ?? null)) {
      const operation = req.routeOptions.config.delegatedPilot;
      const route = req.routeOptions.url?.replace(/^\/api\/v1(?=\/)/, '');
      if (!operation || operation !== `${req.method} ${route}` || !pilot?.enabled || !pilot.local || !pilot.config?.operations.includes(operation)) {
        throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The delegated pilot grant does not cover this request.');
      }
      const owner = await opts.db.user.findFirst({
        where: { id: pilot.config.owner_id, clientId: pilot.config.tenant_id },
        select: { id: true, clientId: true, roles: true, status: true },
      });
      const proof = delegatedPilotGrant({
        config: pilot.config, enabled: pilot.enabled, local: pilot.local,
        ip: req.raw.socket.remoteAddress ?? '', actor, owner,
      });
      req.pilotGrant = { config: pilot.config, proof };
    }
  });
});
