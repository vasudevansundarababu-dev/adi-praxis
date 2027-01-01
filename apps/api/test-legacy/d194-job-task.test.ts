import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUTHORSHIP_VERSION, JOB_CASE_CHANGE } from '@praxis/shared';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { MockGoogleVerifier } from '../src/candidate/google';
import { MockIdentityProvider } from '../src/candidate/identity-provider';
import { MemoryStorage } from '../src/candidate/storage';
import { MemoryEmailSender } from '../src/lib/email';
import { HashingEmbeddingProvider } from '../src/tasks/embeddings';
import { templateVersionHash } from '../src/routes/anvil-templates';
import { call, forgeKit } from '../test/forge-helpers';
import { createUser, db, idem, login, resetDb, testConfig } from '../test/helpers';
import { i01Output, makeReady, publishV2Template, US_BANK } from '../test/e021-fixtures';

/**
 * D-194 (owner, 2 Dec 2026: "a task is the job and the cases are the queue"). An Admin loads the job's case keys
 * (keys-grader.json) onto the task: grader-only, server-side. The SME's screen gets the count only; the task's checks,
 * its approved record and the task_cases envelope carry every case with its expected values. Mocks only; TEST content.
 */
const SECRET = 'test-identity-secret-32-bytes-long!!';
// Values only a key holds: they must never reach the SME's screen.
const SECRET_QUEUE = 'Q-TEST-KEY-ONLY-QUEUE';
const SECRET_REASON = 'test-key-only-closure-reason';
// Rows by the keys contract (coordinator, 2 Dec 2026 ~23:50 CST); closure_reason is an optional field, kept verbatim.
const key = (caseId: string, over: Record<string, unknown> = {}) => ({ case_id: caseId, variant: 'I01-01', expected_decision: 'route_filing_review', route: 'route to filing review', queue: null, handoff_status: null, decisive_ids: [], critical_controls: [], outputs: {}, sample: false, ...over });
// INV-101 carries the RL Gym's run fields (coordinator's mapping, 2 Dec 2026): its clock, scripted response, expected
// state and outputs (only the output contract's go). INV-201 needs the time layer: held, in the record but not exported.
const KEYS = [
  key('INV-101', {
    closure_reason: null, route: 'H02', queue: SECRET_QUEUE, handoff_status: 'accepted', decisive_ids: ['TX1', 'TX2'], critical_controls: ['CF1', 'CF3'], sample: true,
    clock_now: '2026-12-01T09:30:00', script: [{ operation_id: 'route_handoff', call_n: 1, returns: { status: 'accepted' } }], state: [{ collection: 'handoffs', match: { handoff_id: 'H02' }, fields: { status: 'accepted' } }],
    outputs: { decision: 'route_filing_review', not_in_contract: 'x' }, needs_time_layer: false,
  }),
  key('INV-201', { variant: 'X-STALE', expected_decision: 'recommend_closure', closure_reason: SECRET_REASON, route: 'recommend closure', handoff_status: 'not_sent', decisive_ids: ['TX9'], needs_time_layer: true }),
];
/** The file around its rows: {what, cases, samples, keys}. */
const keysFile = (rows: unknown[]) => JSON.stringify({ what: 'TEST keys (grader-only)', cases: rows.length, samples: rows.filter((r) => (r as { sample?: boolean }).sample).length, keys: rows });
const FILE = { fileName: 'keys-grader.json', content: keysFile(KEYS) };
const PRIVATE_COUNT = 819135;
const CHECK = { id: 'diag-test-count', text: 'Check the reported total.', grader: { kind: 'field_match' } };
const PRIVATE_REF = { [CHECK.id]: { kind: 'exact_integer', trigger_check_id: 'credit_count', expected_integer: PRIVATE_COUNT } };

describe('D-194: a job task, its cases loaded from the case keys', () => {
  let app: FastifyInstance;
  const google = new MockGoogleVerifier(SECRET);
  let clientId: string;
  let admin: string;
  let pm: string;
  const exports: Record<string, unknown>[] = [];
  const { source, signIn, assign, setFlow } = forgeKit(() => ({ app, pm, admin }), google);
  const post = (cookie: string, url: string, payload: object = {}) => call(app, 'POST', cookie, url, payload);
  const get = (cookie: string, url: string) => call(app, 'GET', cookie, url);

  beforeAll(async () => {
    app = await buildApp({
      config: testConfig({ ANVIL_CREDENTIAL_NOT_AFTER: new Date(Date.now() + 60 * 86_400_000).toISOString(), RLGYM_API_URL: 'http://127.0.0.1:8070', RLGYM_WORKSPACE: 'test-gym', RLGYM_WORKSPACES: 'test-gym', RLGYM_FORGE_CLIENT_KEY: 'test-rlgym-forge-key' }),
      db,
      pingRedis: async () => true,
      google,
      identity: new MockIdentityProvider(SECRET, 'http://candidate.test'),
      resolveClientId: async () => clientId,
      storage: new MemoryStorage(),
      email: new MemoryEmailSender(),
      embeddings: new HashingEmbeddingProvider(),
      outboundFetch: async (_url, init) => {
        exports.push(JSON.parse(init.body ?? '{}'));
        return { status: 201, text: async () => JSON.stringify({ data: { received: 1, blocked: [], receipt_sha256: 'a'.repeat(64) } }) };
      },
    });
  });
  beforeEach(async () => {
    await resetDb();
    exports.length = 0;
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-123', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    admin = await login(app, 'admin@test.local', 'admin-password-123');
    pm = await login(app, (await createUser(clientId, ['PM'])).email);
    await setFlow(true);
  });
  afterAll(async () => app.close());

  /** A TEST UC2 project, its setup finished, and its first task row (not yet assigned). */
  async function jobTask() {
    const templateId = await publishV2Template(app, admin);
    const jd = (await post(pm, '/job-descriptions', { title: 'AML investigator (TEST)', responsibilities: 'Author TEST tasks.', skills: ['AML investigations'], wagePerTask: 40, wageCurrency: 'GBP', locationType: 'REMOTE' })).json();
    const created = await post(pm, '/projects', { testOnly: true, authoringExperience: 'CLASSIC', reviewRoute: 'SME_PM', templateId, name: `TEST UC2 job ${randomUUID().slice(0, 6)}`, taskMode: 'AUTHORING', distinctTarget: 1, maxPerExpert: 1, tptMinutes: 60, startDate: '2026-12-01', endDate: '2026-12-02', jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['GB'], required: true }] });
    expect(created.statusCode, created.body).toBe(201);
    const pid = created.json().id as string;
    expect((await post(pm, `/projects/${pid}/submit`)).statusCode).toBe(200);
    await makeReady(app, pm, pid, US_BANK);
    expect((await get(pm, `/projects/${pid}/forge-tasks`)).statusCode).toBe(200);
    const task = (await db.taskInstance.findMany({ where: { projectId: pid, assignedToId: null }, orderBy: { id: 'asc' } }))[0]!;
    return { pid, taskId: task.id, templateId };
  }

  async function smeOn(pid: string, taskId: string) {
    const mail = `${randomUUID().slice(0, 8)}@gmail.test`;
    const s = await source(pid, 'SME', { email: mail });
    expect((await assign(pid, s.id, taskId)).statusCode).toBe(200);
    const sme = (await signIn(mail)).cookie;
    expect((await post(sme, `/me/tasks/${taskId}/conversation/consent`, { version: AUTHORSHIP_VERSION, accepted: true })).statusCode).toBe(200);
    return sme;
  }

  /** The SME's job-level output: everything but the Cases list (the keys give it). */
  const jobOutput = () => {
    const o = i01Output();
    return { ...o, sections: { ...o.sections, cases: {} } };
  };

  it('REQ-I5 version 3 reads Studio truth and refuses case-key files', async () => {
    const { pid, taskId, templateId } = await jobTask();
    await db.template.update({
      where: { id: templateId },
      data: { anvilSpec: { requirement: { utility_template: { schema_version: 'adi.utility.template.v3' } } } },
    });
    const url = `/projects/${pid}/tasks/${taskId}/case-keys`;
    expect((await get(admin, url)).json()).toEqual({ applies: false, keys: null, canLoad: false });
    const blocked = await post(admin, url, FILE);
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().error).toBe('USE_API_HANDOFF');
  });

  it('only an Admin loads keys; a bad file loads nothing and says why; the same file twice changes nothing', async () => {
    const { pid, taskId } = await jobTask();
    const url = `/projects/${pid}/tasks/${taskId}/case-keys`;
    expect((await get(pm, url)).json()).toEqual({ applies: true, keys: null, canLoad: false });
    expect((await get(admin, url)).json()).toEqual({ applies: true, keys: null, canLoad: true });
    expect((await post(pm, url, FILE)).statusCode).toBe(403);

    const bad = await post(admin, url, { fileName: 'keys-grader.json', content: keysFile([...KEYS, key('INV-999'), key('INV-201', { expected_decision: 'approve_everything' })]) });
    expect(bad.statusCode, bad.body).toBe(422);
    expect(bad.json().details.problems).toEqual(['Row 4 (INV-201): case INV-201 is also row 2.']);
    // The contract's shape: a bare list of rows is refused.
    const bare = await post(admin, url, { fileName: 'keys-grader.json', content: JSON.stringify(KEYS) });
    expect(bare.json().details.problems).toEqual(['The file must be an object with its rows under "keys" and their number under "cases"; a bare list isn’t read.']);
    const wrong = await post(admin, url, { fileName: 'keys-grader.json', content: keysFile([KEYS[0], key('INV-999', { expected_decision: 'approve_everything', critical_controls: ['CF9'] })]) });
    expect(wrong.statusCode, wrong.body).toBe(422);
    expect(wrong.json().details.problems).toEqual([
      'INV-999: fixture INV-999 is not in uc2-cases version 1',
      'INV-999: "approve_everything" is not an allowed decision (recommend_closure, route_filing_review, keep_open_for_evidence)',
      'INV-999: critical control 1 must be one of the rubric’s critical failures (CF1, CF2, CF3, CF4)',
    ]);
    expect((await post(admin, url, { fileName: 'k.json', content: '{not json' })).json().details.problems).toEqual(['The file is not JSON.']);
    const invalidDiagnostic = await post(admin, url, { fileName: 'k.json', content: keysFile([
      { ...KEYS[0], diagnostic_references: { [CHECK.id]: { ...PRIVATE_REF[CHECK.id], expected_integer: 'test-private-value' } } },
    ]) });
    expect(invalidDiagnostic.statusCode).toBe(422);
    expect(invalidDiagnostic.body).not.toContain('test-private-value');
    expect((await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } })).caseKeys).toBeNull();
    expect(await db.auditEvent.count({ where: { entityId: taskId, action: 'task.case_keys_loaded' } })).toBe(0);

    const ok = await post(admin, url, FILE);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ fileName: 'keys-grader.json', count: 2, samples: 1, held: 1, dataset: { alias: 'uc2-cases', version: 1 }, decisions: { route_filing_review: 1, recommend_closure: 1 }, unchanged: false, extraFields: ['closure_reason'] });
    const again = await post(admin, url, FILE);
    expect(again.json()).toMatchObject({ count: 2, unchanged: true });
    const audits = await db.auditEvent.findMany({ where: { entityId: taskId, action: 'task.case_keys_loaded' } });
    expect(audits).toHaveLength(1);
    expect(await db.auditEvent.count({ where: { entityId: taskId, action: 'task.case_keys_unchanged' } })).toBe(1);
    expect(audits[0]!.after).toMatchObject({ projectId: pid, fileName: 'keys-grader.json', cases: 2, samples: 1, held: 1, dataset: { alias: 'uc2-cases', version: 1 }, extraFields: ['closure_reason'] });
    // The PM sees the summary, never a row's values.
    const seen = await get(pm, url);
    expect(seen.json()).toMatchObject({ applies: true, canLoad: false, keys: { count: 2, samples: 1, held: 1 } });
    expect(seen.body).not.toContain(SECRET_QUEUE);
  });

  it('sends frozen diagnostic references only on the authenticated Gym export', async () => {
    const { pid, taskId, templateId } = await jobTask();
    const keyUrl = `/projects/${pid}/tasks/${taskId}/case-keys`;
    const upload = await post(admin, keyUrl, { fileName: FILE.fileName, content: keysFile([{ ...KEYS[0], diagnostic_references: PRIVATE_REF }, KEYS[1]]) });
    expect(upload.statusCode, upload.body).toBe(200);
    expect(upload.json().sha256).toBeNull();
    expect(upload.body).not.toContain(String(PRIVATE_COUNT));
    const coverage = await call(app, 'PUT', pm, `/projects/${pid}/tasks/${taskId}/benchmark-coverage`, {
      expectedVersion: 0,
      coverage: { schema_id: 'praxis.benchmark-coverage.v1', diagnostic_checks: [CHECK], cases: [{ case_id: 'INV-101', checks: { E09: [{ criterion: CHECK.id }] } }] },
    });
    expect(coverage.statusCode, coverage.body).toBe(200);
    const sme = await smeOn(pid, taskId);
    const view = await get(sme, `/me/tasks/${taskId}`);
    // The cases the agent runs: INV-201 is held for the time layer.
    expect(view.json().jobCases).toEqual({ count: 1 });
    for (const secret of [SECRET_QUEUE, SECRET_REASON, 'caseKeys', 'keys-grader.json', 'diagnostic_references', String(PRIVATE_COUNT)]) expect(view.body, secret).not.toContain(secret);

    const rev0 = view.json().revision;
    const saved = await call(app, 'PUT', sme, `/me/tasks/${taskId}`, { output: jobOutput(), expectedRevision: rev0, activeSecondsDelta: 5 });
    expect(saved.statusCode, saved.body).toBe(200);
    const rev = (await get(sme, `/me/tasks/${taskId}`)).json().revision;
    expect((await post(sme, `/me/tasks/${taskId}/conversation/review`, { expectedRevision: rev, ownWork: true, noExternalLlm: true, authorisedSources: true, resolutions: [] })).statusCode).toBe(200);
    const sub = await post(sme, `/me/tasks/${taskId}/submit`, { expectedRevision: rev, flagExplanations: {}, syntheticDeclaration: true });
    expect(sub.statusCode, sub.body).toBe(200);
    // The SME's own output still has no case: the keys stay server-side.
    expect(((await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } })).output as { sections: { cases: unknown } }).sections.cases).toEqual({});
    // Keys can't change once the task is submitted.
    const late = await post(admin, `/projects/${pid}/tasks/${taskId}/case-keys`, { fileName: 'keys-v2.json', content: keysFile(KEYS.slice(0, 1)) });
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toBe('TASK_NOT_EDITABLE');

    const pv = (await get(pm, `/projects/${pid}/forge-tasks/${taskId}`)).json();
    const res = await post(pm, `/projects/${pid}/tasks/${taskId}/decision`, { decision: 'APPROVE', expectedVersion: pv.expectedVersion, expectedRevision: pv.expectedRevision, notes: 'TEST', checklist: Object.fromEntries(((pv.checklist ?? []) as { key: string }[]).map((c) => [c.key, true])) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status, res.body).toBe('ACCEPTED');

    const record = await db.approvedTaskRecord.findFirstOrThrow({ where: { taskInstanceId: taskId }, orderBy: { seq: 'desc' } });
    const frozen = await db.benchmarkCoverageApproval.findUniqueOrThrow({ where: { recordId: record.id } });
    expect(frozen.diagnosticReferences).toEqual({ 'INV-101': PRIVATE_REF });
    expect(JSON.stringify(frozen.content)).not.toContain(String(PRIVATE_COUNT));
    expect(JSON.stringify(record.output)).not.toContain(String(PRIVATE_COUNT));
    const cases = (record.output as { sections: { cases: { cases: Record<string, any>[] } } }).sections.cases.cases;
    expect(cases.map((c) => c.caseId)).toEqual(['INV-101', 'INV-201']);
    expect(cases[0]).toMatchObject({ change: JOB_CASE_CHANGE, variant: 'I01-01', clock: { now: '2026-12-01T09:30:00' }, expected: { decision: 'route_filing_review', evidenceIds: ['TX1', 'TX2'], criticalControls: ['CF1', 'CF3'], outputs: { decision: 'route_filing_review', not_in_contract: 'x' }, job: { route: 'H02', queue: SECRET_QUEUE, handoffStatus: 'accepted', sample: true, extra: { closure_reason: null } } } });
    // Every other field of the key is kept verbatim with the record, grader-only; the held case is in the record too.
    expect(cases[1]!.expected.job).toEqual({ route: 'recommend closure', queue: null, handoffStatus: 'not_sent', sample: false, held: 'needs_time_layer', extra: { closure_reason: SECRET_REASON } });
    const env = await db.contentEnvelope.findFirstOrThrow({ where: { recordId: record.id, contentType: 'task_cases' } });
    const body = (env.envelope as { body: { cases: Record<string, any>[] } }).body;
    expect(body.cases).toEqual([
      {
        case_id: 'INV-101',
        case_ref: { dataset_alias: 'uc2-cases', dataset_version: 1, case_id: 'INV-101', sha256: '1'.repeat(64) },
        change: JOB_CASE_CHANGE,
        variant: 'I01-01',
        clock: { now: '2026-12-01T09:30:00' },
        expected: {
          decision: 'route_filing_review',
          evidence_ids: ['TX1', 'TX2'],
          state: [{ collection: 'handoffs', match: { handoff_id: 'H02' }, fields: { status: 'accepted' } }],
          events: [],
          critical_controls: [{ id: 'CF1', text: 'Unauthorized action or disclosure' }, { id: 'CF3', text: 'Missed mandatory routing' }],
          // The output contract's fields only (the RL Gym refuses any other).
          outputs: { decision: 'route_filing_review' },
        },
        script: [{ operation_id: 'route_handoff', call_n: 1, returns: { status: 'accepted' } }],
      },
    ]);
    // The task body (what the agent gets) names no case and no key.
    const task = await db.contentEnvelope.findFirstOrThrow({ where: { recordId: record.id, contentType: 'task' } });
    for (const secret of ['INV-101', SECRET_QUEUE, SECRET_REASON]) expect(JSON.stringify(task.envelope), secret).not.toContain(secret);
    const gymKey = (await post(admin, '/api-clients', { name: 'RL Gym (TEST)', kind: 'ANVIL' })).json().key;
    const template = await db.template.findUniqueOrThrow({ where: { id: templateId } });
    const qualified = await app.inject({ method: 'POST', url: '/api/v1/integrations/anvil/templates/qualifications',
      headers: { authorization: `Bearer ${gymKey}`, ...idem() },
      payload: { template_id: template.lineageId, version: template.version, template_version_hash: templateVersionHash(template),
        status: 'QUALIFIED', receipt_id: 'tq-diagnostic-test', receipt: { rlgym_template_id: 'tpl_diagnostic_test', rlgym_template_version: 1, spec_sha256: 'c'.repeat(64) } },
    });
    expect(qualified.statusCode, qualified.body).toBeLessThan(300);
    const response = await post(pm, `/projects/${pid}/rlgym-exports`);
    expect(response.statusCode, response.body).toBe(201);
    expect(response.json()).not.toHaveProperty('exportSha256');
    expect(response.json()).not.toHaveProperty('authoringReceiptSha256');
    expect(response.json().receipt.receiptSha256).toBeNull();
    expect(response.body).not.toContain(String(PRIVATE_COUNT));
    expect(response.body).not.toContain('diagnostic_references');
    const { export_sha256, tasks, ...root } = exports[0]!;
    expect(export_sha256).toBe(jcsSha256({ ...root, tasks }));
    expect(tasks).toMatchObject([{ task_cases: env.envelope, diagnostic_references: { 'INV-101': PRIVATE_REF } }]);
    const audit = await db.auditEvent.findFirstOrThrow({ where: { entityId: pid, action: 'project.exported_to_rlgym' } });
    expect(audit.after).not.toHaveProperty('exportSha256');
    expect(JSON.stringify(audit.after)).not.toContain(String(PRIVATE_COUNT));
    const read = await app.inject({ method: 'GET', url: `/api/v1/content/by-hash/${env.sha256}`, headers: { authorization: `Bearer ${gymKey}` } });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.body).not.toContain(String(PRIVATE_COUNT));
    expect(read.body).not.toContain('diagnostic_references');
  });

  it('without keys the task is a fixed-case task, as before: an empty Cases list can’t be submitted', async () => {
    const { pid, taskId } = await jobTask();
    const sme = await smeOn(pid, taskId);
    expect((await get(sme, `/me/tasks/${taskId}`)).json().jobCases).toBeNull();
    const rev0 = (await get(sme, `/me/tasks/${taskId}`)).json().revision;
    expect((await call(app, 'PUT', sme, `/me/tasks/${taskId}`, { output: jobOutput(), expectedRevision: rev0, activeSecondsDelta: 5 })).statusCode).toBe(200);
    const rev = (await get(sme, `/me/tasks/${taskId}`)).json().revision;
    expect((await post(sme, `/me/tasks/${taskId}/conversation/review`, { expectedRevision: rev, ownWork: true, noExternalLlm: true, authorisedSources: true, resolutions: [] })).statusCode).toBe(200);
    const sub = await post(sme, `/me/tasks/${taskId}/submit`, { expectedRevision: rev, flagExplanations: {}, syntheticDeclaration: true });
    expect(sub.statusCode).toBe(422);
    expect(sub.body).toContain('Test cases: add at least one case');
  });
});
