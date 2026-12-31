import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Config } from '../config';
import { sha256 } from '../lib/crypto';
import { forbidden, unauthorized } from '../lib/errors';

export const STUDIO_RELEASE_INTAKE = '/integrations/studio/v4-releases';
export const STUDIO_FIT_STATUS = '/integrations/studio/v4-releases/:id/fit-status';
export const STUDIO_RELEASE_RECEIPT = '/integrations/studio/v4-releases/:id/receipt';
export const STUDIO_VERSION_RETIREMENT = '/integrations/studio/version-retirement';

export function installStudioReleasePeer(app: FastifyInstance, config: Config) {
  app.decorateRequest('studioReleasePeer', null);
  const digest = Buffer.from(config.STUDIO_RELEASE_PEER_SHA256, 'hex');
  app.addHook('onRequest', async (req) => {
    const token = req.headers.authorization?.match(/^Bearer +(studio-v4-release-[a-f0-9]{64})$/i)?.[1];
    const route = req.routeOptions.url;
    const permitted = (req.method === 'POST' && [STUDIO_RELEASE_INTAKE, STUDIO_FIT_STATUS, STUDIO_VERSION_RETIREMENT]
      .some((path) => route === '/api/v1' + path))
      || (req.method === 'GET' && route === '/api/v1' + STUDIO_RELEASE_RECEIPT);
    if (!permitted && !token) return;
    if (!permitted) throw forbidden();
    if (!token || digest.length !== 32 || !timingSafeEqual(digest, Buffer.from(sha256(token), 'hex'))) {
      throw unauthorized();
    }
    req.studioReleasePeer = { clientId: config.STUDIO_RELEASE_PEER_CLIENT_ID, tenantId: config.STUDIO_TENANT_ID };
  });
}
