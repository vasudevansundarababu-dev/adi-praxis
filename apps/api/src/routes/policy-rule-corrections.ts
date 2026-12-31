import { createHash } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { RlGymClient } from '../anvil/rlgym-client';
import type { ObjectStorage } from '../candidate/storage';
import type { Db } from '../db';
import { AppError, forbidden, notFound } from '../lib/errors';
import { policyProject } from '../policy/access';
import { correctionBundle, publishCorrection } from '../policy/corrections';
import { LIBRARY_IMPORT_MAX_BYTES } from './policy-library-import';

const params = z.object({ projectId: z.string().uuid() });
const byDigest = params.extend({ sha256: z.string().regex(/^[a-f0-9]{64}$/) });
const url = '/projects/:projectId/policy/rule-corrections';

/** Route-local buffering preserves JSON number spellings for the notebook's Python digest. */
export const policyRuleCorrectionRoutes: FastifyPluginAsyncZod<{
  db: Db; storage: ObjectStorage; rlgym: RlGymClient | null;
}> = async (app, { db, storage, rlgym }) => {
  const hashes = new WeakMap<object, string>();
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, bytes, done) => {
    try {
      const numbers = new WeakMap<object, Map<string, string>>();
      const value: unknown = JSON.parse(bytes as string, function (key, item, context?: { source?: string }) {
        if (typeof item === 'number' && context?.source) {
          const entries = numbers.get(this) ?? new Map<string, string>();
          entries.set(key, context.source);
          numbers.set(this, entries);
        }
        return item;
      });
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const body = value as Record<string, unknown>;
        const encoded = pythonJson(body, numbers, true);
        hashes.set(req, createHash('sha256').update(encoded).digest('hex'));
      }
      done(null, value);
    } catch {
      done(new AppError(400, 'INVALID_JSON', 'Send a valid notebook correction bundle.'), undefined);
    }
  });
  app.get(`${url}/:sha256`, { config: { access: ['ADMIN'] }, schema: { tags: ['policy'], params: byDigest } }, async (req, reply) => {
    await policyProject(db, req.actor!, req.params.projectId);
    const held = await db.policyRuleCorrection.findUnique({
      where: { projectId_sha256: { projectId: req.params.projectId, sha256: req.params.sha256 } },
    });
    if (!held) throw notFound('No correction receipt for this set.');
    return reply.header('Cache-Control', 'no-store').send(held.receipt);
  });
  app.post(url, {
    config: { access: ['ADMIN'], rateLimit: { max: 10, timeWindow: '1 minute' } },
    bodyLimit: LIBRARY_IMPORT_MAX_BYTES, schema: { tags: ['policy'], params, body: correctionBundle },
  }, async (req, reply) => {
    const actor = req.actor!;
    if (req.headers.authorization || req.pilotGrant) throw forbidden('Publish from your own signed-in Admin session.');
    const bundle = req.body;
    if (hashes.get(req) !== bundle.sha256 || req.headers['idempotency-key'] !== bundle.sha256) {
      throw new AppError(422, 'CORRECTION_HASH_MISMATCH', 'The bundle and idempotency key must match the notebook SHA-256.');
    }
    const result = await publishCorrection(db, storage, rlgym, actor, req.params.projectId, bundle);
    return reply.code(result.status).header('Cache-Control', 'no-store').send(result.body);
  });
};

function pythonJson(value: unknown, numbers: WeakMap<object, Map<string, string>>, root = false): string {
  function encode(parent: object, key: string, item: unknown) {
    const source = numbers.get(parent)?.get(key);
    if (source === undefined || typeof item !== 'number') return pythonJson(item, numbers);
    if (!Number.isFinite(item)) throw new Error('Non-finite JSON number.');
    if (!/[.eE]/.test(source)) {
      if (!Number.isSafeInteger(item)) throw new Error('JSON integer is outside the supported precision.');
      return String(item);
    }
    if (Object.is(item, -0)) return '-0.0';
    if (item !== 0 && (Math.abs(item) < 0.0001 || Math.abs(item) >= 1e16)) {
      return item.toExponential().replace(/e([+-])(\d)$/, (_match, sign, exponent) => `e${sign}0${exponent}`);
    }
    return Number.isInteger(item) ? `${item}.0` : String(item);
  }
  if (Array.isArray(value)) return `[${value.map((item, index) => encode(value, String(index), item)).join(', ')}]`;
  if (value !== null && typeof value === 'object') {
    const order = (a: string, b: string) => {
      const left = Array.from(a), right = Array.from(b);
      for (let i = 0; i < Math.min(left.length, right.length); i++) {
        const difference = left[i]!.codePointAt(0)! - right[i]!.codePointAt(0)!;
        if (difference) return difference;
      }
      return left.length - right.length;
    };
    const items = Object.entries(value).filter(([key]) => !root || key !== 'sha256').sort(([a], [b]) => order(a, b));
    return `{${items.map(([key, item]) => `${JSON.stringify(key)}: ${encode(value, key, item)}`).join(', ')}}`;
  }
  return JSON.stringify(value);
}
