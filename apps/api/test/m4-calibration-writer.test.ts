import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { jcsSha256 } from '../src/anvil/jcs';
import { rbacPlugin } from '../src/auth/rbac';
import { sha256 } from '../src/lib/crypto';
import { calibrationWriterRoutes, WRITER_SYSTEM } from '../src/routes/calibration-writer';
import { createClient, createUser, db, testConfig } from './helpers';

describe('M4 calibration narrative writer (Gemini through Authoring)', () => {
  it('REQ-M4 writes for the RL Gym peer only, for an export its workspace received, and replays', async () => {
    const client = await createClient();
    const admin = await createUser(client.id, ['ADMIN']);
    const domain = await db.domain.create({ data: { clientId: client.id, name: 'Fixture domain' } });
    const template = await db.template.create({ data: {
      clientId: client.id, domainId: domain.id, lineageId: randomUUID(),
      workflowName: 'Writer fixture', skills: [], taskModes: ['AUTHORING'],
    } });
    const project = await db.project.create({ data: {
      clientId: client.id, ownerId: admin.id, templateId: template.id, templateVersion: 1, name: 'Fixture project',
    } });
    const document = { schema_version: 'adi.forge.project-export.v4', setup: { entries: {} } };
    const digest = jcsSha256(document);
    await db.benchmarkV3Export.create({ data: {
      projectId: project.id, requestedById: admin.id, gymProjectId: `prj_${project.id.replaceAll('-', '')}`,
      clientId: client.id, workspace: 'fixture', sha256: digest, body: document,
    } });
    const bearer = 'c4-anvil-export-' + randomBytes(32).toString('hex');
    const complete = vi.fn(async () => ({ text: JSON.stringify({ narrative: ' Case C1 was filed. ' }), inputTokens: 3, outputTokens: 4 }));
    const app = Fastify();
    try {
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      await app.register(cookie);
      await app.register(rbacPlugin, { db, exportPeer: { sha256: sha256(bearer), clientId: client.id, workspace: 'fixture' } });
      await app.register(calibrationWriterRoutes, {
        prefix: '/api/v1', db, config: testConfig(), drafter: { complete, provider: 'mock', model: 'fixture-gemini' },
      });
      const url = '/api/v1/integrations/rl-gym/calibration-narratives';
      const body = { export_sha256: digest, workspace: 'fixture', facts: { amount: 9500 }, right_answer: 'file',
        writer_contract: 2, step: 'File case', records_decisions: false,
        cover: ['States how the case was filed.'], omit: ['Cites each transaction.'] };
      const headers = { authorization: `Bearer ${bearer}`, 'idempotency-key': randomUUID() };
      expect((await app.inject({ method: 'POST', url, payload: body })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url, headers, payload: { ...body, workspace: 'other' } })).statusCode).toBe(403);
      const missing = await app.inject({ method: 'POST', url, headers: { ...headers, 'idempotency-key': randomUUID() },
        payload: { ...body, export_sha256: 'b'.repeat(64) } });
      expect(missing.statusCode).toBe(404);
      const written = await app.inject({ method: 'POST', url, headers, payload: body });
      expect(written.statusCode, written.body).toBe(200);
      expect(written.json()).toEqual({ text: 'Case C1 was filed.', model: 'fixture-gemini' });
      expect((await app.inject({ method: 'POST', url, headers, payload: body })).json()).toEqual(written.json());
      expect(complete).toHaveBeenCalledTimes(1);
      const prompt = (complete.mock.calls[0] as unknown as [{ system: string; user: string }])[0];
      expect(prompt.system).toBe(WRITER_SYSTEM);
      expect(prompt.user).toContain('COVER (tests the work must pass):\n- States how the case was filed.');
      expect(prompt.user).toContain('OMIT (tests the work must visibly fail):\n- Cites each transaction.');
      complete.mockResolvedValue({ text: 'not json', inputTokens: 1, outputTokens: 1 });
      const bad = await app.inject({ method: 'POST', url, headers: { ...headers, 'idempotency-key': randomUUID() }, payload: { ...body, facts: { amount: 1 } } });
      expect(bad.statusCode).toBe(422);
      expect(bad.json().code).toBe('CALIBRATION_NARRATIVE_INVALID');
      expect(complete).toHaveBeenCalledTimes(3);
    } finally {
      await app.close();
    }
  });
});
