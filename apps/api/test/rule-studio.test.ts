import cookie from '@fastify/cookie';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { jcsSha256 } from '../src/anvil/jcs';
import { rbacPlugin } from '../src/auth/rbac';
import { sha256 } from '../src/lib/crypto';
import { DrafterError, type DraftPrompt } from '../src/meta-compiler/drafter';
import { calibrationLabellingRoutes } from '../src/routes/calibration-labelling';
import { checkRuleSource, ruleStudioRoutes } from '../src/routes/rule-studio';
import { createClient, createUser, db, testConfig } from './helpers';

const clause = 'Review is required at the threshold.';
const other = 'This separate section covers documentation.';
const request = {
  export_sha256: 'a'.repeat(64), workspace: 'fixture', kind: 'threshold',
  field: 'rule', text: clause, text_sha256: jcsSha256(clause),
  case_kinds: ['review'],
  fact_shape: { threshold: 'number', subject: { threshold: 'number' }, evidence: [{ amount: 'number' }] } as const,
};

describe('Rule Studio draft source', () => {
  it('REQ-I5 accepts only the selected Setup section and its exact text digest', () => {
    const document = { setup: { entries: { rule: { value: {
      section_or_clause: '1',
      document: { sections: [{ number: '1', text: clause }, { number: '2', text: other }] },
    } } } } };
    expect(checkRuleSource(document, request)).toBe(true);
    expect(checkRuleSource(document, { ...request, text: other, text_sha256: jcsSha256(other) })).toBe(false);
    expect(checkRuleSource(document, { ...request, text_sha256: 'b'.repeat(64) })).toBe(false);
    expect(checkRuleSource(document, { ...request, field: 'constructor' })).toBe(false);
  });

  it('REQ-I5 supports the confirmed clause text in an unnumbered document', () => {
    const document = { setup: { entries: { rule: { value: {
      section_or_clause: clause,
      document: { sections: [{ text: `${other}   ${clause}\n` }] },
    } } } } };
    expect(checkRuleSource(document, request)).toBe(true);
  });

  it('REQ-I4 REQ-I5 D-88 and D-89 validate draft outcomes and route judgment points to the task author', async () => {
    const client = await createClient();
    const admin = await createUser(client.id, ['ADMIN']);
    const domain = await db.domain.create({ data: { clientId: client.id, name: 'Fixture domain' } });
    const template = await db.template.create({ data: {
      clientId: client.id, domainId: domain.id, lineageId: randomUUID(),
      workflowName: 'Rule Studio fixture', skills: [], taskModes: ['AUTHORING'],
    } });
    const project = await db.project.create({ data: {
      clientId: client.id, ownerId: admin.id, templateId: template.id, templateVersion: 1, name: 'Fixture project',
    } });
    const document = { schema_version: 'adi.forge.project-export.v4', setup: { entries: { rule: { value: {
      section_or_clause: '1', document: { sections: [{ number: '1', text: clause }] },
    } } } } };
    const digest = jcsSha256(document);
    await db.benchmarkV3Export.create({ data: {
      projectId: project.id, requestedById: admin.id, gymProjectId: `prj_${project.id.replaceAll('-', '')}`,
      clientId: client.id, workspace: request.workspace, sha256: digest, body: document,
    } });
    const bearer = 'c4-anvil-export-' + randomBytes(32).toString('hex');
    const complete = vi.fn(async (_prompt: DraftPrompt) => ({
      text: JSON.stringify({ jdm: null, missing: 'The threshold is absent.', assumptions: [], highlights: [], examples: [] }),
      inputTokens: 1, outputTokens: 1,
    }));
    const app = Fastify();
    try {
      app.setValidatorCompiler(validatorCompiler);
      app.setSerializerCompiler(serializerCompiler);
      await app.register(cookie);
      await app.register(rbacPlugin, { db, exportPeer: { sha256: sha256(bearer), clientId: client.id, workspace: request.workspace } });
      await app.register(ruleStudioRoutes, {
        prefix: '/api/v1', db, config: testConfig(), drafter: { complete, provider: 'mock', model: 'fixture' },
      });
      await app.register(calibrationLabellingRoutes, { prefix: '/api/v1', db });
      const bankValues = {
        'subject.entity_id': { count: 30, distinct_count: 2, values: ['ENTITY-00000', 'ENTITY-00001'] },
        'subject.owner': { count: 0, distinct_count: 0 },
        'evidence.*.record_id': { count: 30, distinct_count: 30, pattern: 'RECORD-[0-9]+' },
      };
      const draft = { ...request, export_sha256: digest, bank_values: bankValues };
      const headers = { authorization: `Bearer ${bearer}`, 'idempotency-key': randomUUID() };
      const draftUrl = '/api/v1/integrations/rl-gym/rule-drafts';
      expect((await app.inject({ method: 'POST', url: draftUrl, payload: draft })).statusCode).toBe(401);
      expect((await app.inject({ method: 'POST', url: draftUrl, headers, payload: { ...draft, workspace: 'other' } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'POST', url: draftUrl, headers, payload: {
        ...draft, fact_shape: { evidence: [{ amount: 50 }] },
      } })).statusCode).toBe(400);
      expect((await app.inject({ method: 'POST', url: draftUrl, headers, payload: {
        ...draft, bank_values: { evidence: [{ amount: 50 }] },
      } })).statusCode).toBe(400);
      const drafted = await app.inject({ method: 'POST', url: draftUrl, headers, payload: draft });
      expect(drafted.statusCode, drafted.body).toBe(200);
      expect(drafted.json().draft).toMatchObject({ jdm: null, missing: 'The threshold is absent.' });
      expect((await app.inject({ method: 'POST', url: draftUrl, headers, payload: draft })).json()).toEqual(drafted.json());
      expect(complete).toHaveBeenCalledTimes(1);
      expect(complete).toHaveBeenCalledWith(expect.objectContaining({
        system: expect.stringContaining('Never test a field with a count of zero'),
        user: JSON.stringify({ policy: clause, case_kinds: request.case_kinds, fact_shape: request.fact_shape,
          bank_values: bankValues }),
      }));

      const refinementUrl = '/api/v1/integrations/rl-gym/data-request-refinements';
      const refinementHeaders = { ...headers, 'idempotency-key': randomUUID() };
      const refinement = {
        workspace: request.workspace, export_sha256: digest, description: 'Missing threshold cases',
        case_kinds: ['review'], rule_refs: ['threshold'], limit: 100, records: ['review'], tools: ['review.read'],
      };
      expect((await app.inject({ method: 'POST', url: refinementUrl, headers: refinementHeaders,
        payload: { ...refinement, workspace: 'other' } })).statusCode).toBe(403);
      const proposal = {
        case_kind: 'review', rule: 'threshold', count: 10, expected: { review: true },
        required_records: ['review'], required_tools: ['review.read'],
      };
      complete.mockResolvedValueOnce({ text: JSON.stringify(proposal), inputTokens: 1, outputTokens: 1 });
      const refined = await app.inject({ method: 'POST', url: refinementUrl, headers: refinementHeaders,
        payload: refinement });
      expect(refined.statusCode, refined.body).toBe(200);
      expect(refined.json()).toEqual({ proposal, model: 'fixture' });
      expect((await app.inject({ method: 'POST', url: refinementUrl, headers: refinementHeaders,
        payload: refinement })).json()).toEqual(refined.json());
      expect(complete).toHaveBeenCalledTimes(2);

      complete.mockRejectedValueOnce(new DrafterError('Model stopped: MAX_TOKENS'));
      const unavailable = await app.inject({ method: 'POST', url: draftUrl,
        headers: { ...headers, 'idempotency-key': randomUUID() }, payload: draft });
      expect(unavailable.statusCode, unavailable.body).toBe(502);
      expect(unavailable.json()).toMatchObject({ code: 'RULE_DRAFT_UNAVAILABLE', message: 'Model stopped: MAX_TOKENS' });

      const steps = [{ name: 'Explain the review', result_kind: 'write_up' }];
      const point = { step: steps[0]!.name, text: 'Explains why review is required.', quote: clause };
      const judgment = { jdm: null, missing: null, assumptions: [], highlights: [], examples: [], judge_points: [point] };
      const judgeDraft = async (candidate: unknown) => {
        complete.mockResolvedValueOnce({ text: JSON.stringify(candidate), inputTokens: 1, outputTokens: 1 });
        return app.inject({ method: 'POST', url: draftUrl, payload: { ...draft, steps },
          headers: { ...headers, 'idempotency-key': randomUUID() } });
      };
      const judged = await judgeDraft(judgment);
      expect(judged.statusCode, judged.body).toBe(200);
      expect(judged.json()).toEqual({ draft: judgment });
      expect(JSON.parse(complete.mock.lastCall![0].user).steps).toEqual(steps);
      expect((await judgeDraft({ ...judgment, judge_points: [{ ...point, step: 'Unknown step' }] })).statusCode).toBe(422);
      expect((await judgeDraft({ ...judgment, judge_points: [{ ...point, quote: other }] })).statusCode).toBe(422);
      expect((await judgeDraft({ ...judgment, missing: 'A required field is missing.' })).statusCode).toBe(422);

      const sme = await db.smeUser.create({ data: {
        clientId: client.id, displayName: 'Fixture task author', contactEmail: `${randomUUID()}@example.test`,
        identityStatus: 'VERIFIED',
      } });
      const candidate = await db.candidate.create({ data: { clientId: client.id, smeUserId: sme.id, country: 'US' } });
      const task = await db.taskInstance.create({ data: {
        clientId: client.id, projectId: project.id, taskType: 'AUTHORING', assignedToId: candidate.id,
        assignedAt: new Date(), status: 'ACCEPTED',
      } });
      const narrative = 'The step explains that the recorded amount meets the threshold.';
      const batch = {
        batch_id: randomUUID(), kind: 'label', project_id: project.id, task_ids: [task.id],
        exclude_labellers: [], title: 'Label narratives: Rule judgments',
        set: { id: randomUUID(), version: 1, sha256: 'a'.repeat(64) },
        points: [{ id: `p-${jcsSha256(point.text).slice(0, 18)}`, text: point.text }],
        items: [{ item_id: 'n001', narrative, narrative_sha256: jcsSha256(narrative), source_note: 'Fixture narrative' }],
      };
      const delivered = await app.inject({ method: 'POST', url: '/api/v1/integrations/rl-gym/calibration-batches',
        headers: { ...headers, 'idempotency-key': batch.batch_id, 'x-adi-content-sha256': jcsSha256(batch) },
        payload: batch });
      expect(delivered.statusCode, delivered.body).toBe(201);
      expect(delivered.json().assigned_to).toBe(sme.displayName);

      const fixUrl = '/api/v1/integrations/rl-gym/setup-fix-requests';
      const fixHeaders = { ...headers, 'idempotency-key': randomUUID() };
      const fix = {
        export_sha256: digest, workspace: request.workspace, kind: request.kind, field: request.field,
        requested_by: 'Fixture RL Admin', reason: 'Specify the threshold.',
      };
      const created = await app.inject({ method: 'POST', url: fixUrl, headers: fixHeaders, payload: fix });
      expect(created.statusCode, created.body).toBe(201);
      expect((await app.inject({ method: 'POST', url: fixUrl, headers: fixHeaders, payload: fix })).json()).toEqual(created.json());
      const changed = await app.inject({ method: 'POST', url: fixUrl, headers: fixHeaders, payload: { ...fix, reason: 'Different request.' } });
      expect(changed.statusCode).toBe(422);
      expect(changed.json().code).toBe('IDEMPOTENCY_KEY_REUSED');
      expect(await db.ruleStudioSetupFix.findMany({ where: { projectId: project.id } })).toMatchObject([
        { id: created.json().id, requestedBy: 'Fixture RL Admin', reason: fix.reason },
      ]);
      await expect(db.ruleStudioSetupFix.update({ where: { id: created.json().id }, data: { reason: 'Changed' } })).rejects.toThrow(/append-only/);
    } finally {
      await app.close();
    }
  });
});
