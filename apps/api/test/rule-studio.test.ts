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
import { checkRuleSource, clauseText, matchesPolicyQuote, ruleStudioRoutes } from '../src/routes/rule-studio';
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

  it('REQ-I5 D-106 a clause brings its sub-clauses; sibling clauses stay out', () => {
    const sections = [
      { number: '7', text: 'Funding Policy' },
      { number: '7.1', text: 'Hold outbound debits until checks clear.' },
      { number: '7.2', text: 'First funding must be first-party.' },
      { number: '8', text: 'Other policy' },
      { heading: 'Part A', text: 'Before opening, collect at least:' },
      { number: '1', text: 'the name;' },
      { number: '2', text: 'an address.' },
      { heading: 'Part B', text: 'Owners.' },
      { heading: '9. Receipt Rule', text: 'Look up status before sending.' },
      { number: '10', text: 'Regulatory Requirements Rule' },
    ];
    expect(clauseText(sections, '7')).toBe('Funding Policy\n7.1. Hold outbound debits until checks clear.\n7.2. First funding must be first-party.');
    expect(clauseText(sections, 'Part A')).toBe('Before opening, collect at least:\n1. the name;\n2. an address.');
    expect(clauseText(sections, 'part b')).toBe('Owners.');
    expect(clauseText(sections, '9. Receipt Rule')).toBe('Look up status before sending.');
    expect(clauseText([...sections, { number: '3', text: 'a' }, { number: '3', text: 'b' }], '3')).toBe(null);
    const full = clauseText(sections, '7')!;
    const document = { setup: { entries: { rule: { value: { section_or_clause: '7', document: { sections } } } } } };
    expect(checkRuleSource(document, { ...request, text: full, text_sha256: jcsSha256(full) })).toBe(true);
    expect(checkRuleSource(document, { ...request, text: 'Funding Policy', text_sha256: jcsSha256('Funding Policy') })).toBe(false);
  });

  it('REQ-I5 D-96 grounds judge quotes through Markdown and typography changes', () => {
    const policy = 'Review required when:\n* **The reviewer** checks `record_id`\n  against “open”.\n- Keep the result.';
    expect(matchesPolicyQuote(policy, 'The reviewer checks record_id against "open". Keep the result.')).toBe(true);
    expect(matchesPolicyQuote('Use the reviewer’s decision.', 'Use the reviewer\'s decision.')).toBe(true);
    expect(matchesPolicyQuote(policy, 'The reviewer checks record_id against "closed".')).toBe(false);
    expect(matchesPolicyQuote(policy, 'The reviewer checks recordid')).toBe(false);
    expect(matchesPolicyQuote(policy, '` `')).toBe(false);
  });

  it('REQ-I4 REQ-I5 D-100 validates fixed-only drafts and preserves D-88 and D-89 outcomes', async () => {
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
        timeoutMs: 120_000,
        responseJsonSchema: expect.objectContaining({
          properties: expect.objectContaining({
            jdm: expect.objectContaining({ type: ['object', 'null'], required: ['nodes', 'edges'] }),
            judge_points: expect.objectContaining({ items: expect.objectContaining({ required: ['step', 'text', 'quote'] }) }),
          }),
        }),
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
        case_kind: 'review', rule: 'threshold', count: 10, expected: { status: 'satisfied' },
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

      const callsBeforeFailure = complete.mock.calls.length;
      complete.mockRejectedValueOnce(new DrafterError('Gemini call failed (429)'));
      const unavailable = await app.inject({ method: 'POST', url: draftUrl,
        headers: { ...headers, 'idempotency-key': randomUUID() }, payload: draft });
      expect(unavailable.statusCode, unavailable.body).toBe(502);
      expect(unavailable.json()).toMatchObject({ code: 'RULE_DRAFT_UNAVAILABLE', message: 'Gemini call failed (429)' });
      expect(complete).toHaveBeenCalledTimes(callsBeforeFailure + 1);

      const steps = [{ name: 'Explain the review', result_kind: 'write_up' }];
      const point = { step: steps[0]!.name, text: 'Explains why review is required.', quote: clause };
      const judgment = { jdm: null, missing: null, assumptions: [], highlights: [], examples: [], judge_points: [point] };
      const injectJudgment = (idempotencyKey = randomUUID()) => app.inject({
        method: 'POST', url: draftUrl, payload: { ...draft, steps },
        headers: { ...headers, 'idempotency-key': idempotencyKey },
      });
      const mockDraft = (candidate: unknown) => complete.mockResolvedValueOnce({
        text: JSON.stringify(candidate), inputTokens: 1, outputTokens: 1,
      });
      const judgeDraft = async (candidate: unknown) => {
        mockDraft(candidate);
        return injectJudgment();
      };
      const judged = await judgeDraft(judgment);
      expect(judged.statusCode, judged.body).toBe(200);
      expect(judged.json()).toEqual({ draft: judgment });
      expect(JSON.parse(complete.mock.lastCall![0].user).steps).toEqual(steps);
      const decision = {
        ...judgment, judge_points: [],
        jdm: { nodes: [{ type: 'inputNode' }, { type: 'outputNode' }], edges: [] },
        examples: ['below', 'at', 'above'].map((name) => ({ name, input: {}, expected: {} })),
      };
      const modeled = await judgeDraft(decision);
      expect(modeled.statusCode, modeled.body).toBe(200);
      expect(modeled.json().draft).toEqual(decision);
      for (const [candidate, reason] of [
        [{ ...judgment, judge_points: [{ ...point, step: 'Unknown step' }] }, 'Judge point 1: step is not in the supplied procedure.'],
        [{ ...judgment, judge_points: [{ ...point, quote: other }] }, 'Judge point 1: quote not found in the policy.'],
        [{ ...judgment, missing: 'A required field is missing.' }, 'Gemini reply mixed judge points with a decision, missing inputs or examples.'],
        [{ ...judgment, judge_points: [] }, 'Gemini reply contained no decision, judge points or missing inputs.'],
        [{ ...judgment, examples: undefined }, 'Gemini reply has a missing or invalid examples field.'],
      ] as const) {
        const before = complete.mock.calls.length;
        mockDraft(candidate);
        const refused = await judgeDraft(candidate);
        expect(refused.statusCode, refused.body).toBe(422);
        expect(refused.json()).toMatchObject({ code: 'RULE_DRAFT_INVALID', message: reason });
        expect(complete).toHaveBeenCalledTimes(before + 2);
      }

      const beforeRetry = complete.mock.calls.length;
      const retryKey = randomUUID();
      complete.mockResolvedValueOnce({ text: 'Private malformed reply', inputTokens: 1, outputTokens: 1 });
      mockDraft(judgment);
      const recovered = await injectJudgment(retryKey);
      expect(recovered.statusCode, recovered.body).toBe(200);
      expect((await injectJudgment(retryKey)).json()).toEqual(recovered.json());
      expect(complete).toHaveBeenCalledTimes(beforeRetry + 2);
      const audit = await db.auditEvent.findFirst({
        where: { entityId: project.id, action: 'rule_studio.drafted', after: { path: ['retryReason'], equals: 'Gemini reply was not valid JSON.' } },
      });
      expect(audit).not.toBeNull();
      expect(JSON.stringify(audit)).not.toContain('Private malformed reply');

      const beforeInvalid = complete.mock.calls.length;
      for (let attempt = 0; attempt < 2; attempt++) {
        complete.mockResolvedValueOnce({ text: 'Private malformed reply', inputTokens: 1, outputTokens: 1 });
      }
      const invalid = await injectJudgment();
      expect(invalid.statusCode).toBe(422);
      expect(invalid.json()).toMatchObject({ code: 'RULE_DRAFT_INVALID', message: 'Gemini reply was not valid JSON.' });
      expect(invalid.body).not.toContain('Private malformed reply');
      expect(complete).toHaveBeenCalledTimes(beforeInvalid + 2);

      const beforeTimeout = complete.mock.calls.length;
      complete.mockRejectedValueOnce(new DrafterError('Gemini call timed out'))
        .mockRejectedValueOnce(new DrafterError('Gemini call timed out'));
      const timeout = await injectJudgment();
      expect(timeout.statusCode).toBe(502);
      expect(timeout.json()).toMatchObject({ code: 'RULE_DRAFT_UNAVAILABLE', message: 'Gemini timed out after 120 s.' });
      expect(complete).toHaveBeenCalledTimes(beforeTimeout + 2);

      complete.mockRejectedValueOnce(new DrafterError('Gemini call timed out'));
      mockDraft(judgment);
      expect((await injectJudgment()).statusCode).toBe(200);
      expect(complete).toHaveBeenCalledTimes(beforeTimeout + 4);

      const fixed = { ...draft, steps, fixed_only: true, rule_inputs: { rule_review: 'review' },
        fact_shape: { ...draft.fact_shape, rule_review: { review: 'boolean' } },
        rules_to_fix: ['evidence-review'] };
      const injectFixed = (key = randomUUID(), payload = fixed) => app.inject({
        method: 'POST', url: draftUrl, payload, headers: { ...headers, 'idempotency-key': key },
      });
      const missingFacts = [{ fact: 'The completed review date', rule: null },
        { fact: 'Whether the evidence is sufficient', rule: 'evidence-review' }];
      const blocked = { ...judgment, judge_points: undefined, missing_facts: missingFacts };
      mockDraft(judgment);
      mockDraft(blocked);
      const fixedKey = randomUUID();
      const result = await injectFixed(fixedKey);
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json().draft.missing_facts).toEqual(missingFacts);
      expect(JSON.parse(complete.mock.lastCall![0].user).rule_inputs).toEqual(fixed.rule_inputs);
      expect(complete.mock.lastCall![0].system).toContain('Never return judge points');
      expect((await injectFixed(fixedKey)).json()).toEqual(result.json());
      expect((await injectFixed(fixedKey, { ...fixed, rules_to_fix: [] })).json().code).toBe('IDEMPOTENCY_KEY_REUSED');
      mockDraft({ ...decision, judge_points: undefined, jdm: { nodes: [{ type: 'decisionTableNode' }], edges: [] } });
      expect((await injectFixed()).statusCode).toBe(200);
      mockDraft({ ...blocked, missing_facts: [{ fact: 'An external answer', rule: 'unknown-rule' }] });
      mockDraft(decision);
      expect((await injectFixed()).json().code).toBe('RULE_DRAFT_INVALID');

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
