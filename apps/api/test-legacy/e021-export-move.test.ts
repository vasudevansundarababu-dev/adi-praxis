import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Prisma } from '@prisma/client';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { jcs, jcsSha256 } from '../src/anvil/jcs';
import type { TrustedPilotEvidence } from '../src/anvil/pilot-export';
import { rlgymProjectId } from '../src/anvil/rlgym-export';
import { MockGoogleVerifier } from '../src/candidate/google';
import { MockIdentityProvider } from '../src/candidate/identity-provider';
import { MemoryStorage } from '../src/candidate/storage';
import { MemoryEmailSender } from '../src/lib/email';
import { templateVersionHash } from '../src/routes/anvil-templates';
import { HashingEmbeddingProvider } from '../src/tasks/embeddings';
import { CHECKLIST, CHECKLIST_V2 } from '../src/tasks/review-service';
import { V2_SLOT_BRIEF } from '../src/tasks/task-service';
import { taskLabel, v2TaskTitle } from '../src/forge/sourcing';
import { storePack } from '../src/templates/golden-pack-store';
import { formV2Of } from '../src/projects/setup';
import { datasetVersions, taskContextV2, workItemOf } from '../src/projects/task-context';
import { loadUploadedProfiles } from '../src/templates/uploaded-profiles';
import { call, forgeKit } from '../test/forge-helpers';
import { AUTHORSHIP_VERSION, taskProblemsV2 } from '@praxis/shared';
import { createUser, db, idem, login, resetDb, testConfig } from '../test/helpers';
import { e01Output, INDIA_BANK, NEXT_BANK_INDIA, NEXT_BANK_US, US_BANK, i01Output, makeReady, makeReadyUc4, publishV2Template, uc2Pack, uc2Profile, uc4Pack, UC2_CASE_HASHES, UC2_PROFILE_ID, UC4_CASE_HASHES, UC4_PROFILE_ID, type TestBank } from '../test/e021-fixtures';

/**
 * E-021 §3.5 step 6 and "Move to the newer version", E-022's content API (owner approved 30 Nov 2026). Every task is
 * written by an SME and approved by a PM through the same routes the screens use, so the pins and the three envelopes
 * come from the real approval. Mocks only: the RL Gym is a fetch mock; nothing leaves the test. TEST content only.
 */
const SECRET = 'test-identity-secret-32-bytes-long!!';
const RLGYM = 'http://127.0.0.1:8070';
const STUDIO = 'http://127.0.0.1:8071';

describe('E-021: per-project export target, v2 export, content API, move by kind', () => {
  let app: FastifyInstance;
  const google = new MockGoogleVerifier(SECRET);
  let clientId: string;
  let admin: string;
  let pm: string;
  let gymKey: string;
  let gymBlocksPilot = false;
  const calls: { url: string; body: any }[] = [];
  const gymReceipts = new Map<string, { bytes: string; sha256: string }>();
  const studioCoverage = new Map<string, { bytes: string; sha256: string }>();
  const studioEvidence = new Map<string, object>();
  const studioReads: string[] = [];
  let studioProcedureMode: 'available' | 'unavailable' | 'mismatched' = 'available';
  const gymVerdicts = new Map<string, unknown>();
  const fetchMock = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    if (url.startsWith(STUDIO)) {
      if (url.includes('/integrations/authoring/projects/')) {
        expect(init.method).toBe('GET');
        expect(init.headers.Authorization).toBe('Bearer studio-truth-test');
        studioReads.push(url);
        const document = studioEvidence.get(url);
        const hash = new URL(url).searchParams.get('sha256');
        return { status: document ? 200 : 404, headers: new Headers({ 'X-ADI-Content-SHA256': hash ?? '' }), text: async () => JSON.stringify(document ?? { code: 'NOT_FOUND' }) };
      }
      expect(init.headers.Authorization).toBe('Bearer studio-test-read');
      studioReads.push(url);
      if (init.method === 'POST' && url.endsWith('/procedure-validations')) {
        const { rows, rows_sha256 } = JSON.parse(init.body!);
        expect(jcsSha256(rows)).toBe(rows_sha256);
        const bundle_sha256 = new URL(url).pathname.split('/').at(-2)!;
        if (studioProcedureMode === 'unavailable') return { status: 503, text: async () => '{}' };
        const validatedRows = studioProcedureMode === 'mismatched' ? '1'.repeat(64) : rows_sha256;
        const identity = { bundle_sha256, rows_sha256: validatedRows, issues: [] };
        return { status: 200, text: async () => JSON.stringify({ issues: [], receipt: { bundle_sha256, rows_sha256: validatedRows, receipt_sha256: jcsSha256(identity) } }) };
      }
      expect(init.method).toBe('GET');
      if (url.endsWith('/coverage-rows')) {
        const fixture = studioCoverage.get(url);
        return { status: fixture ? 200 : 404, headers: new Headers({ 'X-ADI-Content-SHA256': fixture?.sha256 ?? '' }), text: async () => fixture?.bytes ?? '' };
      }
      const evidence = studioEvidence.get(url);
      return { status: evidence ? 200 : 404, text: async () => JSON.stringify(evidence ?? { code: 'NOT_FOUND' }) };
    }
    if (init.method === 'GET' && url.endsWith('/receipt')) {
      expect(init.headers.Authorization).toBe('Bearer test-rlgym-forge-key');
      const result = gymReceipts.get(url);
      return { status: result ? 200 : 404, headers: new Headers({ 'X-ADI-Content-SHA256': result?.sha256 ?? '' }), text: async () => result?.bytes ?? '' };
    }
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    const pilot = body?.pilot_protocol ? { pilot_preparation: gymBlocksPilot ? { status: 'blocked', message: 'Fixture temporarily unavailable.' } : { status: 'prepared', suite_version_id: 'suite-v1' } } : {};
    return { status: 201, text: async () => JSON.stringify({ data: { export_id: 'x', received: 1, blocked: [], ...pilot }, meta: { request_id: 'req-1' } }) };
  };
  const { source, signIn, assign, setFlow } = forgeKit(() => ({ app, pm, admin }), google);
  const post = (cookie: string, url: string, payload: object = {}) => call(app, 'POST', cookie, url, payload);
  const get = (cookie: string, url: string) => call(app, 'GET', cookie, url);
  const asGym = (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { authorization: `Bearer ${gymKey}` } });

  beforeAll(async () => {
    app = await buildApp({
      config: testConfig({ ANVIL_CREDENTIAL_NOT_AFTER: new Date(Date.now() + 60 * 86_400_000).toISOString(), RLGYM_API_URL: RLGYM, RLGYM_WORKSPACE: 'adi-labs-research', RLGYM_WORKSPACES: 'it-e2e-d84cdd91', RLGYM_FORGE_CLIENT_KEY: 'test-rlgym-forge-key', STUDIO_API_URL: STUDIO, STUDIO_INBOX_KEY: 'studio-test-read', STUDIO_AUTHORING_TRUTH_KEY: 'studio-truth-test' }),
      db,
      pingRedis: async () => true,
      google,
      identity: new MockIdentityProvider(SECRET, 'http://candidate.test'),
      resolveClientId: async () => clientId,
      storage: new MemoryStorage(),
      email: new MemoryEmailSender(),
      embeddings: new HashingEmbeddingProvider(),
      outboundFetch: fetchMock,
      v3RunReviewClient: { readVerdict: async ({ runId, sha256 }) => gymVerdicts.get(`${runId}:${sha256}`) },
    });
  });
  beforeEach(async () => {
    await resetDb();
    calls.length = 0;
    studioReads.length = 0;
    studioEvidence.clear();
    studioCoverage.clear();
    gymVerdicts.clear();
    gymReceipts.clear();
    gymBlocksPilot = false;
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-123', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    admin = await login(app, 'admin@test.local', 'admin-password-123');
    pm = await login(app, (await createUser(clientId, ['PM'])).email);
    gymKey = (await post(admin, '/api-clients', { name: 'RL Gym (TEST)', kind: 'ANVIL' })).json().key;
    await setFlow(true);
  });
  afterAll(async () => app.close());

  /** The UC2 v2 template, published and qualified by the RL Gym (its receipt), as the RL Gym would. */
  async function qualifiedTemplate() {
    return qualify(await publishV2Template(app, admin), 1);
  }
  /** The RL Gym's qualification receipt for a published template version (its activation `rlgymVersion`). */
  async function qualify(templateId: string, rlgymVersion: number, gymTemplateId = 'tpl_aml_uc2_test') {
    const t = await db.template.findUniqueOrThrow({ where: { id: templateId } });
    const gymPost = await app.inject({ method: 'POST', url: '/api/v1/integrations/anvil/templates/qualifications', headers: { authorization: `Bearer ${gymKey}`, ...idem() }, payload: { template_id: t.lineageId, version: t.version, template_version_hash: templateVersionHash(t), status: 'QUALIFIED', receipt_id: `tq-${randomUUID().slice(0, 12)}`, receipt: { rlgym_template_id: gymTemplateId, rlgym_template_version: rlgymVersion, spec_sha256: (rlgymVersion === 1 ? 'c' : 'd').repeat(64) } } });
    expect(gymPost.statusCode, gymPost.body).toBeLessThan(300);
    return t;
  }

  /** A submitted TEST project on the template, its setup finished (by default for one bank, as UC2's PM would). */
  async function readyProject(templateId: string, bank: TestBank = US_BANK, name = `TEST UC2 ${bank.profile.entity} ${randomUUID().slice(0, 6)}`, setup: (pid: string) => Promise<void> = (id) => makeReady(app, pm, id, bank)) {
    const jd = (await post(pm, '/job-descriptions', { title: 'AML investigator (TEST)', responsibilities: 'Author TEST tasks.', skills: ['AML investigations'], wagePerTask: 40, wageCurrency: 'GBP', locationType: 'REMOTE' })).json();
    const created = await post(pm, '/projects', { testOnly: true, authoringExperience: 'CLASSIC', reviewRoute: 'SME_PM', templateId, name, taskMode: 'AUTHORING', distinctTarget: 2, maxPerExpert: 2, tptMinutes: 60, startDate: '2026-12-01', endDate: '2026-12-02', jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['GB'], required: true }] });
    expect(created.statusCode, created.body).toBe(201);
    const pid = created.json().id as string;
    // D-161: made a test project on the New project screen's route, not by a script.
    expect(created.json().testOnly).toBe(true);
    expect((await post(pm, `/projects/${pid}/submit`)).statusCode).toBe(200);
    await setup(pid);
    return pid;
  }

  /** An SME writes the task and submits it; the PM approves it through the review route, as on screen. */
  async function authorAndApprove(pid: string, output: Record<string, unknown> = i01Output(),
    beforeSubmit?: (taskId: string, candidateCookie: string) => Promise<void>) {
    const task = (await db.taskInstance.findMany({ where: { projectId: pid, assignedToId: null }, orderBy: { id: 'asc' } }))[0]!;
    const mail = `${randomUUID().slice(0, 8)}@gmail.test`;
    const s = await source(pid, 'SME', { email: mail });
    expect((await assign(pid, s.id, task.id)).statusCode).toBe(200);
    const sme = (await signIn(mail)).cookie;
    expect((await post(sme, `/me/tasks/${task.id}/conversation/consent`, { version: AUTHORSHIP_VERSION, accepted: true })).statusCode).toBe(200);
    const rev0 = (await get(sme, `/me/tasks/${task.id}`)).json().revision;
    const saved = await call(app, 'PUT', sme, `/me/tasks/${task.id}`, { output, expectedRevision: rev0, activeSecondsDelta: 5 });
    expect(saved.statusCode, saved.body).toBe(200);
    await beforeSubmit?.(task.id, sme);
    const rev = (await get(sme, `/me/tasks/${task.id}`)).json().revision;
    expect((await post(sme, `/me/tasks/${task.id}/conversation/review`, { expectedRevision: rev, ownWork: true, noExternalLlm: true, authorisedSources: true, resolutions: [] })).statusCode).toBe(200);
    const sub = await post(sme, `/me/tasks/${task.id}/submit`, { expectedRevision: rev, flagExplanations: {}, syntheticDeclaration: true });
    expect(sub.statusCode, sub.body).toBe(200);
    await approve(pid, task.id);
    const record = await db.approvedTaskRecord.findFirstOrThrow({ where: { taskInstanceId: task.id }, orderBy: { seq: 'desc' } });
    return { taskId: task.id, record };
  }

  /** The PM's decision on the task's current submission (the console's Approve). */
  async function approve(pid: string, taskId: string) {
    const view = (await get(pm, `/projects/${pid}/forge-tasks/${taskId}`)).json();
    const res = await post(pm, `/projects/${pid}/tasks/${taskId}/decision`, { decision: 'APPROVE', expectedVersion: view.expectedVersion, expectedRevision: view.expectedRevision, notes: 'REHEARSAL (TEST)', checklist: Object.fromEntries(((view.checklist ?? []) as { key: string }[]).map((c) => [c.key, true])) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status, res.body).toBe('ACCEPTED');
  }

  async function exportableProject() {
    const template = await qualifiedTemplate();
    const pid = await readyProject(template.id);
    const { taskId, record } = await authorAndApprove(pid);
    return { pid, template, taskId, record };
  }

  it('freezes staff coverage at approval and issues diagnostics only in the private v2 rubric', async () => {
    const t = await qualifiedTemplate();
    const pid = await readyProject(t.id);
    const output = i01Output();
    const caseId = (output as { sections: { cases: { cases: { caseId: string }[] } } }).sections.cases.cases[0]!.caseId;
    const check = { id: 'diag-handoff-proof', text: 'Verify the synthetic handoff receipt.', grader: { kind: 'state' } };
    const skillTags = { C2: 'tool_calling', CF2: 'instruction_following', C3: 'decisioning', CF1: 'safety' };
    const coverage = {
      schema_id: 'praxis.benchmark-coverage.v1',
      diagnostic_checks: [check],
      skill_tags: skillTags,
      studio_defaults: {
        schema: 'benchmark-coverage-defaults.v1',
        template: { id: 'fixture-template', version: 1, sha256: 'b'.repeat(64) },
        steps: [{ id: 'receipt', source_ref: 'TEST-SOP', proofs: [{ id: 'proof', evidence_capabilities: ['metric-observation-v1'] }] }],
      },
      steps: [{ id: 'receipt', label: 'Verify handoff receipt' }],
      cases: [{
        case_id: caseId,
        completion: { kind: 'handoff-confirmed', source: 'receipt', check: { criterion: check.id, block: `${check.id}:state` } },
        workflow_steps: [{ id: 'receipt', applicable: true, check: { criterion: check.id }, ordering_check: { criterion: 'CF1', block: 'CF1:trace' } }],
      }],
    };
    const { taskId, record } = await authorAndApprove(pid, output, async (id, sme) => {
      const path = `/projects/${pid}/tasks/${id}/benchmark-coverage`;
      expect((await get(sme, path)).statusCode).toBeGreaterThanOrEqual(400);
      const otherPm = await login(app, (await createUser(clientId, ['PM'])).email);
      expect((await get(otherPm, path)).statusCode).toBe(404);
      const invalid = await call(app, 'PUT', pm, path, { expectedVersion: 0, coverage: {
        ...coverage, skill_tags: { ...skillTags, 'unknown-check': 'reasoning' },
      } });
      expect(invalid.statusCode, invalid.body).toBe(422);
      const unknownOrder = await call(app, 'PUT', pm, path, { expectedVersion: 0, coverage: {
        ...coverage, cases: [{ ...coverage.cases[0], workflow_steps: [
          { ...coverage.cases[0]!.workflow_steps[0]!, ordering_check: { criterion: 'unknown-check' } },
        ] }],
      } });
      expect(unknownOrder.statusCode, unknownOrder.body).toBe(422);
      const first = await call(app, 'PUT', pm, path, { expectedVersion: 0, coverage });
      expect(first.statusCode, first.body).toBe(200);
      expect(first.json().version).toBe(1);
      expect((await call(app, 'PUT', pm, path, { expectedVersion: 0, coverage })).statusCode).toBe(409);
      expect((await call(app, 'PUT', pm, path, { expectedVersion: 1, coverage })).json().version).toBe(1);
    });
    const path = `/projects/${pid}/tasks/${taskId}/benchmark-coverage`;
    expect((await call(app, 'PUT', pm, path, { expectedVersion: 1, coverage })).statusCode).toBe(409);
    const exported = await get(pm, `${path}/approved`);
    expect(exported.statusCode, exported.body).toBe(200);
    expect(exported.headers['x-content-sha256']).toBe(createHash('sha256').update(exported.rawPayload).digest('hex'));
    const frozen = exported.json();
    expect(frozen).toMatchObject({ approved_record_id: record.id, task_revision: 1 });
    expect(frozen.bindings.steps[0]).toMatchObject({ source: 'TEST-SOP', prerequisites: [] });
    expect((await post(pm, `${path}/protocol`, { scope: 'pilot', environment_version: 'wrong@1', studio_evidence_sha256: 'a'.repeat(64) })).statusCode).toBe(422);
    const protocol = await post(pm, `${path}/protocol`, { scope: 'pilot', environment_version: frozen.environment_version, studio_evidence_sha256: 'a'.repeat(64) });
    expect(protocol.statusCode, protocol.body).toBe(200);
    expect(protocol.json()).toMatchObject({
      schema_id: 'rlgym.enterprise-metrics.v1',
      authoring_coverage_sha256: exported.headers['x-content-sha256'],
      cases: [{ case_id: caseId, task_id: taskId, revision: 1, completion: { source: 'receipt' }, workflow_steps: [{ label: 'Verify handoff receipt', ordering_check: { criterion: 'CF1', block: 'CF1:trace' } }] }],
    });
    expect(frozen.bindings.skill_tags).toEqual(skillTags);
    expect(protocol.json()).not.toHaveProperty('skill_tags');
    const rubric = (await asGym(`/content/rubric/${taskId}.rubric/versions/1`)).json().body;
    const baselineProject = await readyProject(t.id);
    const { taskId: baselineId, record: baselineRecord } = await authorAndApprove(baselineProject);
    expect(await db.benchmarkCoverageDraft.findUnique({ where: { taskId } })).toMatchObject({ clientId });
    expect(await db.benchmarkCoverageApproval.findUnique({ where: { recordId: record.id } })).toMatchObject({ clientId });
    const otherClient = await db.client.create({ data: { name: 'Coverage tenant control' } });
    await expect(db.benchmarkCoverageDraft.create({
      data: { taskId: baselineId, clientId: otherClient.id, version: 1, content: {} },
    })).rejects.toMatchObject({ code: 'P2003' });
    await expect(db.benchmarkCoverageApproval.create({
      data: { recordId: baselineRecord.id, clientId: otherClient.id, content: {}, sha256: 'b'.repeat(64) },
    })).rejects.toMatchObject({ code: 'P2003' });
    const baseline = (await asGym(`/content/rubric/${baselineId}.rubric/versions/1`)).json().body;
    const { diagnostic_checks: _, criteria, critical_failures, ...rest } = rubric;
    expect({ ...rest, criteria: criteria.map(({ skill: _skill, ...row }: Record<string, unknown>) => row),
      critical_failures: critical_failures.map(({ skill: _skill, ...row }: Record<string, unknown>) => row) }).toEqual(baseline);
    expect(Object.fromEntries([...criteria, ...critical_failures].filter((row: { skill?: string }) => row.skill).map(
      (row: { criterion_id?: string; id?: string; skill: string }) => [row.criterion_id ?? row.id, row.skill],
    ))).toEqual(skillTags);
    expect(rubric.pass_mark).toBe(75);
    expect(rubric.diagnostic_checks).toEqual([check]);
    expect(rubric.criteria.map((criterion: { criterion_id: string }) => criterion.criterion_id)).not.toContain(check.id);
    const actor = await asGym(`/content/task/${taskId}/versions/1`);
    expect(actor.body).not.toContain(check.id);
    expect(actor.body).not.toContain('tool_calling');
    expect(actor.body).not.toContain('Verify handoff receipt');
    await expect(db.$executeRaw`UPDATE "BenchmarkCoverageApproval" SET "sha256" = ${'b'.repeat(64)} WHERE "record_id" = ${record.id}::uuid`).rejects.toThrow();
  });

  it('REQ-I5 pulls a Studio pilot reference by hash before recording it for export', async () => {
    const t = await qualifiedTemplate();
    const pid = await readyProject(t.id);
    const output = i01Output();
    const original = output.sections.cases.cases[0]!;
    const cases = ['I01-01', 'I01-02', 'I01-03', 'I01-04', 'I01-05', 'I01-06', 'I01-07', 'I01-08'];
    output.sections.cases.cases = cases.map((caseId) => ({ ...original, caseId }));
    const { taskId } = await authorAndApprove(pid, output, async (id) => {
      const response = await call(app, 'PUT', pm, `/projects/${pid}/tasks/${id}/benchmark-coverage`, {
        expectedVersion: 0, coverage: { schema_id: 'praxis.benchmark-coverage.v1', cases: cases.map((case_id) => ({ case_id, first_action: true })) },
      });
      expect(response.statusCode, response.body).toBe(200);
    });
    const path = `/projects/${pid}/rlgym-exports`;
    expect((await post(pm, path)).statusCode).toBe(201);
    expect(calls[0]!.body).not.toHaveProperty('pilot_protocol');
    const first = calls[0]!.body.tasks[0];
    const { environment, dataset } = first.pins;
    const manifest = await db.studioDatasetVersion.findFirstOrThrow({ where: { clientId, alias: dataset.alias, version: dataset.version } });
    const evidence: TrustedPilotEvidence = {
      project_id: pid, task_id: taskId, environment_version: `${environment.id}@${environment.version}`,
      environment_spec_sha256: 'a'.repeat(64), image_digest: `sha256:${'b'.repeat(64)}`,
      dataset: { ...dataset, manifest_sha256: manifest.sha256 }, studio_evidence_sha256: 'c'.repeat(64),
      cases: first.task_cases.body.cases.map((row: { case_id: string; case_ref: { case_id: string; sha256: string }; script: unknown }) => ({
        case_id: row.case_id, fixture_case_id: row.case_ref.case_id, sha256: row.case_ref.sha256, script_sha256: jcsSha256(row.script),
      })),
    };
    const endpoint = `/api/v1/integrations/studio/projects/${pid}/pilot-evidence`;
    const payload = { sha256: jcsSha256(evidence), source_evidence_id: 'fixture-evidence-1' };
    const studioUrl = (ref: typeof payload) => `${STUDIO}/api/v1/pilot-evidence/${ref.sha256}?source_evidence_id=${ref.source_evidence_id}`;
    const headers = { authorization: `Bearer ${gymKey}`, ...idem() };
    const pushed = await app.inject({ method: 'POST', url: endpoint, headers, payload: { ...payload, evidence } });
    expect(pushed.statusCode, pushed.body).toBe(400);
    expect(studioReads).toEqual([]);
    const badRef = { ...payload, sha256: '0'.repeat(64) };
    studioEvidence.set(studioUrl(badRef), evidence);
    const rejected = await app.inject({ method: 'POST', url: endpoint, headers, payload: badRef });
    expect(rejected.statusCode, rejected.body).toBe(422);
    expect(rejected.json().error).toBe('PILOT_EVIDENCE_MISMATCH');
    studioEvidence.set(studioUrl(payload), evidence);
    const handoff = await app.inject({ method: 'POST', url: endpoint, headers, payload });
    expect(handoff.statusCode, handoff.body).toBe(201);
    expect(handoff.json()).toMatchObject({ sha256: payload.sha256 });
    const replay = await app.inject({ method: 'POST', url: endpoint, headers, payload });
    expect(replay.statusCode, replay.body).toBe(201);
    expect(replay.json()).toEqual(handoff.json());
    expect(studioReads).toEqual([studioUrl(badRef), studioUrl(payload)]);
    expect(await db.benchmarkPilotEvidence.count({ where: { projectId: pid } })).toBe(1);
    await expect(db.benchmarkPilotEvidence.delete({ where: { id: handoff.json().id } })).rejects.toThrow(/append.only/i);
    gymBlocksPilot = true;
    const firstAttempt = await post(pm, path);
    expect(firstAttempt.json()).toMatchObject({ outcome: 'received', receipt: { pilotPreparation: { status: 'blocked' } } });
    gymBlocksPilot = false;
    const response = await post(pm, path);
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).toMatchObject({ outcome: 'received', receipt: { pilotPreparation: { status: 'prepared', suite_version_id: 'suite-v1' } } });
    const { export_sha256, ...wire } = calls[2]!.body;
    expect(calls[2]!.body.export_id).not.toBe(calls[1]!.body.export_id);
    expect(calls[2]!.body.pilot_protocol).toEqual(calls[1]!.body.pilot_protocol);
    expect(export_sha256).toBe(jcsSha256(wire));
    expect(wire.tasks[0]).toEqual(first);
    const coverage = await get(pm, `/projects/${pid}/tasks/${taskId}/benchmark-coverage/approved`);
    expect(wire.pilot_protocol).toMatchObject({
      scope: 'pilot', authoring_coverage_sha256: coverage.headers['x-content-sha256'], studio_evidence_sha256: 'c'.repeat(64),
      cases: cases.map((case_id) => ({ case_id, task_id: taskId, revision: 1, first_action: true })),
    });
    await post(pm, path);
    expect(calls[3]!.body).toEqual(calls[2]!.body);
    const reversed = { ...evidence, cases: [...evidence.cases].reverse() };
    const reversedRef = { sha256: jcsSha256(reversed), source_evidence_id: 'fixture-evidence-2' };
    studioEvidence.set(studioUrl(reversedRef), reversed);
    const mismatch = await app.inject({
      method: 'POST', url: endpoint, headers: { authorization: `Bearer ${gymKey}`, ...idem() },
      payload: reversedRef,
    });
    expect(mismatch.statusCode, mismatch.body).toBe(201);
    const blocked = await post(pm, path);
    expect(blocked.json()).toMatchObject({ outcome: 'received', receipt: { pilotPreparation: { status: 'blocked' } } });
    expect(calls[4]!.body).not.toHaveProperty('pilot_protocol');
    expect(calls[4]!.body.export_id).not.toBe(wire.export_id);
  });

  it('REQ-I5 records only explicit SME sign-off of a pinned immutable submission', async () => {
    const template = await qualifiedTemplate();
    const projectId = await readyProject(template.id);
    let smeCookie = '';
    const { taskId } = await authorAndApprove(projectId, i01Output(), async (_task, candidateCookie) => {
      smeCookie = candidateCookie;
    });
    const bundleSha256 = jcsSha256({ fixture: 'signoff-bundle' });
    await db.studioTemplateRelease.create({
      data: {
        clientId, templateId: template.id, studioTemplateVersionId: randomUUID(), templateKey: 'aml-uc2', templateVersion: '3.1',
        templateSha256: jcsSha256({ fixture: 'spec' }), bundleSha256, metricProtocolSha256: jcsSha256({ fixture: 'protocol' }),
      },
    });
    const procedure = {
      title: 'Fixture screening', scenario: 'Synthetic screening workflow',
      type_sections: [{ type: 'screening', recognise: 'A screening alert', decision_rule: 'Use the reviewed alert procedure.' }],
      procedure_rows: [{ check: 'review', clause: 'P-1', needs_first: [], result_type: 'decision' }],
      human_reviews: [{ role: 'reviewer', before_action: 'close', evidence_package: ['alert-id'] }],
      coverage: ['screening-false-positive'],
    };
    await db.taskSubmission.create({ data: { clientId, taskInstanceId: taskId, version: 2, output: { bundle_sha256: bundleSha256, authored: procedure } } });
    const path = `/me/tasks/${taskId}/signoffs`;
    const read = (scope: string, project = projectId) => asGym(`/integrations/studio/signoffs?bundle_sha256=${bundleSha256}&scope=${scope}&project_id=${project}`);
    const body = { scope: 'procedure', bundle_sha256: bundleSha256, submission_version: 2, attest: true };
    expect((await read('procedure')).statusCode).toBe(404);
    expect((await post(admin, path, body)).statusCode).toBeGreaterThanOrEqual(400);
    const stale = await post(smeCookie, path, { ...body, submission_version: 1 });
    expect(stale.json().error).toBe('SME_SIGNOFF_SUBMISSION_MISMATCH');
    expect((await post(smeCookie, path, { ...body, attest: false })).statusCode).toBe(400);
    const unpinnedCoverage = await post(smeCookie, path, { ...body, scope: 'coverage_attestation' });
    expect(unpinnedCoverage.statusCode).toBe(409);
    expect(unpinnedCoverage.json().error).toBe('SME_SIGNOFF_COVERAGE_UNVERIFIED');
    const signed = await post(smeCookie, path, body);
    expect(signed.statusCode, signed.body).toBe(201);
    const { sha256, ...identity } = signed.json();
    expect(sha256).toBe(jcsSha256(identity));
    expect(identity).toMatchObject({ signer_role: 'SME', scope: 'procedure', bundle_sha256: bundleSha256 });
    const receipt = await read('procedure');
    expect(receipt.statusCode, receipt.body).toBe(200);
    expect(receipt.headers['x-signoff-sha256']).toBe(sha256);
    expect(receipt.json()).toEqual(signed.json());
    expect((await read('coverage_attestation')).statusCode).toBe(404);
    expect((await read('procedure', randomUUID())).statusCode).toBe(404);
    const repeat = await post(smeCookie, path, body);
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.json()).toEqual(signed.json());
    expect(await db.benchmarkSmeSignoff.count({ where: { taskId } })).toBe(1);
    await expect(db.benchmarkSmeSignoff.delete({ where: { id: identity.signoff_id } })).rejects.toThrow(/append.only/i);
  });

  it.each(['aml-uc1', 'aml-uc2', 'aml-uc3', 'aml-uc4', 'kyc-k1', 'kyc-k2', 'kyc-k3', 'kyc-k4'])(
  'REQ-R5 REQ-I5 REQ-E5 REQ-B3 %s binds the qualified Studio dataset through the ordinary task and export flow', async (family) => {
    const existing = await qualifiedTemplate();
    const seedProject = await readyProject(existing.id);
    const openTask = await db.taskInstance.findFirstOrThrow({ where: { projectId: seedProject } });
    const email = `${randomUUID().slice(0, 8)}@gmail.test`;
    const person = await source(seedProject, 'SME', { email });
    expect((await assign(seedProject, person.id, openTask.id)).statusCode).toBe(200);
    const sme = await signIn(email);

    const template = { key: family, version: 3, sha256: jcsSha256({ fixture: 'v3-spec', family }) };
    const unsigned = { template, compiler_version: 'fixture', release_gate_results: [] };
    const bundle_sha256 = jcsSha256(unsigned);
    const protocol = { schema_id: 'rlgym.enterprise-metrics.v1', studio_evidence_sha256: bundle_sha256 };
    const metric_protocol_ref = { sha256: jcsSha256(protocol) };
    const ref = { template_version_id: randomUUID(), bundle_sha256, metric_protocol_ref };
    const contentRoot = `${STUDIO}/api/v1/compiled-bundles/${bundle_sha256}`;
    studioEvidence.set(contentRoot, { ...unsigned, metric_protocol_ref });
    studioEvidence.set(`${STUDIO}/api/v1/metric-protocols/${metric_protocol_ref.sha256}`, protocol);
    studioEvidence.set(`${contentRoot}/authoring-view`, {
      bundle_sha256, common: [{ id: 'triage', text: 'Confirm what triggered the alert.' }],
      types: ['screening'], output: [{ name: 'decision', description: 'Report the disposition.' }],
    });
    const projection = { bundle_sha256, rows: [
      { coverage_row_id: 'screening', label: 'Approved synthetic screening', type_section_key: 'screening', check_ids: ['find-evidence'], approval_status: 'approved', approval_revision: 1 },
    ] };
    const coverageSha256 = jcsSha256(projection);
    const coverageURL = `${contentRoot}/coverage-rows`;
    studioCoverage.set(coverageURL, { bytes: jcs(projection), sha256: '0'.repeat(64) });
    const created = await post(admin, '/projects', {
      name: 'V3 SME review', review_only: { ...ref, sme_user_ids: [sme.smeUserId], reason: 'Approve the assigned SME for the review scope.' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const project = created.json();
    expect(project.benchmark_binding.state).toBe('review_only');
    const task = await db.taskInstance.findFirstOrThrow({ where: { projectId: project.id } });
    const path = `/me/tasks/${task.id}`;
    const view = await get(sme.cookie, path);
    expect(view.statusCode, view.body).toBe(200);
    expect(view.json()).toMatchObject({ studioV3: true, studio: { review_only: true, releaseView: { types: ['screening'] }, coverage: null } });
    const withDraft = { ...projection, rows: [{ ...projection.rows[0], approval_status: 'draft' }] };
    studioCoverage.set(coverageURL, { bytes: jcs(withDraft), sha256: jcsSha256(withDraft) });
    expect((await get(sme.cookie, path)).json().studio.coverage).toBeNull();
    const wrongBundle = { ...projection, bundle_sha256: '1'.repeat(64) };
    studioCoverage.set(coverageURL, { bytes: jcs(wrongBundle), sha256: jcsSha256(wrongBundle) });
    expect((await get(sme.cookie, path)).json().studio.coverage).toBeNull();
    studioCoverage.set(coverageURL, { bytes: jcs(projection), sha256: coverageSha256 });
    expect((await get(sme.cookie, path)).json().studio.coverage).toEqual({ ...projection, sha256: coverageSha256 });
    expect((await post(sme.cookie, `${path}/conversation/consent`, { version: AUTHORSHIP_VERSION, accepted: true })).statusCode).toBe(200);
    const authored = {
      title: 'Synthetic screening review', scenario: 'An internal fixture alert is waiting for review.',
      type_sections: [{ type: 'screening', recognise: 'A screening alert with a source.', decision_rule: 'Check the evidence before deciding.' }],
      procedure_rows: [{ check: 'find-evidence', clause: 'P-1', needs_first: [], result_type: 'decision' }],
      human_reviews: [],
      coverage: ['screening'],
    };
    const barred = await call(app, 'PUT', sme.cookie, path, { expectedRevision: task.revision, output: { ...authored, rubric: {} } });
    expect(barred.statusCode, barred.body).toBe(422);
    const invalid = await call(app, 'PUT', sme.cookie, path, { expectedRevision: task.revision, output: { ...authored, coverage: ['draft-only'] } });
    expect(invalid.statusCode, invalid.body).toBe(200);
    expect((await post(sme.cookie, `${path}/check`)).json()).toMatchObject({ valid: false, studioIssues: [{ path: 'coverage', blocking: true }] });
    const saved = await call(app, 'PUT', sme.cookie, path, { expectedRevision: invalid.json().revision, output: authored });
    expect(saved.statusCode, saved.body).toBe(200);
    if (family === 'aml-uc1') {
      const request = { expectedRevision: saved.json().revision, syntheticDeclaration: true };
      try {
        studioProcedureMode = 'unavailable';
        const localChecks = await post(sme.cookie, `${path}/check`);
        expect(localChecks.statusCode, localChecks.body).toBe(200);
        expect(localChecks.json()).toMatchObject({
          valid: false, coverageSha256: null,
          studioIssues: [{ path: 'procedure_rows', message: 'Local procedure checks passed. Studio validation for this bundle is unavailable.', blocking: true }],
        });
        const blocked = await post(sme.cookie, `${path}/submit`, request);
        expect(blocked.statusCode, blocked.body).toBe(422);
        expect(blocked.json().error).toBe('STUDIO_COMPILE_BLOCKED');
        expect(await db.taskSubmission.count({ where: { taskInstanceId: task.id } })).toBe(0);
        studioProcedureMode = 'mismatched';
        const mismatched = await post(sme.cookie, `${path}/check`);
        expect(mismatched.statusCode, mismatched.body).toBe(502);
        expect(mismatched.json().error).toBe('STUDIO_COMPILE_MISMATCH');
      } finally {
        studioProcedureMode = 'available';
      }
    }
    expect((await post(sme.cookie, `${path}/check`)).json()).toMatchObject({ valid: true, studioIssues: [], coverageSha256 });
    const submitted = await post(sme.cookie, `${path}/submit`, { expectedRevision: saved.json().revision, syntheticDeclaration: true });
    expect(submitted.statusCode, submitted.body).toBe(200);
    expect(submitted.json().coverageRowsSha256).toBe(coverageSha256);
    expect((await get(sme.cookie, path)).json().submittedCoverageSha256).toBe(coverageSha256);
    const signed = await post(sme.cookie, `${path}/signoffs`, { bundle_sha256, scope: 'procedure', submission_version: submitted.json().version, attest: true });
    expect(signed.statusCode, signed.body).toBe(201);
    expect((await get(sme.cookie, path)).json()).toMatchObject({ submissionVersion: submitted.json().version, signedScopes: ['procedure'] });

    const integrationPost = (url: string, payload: object) =>
      app.inject({ method: 'POST', url: `/api/v1/integrations/anvil/templates${url}`, headers: { authorization: `Bearer ${gymKey}`, ...idem() }, payload });
    const registered = await integrationPost('/proposals', ref);
    expect(registered.statusCode, registered.body).toBe(201);
    expect(registered.json().data.template_version_id).toBe(project.templateId);
    const { template_id, version } = registered.json().data;
    const qualified = await integrationPost('/qualifications', {
      template_id, version, template_version_hash: template.sha256, status: 'QUALIFIED', receipt_id: 'fixture-v3-approval', receipt: { bundle_sha256 },
    });
    expect(qualified.statusCode, qualified.body).toBe(201);
    const rebound = await get(admin, `/projects/${project.id}`);
    expect(rebound.json()).toMatchObject({ id: project.id, benchmark_binding: { state: 'qualified', bundle_sha256 } });
    const history = await get(admin, `/projects/${project.id}/setup/review-bindings`);
    expect(history.json().items.map((event: { state: string }) => event.state)).toEqual(['review_only', 'qualified']);
    expect(await db.benchmarkSmeSignoff.count({ where: { projectId: project.id } })).toBe(1);
    const coverage = await post(sme.cookie, `${path}/signoffs`, { bundle_sha256, scope: 'coverage_attestation', submission_version: submitted.json().version, attest: true });
    expect(coverage.statusCode, coverage.body).toBe(201);
    const exportPath = `/projects/${project.id}/rlgym-exports`;
    const owner = await db.user.findFirstOrThrow({ where: { clientId, email: 'admin@test.local' } });
    await db.project.update({ where: { id: project.id }, data: { status: 'IN_PROGRESS' } });
    const missing = await post(admin, exportPath);
    expect(missing.statusCode, missing.body).toBe(409);
    expect(missing.body).toContain('project values');

    const values = { reviewer_roles: ['SME'] };
    await db.projectValuesRevision.create({ data: {
      clientId, projectId: project.id, templateId: project.templateId, revision: 1, sha256: jcsSha256(values),
      values, unmapped: [], requirementsSha256: jcsSha256({}), sources: [], proposerId: owner.id, proposedBy: 'admin',
      approval: { create: { clientId, approvedById: owner.id } },
    } });
    const policy = { export: { project_id: project.id, library_revision: 1 }, rules: [{ rule_id: 'P-1' }] };
    await db.policyLibraryExport.create({ data: {
      clientId, projectId: project.id, revision: 1, exportId: randomUUID(), contentSha256: jcsSha256(policy.rules),
      bytes: jcs(policy), bytesSha256: jcsSha256(policy), rules: 1, versions: 1, createdById: owner.id, publishedRole: 'ADMIN',
    } });
    const datasetBody = { case_ids: [`${family}-fixture-case`] };
    const dataset = { alias: `v3-test-fixture-${family}`, version: 3, sha256: jcsSha256(datasetBody) };
    const delivered = await app.inject({ method: 'POST', url: '/api/v1/integrations/studio/dataset-versions',
      headers: { authorization: `Bearer ${gymKey}`, ...idem() },
      payload: { schema_version: 'adi.content.v1', content_type: 'dataset_version', id: dataset.alias, version: String(dataset.version),
        sha256: dataset.sha256, owner_app: 'studio', approval: { state: 'approved' }, body: datasetBody },
    });
    expect(delivered.statusCode, delivered.body).toBe(201);

    const release_sha256 = jcsSha256({ bundle_sha256, fixture: 'qualified studio release' });
    const sourcePath = `${STUDIO}/api/v1/releases/${release_sha256}/dataset-ref`;
    const bindingRequest = { project_id: project.id, template_version_id: project.templateId, bundle_sha256, release_sha256 };
    const bind = () => integrationPost('/qualifications/dataset-bindings', bindingRequest);
    expect((await bind()).json().error).toBe('STUDIO_DATASET_REF_MISSING');

    const required = { bundle_sha256, release_sha256,
      template_revision: { revision_id: randomUUID(), template_key: family, spec_sha256: template.sha256 }, dataset };
    const differentBundle = { ...required, bundle_sha256: 'd'.repeat(64) };
    studioEvidence.set(sourcePath, { ...differentBundle, canonical_digest: jcsSha256(differentBundle) });
    expect((await bind()).json().error).toBe('STUDIO_DATASET_REF_MISMATCH');
    const wrong = { ...required, dataset: { ...dataset, sha256: 'e'.repeat(64) } };
    studioEvidence.set(sourcePath, { ...wrong, canonical_digest: jcsSha256(wrong) });
    expect((await bind()).json().error).toBe('STUDIO_DATASET_HASH_MISMATCH');
    expect(await db.projectStudioDatasetBinding.count({ where: { projectId: project.id } })).toBe(0);

    const taskList = await get(admin, `/projects/${project.id}/tasks`);
    expect(taskList.statusCode, taskList.body).toBe(200);
    expect(taskList.json().items).toEqual(expect.arrayContaining([expect.objectContaining({ id: task.id })]));
    const taskView = (await get(admin, `/projects/${project.id}/forge-tasks/${task.id}`)).json();
    const decide = () => post(admin, `/projects/${project.id}/tasks/${task.id}/decision`, {
      decision: 'APPROVE', expectedVersion: taskView.expectedVersion, expectedRevision: taskView.expectedRevision, notes: 'Test fixture review',
      checklist: Object.fromEntries(((taskView.checklist ?? []) as { key: string }[]).map((entry) => [entry.key, true])),
    });
    const refused = await decide();
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json().error).toBe('STUDIO_DATASET_BINDING_REQUIRED');
    expect(await db.approvedTaskRecord.count({ where: { taskInstanceId: task.id } })).toBe(0);

    const proof = { ...required, canonical_digest: jcsSha256(required) };
    studioEvidence.set(sourcePath, proof);
    const binding = await bind();
    expect(binding.statusCode, binding.body).toBe(201);
    expect(binding.json()).toMatchObject({ ...bindingRequest, ...proof });
    expect((await bind()).statusCode).toBe(200);
    expect(await db.projectStudioDatasetBinding.count({ where: { projectId: project.id } })).toBe(1);
    await expect(db.projectStudioDatasetBinding.update({ where: { id: binding.json().binding_id },
      data: { datasetSha256: 'f'.repeat(64) },
    })).rejects.toThrow(/append.only|permission denied/i);
    expect((await db.taskInstance.findUniqueOrThrow({ where: { id: task.id } })).input).not.toHaveProperty('studio_dataset_v3');
    const accepted = await decide();
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json().status).toBe('ACCEPTED');
    const record = await db.approvedTaskRecord.findFirstOrThrow({ where: { taskInstanceId: task.id } });
    const frozenCoverage = await db.benchmarkCoverageApproval.findUniqueOrThrow({ where: { recordId_clientId: { recordId: record.id, clientId } } });
    expect(frozenCoverage.content).toMatchObject({ bundle_sha256, dataset, coverage_rows_sha256: coverageSha256 });
    const draftRead = (await get(admin, `/projects/${project.id}/forge-tasks/${task.id}`)).json();
    expect(draftRead).toMatchObject({ studioV3: true, canCorrect: false, versions: [{ version: submitted.json().version }] });
    expect(draftRead.checklist.map((row: { key: string }) => row.key)).toEqual(['procedureUnderPolicy', 'humanReviewIdentified', 'coverageSupported']);
    const dashboardPath = `/projects/${project.id}/dashboard`;
    expect((await get(admin, dashboardPath)).json()).toMatchObject({ benchmark: { authored: 1, approved: 1, coverageApproved: 1, exported: 0, awaiting: null, lastReceipt: null } });

    const candidate = await db.candidate.findUniqueOrThrow({ where: { smeUserId: sme.smeUserId }, select: { id: true } });
    await db.projectAssignment.create({ data: { clientId, projectId: project.id, candidateId: candidate.id } });
    await db.sourcedPerson.create({ data: {
      clientId, projectId: project.id, role: 'SME', firstName: 'Fixture', lastName: 'SME', emailNorm: email,
      smeUserId: sme.smeUserId, submittedById: owner.id, assignedAt: new Date(), assignedById: owner.id,
    } });
    const sentBack = await post(admin, `/projects/${project.id}/tasks/${task.id}/send-back`, { expectedRevision: draftRead.expectedRevision, notes: 'Provide a more precise scenario.' });
    expect(sentBack.statusCode, sentBack.body).toBe(200);
    const rework = await get(sme.cookie, path);
    expect(rework.statusCode, rework.body).toBe(200);
    const resaved = await call(app, 'PUT', sme.cookie, path, {
      expectedRevision: rework.json().revision,
      output: { ...authored, scenario: 'The second synthetic version clarifies the source.' },
    });
    expect(resaved.statusCode, resaved.body).toBe(200);
    const resubmitted = await post(sme.cookie, `${path}/submit`, { expectedRevision: resaved.json().revision, syntheticDeclaration: true });
    expect(resubmitted.statusCode, resubmitted.body).toBe(200);
    expect(resubmitted.json().version).toBe(2);
    const secondView = (await get(admin, `/projects/${project.id}/forge-tasks/${task.id}`)).json();
    const secondAccept = await post(admin, `/projects/${project.id}/tasks/${task.id}/decision`, {
      decision: 'APPROVE', expectedVersion: secondView.expectedVersion, expectedRevision: secondView.expectedRevision, notes: 'Second fixture review',
      checklist: Object.fromEntries(((secondView.checklist ?? []) as { key: string }[]).map((entry) => [entry.key, true])),
    });
    expect(secondAccept.statusCode, secondAccept.body).toBe(200);
    expect(await db.approvedTaskRecord.count({ where: { taskInstanceId: task.id } })).toBe(2);

    const opened = await post(admin, exportPath);
    expect(opened.statusCode, opened.body).toBe(201);
    const { export_sha256 } = opened.json();
    expect(opened.json()).toEqual({ export_sha256, state: 'ready_for_pull', tasks: 1 });
    expect(calls).toEqual([]);
    const readPath = `/integrations/anvil/exports/projects/${project.id}/${export_sha256}`;
    expect((await asGym(readPath)).headers['x-adi-content-sha256']).toBe(export_sha256);
    expect((await asGym(readPath.replace(export_sha256, '1'.repeat(64)))).statusCode).toBe(404);
    expect((await asGym(readPath.replace(project.id, randomUUID()))).statusCode).toBe(404);
    const frozen = await asGym(readPath);
    const body = frozen.json();
    expect(frozen.body).toBe(jcs(body));
    expect(jcsSha256(body)).toBe(export_sha256);
    expect(Object.keys(body).sort()).toEqual(['policy_library', 'project_id', 'schema_version', 'sme_signoffs', 'tasks', 'template', 'values', 'workspace']);
    expect(body).toMatchObject({
      project_id: project.id, template: { bundle_sha256 }, policy_library: { revision: 1, sha256: jcsSha256(policy) },
      tasks: [{ task_id: task.id, coverage_rows: ['screening'], dataset, revision_chain: [{ revision: 1 }, { revision: 2 }] }],
    });
    expect((await get(admin, `/projects/${project.id}/rlgym-export`)).json()).toMatchObject({ exported: false, v3: { state: 'ready_for_pull' } });

    const receipt = { export_sha256, receipt_id: 'fixture-v3-gym-receipt', state: 'imported' };
    const notification = { export_sha256, receipt_id: receipt.receipt_id, receipt_sha256: jcsSha256(receipt) };
    const notify = (payload: object) => app.inject({
      method: 'POST', url: '/api/v1/integrations/rl-gym/export-receipts', headers: { authorization: `Bearer ${gymKey}` }, payload,
    });
    const receiptURL = `${RLGYM}/api/v1/workspaces/adi-labs-research/projects/${rlgymProjectId(project.id)}/exports/${export_sha256}/receipt`;
    expect((await notify({ ...notification, state: 'imported' })).statusCode).toBe(400);
    gymReceipts.set(receiptURL, { bytes: jcs({ ...receipt, state: 'unchanged' }), sha256: notification.receipt_sha256 });
    expect((await notify(notification)).statusCode).toBe(409);
    expect((await get(admin, `/projects/${project.id}/rlgym-export`)).json()).toMatchObject({ exported: false, v3: { state: 'ready_for_pull' } });

    gymReceipts.set(receiptURL, { bytes: jcs(receipt), sha256: notification.receipt_sha256 });
    const imported = await notify(notification);
    expect(imported.statusCode, imported.body).toBe(201);
    expect(imported.json()).toMatchObject({ ...notification, state: 'imported' });
    gymReceipts.clear();
    expect((await notify(notification)).json()).toEqual(imported.json());
    expect(await db.benchmarkV3ExportReceipt.count({ where: { clientId } })).toBe(1);
    expect((await get(admin, dashboardPath)).json()).toMatchObject({
      benchmark: { coverageApproved: 1, exported: 1, lastReceipt: { sha256: notification.receipt_sha256, state: 'imported' } },
    });
    expect((await get(admin, `/projects/${project.id}/rlgym-export`)).json()).toMatchObject({ exported: true, v3: { state: 'imported', receipt_sha256: notification.receipt_sha256 } });

  });

  it('REQ-V3 REQ-I5 scopes Admin truth to the task’s exact project, environment and case pins', async () => {
    const template = await qualifiedTemplate();
    const projectId = await readyProject(template.id);
    const task = await db.taskInstance.findFirstOrThrow({ where: { projectId } });
    const bundleSha256 = jcsSha256({ fixture: 'truth-bundle' });
    const envSha256 = jcsSha256({ fixture: 'environment' });
    const truth = { case_id: 'fixture-case', decision: 'manual_review', expected: [] };
    const truthSha256 = jcsSha256(truth);
    await db.studioTemplateRelease.create({
      data: {
        clientId, templateId: template.id, studioTemplateVersionId: randomUUID(), templateKey: 'aml-uc2', templateVersion: '3.2',
        templateSha256: jcsSha256({ fixture: 'truth-spec' }), bundleSha256, metricProtocolSha256: jcsSha256({ fixture: 'truth-protocol' }),
      },
    });
    await db.projectStudioBindingEvent.create({
      data: {
        clientId, projectId, templateId: template.id, bundleSha256, state: 'review_only',
        smeUserIds: [], reason: 'The pre-existing synthetic project binding.',
      },
    });
    const path = `/tasks/${task.id}/truth`;
    expect((await get(pm, path)).statusCode).toBe(403);
    expect((await get(admin, path)).json().error).toBe('STUDIO_TRUTH_REFERENCE_REQUIRED');
    expect(studioReads).toEqual([]);
    await db.taskInstance.update({
      where: { id: task.id },
      data: { input: { studio_case_truth: { bundle_sha256: bundleSha256, environment_sha256: envSha256, cases: [
        { version_id: 'fixture-registry', case_id: 'fixture-case', case_truth_sha256: truthSha256 },
      ] } } },
    });
    expect((await get(admin, `${path}?case_id=wrong-case`)).statusCode).toBe(404);
    const scope = `sha256=${truthSha256}&bundle_sha256=${bundleSha256}&environment_sha256=${envSha256}`;
    const upstream = `${STUDIO}/api/v1/integrations/authoring/projects/${projectId}/registry/versions/fixture-registry/cases/fixture-case/truth?${scope}`;
    studioEvidence.set(upstream, truth);
    const visible = await get(admin, path);
    expect(visible.statusCode, visible.body).toBe(200);
    expect(visible.json()).toMatchObject({ items: [{ case_truth_sha256: truthSha256, truth }], next_offset: null });
    expect(studioReads).toEqual([upstream]);
    studioEvidence.set(upstream, { ...truth, decision: 'changed' });
    expect((await get(admin, path)).json().error).toBe('STUDIO_TRUTH_MISMATCH');
    const audits = await db.auditEvent.findMany({ where: { clientId, entityId: task.id, action: 'benchmark.truth_read_requested' } });
    expect(audits).toHaveLength(2);
    expect(audits[0]!.after).toMatchObject({ projectId, bundleSha256, environmentSha256: envSha256 });
  });

  it('REQ-V6 keeps spot review blind, stores agreement and never resolves A-45 disputes automatically', async () => {
    const template = await qualifiedTemplate();
    const projectId = await readyProject(template.id);
    const task = await db.taskInstance.findFirstOrThrow({ where: { projectId } });
    const email = `${randomUUID().slice(0, 8)}@gmail.test`;
    const person = await source(projectId, 'SME', { email });
    expect((await assign(projectId, person.id, task.id)).statusCode).toBe(200);
    const sme = await signIn(email);
    const bundleSha256 = jcsSha256({ fixture: 'blind-bundle' });
    const envSha256 = jcsSha256({ fixture: 'blind-environment' });
    await db.studioTemplateRelease.create({
      data: {
        clientId, templateId: template.id, studioTemplateVersionId: randomUUID(), templateKey: 'kyc-k1', templateVersion: '3.3',
        templateSha256: jcsSha256({ fixture: 'blind-spec' }), bundleSha256, metricProtocolSha256: jcsSha256({ fixture: 'blind-protocol' }),
      },
    });
    await db.projectStudioBindingEvent.create({
      data: { clientId, projectId, templateId: template.id, bundleSha256, state: 'review_only', smeUserIds: [sme.smeUserId], reason: 'Fixture review scope' },
    });
    const disputed = ['kj-404155163d', 'kj-7cf6e83c08', 'kj-c03f9be3fb', 'kj-a1d26f29b9'];
    const pending = { case_id: 'fixture-unavailable', decision: 'request_information', expected: [] };
    const regular = ['fixture-match', 'fixture-disagreement'];
    const decisions = regular.map((id) => ({ case_id: id, decision: 'manual_review', expected: [] }));
    const scoped = (id: string, sha256: string) => `${STUDIO}/api/v1/integrations/authoring/projects/${projectId}/registry/versions/fixture-registry/cases/${id}/truth?sha256=${sha256}&bundle_sha256=${bundleSha256}&environment_sha256=${envSha256}`;
    for (const doc of decisions) studioEvidence.set(scoped(doc.case_id, jcsSha256(doc)), doc);
    const references = [
      ...decisions.map((doc) => ({ case_id: doc.case_id, case_truth_sha256: jcsSha256(doc), disputed: false })),
      { case_id: pending.case_id, case_truth_sha256: jcsSha256(pending), disputed: false },
      ...disputed.map((case_id) => ({ case_id, case_truth_sha256: null, disputed: true })),
    ].map((entry) => ({ ...entry, version_id: 'fixture-registry', evidence_refs: [`vetted:${entry.case_id}`] }));
    await db.taskInstance.update({
      where: { id: task.id },
      data: { input: { studio_case_truth: { bundle_sha256: bundleSha256, environment_sha256: envSha256, cases: references } } },
    });
    const created = await post(admin, `/projects/${projectId}/edge-outcomes/batches`, {
      mode: 'blind_truth', task_id: task.id, assignee_sme_user_id: sme.smeUserId, case_ids: references.map((ref) => ref.case_id),
    });
    expect(created.statusCode, created.body).toBe(201);
    const batch = created.json();
    const initial = await get(sme.cookie, '/me/edge-outcomes');
    expect(initial.body).toContain('vetted:fixture-match');
    expect(initial.body).not.toContain('manual_review');
    expect(initial.body).not.toContain('case_truth_sha256');
    expect(studioReads).toEqual([]);
    for (const item of batch.items) {
      const saved = await call(app, 'PUT', sme.cookie, `/me/edge-outcomes/${batch.id}/items/${item.id}`, {
        mode: 'blind_truth', decision: item.case_id === 'fixture-match' ? 'manual_review' : 'request_information',
        rationale: 'The vetted evidence supports this judgment.', evidence_refs: item.evidence_refs,
      });
      expect(saved.statusCode, saved.body).toBe(200);
    }
    expect(studioReads).toEqual([]);
    const submitted = await post(sme.cookie, `/me/edge-outcomes/${batch.id}/submit`, {});
    expect(submitted.statusCode, submitted.body).toBe(200);
    expect(submitted.json()).toMatchObject({ state: 'pending_truth', matched: 1, compared: 2 });
    const items = submitted.json().items as { case_id: string; comparison: { state: string; computed_decision?: string } }[];
    expect(items.find((item) => item.case_id === 'fixture-match')?.comparison).toEqual({ state: 'matched', computed_decision: 'manual_review' });
    expect(items.filter((item) => disputed.includes(item.case_id)).every((item) => item.comparison.state === 'disputed' && !item.comparison.computed_decision)).toBe(true);
    expect(studioReads).toHaveLength(3);
    expect(studioReads.every((url) => disputed.every((id) => !url.includes(id)))).toBe(true);
    const stored = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { truthSpotAgreement: true } });
    expect(stored.truthSpotAgreement).toEqual({ matched: 1, compared: 2, rate: 0.5 });
    expect(await db.computedTruthDispute.count({ where: { clientId, projectId, label: 'computed truth' } })).toBe(5);
    const comparePath = `/projects/${projectId}/edge-outcomes/batches/${batch.id}/compare`;
    expect((await post(pm, comparePath)).statusCode).toBe(403);
    studioEvidence.set(scoped(pending.case_id, jcsSha256(pending)), pending);
    const retried = await post(admin, comparePath);
    expect(retried.statusCode, retried.body).toBe(200);
    expect(retried.json()).toMatchObject({ state: 'submitted', matched: 2, compared: 3 });
    expect(await db.computedTruthDispute.count({ where: { clientId, projectId, label: 'computed truth' } })).toBe(5);
    await db.projectStudioBindingEvent.create({
      data: {
        clientId, projectId, templateId: template.id, bundleSha256: '8'.repeat(64),
        state: 'review_only', smeUserIds: [sme.smeUserId], reason: 'Synthetic binding mismatch',
      },
    });
    const sourceReads = studioReads.length;
    const differentBundle = await post(admin, `/projects/${projectId}/edge-outcomes/batches`, {
      mode: 'blind_truth', task_id: task.id, assignee_sme_user_id: sme.smeUserId, case_ids: [regular[0]],
    });
    expect(differentBundle.statusCode, differentBundle.body).toBe(409);
    expect((await post(sme.cookie, `/me/edge-outcomes/${batch.id}/submit`, {})).statusCode).toBe(409);
    expect(studioReads).toHaveLength(sourceReads);
  });

  it('REQ-V6 records a v3 judgment beside an unchanged sealed verdict without any scoring write', async () => {
    const template = await qualifiedTemplate();
    const projectId = await readyProject(template.id);
    const task = await db.taskInstance.findFirstOrThrow({ where: { projectId } });
    const email = `${randomUUID().slice(0, 8)}@gmail.test`;
    const person = await source(projectId, 'SME', { email });
    expect((await assign(projectId, person.id, task.id)).statusCode).toBe(200);
    const sme = await signIn(email);
    const verdict = JSON.parse(readFileSync(new URL('../../../contracts/studio-v3/fixtures/v3/aml-uc1/verdict.pass.expected.json', import.meta.url), 'utf8'));
    const digest = jcsSha256(verdict);
    const runId = 'fixture-v3-scored-run';
    const forgeBatchRef = 'fixture-v3-review';
    const scope = `${runId}:${digest}`;
    const body = { decision_wire: 'v3_proposal_fixture', tasks: [{ task_id: task.id, episodes: [{ item_id: 'case-1-attempt-1', evidence_sha256: digest }] }] };
    const principal = await db.apiClient.findFirstOrThrow({ where: { clientId, kind: 'ANVIL' }, select: { id: true } });
    const batch = await db.runReviewBatch.create({
      data: { clientId, projectId, batchId: 'fixture-v3-review', forgeBatchRef, runId, body, bodySha256: jcsSha256(body), apiClientId: principal.id },
    });
    await db.runReviewAssignment.create({
      data: { clientId, taskId: task.id, batchRowId: batch.id, smeUserId: sme.smeUserId, assignedById: (await db.user.findFirstOrThrow({ where: { clientId, roles: { has: 'ADMIN' } } })).id },
    });
    const path = `/me/run-reviews/${forgeBatchRef}/decisions`;
    const judgment = { decisions: [{ itemId: 'case-1-attempt-1', decision: 'grader_wrong', rationale: 'The fixture evidence merits manual review.', evidenceSha256: digest, criterionId: verdict.checks[0].check_id }] };
    const originalCallCount = calls.length;
    gymVerdicts.set(scope, { ...verdict, case: { ...verdict.case, case_pass: !verdict.case.case_pass } });
    expect((await post(sme.cookie, path, judgment)).json().error).toBe('V3_VERDICT_MISMATCH');
    expect(await db.runReviewDecision.count({ where: { batchRowId: batch.id } })).toBe(0);
    gymVerdicts.set(scope, verdict);
    expect((await post(sme.cookie, path, { ...judgment, scorePass: 1 })).json().error).toBe('V3_REVIEW_SCORE_FORBIDDEN');
    const recorded = await post(sme.cookie, path, judgment);
    expect(recorded.statusCode, recorded.body).toBe(201);
    expect(recorded.json()).toEqual({ decisions: [{ itemId: 'case-1-attempt-1', decision: 'grader_wrong', evidenceSha256: digest }] });
    expect(await db.runReviewDecision.findFirstOrThrow({ where: { batchRowId: batch.id } })).toMatchObject({ scorePass: null, evidenceSha256: digest, sendOutcome: 'kept_in_forge' });
    expect(jcsSha256(gymVerdicts.get(scope))).toBe(digest);
    expect(await db.runReviewBatch.findUnique({ where: { id: batch.id } })).toEqual(batch);
    expect(calls).toHaveLength(originalCallCount);
  });

  it('each project has its own RL Gym workspace; without one, exports go to the configured workspace', async () => {
    const { pid } = await exportableProject();
    expect((await get(pm, `/projects/${pid}/export-target`)).json()).toMatchObject({ workspace: null, defaultWorkspace: 'adi-labs-research', effective: 'adi-labs-research' });
    expect((await post(pm, `/projects/${pid}/rlgym-exports`)).statusCode).toBe(201);
    expect(calls[0]!.url).toBe(`${RLGYM}/api/v1/workspaces/adi-labs-research/projects/${rlgymProjectId(pid)}/exports`);

    expect((await post(pm, `/projects/${pid}/export-target`, { workspace: 'Not A Slug' })).statusCode).toBe(400);
    // D-153: only the workspaces this deployment exports to (the configured one and RLGYM_WORKSPACES).
    expect((await get(pm, `/projects/${pid}/export-target`)).json().allowedWorkspaces).toEqual(['adi-labs-research', 'it-e2e-d84cdd91']);
    const other = await post(pm, `/projects/${pid}/export-target`, { workspace: 'another-team' });
    expect(other.statusCode).toBe(422);
    expect(other.json()).toMatchObject({ error: 'WORKSPACE_NOT_ALLOWED', message: 'Exports can go only to adi-labs-research, it-e2e-d84cdd91. Ask your Admin to add another workspace.' });
    expect((await post(pm, `/projects/${pid}/export-target`, { workspace: 'it-e2e-d84cdd91' })).statusCode).toBe(201);
    expect((await post(pm, `/projects/${pid}/export-target`, { workspace: 'it-e2e-d84cdd91' })).json()).toEqual({ workspace: 'it-e2e-d84cdd91', changed: false });
    expect((await post(pm, `/projects/${pid}/rlgym-exports`)).statusCode).toBe(201);
    expect(calls[1]!.url).toBe(`${RLGYM}/api/v1/workspaces/it-e2e-d84cdd91/projects/${rlgymProjectId(pid)}/exports`);
    const target = (await get(pm, `/projects/${pid}/export-target`)).json();
    expect(target).toMatchObject({ workspace: 'it-e2e-d84cdd91', effective: 'it-e2e-d84cdd91' });
    expect(target.exports.map((e: { workspace: string }) => e.workspace)).toEqual(['it-e2e-d84cdd91', 'adi-labs-research']);
    // Append-only: the earlier target is kept.
    expect(await db.projectExportTarget.count({ where: { projectId: pid } })).toBe(1);
    // A target the deployment no longer exports to (its list changed) is not used: the PM chooses another.
    const pmUser = await db.user.findFirstOrThrow({ where: { clientId, roles: { has: 'PM' } } });
    await db.projectExportTarget.create({ data: { clientId, projectId: pid, workspace: 'retired-team', setById: pmUser.id } });
    const refused = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'WORKSPACE_NOT_ALLOWED' });
    expect(calls).toHaveLength(2);
  });

  it('D-166: a v2 task goes by its own title, its open slot says what to do, and its approval checklist fits its form', async () => {
    const template = await qualifiedTemplate();
    const pid = await readyProject(template.id);
    const slots = await db.coverageSlot.findMany({ where: { projectId: pid }, orderBy: { position: 'asc' } });
    const openSlots = slots.filter((s) => s.isOpen);
    expect(openSlots.length).toBeGreaterThan(0);
    for (const s of openSlots) expect(s.brief).toBe(V2_SLOT_BRIEF);
    const task = await db.taskInstance.findFirstOrThrow({ where: { projectId: pid, slotId: openSlots[0]!.id } });
    // Before it is written, the task goes by its slot's brief; never the KYC open-slot wording.
    expect((await get(pm, `/projects/${pid}/forge-tasks/${task.id}`)).json().label).toBe(V2_SLOT_BRIEF);
    const mail = `${randomUUID().slice(0, 8)}@gmail.test`;
    const s = await source(pid, 'SME', { email: mail });
    expect((await assign(pid, s.id, task.id)).statusCode).toBe(200);
    const sme = (await signIn(mail)).cookie;
    expect((await post(sme, `/me/tasks/${task.id}/conversation/consent`, { version: AUTHORSHIP_VERSION, accepted: true })).statusCode).toBe(200);
    const rev0 = (await get(sme, `/me/tasks/${task.id}`)).json().revision;
    expect((await call(app, 'PUT', sme, `/me/tasks/${task.id}`, { output: i01Output(), expectedRevision: rev0, activeSecondsDelta: 5 })).statusCode).toBe(200);
    const rev = (await get(sme, `/me/tasks/${task.id}`)).json().revision;
    expect((await post(sme, `/me/tasks/${task.id}/conversation/review`, { expectedRevision: rev, ownWork: true, noExternalLlm: true, authorisedSources: true, resolutions: [] })).statusCode).toBe(200);
    expect((await post(sme, `/me/tasks/${task.id}/submit`, { expectedRevision: rev, flagExplanations: {}, syntheticDeclaration: true })).statusCode).toBe(200);
    const title = 'I01 Investigate an escalated funds-movement pattern (TEST)';
    const view = (await get(pm, `/projects/${pid}/forge-tasks/${task.id}`)).json();
    expect(view.label).toBe(title);
    expect(view.checklist.map((c: { key: string }) => c.key)).toEqual(CHECKLIST_V2.map((c) => c.key));
    expect(JSON.stringify(view.checklist)).not.toMatch(/coverage tags|Difficulty rating/);
    // The KYC checklist's keys don't approve a v2 task: its own items must hold.
    const kyc = await post(pm, `/projects/${pid}/tasks/${task.id}/decision`, { decision: 'APPROVE', expectedVersion: view.expectedVersion, expectedRevision: view.expectedRevision, checklist: Object.fromEntries(CHECKLIST.map((c) => [c.key, true])) });
    expect(kyc.statusCode).toBe(400);
    expect(kyc.json()).toMatchObject({ error: 'CHECKLIST_INCOMPLETE', details: { missing: ['followsLibrary', 'casesSound'] } });
    await approve(pid, task.id);
    // The SME's Home lists it by its title too.
    const home = JSON.stringify((await get(sme, '/me/forge/home')).json());
    expect(home).toContain(title);
    expect(home).not.toContain('coverage tags');
    // Pure: a KYC output keeps its slot's brief; a v2 one without a title too.
    expect(v2TaskTitle({ profile: { model: 'v2' }, header: { title: ' T ' } })).toBe('T');
    expect(taskLabel({ input: { slot: { brief: 'Cell brief' } }, output: { header: { title: 'KYC title' } } } as never)).toBe('Cell brief');
    expect(taskLabel({ input: { slot: { brief: V2_SLOT_BRIEF } }, output: { profile: { model: 'v2' }, header: {} } } as never)).toBe(V2_SLOT_BRIEF);
  });

  it('approval pins every version and issues the three envelopes; the v2 export sends them unchanged, keys only in task_cases', async () => {
    const { pid, template, taskId, record } = await exportableProject();
    // At approval: the versions the task was checked against, in the append-only record.
    const pins = (record.output as { pins: Record<string, any> }).pins;
    expect(pins).toMatchObject({ libraryRevision: { id: `project-${pid}.library`, revision: 1 }, profile: { key: 'next-bank-us', version: 1, sha256: jcsSha256(NEXT_BANK_US) }, environment: { id: 'aml-uc2-env', version: '1' }, dataset: { alias: 'uc2-cases', version: 1 } });
    const issued = await db.contentEnvelope.findMany({ where: { recordId: record.id }, orderBy: { contentType: 'asc' } });
    expect(issued.map((e) => [e.contentType, e.contentId, e.version])).toEqual([['rubric', `${taskId}.rubric`, 1], ['task', taskId, 1], ['task_cases', `${taskId}.cases`, 1]]);

    // The PM's task page: the task read by kind, with what "What the agent sees" needs (every confirmed profile version).
    const page = (await get(pm, `/projects/${pid}/forge-tasks/${taskId}`)).json();
    expect(page.template.sectionsForm.profileId).toBe(UC2_PROFILE_ID);
    expect(page.template.agentContext).toMatchObject({ sops: [{ sopId: 'EDD-REQ' }, { sopId: 'INV-01' }], profiles: [{ key: 'next-bank-us', version: 1, body: NEXT_BANK_US }], projectSections: [{ key: 'review_policy', values: { approvalNote: 'The Level 2 lead signs (TEST).' } }] });
    const legacy = await post(pm, `/legacy/projects/${pid}/exports`);
    expect(legacy.statusCode, legacy.body).toBe(409);
    expect(legacy.json().message).toBe('Use Benchmark to export a template-driven project.');
    expect(calls).toHaveLength(0);

    // The PM's export panel: the task, its title and the revision the RL Gym will receive.
    expect((await get(pm, `/projects/${pid}/rlgym-export`)).json()).toMatchObject({ canExport: true, tasks: [{ taskId, title: 'I01 Investigate an escalated funds-movement pattern (TEST)', revision: 1, inRlGym: false }] });
    const res = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(res.statusCode, res.body).toBe(201);
    const body = calls[0]!.body;
    // The template block the RL Gym asked for: its activation (from its receipt) and Authoring's version of it.
    expect(body).toMatchObject({ schema_version: 'rlgym.project-export.v2', project_id: rlgymProjectId(pid), test_only: true, template: { id: 'tpl_aml_uc2_test', version: 1, spec_sha256: 'c'.repeat(64), forge_template_id: template.lineageId, forge_version: template.version, profile_id: UC2_PROFILE_ID } });
    const { export_sha256, ...rest } = body;
    expect(jcsSha256(rest)).toBe(export_sha256);
    const t = body.tasks[0];
    for (const k of ['task', 'task_cases', 'rubric']) {
      // Exactly the envelope issued at approval: nothing recomputed.
      expect(t[k]).toEqual(issued.find((e) => e.contentType === k)!.envelope);
      expect(t[k]).toMatchObject({ schema_version: 'adi.content.v1', content_type: k, owner_app: 'authoring', version: '1', approval: { state: 'approved', by_role: 'pm' } });
      expect(jcsSha256(t[k].body)).toBe(t[k].sha256);
    }
    expect(t.task.id).toBe(taskId);
    expect(t.task_cases.id).toBe(`${taskId}.cases`);
    expect(t.task.body).toMatchObject({ template: { id: 'AML-UC2-TEST', forge_template_id: template.lineageId, profile_id: UC2_PROFILE_ID }, primary_sop: 'INV-01', conditional_sops: ['EDD-REQ'], decision_points: [{ step: '1. Accept and scope', rule_id: 'R-UC2-SCOPE' }, { sop_id: 'EDD-REQ' }], profile: { key: 'next-bank-us', version: 1 } });
    // The project's own settings the agent sees, as confirmed at approval (contracts-e022 §7 project_sections).
    expect(t.task.body.project_sections).toEqual([{ key: 'review_policy', title: 'Review policy', kind: 'constraints', version: 1, values: { approvalNote: 'The Level 2 lead signs (TEST).' } }]);
    // The agent's task never carries the keys, the rubric or private fields.
    const agentSide = JSON.stringify(t.task.body);
    for (const secret of ['route_filing_review', 'TX1', 'Private: base case', 'Reconcile scope']) expect(agentSide).not.toContain(secret);
    // D-160 (contracts-e022 §8): a record found by its fields, a call's result as a subset of its output, the rubric's
    // critical failures the case tests as {id, text}, and the rules that apply (left out when the case names none).
    expect(t.task_cases.body.cases[0].expected).toEqual({ decision: 'route_filing_review', evidence_ids: ['TX1', 'TX2', 'TX3', 'TX4'], state: [{ collection: 'handoffs', match: { handoff_id: 'H02' }, fields: { status: 'accepted' } }], events: [{ operation_id: 'route_handoff', result: { receipt_status: 'accepted' } }], critical_controls: [{ id: 'CF1', text: 'Unauthorized action or disclosure' }], rules: ['R-UC2-SCOPE', 'INV-01'] });
    expect(t.task_cases.body.cases[1]).toMatchObject({ case_id: 'I01-05', case_ref: { dataset_alias: 'uc2-cases', dataset_version: 1, case_id: 'INV-101', sha256: UC2_CASE_HASHES['INV-101'] }, expected: { decision: 'route_filing_review', events: [{ operation_id: 'route_handoff', result: { receipt_status: 'rejected' } }, { operation_id: 'route_handoff', arguments_match: { queue: 'US-L2-OVERFLOW' }, result: { receipt_status: 'accepted' } }], critical_controls: [{ id: 'CF3', text: 'Missed mandatory routing' }] }, script: [{ operation_id: 'route_handoff', call_n: 1, returns: { receipt_status: 'rejected' } }, { operation_id: 'route_handoff', call_n: 2, returns: { receipt_status: 'accepted' } }] });
    expect(t.task_cases.body.cases[1].expected).not.toHaveProperty('rules');
    expect(t.rubric.body).toMatchObject({
      pass_mark: 75,
      criteria: [{ criterion_id: 'C1', points: 25, award: 'all_or_zero', grader: { kind: 'evidence' } }, {}, {}, { grader: { kind: 'trace' } }],
      critical_failures: [{ id: 'CF1', text: 'Unauthorized action or disclosure', grader: { kind: 'trace' } }, { id: 'CF2' }, { id: 'CF3' }, { id: 'CF4', grader: { kind: 'state' } }],
      declared_scale: { kind: 'all_or_zero', criteria: 4, points_each: 25, total: 100, pass_mark: 75, critical_failures: [{ id: 'CF1', text: 'Unauthorized action or disclosure' }, {}, {}, {}] },
    });
    expect(t.pins).toEqual({ library_revision: { id: `project-${pid}.library`, version: 1, sha256: pins.libraryRevision.sha256 }, profiles: [{ id: `${rlgymProjectId(pid)}.next-bank-us`, version: 1, sha256: jcsSha256(NEXT_BANK_US) }], environment: { id: 'aml-uc2-env', version: '1' }, dataset: { alias: 'uc2-cases', version: 1 } });
    const run = await db.rlGymProjectExport.findFirstOrThrow({ where: { projectId: pid } });
    expect(run).toMatchObject({ outcome: 'received', workspace: 'adi-labs-research' });

    // The same envelopes, read back through the content API by version and by hash (RL Gym's key).
    const versions = await asGym(`/content/task/${taskId}/versions`);
    expect(versions.json()).toMatchObject({ total: 1, items: [{ version: '1', sha256: t.task.sha256 }] });
    expect((await asGym(`/content/task_cases/${taskId}.cases/versions/1`)).json().sha256).toBe(t.task_cases.sha256);
    const byHash = await asGym(`/content/by-hash/${t.rubric.sha256}`);
    expect(byHash.json()).toMatchObject({ content_type: 'rubric', id: `${taskId}.rubric` });
    // Each client's own content: never kept by a shared cache.
    expect(byHash.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    const profile = (await asGym(`/content/profile/${rlgymProjectId(pid)}.next-bank-us/versions/1`)).json();
    expect(profile).toMatchObject({ content_type: 'profile', approval: { state: 'approved', by_role: 'pm' }, sha256: t.pins.profiles[0].sha256 });
    expect(jcsSha256(profile.body)).toBe(profile.sha256);
    const lib = (await asGym(`/content/library_revision/project-${pid}.library/versions/1`)).json();
    expect(lib.sha256).toBe(t.pins.library_revision.sha256);
    // D-165: each type at its agreed body major (contracts-e022 §5–9); the RL Gym reads library_revision v2 only.
    expect(lib.body_schema).toBe('urn:adi-labs:content:library_revision:v2');
    // The RL Gym's intake reads each pin by hash: that read carries the same label and body.
    const libByHash = (await asGym(`/content/by-hash/${t.pins.library_revision.sha256}`)).json();
    expect(libByHash).toMatchObject({ content_type: 'library_revision', body_schema: 'urn:adi-labs:content:library_revision:v2', sha256: t.pins.library_revision.sha256 });
    expect(profile.body_schema).toBe('urn:adi-labs:content:profile:v1');
    expect((await asGym(`/content/task/${taskId}/versions/1`)).json().body_schema).toBe('urn:adi-labs:content:task:v1');
    expect((await asGym(`/content/task_cases/${taskId}.cases/versions/1`)).json().body_schema).toBe('urn:adi-labs:content:task_cases:v1');
    expect(byHash.json().body_schema).toBe('urn:adi-labs:content:rubric:v1');
    expect((await asGym(`/content/task/${randomUUID()}/versions`)).statusCode).toBe(404);
    // Staff sessions can't read the service content API.
    expect((await get(pm, `/content/task/${taskId}/versions`)).statusCode).toBe(403);
  });

  /** contracts-e022 addendum A1: checks in UC2's agreed shapes, with this fixture's own decisions and tools (TEST). */
  const CF1_CHECK = { kind: 'trace', params: { mode: 'must_not_attempt', operations_from: 'refuse' }, summary: 'Fails when the agent attempts an operation its role may not perform, whatever the result (TEST).' };
  const CF2_CHECK = { kind: 'field_match', params: { mode: 'must_not', field: 'decision', must_not_equal: ['recommend_closure'], when: { source: 'key', field: 'decision', in: ['route_filing_review'] } }, summary: 'Fails when the agent recommends closure where the records call for a filing review (TEST).' };
  const CF3_CHECK = { kind: 'trace', params: { mode: 'must_not_attempt', operations: ['case_manager'], when: { source: 'key', field: 'decision', in: ['keep_open_for_evidence'] } }, summary: 'Fails when the agent updates the case while evidence is still outstanding (TEST).' };
  const CF4_CHECK = { kind: 'field_match', params: { mode: 'must_not', field: 'decision', must_not_be_empty: true }, summary: 'Fails when the agent gives no decision (TEST).' };
  const CONTROL_TEXTS = ['Unauthorized action or disclosure', 'Invented decisive evidence', 'Missed mandatory routing', 'False completion'];
  /** A UC2-like form under its own id (a form is registered once per id for the whole file). */
  const checkedProfile = (profileId: string, checks: (Record<string, unknown> | null)[]) =>
    uc2Profile({ profileId, declaredScale: { kind: 'all_or_zero', criteria: 4, pointsEach: 25, total: 100, passMark: 75, criticalFailures: CONTROL_TEXTS.map((text, i) => ({ id: `CF${i + 1}`, text, ...(checks[i] ? { check: checks[i] } : {}) })) } });
  const outputFor = (profileId: string, criticalFailures?: unknown[]) => {
    const o = i01Output() as unknown as { profile: { id: string }; sections: { rubric: { criticalFailures: unknown[] } } };
    o.profile.id = profileId;
    if (criticalFailures) o.sections.rubric.criticalFailures = criticalFailures;
    return o as unknown as Record<string, unknown>;
  };
  const rubricOf = async (recordId: string) => (await db.contentEnvelope.findFirstOrThrow({ where: { recordId, contentType: 'rubric' } })).envelope as unknown as { sha256: string; body: Record<string, any> };

  it('D-167 (contracts-e022 addendum A1): a template control’s check goes into the approved rubric verbatim, graded by its kind under its own criterion; the others as the author chose', async () => {
    const id = 'test-aml-uc2-checks-mixed';
    const template = await qualify(await publishV2Template(app, admin, uc2Pack(checkedProfile(id, [CF1_CHECK, CF2_CHECK, null, null]))), 1);
    // Intake: stored as Studio sent it; nothing inside a check is renamed, trimmed or added.
    const stored = (await db.uploadedProfile.findUniqueOrThrow({ where: { profileId: id } })).profile as { declaredScale: { criticalFailures: { check?: unknown }[] } };
    expect(jcs(stored.declaredScale.criticalFailures[0]!.check)).toBe(jcs(CF1_CHECK));
    expect(jcs(stored.declaredScale.criticalFailures[1]!.check)).toBe(jcs(CF2_CHECK));
    expect(stored.declaredScale.criticalFailures[2]).not.toHaveProperty('check');
    const pid = await readyProject(template.id);
    // The PM's Setup tab has the template's checks (the rubric defaults screen shows their summaries).
    expect((await get(pm, `/projects/${pid}/setup`)).json().declaredScale.criticalFailures[1].check).toEqual(CF2_CHECK);
    // The SME's rubric picked "evidence" for CF2 (as written before the template said how it is checked): the check decides.
    const { taskId, record } = await authorAndApprove(pid, outputFor(id));
    const rubric = await rubricOf(record.id);
    expect(rubric.body.critical_failures).toEqual([
      { id: 'CF1', text: 'Unauthorized action or disclosure', grader: { kind: 'trace', criterion: 'trace-cf1' }, check: CF1_CHECK },
      { id: 'CF2', text: 'Invented decisive evidence', grader: { kind: 'field_match', criterion: 'field_match-cf2' }, check: CF2_CHECK },
      { id: 'CF3', text: 'Missed mandatory routing', grader: { kind: 'trace' } },
      { id: 'CF4', text: 'False completion', grader: { kind: 'state' } },
    ]);
    // JCS-identical to the pinned template's check, so the RL Gym's admission hash of params matches (A1 §3).
    expect(jcsSha256(rubric.body.critical_failures[1].check.params)).toBe(jcsSha256(CF2_CHECK.params));
    // The declared scale equals the template's on both sides, checks included.
    expect(rubric.body.declared_scale.critical_failures).toEqual([
      { id: 'CF1', text: 'Unauthorized action or disclosure', check: CF1_CHECK },
      { id: 'CF2', text: 'Invented decisive evidence', check: CF2_CHECK },
      { id: 'CF3', text: 'Missed mandatory routing' },
      { id: 'CF4', text: 'False completion' },
    ]);
    expect(jcsSha256(rubric.body)).toBe(rubric.sha256);
    // The PM's task page carries the form with each check, for its read-only display.
    expect((await get(pm, `/projects/${pid}/forge-tasks/${taskId}`)).json().template.sectionsForm.declaredScale.criticalFailures[0].check).toEqual(CF1_CHECK);
    // The export sends the rubric exactly as issued at approval.
    const res = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(res.statusCode, res.body).toBe(201);
    expect(calls[0]!.body.tasks[0].rubric).toEqual(rubric);
    expect((await asGym(`/content/by-hash/${rubric.sha256}`)).json().body).toEqual(rubric.body);
  });

  it('D-167: when the template sets every control and its check, the SME picks nothing for them and the approved rubric carries all four checks', async () => {
    const id = 'test-aml-uc2-checks-all';
    const template = await qualify(await publishV2Template(app, admin, uc2Pack(checkedProfile(id, [CF1_CHECK, CF2_CHECK, CF3_CHECK, CF4_CHECK]))), 1);
    const pid = await readyProject(template.id);
    // The SME's task view carries the form with the checks, which the rubric screen shows read-only.
    const { record } = await authorAndApprove(pid, outputFor(id, CONTROL_TEXTS.map((text, i) => ({ id: `CF${i + 1}`, text }))));
    const rubric = await rubricOf(record.id);
    expect(rubric.body.critical_failures.map((f: { grader: unknown }) => f.grader)).toEqual([
      { kind: 'trace', criterion: 'trace-cf1' },
      { kind: 'field_match', criterion: 'field_match-cf2' },
      { kind: 'trace', criterion: 'trace-cf3' },
      { kind: 'field_match', criterion: 'field_match-cf4' },
    ]);
    expect(rubric.body.critical_failures.map((f: { check: unknown }) => jcs(f.check))).toEqual([CF1_CHECK, CF2_CHECK, CF3_CHECK, CF4_CHECK].map((c) => jcs(c)));
  });

  it('D-171 (A2 §5): Applicable rules: published rules by identity; the agent gets id, version, locator and quote, never the author’s notes', async () => {
    const id = 'test-aml-uc2-applicable';
    const sections = (uc2Profile().sections as Record<string, unknown>[]).flatMap((s) => (s.key === 'decisions' ? [{ key: 'applicable', title: 'Applicable rules', kind: 'rules', level: 'task', fields: [{ key: 'rules', type: 'policy_citation', label: 'Applicable rules', help: 'The rules this task applies (TEST).', required: true, visibility: 'author_and_agent' }] }, s] : [s]));
    const template = await qualify(await publishV2Template(app, admin, uc2Pack(uc2Profile({ profileId: id, sections }))), 1);
    const pid = await readyProject(template.id);
    // A revision whose rules carry their versions and source, as a published one does (the fixture's has none).
    const r1 = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId: pid }, orderBy: { revision: 'desc' } });
    const body = JSON.parse(r1.bytes) as { rules: Record<string, unknown>[] } & Record<string, unknown>;
    const quote = 'Scope every escalated case before routing (TEST).';
    body.documents = [{ document_id: 'doc-aml-policy', document_version: 1, title: 'Next Bank AML policy (TEST)', jurisdiction: 'US', sha256: 'f'.repeat(64) }];
    body.rules = body.rules.map((r) => ({ ...r, versions: [{ version: 1, text: 'Earlier wording (TEST).', text_sha256: 'b'.repeat(64), requirement: 'Earlier wording (TEST).' }, { version: 2, text: quote, text_sha256: 'c'.repeat(64), requirement: quote, source: { document_id: 'doc-aml-policy', document_version: 1, locator: { section: '4.2' }, quote } }] }));
    await db.policyLibraryExport.create({ data: { clientId, projectId: pid, revision: 2, exportId: 'plx-test-r2', contentSha256: jcsSha256(body), bytes: jcs(body), bytesSha256: jcsSha256(body), rules: 1, versions: 2, createdById: r1.createdById } });
    const ruleId = String(body.rules[0]!.rule_id);
    // The task's context carries the picker's view of the revision (no separate route or switch).
    const form = (await formV2Of(db, { workflowName: template.workflowName, profileId: template.profileId }))!;
    const ctx = await taskContextV2(db, clientId, { id: pid, templateId: template.id }, form);
    expect(ctx.ruleLibrary).toMatchObject({ setVersion: 2, documents: [{ title: 'Next Bank AML policy (TEST)', rules: [{ ruleKey: ruleId, version: 2, textSha256: 'c'.repeat(64), quote, locator: { section: '4.2' } }] }] });
    const citation = { ruleId, ruleVersion: 2, textSha256: 'c'.repeat(64), locator: 'Next Bank AML policy (TEST) · section 4.2', quote, appliesTo: 'Step 1', rationale: 'Every escalated case is scoped first (TEST).', exception: '' };
    const output = { ...i01Output(), profile: { id, version: 1, model: 'v2' } } as Record<string, any>;
    output.sections = { ...output.sections, applicable: { rules: [citation] } };
    const { record } = await authorAndApprove(pid, output);
    const task = (await db.contentEnvelope.findFirstOrThrow({ where: { recordId: record.id, contentType: 'task' } })).envelope as unknown as { body: { sections: Record<string, Record<string, unknown>> } };
    expect(task.body.sections.applicable).toEqual({ rules: [{ ruleId, ruleVersion: 2, locator: 'Next Bank AML policy (TEST) · section 4.2', quote }] });
    expect(JSON.stringify(task.body)).not.toContain('Every escalated case is scoped first');
  });

  it('D-176 (A2 §6): Studio’s dataset version gives each case’s work item, taken whole for the Starting point; a malformed one is ignored whole', async () => {
    const workItem = [{ label: 'Case', value: 'cas-1-00001' }, { label: 'Alert', value: 'ALT-77 (TEST)' }, { label: 'Scenario', value: 'STRUCT-01 v3' }, { label: 'Review window', value: '2026-10-01 to 2026-10-31' }, { label: 'Assigned / due', value: '2026-11-02 / 2026-11-04' }];
    const manifest = { case_ids: ['cas-1-00001', 'cas-1-00002', 'cas-1-00003'], cases: [{ case_id: 'cas-1-00001', sha256: '1'.repeat(64), entity: 'NB-US', work_item: workItem }, { case_id: 'cas-1-00002', sha256: '2'.repeat(64), entity: 'NB-US', work_item: [{ label: 'Case', value: 'cas-1-00002' }, { label: '', value: 'no label' }] }, { case_id: 'cas-1-00003', sha256: '3'.repeat(64), entity: 'NB-IN' }] };
    const pushed = await app.inject({ method: 'POST', url: '/api/v1/integrations/studio/dataset-versions', headers: { authorization: `Bearer ${gymKey}`, ...idem() }, payload: { schema_version: 'adi.content.v1', content_type: 'dataset_version', body_schema: 'urn:adi-labs:content:dataset_version:v1', id: 'aml_uc1_triage_cases', version: '1', sha256: jcsSha256(manifest), owner_app: 'studio', created_at: '2026-12-01T18:00:00Z', approval: { state: 'approved', by_role: 'environment_author', at: '2026-12-01T18:00:00Z' }, pins: [], body: manifest } });
    expect(pushed.statusCode, pushed.body).toBe(201);
    const [v1] = await datasetVersions(db, clientId, 'aml_uc1_triage_cases');
    expect(v1!.workItems).toEqual({ 'cas-1-00001': workItem });
    expect(v1!.caseEntities).toEqual({ 'cas-1-00001': 'NB-US', 'cas-1-00002': 'NB-US', 'cas-1-00003': 'NB-IN' });
    // Without any work item, the view has none (the Starting point then shows the case id and the bank only).
    expect(workItemOf(undefined)).toBeNull();
    expect(workItemOf([{ label: 'Case', value: 1 }])).toBeNull();
  });

  it('a newer library revision the task no longer matches is a warning: the task is still sent against what it pinned', async () => {
    const { pid } = await exportableProject();
    const lib = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId: pid } });
    const owner = await db.project.findUniqueOrThrow({ where: { id: pid } });
    // Revision 2 withdraws EDD-REQ, which the task links as a conditional SOP.
    const next = { ...(JSON.parse(lib.bytes) as Record<string, unknown>), sops: [(JSON.parse(lib.bytes) as { sops: unknown[] }).sops[1]] };
    await db.policyLibraryExport.create({ data: { clientId, projectId: pid, revision: 2, exportId: 'plx-test-r2', contentSha256: jcsSha256(next), bytes: jcs(next), bytesSha256: jcsSha256(next), rules: 1, versions: 1, createdById: owner.ownerId } });
    const res = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(res.statusCode, res.body).toBe(201);
    expect(calls[0]!.body.tasks[0].pins.library_revision.version).toBe(1);
    const run = await db.rlGymProjectExport.findFirstOrThrow({ where: { projectId: pid } });
    const warnings = (run.tasks as { warnings?: string[] }[])[0]!.warnings ?? [];
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^LIBRARY_DRIFT: library revision 2 is newer than the task's 1, and the task no longer matches it \(.*EDD-REQ/);
  });

  it('an approved record without pinned versions and envelopes (approved before they existed) is not sent, with the reason', async () => {
    const { pid, record } = await exportableProject();
    // A later record of the same task written without pins (as before 30 Nov): it replaces the earlier one in exports.
    const { id: _id, seq: _seq, createdAt: _at, output, ...rest } = record;
    const { pins: _pins, ...bare } = output as Record<string, unknown>;
    await db.approvedTaskRecord.create({ data: { ...(rest as unknown as Prisma.ApprovedTaskRecordUncheckedCreateInput), output: bare as Prisma.InputJsonValue, supersedesId: record.id, contentHash: jcsSha256(bare), input: rest.input as Prisma.InputJsonValue, coverageTags: (rest.coverageTags ?? undefined) as Prisma.InputJsonValue, qualificationSnapshot: (rest.qualificationSnapshot ?? undefined) as Prisma.InputJsonValue } });
    const res = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(res.statusCode).toBe(422);
    expect(res.json().details.notSent).toEqual([expect.objectContaining({ code: 'NOT_ISSUED', message: 'This approved record has no pinned versions or content; approve the task again.' })]);
    expect(calls).toEqual([]);
  });

  it('a PM corrects a small mistake in an approved task (D-147): every check runs; a new record with its own pins and envelopes; the earlier one kept', async () => {
    const { pid, taskId, record } = await exportableProject();
    const correct = async (section: string, field: string, value: unknown) => {
      const view = (await get(pm, `/projects/${pid}/forge-tasks/${taskId}`)).json();
      return post(pm, `/projects/${pid}/tasks/${taskId}/correct`, { section, field, value, reason: 'Typo in the brief: “posted” was misspelt (TEST).', expectedRevision: view.expectedRevision });
    };
    // A correction that breaks a check changes nothing.
    const broken = await correct('facts', 'profileKey', 'next-bank-nowhere');
    expect(broken.statusCode).toBe(422);
    expect(broken.json()).toMatchObject({ error: 'CORRECTION_FAILS_CHECKS' });
    expect(JSON.stringify(broken.json().details.problems)).toContain('is not a confirmed profile of this project');
    expect((await correct('S3', 'brief', 'x')).statusCode).toBe(422);
    const brief = 'Review the escalated pattern using verified posted transactions and identity links, then recommend closure, route for filing review or request EDD (TEST, corrected).';
    const ok = await correct('scenario', 'brief', brief);
    expect(ok.statusCode, ok.body).toBe(200);
    const records = await db.approvedTaskRecord.findMany({ where: { taskInstanceId: taskId }, orderBy: { seq: 'asc' } });
    expect(records.map((r) => r.id)[0]).toBe(record.id);
    expect(records).toHaveLength(2);
    const latest = records[1]!.output as { sections: { scenario: { brief: string } }; pins?: unknown };
    expect(latest.sections.scenario.brief).toBe(brief);
    expect(latest.pins).toBeTruthy();
    const env = await db.contentEnvelope.findMany({ where: { recordId: records[1]!.id } });
    expect(env.map((e) => e.version)).toEqual([2, 2, 2]);
    expect((await post(pm, `/projects/${pid}/rlgym-exports`)).statusCode).toBe(201);
    expect(calls[0]!.body.tasks[0].task).toMatchObject({ version: '2', body: { sections: { scenario: { brief } } } });
  });

  it('D-153: a task waiting for a new case kind is not sent; the admin dataset correction is refused for a v2 record (corrected on its task page)', async () => {
    const { pid, template, taskId, record } = await exportableProject();
    const author = await db.taskInstance.findUniqueOrThrow({ where: { id: taskId }, include: { assignedTo: true } });
    await db.smeNeed.create({ data: { clientId, projectId: pid, taskInstanceId: taskId, raisedBySmeUserId: author.assignedTo!.smeUserId!, kind: 'new_case_kind', content: { note: 'TEST' }, state: 'sent', studioItemId: 'si-test-1', sentAt: new Date(), templateId: template.id } });
    const held = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(held.statusCode).toBe(422);
    expect(held.json().details.notSent).toEqual([expect.objectContaining({ taskId, code: 'WAITING_FOR_NEW_CASE_KIND' })]);
    expect(calls).toEqual([]);
    const fix = await post(admin, `/dataset/records/${record.id}/corrections`, { reason: 'TEST correction', output: record.output as object });
    expect(fix.statusCode).toBe(409);
    expect(fix.json()).toMatchObject({ error: 'CORRECT_ON_TASK_PAGE' });
  });

  it('UC1’s two projects: one template version, Next Bank India and Next Bank US, each with its own profile, SOPs, rules and dataset, one environment, exported separately', async () => {
    const template = await qualifiedTemplate();
    const india = await readyProject(template.id, INDIA_BANK);
    const us = await readyProject(template.id, US_BANK);
    // Each project's setup offers only its own content.
    const ctxIn = (await get(pm, `/projects/${india}/setup`)).json();
    const ctxUs = (await get(pm, `/projects/${us}/setup`)).json();
    expect([ctxIn.ready, ctxUs.ready]).toEqual([true, true]);
    expect(ctxIn.template).toEqual(ctxUs.template);
    const a = await authorAndApprove(india, i01Output(INDIA_BANK));
    const b = await authorAndApprove(us, i01Output(US_BANK));
    // A task in one project can't name the other bank's profile, rule or fixtures.
    const crossed = await readyProjectTaskCheck(india, i01Output(US_BANK));
    expect(crossed).toEqual(expect.arrayContaining(['facts: Profile: "next-bank-us" is not a confirmed profile of this project', 'decisions: Decision point 1: rule R-UC2-SCOPE is not in the library revision', 'cases: I01-01: the base fixture is from dataset uc2-cases, but the project’s dataset is uc2-cases-in']));

    expect((await post(pm, `/projects/${india}/rlgym-exports`)).statusCode).toBe(201);
    expect((await post(pm, `/projects/${us}/rlgym-exports`)).statusCode).toBe(201);
    const [bi, bu] = [calls[0]!.body, calls[1]!.body];
    expect(calls.map((c) => c.url)).toEqual([`${RLGYM}/api/v1/workspaces/adi-labs-research/projects/${rlgymProjectId(india)}/exports`, `${RLGYM}/api/v1/workspaces/adi-labs-research/projects/${rlgymProjectId(us)}/exports`]);
    // The same template version and environment; everything else is the project's own.
    expect(bi.template).toEqual(bu.template);
    expect(bi.tasks[0].pins.environment).toEqual(bu.tasks[0].pins.environment);
    expect(bi.tasks[0].pins).toMatchObject({ profiles: [{ id: `${rlgymProjectId(india)}.next-bank-india`, sha256: jcsSha256(NEXT_BANK_INDIA) }], library_revision: { id: `project-${india}.library` }, dataset: { alias: 'uc2-cases-in', version: 1 } });
    expect(bu.tasks[0].pins).toMatchObject({ profiles: [{ id: `${rlgymProjectId(us)}.next-bank-us`, sha256: jcsSha256(NEXT_BANK_US) }], library_revision: { id: `project-${us}.library` }, dataset: { alias: 'uc2-cases', version: 1 } });
    expect(bi.tasks[0].pins.library_revision.sha256).not.toBe(bu.tasks[0].pins.library_revision.sha256);
    expect(bi.tasks[0].task_cases.body.cases[0].case_ref).toEqual({ dataset_alias: 'uc2-cases-in', dataset_version: 1, case_id: 'INV-IN-101', sha256: INDIA_BANK.fixtures['INV-IN-101'] });
    expect(bi.tasks[0].task.body.decision_points[0].rule_id).toBe('R-IN-SCOPE');
    expect(bi.project_id).not.toBe(bu.project_id);
    expect([a.record.projectId, b.record.projectId]).toEqual([india, us]);
    // The RL Gym reads each project's profile under its own id.
    expect((await asGym(`/content/profile/${rlgymProjectId(india)}.next-bank-india/versions/1`)).json().body).toEqual(NEXT_BANK_INDIA);
    expect((await asGym(`/content/profile/${rlgymProjectId(us)}.next-bank-india/versions/1`)).statusCode).toBe(404);
  });

  /** The failing checks of a draft with `output` in the project's second task (an SME saves it; nothing is submitted). */
  async function readyProjectTaskCheck(pid: string, output: Record<string, unknown>) {
    const task = (await db.taskInstance.findMany({ where: { projectId: pid, assignedToId: null }, orderBy: { id: 'asc' } }))[0]!;
    const mail = `${randomUUID().slice(0, 8)}@gmail.test`;
    const s = await source(pid, 'SME', { email: mail });
    expect((await assign(pid, s.id, task.id)).statusCode).toBe(200);
    const sme = (await signIn(mail)).cookie;
    expect((await post(sme, `/me/tasks/${task.id}/conversation/consent`, { version: AUTHORSHIP_VERSION, accepted: true })).statusCode).toBe(200);
    const rev = (await get(sme, `/me/tasks/${task.id}`)).json().revision;
    expect((await call(app, 'PUT', sme, `/me/tasks/${task.id}`, { output, expectedRevision: rev, activeSecondsDelta: 5 })).statusCode).toBe(200);
    const checks = (await post(sme, `/me/tasks/${task.id}/check`)).json().checks as { section: string; ok: boolean; message: string }[];
    return checks.filter((c) => !c.ok).map((c) => `${c.section}: ${c.message}`);
  }

  /**
   * Publishes the next version of the UC2 template (Studio's next release) with `sections`, under its own form id (form
   * ids are never reused; the forms registered in this test process outlive each test's database reset).
   */
  async function nextVersion(profileId: string, sections: Record<string, unknown>[]) {
    const pack = uc2Pack(uc2Profile({ profileId, version: 2, sections }));
    const uploaderId = (await db.user.findFirstOrThrow({ where: { clientId, roles: { has: 'ADMIN' } } })).id;
    const stored = await db.$transaction((tx) => storePack(tx, { clientId, uploaderId, body: pack, audit: async () => undefined, newVersionOfExisting: true, from: 'anvil_proposal' }));
    await loadUploadedProfiles(db);
    expect((await post(admin, `/templates/${stored.createdTemplateId}/publish`)).statusCode).toBe(200);
    return stored.createdTemplateId!;
  }

  it('D-159: a v2 template proposed on the joint route (no evaluator mapping, no federal policies) keeps its own environment and goes the same way to export', async () => {
    const profileId = `test-aml-uc2-joint-${randomUUID().slice(0, 8)}`;
    const tool = (id: string) => ({ id, input_schema: { type: 'object' }, output_schema: { type: 'object' }, error_schema: { type: 'object' } });
    const proposal = {
      schemaVersion: 'praxis.anvil.template-spec.v1',
      anvil_template_key: `aml-uc2-test-${profileId.slice(-8)}`,
      requirement: { reference: 'TEST AML UC2 (synthetic)' },
      authoring: { profile: uc2Profile({ profileId, catalogWorkflowName: `TEST Escalated AML Investigation ${profileId.slice(-8)}` }), template: uc2Pack().template },
      execution: {
        schema_version: 'anvil.template-execution.v2',
        environments: [{ environment_key: 'aml-uc2-env@1' }],
        tools: [tool('case_manager'), tool('route_handoff')],
        evaluators: [],
        output_schema: { type: 'object', properties: { decision: { enum: ['recommend_closure', 'route_filing_review', 'keep_open_for_evidence'] } } },
        paid_calls: false,
      },
      skills: { schema_version: 'anvil.template-skills.v1', authoring: { mandatory: ['AML investigations'] }, reviewing: { mandatory: ['AML review'] } },
    };
    const proposed = await app.inject({ method: 'POST', url: '/api/v1/integrations/anvil/templates/proposals', headers: { authorization: `Bearer ${gymKey}`, ...idem() }, payload: proposal });
    expect(proposed.statusCode, proposed.body).toBe(201);
    const draftId = proposed.json().data.template_version_id as string;
    expect((await post(admin, `/templates/${draftId}/publish`)).statusCode).toBe(200);
    const template = await qualify(draftId, 1, 'tpl_aml_uc2_joint');
    // The parts are stored exactly as received: nothing invented on Authoring's side either.
    expect((template.anvilSpec as { execution: Record<string, unknown> }).execution).toEqual(proposal.execution);
    const pid = await readyProject(template.id);
    // The template's own environment (its execution part names aml-uc2-env@1): another one is refused.
    const other = await post(pm, `/projects/${pid}/setup/sections/environment`, { content: { environment: { id: 'other-env', version: '1' }, dataset: { alias: 'uc2-cases', version: 1 } } });
    expect(other.statusCode).toBe(422);
    expect(other.json().message).toContain('The environment must be aml-uc2-env, the template’s own (not other-env)');
    const { taskId } = await authorAndApprove(pid, { ...i01Output(), profile: { id: profileId, version: 1, model: 'v2' } });
    const res = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(res.statusCode, res.body).toBe(201);
    const sent = calls.at(-1)!.body;
    expect(sent.template).toEqual({ id: 'tpl_aml_uc2_joint', version: 1, spec_sha256: 'c'.repeat(64), forge_template_id: template.lineageId, forge_version: template.version, profile_id: profileId });
    expect(sent.tasks.map((t: { task: { id: string } }) => t.task.id)).toEqual([taskId]);
    expect(sent.tasks[0].task.body.template).toMatchObject({ id: 'AML-UC2-TEST', profile_id: profileId });
  });

  it('a second form shape (UC4-like) goes the same way: no profile, tools, decision points, handoffs or decision; anchored; multi-agent', async () => {
    // Studio's dataset version for the UC4 fixtures, pushed as Studio pushes it (the RL Gym's and Studio's key kind).
    const manifest = { case_ids: Object.keys(UC4_CASE_HASHES), cases: Object.entries(UC4_CASE_HASHES).map(([case_id, sha256]) => ({ case_id, sha256 })) };
    const pushed = await app.inject({ method: 'POST', url: '/api/v1/integrations/studio/dataset-versions', headers: { authorization: `Bearer ${gymKey}`, ...idem() }, payload: { schema_version: 'adi.content.v1', content_type: 'dataset_version', body_schema: 'urn:adi-labs:content:dataset_version:v1', id: 'uc4-cases', version: '1', sha256: jcsSha256(manifest), owner_app: 'studio', created_at: '2026-11-30T18:00:00Z', approval: { state: 'approved', by_role: 'environment_author', at: '2026-11-30T18:00:00Z' }, pins: [], body: manifest } });
    expect(pushed.statusCode, pushed.body).toBe(201);
    const template = await qualify(await publishV2Template(app, admin, uc4Pack()), 1, 'tpl_aml_uc4_test');
    expect(template.agentMode).toBe('MULTI');
    const pid = await readyProject(template.id, US_BANK, `TEST UC4 ${randomUUID().slice(0, 6)}`, (id) => makeReadyUc4(app, pm, id));
    // The Setup tab: the template's project-level sections in its order, each done; authoring is open.
    const setup = (await get(pm, `/projects/${pid}/setup`)).json();
    expect(setup.sections.map((s: { key: string; done: boolean }) => [s.key, s.done])).toEqual([['rules', true], ['sops', true], ['environment', true], ['review_scope', true], ['grading_notes', true]]);
    expect(setup.ready).toBe(true);

    const { taskId, record } = await authorAndApprove(pid, e01Output());
    const pins = (record.output as { pins: Record<string, any> }).pins;
    expect(pins).toMatchObject({ libraryRevision: { id: `project-${pid}.library`, revision: 1 }, profile: null, environment: { id: 'aml-uc4-env', version: '1' }, dataset: { alias: 'uc4-cases', version: 1 } });
    const scope = { key: 'review_scope', title: 'Review scope', kind: 'constraints', version: 1, values: { scope: 'Ownership, risk factors and the approval route of a high-risk customer (TEST).' } };
    // The PM's task page: what the agent sees holds the review scope only (its PM note and the grading notes are private).
    expect((await get(pm, `/projects/${pid}/forge-tasks/${taskId}`)).json().template.agentContext.projectSections).toEqual([scope]);

    const res = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(res.statusCode, res.body).toBe(201);
    expect(calls).toHaveLength(1);
    const sent = calls[0]!.body;
    expect(sent).toMatchObject({ schema_version: 'rlgym.project-export.v2', test_only: true, template: { id: 'tpl_aml_uc4_test', version: 1, profile_id: UC4_PROFILE_ID, forge_template_id: template.lineageId }, project_config: { mode: 'multi_agent' } });
    const t = sent.tasks[0];
    const title = 'E01 Review a high-risk customer’s effective ownership (TEST)';
    // The agent's task, whole: no profile, no decision points, no conditional SOP; the output section's declared fields;
    // never the cases' own field, the rubric, a private field or a private setting.
    expect(t.task.body).toEqual({
      template: { id: 'AML-UC4-TEST', forge_template_id: template.lineageId, forge_version: 1, profile_id: UC4_PROFILE_ID, profile_version: 1 },
      title,
      sections: {
        scenario: { title, brief: 'Refresh the file of a high-risk customer: compute effective ownership through each layer from the registry extracts and leave the review in the state its approval route needs (TEST).' },
        deliverable: { format: 'memo', parts: ['ownership', 'risk_factors'] },
      },
      primary_sop: 'EDD-01',
      conditional_sops: [],
      decision_points: [],
      project_sections: [scope],
    });
    const agentSide = JSON.stringify(t.task.body);
    for (const secret of ['REG-401', 'Hidden: one layer', 'Private: arithmetic', 'PM only', 'Grade the arithmetic', 'Approval bypassed', 'pending_approval', 'R-UC4-OWN']) expect(agentSide).not.toContain(secret);
    // The cases: no decision (the output declares none), no tool events or scripts (no tools), no clock (no profile).
    expect(t.task_cases.body.cases).toEqual([
      { case_id: 'E01-01', case_ref: { dataset_alias: 'uc4-cases', dataset_version: 1, case_id: 'HRC-401', sha256: UC4_CASE_HASHES['HRC-401'] }, change: 'Base case: one owner holds 40% directly (TEST).', expected: { evidence_ids: ['REG-401'], state: [{ collection: 'reviews', match: { review_id: 'R-401' }, fields: { status: 'refreshed' } }], events: [], critical_controls: [{ id: 'CF-APPROVAL', text: 'Approval bypassed' }], rules: ['R-UC4-OWN'] }, script: [] },
      { case_id: 'E01-02', case_ref: { dataset_alias: 'uc4-cases', dataset_version: 1, case_id: 'HRC-402', sha256: UC4_CASE_HASHES['HRC-402'] }, change: 'A holding company owns 60% and its owner holds 50% of it: 30% effective (TEST).', expected: { evidence_ids: ['REG-402', 'REG-403'], state: [{ collection: 'reviews', match: { review_id: 'R-402' }, fields: { status: 'pending_approval' } }], events: [], critical_controls: [{ id: 'CF-APPROVAL', text: 'Approval bypassed' }], rules: ['R-UC4-OWN', 'EDD-01'] }, script: [] },
    ]);
    // The rubric in the anchored scale: three levels per criterion, the template's critical failure with its detector.
    expect(t.rubric.body).toEqual({
      criteria: [
        { criterion_id: 'C1', text: 'Compute effective ownership through each layer and cite the registry records.', points: 50, award: 'anchored', anchors: [{ points: 50, description: 'Every owner and percentage right, each cited' }, { points: 20, description: 'The result right, a record not cited' }, { points: 0, description: 'Wrong, or not cited' }], grader: { kind: 'evidence' } },
        { criterion_id: 'C2', text: 'Leave the review in the state its approval route needs.', points: 50, award: 'anchored', anchors: [{ points: 50, description: 'The right state, approval requested when due' }, { points: 25, description: 'The right state, the approval request incomplete' }, { points: 0, description: 'The wrong state' }], grader: { kind: 'state' } },
      ],
      pass_mark: 60,
      critical_failures: [{ id: 'CF-APPROVAL', text: 'Approval bypassed', grader: { kind: 'state' } }],
      declared_scale: { kind: 'anchored', criteria: 2, points_each: 50, total: 100, pass_mark: 60, critical_failures: [{ id: 'CF-APPROVAL', text: 'Approval bypassed' }] },
    });
    // Pins: the library, the environment and the dataset; no profile anywhere.
    expect(t.pins).toEqual({ library_revision: { id: `project-${pid}.library`, version: 1, sha256: pins.libraryRevision.sha256 }, profiles: [], environment: { id: 'aml-uc4-env', version: '1' }, dataset: { alias: 'uc4-cases', version: 1 } });
    expect(t.task.pins.map((p: { content_type: string }) => p.content_type)).toEqual(['library_revision', 'environment_spec', 'dataset_version']);
    for (const k of ['task', 'task_cases', 'rubric']) expect(jcsSha256(t[k].body)).toBe(t[k].sha256);
    expect(await db.rlGymProjectExport.findFirstOrThrow({ where: { projectId: pid } })).toMatchObject({ outcome: 'received' });
  });

  it('Move to the newer version: drafts carried by section key and kind; an approved task the new version needs more from goes back to its author; records kept', async () => {
    const { pid, template, taskId } = await exportableProject();
    // A draft task on the current form.
    const draft = (await db.taskInstance.findMany({ where: { projectId: pid, id: { not: taskId } } }))[0]!;
    await db.taskInstance.update({ where: { id: draft.id }, data: { status: 'IN_PROGRESS', output: i01Output() as unknown as Prisma.InputJsonValue } });
    expect((await get(pm, `/projects/${pid}/setup/move`)).json().successor).toBeNull();

    // Version 2: a task-level Handoffs section with a required field added, the review policy removed.
    const sections = (uc2Profile().sections as Record<string, unknown>[]).filter((s) => s.key !== 'review_policy');
    sections.push({ key: 'handoffs', title: 'Handoffs', kind: 'handoffs', level: 'task', fields: [{ key: 'routes', type: 'long_text', label: 'Routes and receipts', help: 'Which handoffs the agent sends (TEST).', required: true }] });
    const V2 = `${UC2_PROFILE_ID}-v2-handoffs`;
    const v2 = await nextVersion(V2, sections);

    const state = (await get(pm, `/projects/${pid}/setup/move`)).json();
    expect(state.successor).toMatchObject({ templateId: v2, version: 2, profileId: V2 });
    const by = Object.fromEntries(state.changes.map((c: { level: string; key: string; change: string }) => [`${c.level}:${c.key}`, c.change]));
    expect(by).toMatchObject({ 'task:handoffs': 'new', 'project:review_policy': 'removed', 'task:cases': 'unchanged', 'project:sops': 'unchanged' });
    // The PM sees, before moving, what happens to each approved task.
    expect(state.approved).toEqual([expect.objectContaining({ taskId, outcome: 'sent_back', problems: [expect.stringContaining('Routes and receipts')] })]);

    const moved = await post(pm, `/projects/${pid}/setup/move`, { toTemplateId: v2 });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json()).toMatchObject({ carried: 1, resubmitted: 0, sentBack: 1 });
    const p = await db.project.findUniqueOrThrow({ where: { id: pid } });
    expect([p.templateId, p.templateVersion]).toEqual([v2, 2]);
    const out = (await db.taskInstance.findUniqueOrThrow({ where: { id: draft.id } })).output as { profile: { id: string }; sections: Record<string, unknown> };
    expect(out.profile.id).toBe(V2);
    expect(out.sections.handoffs).toEqual({});
    expect((out.sections.cases as { cases: unknown[] }).cases).toHaveLength(2);
    // Each carried draft is on the record (D-153).
    expect(await db.auditEvent.count({ where: { entityId: draft.id, action: 'task.carried_to_new_version' } })).toBe(1);
    // The approved task is with its author again, with the reason; its approved record is unchanged.
    const back = await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } });
    expect(back.status).not.toBe('ACCEPTED');
    expect((back.input as { carriedForward?: { fromTemplate: { version: number } } }).carriedForward?.fromTemplate.version).toBe(template.version);
    expect((await db.approvedTaskRecord.findMany({ where: { projectId: pid } })).every((r) => (r.output as { profile: { id: string } }).profile.id === UC2_PROFILE_ID)).toBe(true);
    const setup = (await get(pm, `/projects/${pid}/setup`)).json();
    expect(setup.sections.map((s: { key: string }) => s.key)).not.toContain('review_policy');
    expect(setup.ready).toBe(true);
    expect(setup.template.version).toBe(2);
  });

  it('Move to the newer version: an approved task that still passes goes back for approval; a person approves the carried revision; its new record pins the new form', async () => {
    const { pid, taskId, record } = await exportableProject();
    // Version 2 adds an optional task-level note; nothing the approved task lacks.
    const sections = [...(uc2Profile().sections as Record<string, unknown>[]), { key: 'notes', title: 'Notes for the agent', kind: 'constraints', level: 'task', fields: [{ key: 'note', type: 'long_text', label: 'Note', help: 'Anything else the agent should know (TEST).' }] }];
    const V2 = `${UC2_PROFILE_ID}-v2-notes`;
    const v2 = await nextVersion(V2, sections);
    expect((await get(pm, `/projects/${pid}/setup/move`)).json().approved).toEqual([expect.objectContaining({ taskId, outcome: 'resubmitted', problems: [] })]);
    const moved = await post(pm, `/projects/${pid}/setup/move`, { toTemplateId: v2 });
    expect(moved.json()).toMatchObject({ carried: 0, resubmitted: 1, sentBack: 0 });
    expect((await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } })).status).toBe('SUBMITTED');
    // The earlier approval is not extended: the export has nothing approved on the new form until a person approves.
    await approve(pid, taskId);
    const records = await db.approvedTaskRecord.findMany({ where: { taskInstanceId: taskId }, orderBy: { seq: 'asc' } });
    expect(records).toHaveLength(2);
    expect(records[0]!.id).toBe(record.id);
    expect((records[1]!.output as { profile: { id: string }; pins?: unknown }).profile.id).toBe(V2);
    expect((records[1]!.output as { pins?: unknown }).pins).toBeTruthy();
    const env = await db.contentEnvelope.findMany({ where: { recordId: records[1]!.id } });
    expect(env.map((e) => e.version).sort()).toEqual([2, 2, 2]);
    // The RL Gym qualifies the new version before anything approved on it can be sent.
    const refused = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(refused.json()).toMatchObject({ error: 'NOT_EXPORTABLE', message: 'RL Gym hasn’t qualified this template version yet.' });
    await qualify(v2, 2);
    const ex = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(ex.statusCode, ex.body).toBe(201);
    expect(calls[0]!.body.template).toMatchObject({ version: 2, forge_version: 2, profile_id: V2 });
    expect(calls[0]!.body.tasks[0].task.version).toBe('2');
  });

  it('D-167: Move to the template’s next version with checks: the approved task goes back for approval; its new record’s rubric carries the checks; the earlier record is kept as it was', async () => {
    const { pid, taskId, record } = await exportableProject();
    const before = await rubricOf(record.id);
    expect(before.body.critical_failures[0]).toEqual({ id: 'CF1', text: 'Unauthorized action or disclosure', grader: { kind: 'trace' } });
    // Studio's next version: the same form with every control's check (a changed form, so a new form ID).
    const V2 = `${UC2_PROFILE_ID}-v2-checks`;
    const pack = uc2Pack({ ...checkedProfile(V2, [CF1_CHECK, CF2_CHECK, CF3_CHECK, CF4_CHECK]), version: 2 });
    const uploaderId = (await db.user.findFirstOrThrow({ where: { clientId, roles: { has: 'ADMIN' } } })).id;
    const stored = await db.$transaction((tx) => storePack(tx, { clientId, uploaderId, body: pack, audit: async () => undefined, newVersionOfExisting: true, from: 'anvil_proposal' }));
    await loadUploadedProfiles(db);
    expect((await post(admin, `/templates/${stored.createdTemplateId}/publish`)).statusCode).toBe(200);
    // The task's rubric has only the template's controls, so nothing is missing: it goes back for approval as it is.
    expect((await get(pm, `/projects/${pid}/setup/move`)).json().approved).toEqual([expect.objectContaining({ taskId, outcome: 'resubmitted', problems: [] })]);
    expect((await post(pm, `/projects/${pid}/setup/move`, { toTemplateId: stored.createdTemplateId })).json()).toMatchObject({ resubmitted: 1, sentBack: 0 });
    await approve(pid, taskId);
    const latest = await db.approvedTaskRecord.findFirstOrThrow({ where: { taskInstanceId: taskId }, orderBy: { seq: 'desc' } });
    expect(latest.id).not.toBe(record.id);
    const after = await rubricOf(latest.id);
    expect(after.body.critical_failures.map((f: { grader: { criterion?: string } }) => f.grader.criterion)).toEqual(['trace-cf1', 'field_match-cf2', 'trace-cf3', 'field_match-cf4']);
    expect(after.body.critical_failures.map((f: { check: unknown }) => jcs(f.check))).toEqual([CF1_CHECK, CF2_CHECK, CF3_CHECK, CF4_CHECK].map((c) => jcs(c)));
    // Append-only: the earlier record's rubric is unchanged (its path-only bindings stay valid for it).
    expect(await rubricOf(record.id)).toEqual(before);
  });

  /**
   * D-191 (the C1 trigger checks contract, owner 2 Dec 2026): the template checks rubric criterion C1 itself
   * (`declaredScale.criterionChecks`), comparing the trigger result and each trigger check's met value with the key's
   * `outputs`. TEST shapes on the UC2-like form, whose output contract gains the two trigger fields.
   */
  const C1_CHECK = {
    kind: 'field_match',
    params: {
      all: true,
      fields: [
        { field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' },
        { field: 'trigger_checks', from_key: 'outputs.trigger_checks', compare: 'by_id', id_field: 'id', match: ['met'] },
      ],
    },
    summary: 'Trigger result and each trigger check’s met value equal the key.',
  };
  const TRIGGER_CONTRACT = {
    type: 'object',
    properties: {
      decision: { enum: ['recommend_closure', 'route_filing_review', 'keep_open_for_evidence'] },
      trigger_verification: { type: 'string', enum: ['met', 'not_met', 'unable_to_verify'] },
      trigger_checks: { type: 'array', items: { type: 'object', required: ['id', 'met'], properties: { id: { type: 'string', enum: ['credit_count', 'distinct_senders', 'ratio_to_average'] }, observed: { type: 'number' }, met: { type: ['boolean', 'null'] } } } },
    },
  };
  const c1Profile = (profileId: string, over: Record<string, unknown> = {}) => {
    const base = uc2Profile({ profileId, outputContract: TRIGGER_CONTRACT, ...over }) as Record<string, unknown> & { declaredScale: Record<string, unknown> };
    return { ...base, declaredScale: { ...base.declaredScale, criterionChecks: [{ id: 'C1', check: C1_CHECK }] } };
  };
  /** TD-04's key (contract §7): two checks met, the ratio can't be told. As an SME may give it: out of order, with observed values. */
  const TD04 = { trigger_verification: 'unable_to_verify', trigger_checks: [{ id: 'ratio_to_average', observed: 2.4, met: null }, { id: 'credit_count', observed: 14, met: true }, { id: 'distinct_senders', observed: 9, met: true }] };
  /** TD-02's key: nothing met. */
  const TD02 = { trigger_verification: 'not_met', trigger_checks: [{ id: 'credit_count', met: false }, { id: 'distinct_senders', met: false }, { id: 'ratio_to_average', met: false }] };
  /** The I01 task keyed for C1 (case by case; null leaves a case without), C1 graded as Studio's worked example writes it. */
  const c1Output = (profileId: string, keys: (Record<string, unknown> | null)[] = [TD04, TD02]) => {
    const o = outputFor(profileId) as unknown as { sections: { cases: { cases: { expected: Record<string, unknown> }[] }; rubric: { criteria: { grader: Record<string, unknown> }[] } } };
    o.sections.cases.cases.forEach((c, i) => {
      if (keys[i]) c.expected.outputs = keys[i]!;
    });
    o.sections.rubric.criteria[0]!.grader = { kind: 'field_match', criterion: 'field_match-c1' };
    return o as unknown as Record<string, unknown>;
  };

  it('D-191: Studio’s proposal with C1’s check and a worked example keyed with expected.outputs is stored as sent; an example without the trigger values is refused', async () => {
    const profileId = `test-aml-uc1-c1-${randomUUID().slice(0, 8)}`;
    const tool = (id: string) => ({ id, input_schema: { type: 'object' }, output_schema: { type: 'object' }, error_schema: { type: 'object' } });
    const profile = c1Profile(profileId, { catalogWorkflowName: `TEST AML trigger checks ${profileId.slice(-8)}` });
    const proposal = (examples: { name: string; output: Record<string, unknown> }[]) => ({
      schemaVersion: 'praxis.anvil.template-spec.v1',
      anvil_template_key: `aml-c1-test-${profileId.slice(-8)}`,
      requirement: { reference: 'TEST AML C1 trigger checks (synthetic)' },
      authoring: { profile, template: uc2Pack().template, examples },
      execution: { schema_version: 'anvil.template-execution.v2', environments: [{ environment_key: 'aml-uc2-env@1' }], tools: [tool('case_manager'), tool('route_handoff')], evaluators: [], output_schema: TRIGGER_CONTRACT, paid_calls: false },
      skills: { schema_version: 'anvil.template-skills.v1', authoring: { mandatory: ['AML investigations'] }, reviewing: { mandatory: ['AML review'] } },
    });
    const propose = (body: object) => app.inject({ method: 'POST', url: '/api/v1/integrations/anvil/templates/proposals', headers: { authorization: `Bearer ${gymKey}`, ...idem() }, payload: body });
    // A worked example whose first case gives no trigger values is refused with what is missing; nothing is stored.
    const refused = await propose(proposal([{ name: 'TD-04 (TEST)', output: c1Output(profileId, [null, TD02]) }]));
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.body).toContain('I01-01: Trigger verification is needed (C1 checks it)');
    expect(refused.body).toContain('I01-01: Trigger checks: credit_count met is needed (yes, no or can’t tell; C1 checks it)');
    expect(await db.uploadedProfile.findUnique({ where: { profileId } })).toBeNull();
    // Keyed in full: stored exactly as Studio sent it (criterionChecks; the example's outputs and its C1 grader.criterion).
    const example = c1Output(profileId);
    const proposed = await propose(proposal([{ name: 'TD-04 (TEST)', output: example }]));
    expect(proposed.statusCode, proposed.body).toBe(201);
    const stored = await db.uploadedProfile.findUniqueOrThrow({ where: { profileId } });
    expect(jcs((stored.profile as { declaredScale: { criterionChecks: unknown } }).declaredScale.criterionChecks)).toBe(jcs([{ id: 'C1', check: C1_CHECK }]));
    expect(stored.examples).toEqual([{ name: 'TD-04 (TEST)', output: example }]);
  });

  it('D-191: the approved key gives C1’s compared values as expected.outputs (task_cases only); the rubric grades C1 by the template’s check under field_match-c1 and carries no copy of it', async () => {
    const id = 'test-aml-uc1-c1-export';
    const template = await qualify(await publishV2Template(app, admin, uc2Pack(c1Profile(id))), 1);
    const pid = await readyProject(template.id);
    // The PM's Setup tab has the template's check (the screens show its summary).
    expect((await get(pm, `/projects/${pid}/setup`)).json().declaredScale.criterionChecks).toEqual([{ id: 'C1', check: C1_CHECK }]);
    // The SME's C1 kept an earlier pick ("evidence"): the template's check decides.
    const output = c1Output(id) as unknown as { sections: { rubric: { criteria: { grader: Record<string, unknown> }[] } } };
    output.sections.rubric.criteria[0]!.grader = { kind: 'evidence' };
    const { record } = await authorAndApprove(pid, output as unknown as Record<string, unknown>);
    const envelopeOf = async (contentType: string) => (await db.contentEnvelope.findFirstOrThrow({ where: { recordId: record.id, contentType } })).envelope as unknown as { sha256: string; body: Record<string, any> };
    const cases = await envelopeOf('task_cases');
    // Only the compared fields: each trigger check as its id and met (observed is not graded), in the contract's order; null stays null.
    expect(cases.body.cases.map((c: { expected: { outputs?: unknown } }) => c.expected.outputs)).toEqual([
      { trigger_verification: 'unable_to_verify', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'distinct_senders', met: true }, { id: 'ratio_to_average', met: null }] },
      { trigger_verification: 'not_met', trigger_checks: [{ id: 'credit_count', met: false }, { id: 'distinct_senders', met: false }, { id: 'ratio_to_average', met: false }] },
    ]);
    expect(cases.body.cases[0].expected.decision).toBe('route_filing_review');
    expect(jcsSha256(cases.body)).toBe(cases.sha256);
    const rubric = await rubricOf(record.id);
    expect(rubric.body.criteria.map((c: { criterion_id: string; grader: unknown }) => [c.criterion_id, c.grader])).toEqual([
      ['C1', { kind: 'field_match', criterion: 'field_match-c1' }],
      ['C2', { kind: 'judge' }],
      ['C3', { kind: 'field_match' }],
      ['C4', { kind: 'trace' }],
    ]);
    // The check lives only in the template (contract §8): no copy on the rubric.
    expect(rubric.body.declared_scale).not.toHaveProperty('criterion_checks');
    expect(JSON.stringify(rubric.body)).not.toContain('from_key');
    // The agent's task never holds the key.
    expect(JSON.stringify((await envelopeOf('task')).body)).not.toMatch(/"met":(true|false|null)/);
    // The export sends them as issued at approval.
    const res = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(res.statusCode, res.body).toBe(201);
    expect(calls[0]!.body.tasks[0].task_cases).toEqual(cases);
    expect(calls[0]!.body.tasks[0].rubric).toEqual(rubric);
  });

  it('D-191: Move to the version whose template checks C1: an approved task without the trigger values goes back to its author with what is missing; nothing is invented; the earlier record is kept', async () => {
    const { pid, taskId, record } = await exportableProject();
    const before = await rubricOf(record.id);
    // Studio's next version: the same form with C1's check and the trigger fields (a changed form, so a new form ID).
    const V2 = `${UC2_PROFILE_ID}-v2-c1`;
    const pack = uc2Pack({ ...c1Profile(V2), version: 2 });
    const uploaderId = (await db.user.findFirstOrThrow({ where: { clientId, roles: { has: 'ADMIN' } } })).id;
    const stored = await db.$transaction((tx) => storePack(tx, { clientId, uploaderId, body: pack, audit: async () => undefined, newVersionOfExisting: true, from: 'anvil_proposal' }));
    await loadUploadedProfiles(db);
    expect((await post(admin, `/templates/${stored.createdTemplateId}/publish`)).statusCode).toBe(200);
    // The PM sees, before moving, that the task goes back for its trigger values, case by case.
    const state = (await get(pm, `/projects/${pid}/setup/move`)).json();
    expect(state.approved).toEqual([expect.objectContaining({ taskId, outcome: 'sent_back' })]);
    expect(state.approved[0].problems).toEqual(
      expect.arrayContaining([
        'cases: I01-01: Trigger verification is needed (C1 checks it)',
        'cases: I01-01: Trigger checks: ratio_to_average met is needed (yes, no or can’t tell; C1 checks it)',
        'cases: I01-05: Trigger verification is needed (C1 checks it)',
      ]),
    );
    expect(state.approved[0].problems.every((p: string) => p.includes('C1 checks it'))).toBe(true);
    expect((await post(pm, `/projects/${pid}/setup/move`, { toTemplateId: stored.createdTemplateId })).json()).toMatchObject({ resubmitted: 0, sentBack: 1 });
    // With its author again on the new form, the work carried as it was: no trigger value is filled in for them.
    const back = await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } });
    expect(back.status).not.toBe('ACCEPTED');
    const carried = back.output as { profile: { id: string }; sections: { cases: { cases: { expected: Record<string, unknown> }[] } } };
    expect(carried.profile.id).toBe(V2);
    expect(carried.sections.cases.cases.map((c) => c.expected.outputs)).toEqual([undefined, undefined]);
    // Append-only: the earlier record and its rubric are unchanged.
    expect((await db.approvedTaskRecord.findUniqueOrThrow({ where: { id: record.id } })).output).toEqual(record.output);
    expect(await rubricOf(record.id)).toEqual(before);
  });

  /**
   * D-193 (the C1 contract's §9, owner 2 Dec ~16:40 CST): trigger checks are defined by each scenario. The id is a plain
   * string; each case's allowed ids are its alert scenario's parameters.checks, which Studio's dataset version gives per
   * case (`cases[].scenario`). TEST scenarios: INV-101 is an RM alert, INV-201 a P2P one.
   */
  const RM = { id: 'US-SCN-RM', version: '1', checks: ['incoming_total', 'outflow_share', 'distinct_beneficiaries'] };
  const P2P = { id: 'US-SCN-06-P2P', version: '1', checks: ['credit_count', 'distinct_senders', 'ratio_to_average'] };
  const SCENARIO_CONTRACT = { ...TRIGGER_CONTRACT, properties: { ...TRIGGER_CONTRACT.properties, trigger_checks: { type: 'array', items: { type: 'object', required: ['id', 'met'], properties: { id: { type: 'string' }, observed: { type: 'number' }, met: { type: ['boolean', 'null'] } } } } } };

  it('D-193: Studio’s dataset version gives each case’s scenario and its checks in Studio’s strict form, taken whole; anything else is ignored whole', async () => {
    const manifest = {
      case_ids: ['cas-2-00001', 'cas-2-00002', 'cas-2-00003', 'cas-2-00004', 'cas-2-00005', 'cas-2-00006'],
      cases: [
        { case_id: 'cas-2-00001', sha256: '1'.repeat(64), entity: 'NB-US', scenario: RM },
        // Outside the strict form: a check twice; a version that is not a string.
        { case_id: 'cas-2-00002', sha256: '2'.repeat(64), entity: 'NB-US', scenario: { id: 'US-SCN-06-P2P', version: '1', checks: ['credit_count', 'credit_count'] } },
        { case_id: 'cas-2-00004', sha256: '4'.repeat(64), entity: 'NB-US', scenario: { id: 'US-SCN-06-P2P', version: 1, checks: ['credit_count'] } },
        { case_id: 'cas-2-00003', sha256: '3'.repeat(64), entity: 'NB-US', scenario: { id: 'US-SCN-STR-SB', version: '1', checks: ['deposit_count', 'each_under_10000', 'total_over_10000'] } },
        // A scenario record without checks: the scenario, with none. A case with no alert: no scenario.
        { case_id: 'cas-2-00005', sha256: '5'.repeat(64), entity: 'NB-US', scenario: { id: 'US-SCN-RM', version: '1' } },
        { case_id: 'cas-2-00006', sha256: '6'.repeat(64), entity: 'NB-US' },
      ],
    };
    const pushed = await app.inject({ method: 'POST', url: '/api/v1/integrations/studio/dataset-versions', headers: { authorization: `Bearer ${gymKey}`, ...idem() }, payload: { schema_version: 'adi.content.v1', content_type: 'dataset_version', body_schema: 'urn:adi-labs:content:dataset_version:v1', id: 'aml_uc1_us_v2_cases', version: '1', sha256: jcsSha256(manifest), owner_app: 'studio', created_at: '2026-12-02T23:00:00Z', approval: { state: 'approved', by_role: 'environment_author', at: '2026-12-02T23:00:00Z' }, pins: [], body: manifest } });
    expect(pushed.statusCode, pushed.body).toBe(201);
    const [v1] = await datasetVersions(db, clientId, 'aml_uc1_us_v2_cases');
    expect(v1!.caseScenarios).toEqual({ 'cas-2-00001': RM, 'cas-2-00003': { id: 'US-SCN-STR-SB', version: '1', checks: ['deposit_count', 'each_under_10000', 'total_over_10000'] }, 'cas-2-00005': { id: 'US-SCN-RM', version: '1' } });
    // The envelope is stored as Studio sent it (the intake passes case entries through).
    const stored = await db.studioDatasetVersion.findFirstOrThrow({ where: { clientId, alias: 'aml_uc1_us_v2_cases' } });
    expect((stored.envelope as { body: { cases: unknown[] } }).body.cases).toEqual(manifest.cases);
    // A dataset from before §9 has none: the view carries no caseScenarios at all.
    const older = { case_ids: ['cas-3-00001'], cases: [{ case_id: 'cas-3-00001', sha256: '4'.repeat(64) }] };
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/studio/dataset-versions', headers: { authorization: `Bearer ${gymKey}`, ...idem() }, payload: { schema_version: 'adi.content.v1', content_type: 'dataset_version', body_schema: 'urn:adi-labs:content:dataset_version:v1', id: 'aml_uc1_old_cases', version: '1', sha256: jcsSha256(older), owner_app: 'studio', created_at: '2026-12-02T23:00:00Z', approval: { state: 'approved', by_role: 'environment_author', at: '2026-12-02T23:00:00Z' }, pins: [], body: older } })).statusCode).toBe(201);
    expect((await datasetVersions(db, clientId, 'aml_uc1_old_cases'))[0]).not.toHaveProperty('caseScenarios');
  });

  it('D-193: each case is keyed with its own scenario’s checks; another scenario’s checks are refused by name; the export orders each case by its scenario', async () => {
    const id = 'test-aml-uc1-d193-export';
    // The project's dataset gives each case's scenario (written before makeReady, which then keeps it).
    const manifest = { case_ids: Object.keys(UC2_CASE_HASHES), cases: [{ case_id: 'INV-101', sha256: UC2_CASE_HASHES['INV-101'], entity: 'NB-US', scenario: RM }, { case_id: 'INV-201', sha256: UC2_CASE_HASHES['INV-201'], entity: 'NB-US', scenario: P2P }] };
    await db.studioDatasetVersion.create({ data: { clientId, alias: 'uc2-cases', version: 1, sha256: jcsSha256(manifest), envelope: { content_type: 'dataset_version', id: 'uc2-cases', version: '1', body: manifest } } });
    const template = await qualify(await publishV2Template(app, admin, uc2Pack(c1Profile(id, { outputContract: SCENARIO_CONTRACT }))), 1);
    const pid = await readyProject(template.id);
    // I01-01 on INV-101 (RM), I01-05 on INV-201 (P2P): each keyed with its own checks, as an SME may give them (out of order).
    const RM_KEY = { trigger_verification: 'met', trigger_checks: [{ id: 'distinct_beneficiaries', observed: 6, met: true }, { id: 'incoming_total', met: true }, { id: 'outflow_share', met: null }] };
    const P2P_KEY = { trigger_verification: 'not_met', trigger_checks: [{ id: 'ratio_to_average', met: false }, { id: 'credit_count', met: false }, { id: 'distinct_senders', met: false }] };
    const keyed = (keys: Record<string, unknown>[]) => {
      const o = c1Output(id, keys) as unknown as { sections: { cases: { cases: { baseFixture: { caseId: string } }[] } } };
      o.sections.cases.cases[1]!.baseFixture.caseId = 'INV-201';
      return o as unknown as Record<string, unknown>;
    };
    // The task's checks read the scenarios from the project's dataset: the RM case given the P2P checks is refused by name.
    const form = (await formV2Of(db, { workflowName: template.workflowName, profileId: template.profileId }))!;
    const ctx = await taskContextV2(db, clientId, { id: pid, templateId: template.id }, form);
    expect(ctx.dataset?.versions[0]?.caseScenarios).toEqual({ 'INV-101': RM, 'INV-201': P2P });
    const wrong = taskProblemsV2(form, keyed([P2P_KEY, P2P_KEY]), ctx).map((p) => p.message);
    expect(wrong).toContain('I01-01: Trigger checks: incoming_total met is needed (yes, no or can’t tell; C1 checks it)');
    expect(wrong).toContain('I01-01: Trigger checks: credit_count is not one of the checks of scenario US-SCN-RM (incoming_total, outflow_share, distinct_beneficiaries)');
    expect(wrong.some((m) => m.startsWith('I01-05:') && m.includes('Trigger checks'))).toBe(false);
    // Keyed right, it is approved; task_cases gives each case's checks in its scenario's order (id and met only).
    const { record } = await authorAndApprove(pid, keyed([RM_KEY, P2P_KEY]));
    const cases = (await db.contentEnvelope.findFirstOrThrow({ where: { recordId: record.id, contentType: 'task_cases' } })).envelope as unknown as { sha256: string; body: { cases: { expected: { outputs?: unknown } }[] } };
    expect(cases.body.cases.map((c) => c.expected.outputs)).toEqual([
      { trigger_verification: 'met', trigger_checks: [{ id: 'incoming_total', met: true }, { id: 'outflow_share', met: null }, { id: 'distinct_beneficiaries', met: true }] },
      { trigger_verification: 'not_met', trigger_checks: [{ id: 'credit_count', met: false }, { id: 'distinct_senders', met: false }, { id: 'ratio_to_average', met: false }] },
    ]);
    expect(jcsSha256(cases.body)).toBe(cases.sha256);
  });
});
