import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { expect, it, vi } from 'vitest';
import { jcsSha256 } from '../src/anvil/jcs';
import type { Config } from '../src/config';
import type { Db } from '../src/db';
import { AppError } from '../src/lib/errors';
import { GeminiVertexContentDrafter } from '../src/meta-compiler/drafter';
import { calibrationWriterRoutes } from '../src/routes/calibration-writer';

const token = 'fixture/oauth+token';
const document = { schema_version: 'adi.forge.project-export.v4', setup: { entries: {} } };
const workspace = 'fixture';
const request = {
  export_sha256: jcsSha256(document), workspace, facts: { name: 'Private case fixture' }, cover: [], omit: [],
};

async function requestNarrative(fetch: NonNullable<ConstructorParameters<typeof GeminiVertexContentDrafter>[1]['fetch']>) {
  const drafter = new GeminiVertexContentDrafter('gemini-fixture', {
    projectId: 'fixture', location: 'global', token: async () => token, fetch,
  });
  const transaction = vi.fn();
  const db = {
    benchmarkV3Export: { findUnique: async () => ({ workspace, body: document }) },
    idempotencyKey: { findUnique: async () => null },
    $transaction: transaction,
  } as unknown as Db;
  const app = Fastify();
  let failure: unknown;
  try {
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.addHook('preHandler', async (req) => {
      req.apiClient = {
        type: 'SERVICE', kind: 'ANVIL', apiClientId: 'fixture-peer', clientId: 'fixture-client',
        exportWorkspace: workspace,
      };
    });
    app.addHook('onError', async (_request, _reply, error) => { failure = error; });
    await app.register(calibrationWriterRoutes, {
      db, config: {} as Config, drafter,
    });
    const response = await app.inject({
      method: 'POST', url: '/integrations/rl-gym/calibration-narratives',
      headers: { 'idempotency-key': 'fixture-request' }, payload: request,
    });
    expect(response.statusCode, response.body).toBe(502);
    expect(transaction).not.toHaveBeenCalled();
    expect(failure).toBeInstanceOf(AppError);
    const error = failure as AppError;
    expect(error.code).toBe('CALIBRATION_VERTEX_FAILED');
    return error.details;
  } finally {
    await app.close();
  }
}

it.each([
  [400, 'INVALID_ARGUMENT'],
  [403, 'PERMISSION_DENIED'],
  [404, 'NOT_FOUND'],
  [429, 'RESOURCE_EXHAUSTED'],
] as const)('passes safe Vertex refusal fields through Authoring for HTTP %s', async (status, code) => {
  const fetch = vi.fn(async () => ({
    ok: false, status, json: async () => ({
      error: {
        status: code,
        message: ` Access denied.\n${token} ${encodeURIComponent(token)} https://vertex.invalid/v1?private=value Private case fixture `,
      },
    }),
  }));

  expect(await requestNarrative(fetch)).toEqual({
    status, code, message: 'Access denied. [redacted] [redacted] https://vertex.invalid/v1 [redacted]',
  });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('passes a redacted Vertex network error without an HTTP status', async () => {
  const fetch = vi.fn(async () => {
    throw new TypeError(`DNS failed at https://vertex.invalid/v1?access_token=${token}`);
  });

  expect(await requestNarrative(fetch)).toEqual({ code: 'TypeError', message: 'DNS failed at https://vertex.invalid/v1' });
  expect(fetch).toHaveBeenCalledTimes(1);
});
