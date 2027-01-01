import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AUTHORSHIP_VERSION } from '@praxis/shared';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { loadWaitingCaseScripts, retryAfterMs } from '../src/anvil/case-scripts';
import { jcsSha256 } from '../src/anvil/jcs';
import { StudioClient } from '../src/anvil/studio-client';
import { MockGoogleVerifier } from '../src/candidate/google';
import { MockIdentityProvider } from '../src/candidate/identity-provider';
import { MemoryStorage } from '../src/candidate/storage';
import { MemoryEmailSender } from '../src/lib/email';
import { HashingEmbeddingProvider } from '../src/tasks/embeddings';
import { call, forgeKit } from '../test/forge-helpers';
import { createUser, db, idem, login, resetDb, testConfig } from '../test/helpers';
import { i01Output, makeReady, publishV2Template, UC2_CASE_HASHES, US_BANK } from '../test/e021-fixtures';

/**
 * D-198 (Studio v6, the time layer; contracts proposal draft 2 §5, agreed 3 Dec 2026; owner answer 5(a): scripts have one
 * source, a PM may override one task). Studio's manifest pins each case's v2 script (script_sha256) and clock (clock_now);
 * Authoring fetches the version's scripts once (the worker, retried while Studio is down; a PM can load them again),
 * checks them against the pins and keeps the verified copy. Each case's clock and script then come from that copy where
 * the task is checked, approved and exported; a PM may override one case's script before submission (audited). Mocks
 * only (Studio is a mock fetch); TEST content.
 */
const SECRET = 'test-mock-secret';
const STUDIO = 'http://127.0.0.1:8060';
const TENANT = '00000000-0000-4000-8000-0000000000aa';
const ACTOR = '00000000-0000-4000-8000-0000000000bb';
const ALIAS = US_BANK.datasetAlias;
const LOAD_URL = `${STUDIO}/api/v1/content/dataset_version/${ALIAS}/versions/1/case-scripts`;

// Studio's script for INV-101 (scripts.json v2): H02 is full on the first send, pending on the second, accepted 4 hours on.
const SCRIPT_101 = { script_version: 2, clock: { horizon: '2026-06-14T18:00:00-04:00' }, scripts: [{ operation: 'route_handoff', calls: [{ reply: 'Queue full (TEST)', outcome: 'rejected' }, { outcome: 'pending', then: [{ after: { hours: 4 }, outcome: 'accepted' }] }] }] };
const PIN_101 = jcsSha256(SCRIPT_101);
const CLOCK_101 = '2026-06-10T10:00:00-04:00';
const CLOCK_201 = '2026-06-11T09:00:00-04:00';
// The timelines as Studio's route serves them: the bank's zone, the call that reveals a record, a restricted record's scope.
const TIMELINE_101 = {
  now: CLOCK_101,
  horizon: '2026-06-14T18:00:00-04:00',
  time_zone: 'America/New_York',
  later: [{ collection: 'handoffs', id: 'H02-R', kind: 'handoff_receipt', label: 'Filing queue receipt (TEST)', at: '2026-06-10T14:00:00-04:00', revealed_by: { operation: 'route_handoff', after: { hours: 4 } } }],
  restricted: [{ collection: 'evidence_items', id: 'EVD-T-4', scope: 'restricted', kind: 'prior_sar', label: 'Prior SAR (TEST)', dated_on: '2026-06-03' }],
};
const TIMELINE_201 = { now: CLOCK_201, horizon: '2026-06-18T09:00:00-04:00', time_zone: 'America/New_York', later: [], restricted: [] };
const manifestBody = { case_ids: ['INV-101', 'INV-201'], cases: [
  { case_id: 'INV-101', sha256: UC2_CASE_HASHES['INV-101'], entity: 'NB-US', variant: 'I01-01', script_sha256: PIN_101, clock_now: CLOCK_101 },
  { case_id: 'INV-201', sha256: UC2_CASE_HASHES['INV-201'], entity: 'NB-US', variant: 'X-STALE', clock_now: CLOCK_201 },
] };
const envelope = (body: Record<string, unknown> = manifestBody, version = '1') => ({ schema_version: 'adi.content.v1', content_type: 'dataset_version', id: ALIAS, version, sha256: jcsSha256(body), owner_app: 'studio', approval: { state: 'approved' }, body });
/**
 * Studio's answer for the version, as its route is built (forge-v2-studio-e014): time_layer, every case with its clock and
 * timeline, a pinned case with its script.
 */
const served = (over: { script?: unknown } = {}) => ({
  alias: ALIAS,
  version: '1',
  time_layer: true,
  cases: [
    { case_id: 'INV-101', clock_now: CLOCK_101, script_sha256: PIN_101, script: over.script ?? SCRIPT_101, timeline: TIMELINE_101 },
    { case_id: 'INV-201', clock_now: CLOCK_201, timeline: TIMELINE_201 },
  ],
});
// A PM's script for one case of one task (route_handoff rejected, then accepted).
const OVERRIDE = { script_version: 2, scripts: [{ operation: 'route_handoff', calls: ['rejected', 'accepted'], note: 'The PM’s variant for this task (TEST).' }] };

describe('D-198: case scripts from the dataset (Studio v6, the time layer)', () => {
  let app: FastifyInstance;
  const google = new MockGoogleVerifier(SECRET);
  let clientId: string;
  let admin: string;
  let pm: string;
  let serviceKey: string;
  const calls: string[] = [];
  let scriptsAnswer: { status: number; body: unknown } = { status: 503, body: { message: 'Studio is starting (TEST)' } };
  const fetchMock = async (url: string) => {
    calls.push(url);
    const a = url.includes('/case-scripts') ? scriptsAnswer : { status: 201, body: { id: 'inbox-1', state: 'received' } };
    return { status: a.status, text: async () => JSON.stringify(a.body) };
  };
  const studio = new StudioClient({ apiUrl: STUDIO, key: '', tenantId: TENANT, actorId: ACTOR, actorRoles: '' }, fetchMock as never);
  const { source, signIn, assign, setFlow } = forgeKit(() => ({ app, pm, admin }), google);
  const post = (cookie: string, url: string, payload: object = {}) => call(app, 'POST', cookie, url, payload);
  const get = (cookie: string, url: string) => call(app, 'GET', cookie, url);
  const del = (cookie: string, url: string) => app.inject({ method: 'DELETE', url: `/api/v1${url}`, headers: { cookie, ...idem() } });
  const asStudio = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/integrations/studio/dataset-versions', headers: { authorization: `Bearer ${serviceKey}`, ...idem() }, payload });

  beforeAll(async () => {
    app = await buildApp({
      config: testConfig({ ANVIL_CREDENTIAL_NOT_AFTER: new Date(Date.now() + 60 * 86_400_000).toISOString(), STUDIO_API_URL: STUDIO, STUDIO_TENANT_ID: TENANT, STUDIO_ACTOR_ID: ACTOR }),
      db,
      pingRedis: async () => true,
      google,
      identity: new MockIdentityProvider(SECRET, 'http://candidate.test'),
      resolveClientId: async () => clientId,
      storage: new MemoryStorage(),
      email: new MemoryEmailSender(),
      embeddings: new HashingEmbeddingProvider(),
      outboundFetch: fetchMock,
    });
  });
  beforeEach(async () => {
    await resetDb();
    calls.length = 0;
    scriptsAnswer = { status: 503, body: { message: 'Studio is starting (TEST)' } };
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-123', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    admin = await login(app, 'admin@test.local', 'admin-password-123');
    pm = await login(app, (await createUser(clientId, ['PM'])).email);
    serviceKey = (await post(admin, '/api-clients', { name: 'Studio (TEST)', kind: 'ANVIL' })).json().key;
    await setFlow(true);
  });
  afterAll(async () => app.close());

  /** Studio sends the pinned version first; then a TEST UC2 project bound to it, its setup finished. */
  async function timeLayerProject() {
    const sent = await asStudio(envelope());
    expect(sent.statusCode, sent.body).toBe(201);
    const templateId = await publishV2Template(app, admin);
    const jd = (await post(pm, '/job-descriptions', { title: 'AML investigator (TEST)', responsibilities: 'Author TEST tasks.', skills: ['AML investigations'], wagePerTask: 40, wageCurrency: 'GBP', locationType: 'REMOTE' })).json();
    const created = await post(pm, '/projects', { testOnly: true, authoringExperience: 'CLASSIC', reviewRoute: 'SME_PM', templateId, name: `TEST UC2 v6 ${randomUUID().slice(0, 6)}`, taskMode: 'AUTHORING', distinctTarget: 1, maxPerExpert: 1, tptMinutes: 60, startDate: '2026-12-01', endDate: '2026-12-02', jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['GB'], required: true }] });
    expect(created.statusCode, created.body).toBe(201);
    const pid = created.json().id as string;
    expect((await post(pm, `/projects/${pid}/submit`)).statusCode).toBe(200);
    await makeReady(app, pm, pid, US_BANK);
    expect((await get(pm, `/projects/${pid}/forge-tasks`)).statusCode).toBe(200);
    const task = (await db.taskInstance.findMany({ where: { projectId: pid, assignedToId: null }, orderBy: { id: 'asc' } }))[0]!;
    const dv = await db.studioDatasetVersion.findFirstOrThrow({ where: { clientId, alias: ALIAS, version: 1 } });
    return { pid, taskId: task.id, versionId: dv.id };
  }

  async function smeOn(pid: string, taskId: string) {
    const mail = `${randomUUID().slice(0, 8)}@gmail.test`;
    const s = await source(pid, 'SME', { email: mail });
    expect((await assign(pid, s.id, taskId)).statusCode).toBe(200);
    const sme = (await signIn(mail)).cookie;
    expect((await post(sme, `/me/tasks/${taskId}/conversation/consent`, { version: AUTHORSHIP_VERSION, accepted: true })).statusCode).toBe(200);
    return sme;
  }

  /** The SME saves the output, confirms the review step and submits; returns the submit's answer. */
  async function saveAndSubmit(sme: string, taskId: string, output: unknown) {
    const rev0 = (await get(sme, `/me/tasks/${taskId}`)).json().revision;
    const saved = await call(app, 'PUT', sme, `/me/tasks/${taskId}`, { output, expectedRevision: rev0, activeSecondsDelta: 5 });
    expect(saved.statusCode, saved.body).toBe(200);
    const rev = (await get(sme, `/me/tasks/${taskId}`)).json().revision;
    expect((await post(sme, `/me/tasks/${taskId}/conversation/review`, { expectedRevision: rev, ownWork: true, noExternalLlm: true, authorisedSources: true, resolutions: [] })).statusCode).toBe(200);
    return post(sme, `/me/tasks/${taskId}/submit`, { expectedRevision: rev, flagExplanations: {}, syntheticDeclaration: true });
  }

  async function approve(pid: string, taskId: string) {
    const pv = (await get(pm, `/projects/${pid}/forge-tasks/${taskId}`)).json();
    const res = await post(pm, `/projects/${pid}/tasks/${taskId}/decision`, { decision: 'APPROVE', expectedVersion: pv.expectedVersion, expectedRevision: pv.expectedRevision, notes: 'TEST', checklist: Object.fromEntries(((pv.checklist ?? []) as { key: string }[]).map((c) => [c.key, true])) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().status, res.body).toBe('ACCEPTED');
    const record = await db.approvedTaskRecord.findFirstOrThrow({ where: { taskInstanceId: taskId }, orderBy: { seq: 'desc' } });
    const env = await db.contentEnvelope.findFirstOrThrow({ where: { recordId: record.id, contentType: 'task_cases' } });
    return { record, taskCases: (env.envelope as { body: { cases: Record<string, any>[] } }).body.cases };
  }

  it('a manifest that pins scripts waits for them; the worker retries Studio with a backoff; a script off its pin is refused; a PM loads them again, once', async () => {
    // Pins Studio's import would refuse are refused here too.
    const badSha = await asStudio(envelope({ ...manifestBody, cases: [{ ...manifestBody.cases[0], script_sha256: 'XYZ' }] }));
    expect(badSha.statusCode).toBe(422);
    expect(badSha.json().message).toContain('64 lower-case hex digits');
    const badClock = await asStudio(envelope({ ...manifestBody, cases: [{ ...manifestBody.cases[0], clock_now: '2026-06-10T10:00:00' }] }));
    expect(badClock.statusCode).toBe(422);
    expect(badClock.json().message).toContain('a date and time with its offset');
    expect(await db.studioCaseScripts.count()).toBe(0);

    const { pid, versionId } = await timeLayerProject();
    expect(await db.studioCaseScripts.findUniqueOrThrow({ where: { datasetVersionId: versionId } })).toMatchObject({ state: 'waiting', attempts: 0, cases: null });
    const received = await db.auditEvent.findFirstOrThrow({ where: { entityId: versionId, action: 'studio.dataset_version_received' } });
    expect(received.after).toMatchObject({ alias: ALIAS, version: 1, cases: 2, caseScripts: 'waiting', pinned: 2 });
    // Receiving never calls Studio back (Studio's own request); the worker does.
    expect(calls).toEqual([]);

    const t0 = new Date();
    expect(await loadWaitingCaseScripts(db, studio, t0)).toBe(1);
    expect(calls).toEqual([LOAD_URL]);
    let row = await db.studioCaseScripts.findUniqueOrThrow({ where: { datasetVersionId: versionId } });
    expect(row).toMatchObject({ state: 'waiting', attempts: 1, cases: null });
    expect(row.note).toMatch(/^Studio answered 503: /);
    // Not again until its wait is over (2 minutes after a first failure), and a retry that changes nothing isn't audited.
    expect(retryAfterMs(1)).toBe(120_000);
    expect(await loadWaitingCaseScripts(db, studio, new Date(t0.getTime() + 60_000))).toBe(0);
    expect(await loadWaitingCaseScripts(db, studio, new Date(Date.now() + 121_000))).toBe(1);
    expect((await db.studioCaseScripts.findUniqueOrThrow({ where: { datasetVersionId: versionId } })).attempts).toBe(2);
    expect(await db.auditEvent.count({ where: { entityId: versionId, action: 'studio.case_scripts_waiting' } })).toBe(1);

    // Studio serves a script that isn't the one the manifest pins: nothing of its answer is kept.
    scriptsAnswer = { status: 200, body: served({ script: { ...SCRIPT_101, scripts: [] } }) };
    expect(await loadWaitingCaseScripts(db, studio, new Date(Date.now() + 3_600_000))).toBe(1);
    row = await db.studioCaseScripts.findUniqueOrThrow({ where: { datasetVersionId: versionId } });
    expect(row).toMatchObject({ state: 'refused', note: 'INV-101’s script doesn’t hash to the manifest’s script_sha256', cases: null });
    // The worker only retries a waiting version.
    expect(await loadWaitingCaseScripts(db, studio, new Date(Date.now() + 7_200_000))).toBe(0);

    // A PM loads them again once Studio serves them as pinned.
    scriptsAnswer = { status: 200, body: served() };
    const url = `/projects/${pid}/case-scripts/load`;
    expect((await post(pm, url, { alias: ALIAS, version: 9 })).statusCode).toBe(404);
    const loaded = await post(pm, url, { alias: ALIAS, version: 1 });
    expect(loaded.statusCode, loaded.body).toBe(200);
    expect(loaded.json()).toMatchObject({ alias: ALIAS, version: 1, state: 'loaded', note: null, cases: 2 });
    row = await db.studioCaseScripts.findUniqueOrThrow({ where: { datasetVersionId: versionId } });
    expect(row.state).toBe('loaded');
    expect(row.cases).toEqual({ 'INV-101': { clockNow: CLOCK_101, scriptSha256: PIN_101, script: SCRIPT_101, timeline: TIMELINE_101 }, 'INV-201': { clockNow: CLOCK_201, timeline: TIMELINE_201 } });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { entityId: versionId, action: 'studio.case_scripts_loaded' } });
    expect(audit).toMatchObject({ actorType: 'USER', after: { alias: ALIAS, version: 1, state: 'loaded', cases: 2, scripts: 1 } });
    // Loaded is final (the pins never change): Studio isn't asked again; the PM's request is still recorded.
    const n = calls.length;
    const again = await post(pm, url, { alias: ALIAS, version: 1 });
    expect(again.json()).toMatchObject({ state: 'loaded', cases: 2 });
    expect(calls).toHaveLength(n);
    expect(await db.auditEvent.count({ where: { entityId: versionId, action: 'studio.case_scripts_loaded' } })).toBe(2);
    expect(await loadWaitingCaseScripts(db, studio, new Date(Date.now() + 7_200_000))).toBe(0);
    // A version that pins nothing has no scripts to load.
    const plain = { case_ids: ['INV-101'], cases: [{ case_id: 'INV-101', sha256: UC2_CASE_HASHES['INV-101'] }] };
    expect((await asStudio(envelope(plain, '2'))).statusCode).toBe(201);
    const none = await post(pm, url, { alias: ALIAS, version: 2 });
    expect(none.statusCode).toBe(409);
    expect(none.json().error).toBe('NO_CASE_SCRIPTS');
  });

  it('an authored task: waiting scripts block submission; the PM overrides one case (checked, audited); approval records and exports each case’s dataset clock and v2 script', async () => {
    const { pid, taskId } = await timeLayerProject();
    const sme = await smeOn(pid, taskId);
    // The SME's screen has the version's state (and, once loaded, each case's clock, script and timeline: no answers).
    expect((await get(sme, `/me/tasks/${taskId}`)).json().taskContext.dataset.versions[0].caseScripts).toMatchObject({ state: 'waiting' });
    const blocked = await saveAndSubmit(sme, taskId, i01Output());
    expect(blocked.statusCode).toBe(422);
    expect(blocked.body).toContain('haven’t loaded from Studio yet');

    scriptsAnswer = { status: 200, body: served() };
    expect((await post(pm, `/projects/${pid}/case-scripts/load`, { alias: ALIAS, version: 1 })).json().state).toBe('loaded');
    const view = (await get(sme, `/me/tasks/${taskId}`)).json();
    expect(view.taskContext.dataset.versions[0].caseScripts.cases['INV-101']).toEqual({ clockNow: CLOCK_101, scriptSha256: PIN_101, script: SCRIPT_101, timeline: TIMELINE_101 });
    expect(view.taskContext.dataset.versions[0].caseVariants).toEqual({ 'INV-101': 'I01-01', 'INV-201': 'X-STALE' });

    // The PM's panel: both cases (fixture INV-101), the dataset's clock and script; an override is checked whole.
    const base = `/projects/${pid}/tasks/${taskId}/case-scripts`;
    const panel = (await get(pm, base)).json();
    expect(panel).toMatchObject({ applies: true, canEdit: true, timeZone: 'America/New_York', versions: [{ alias: ALIAS, version: 1, state: 'loaded', cases: 2 }] });
    expect(panel.cases.map((c: any) => [c.caseId, c.clockLocal, c.datasetScript ? 'script' : null, c.override])).toEqual([
      ['I01-01', '2026-06-10T10:00:00', 'script', null],
      ['I01-05', '2026-06-10T10:00:00', 'script', null],
    ]);
    const put = (script: unknown, cookie = pm) => call(app, 'PUT', cookie, `${base}/I01-05`, { script });
    const unknownTool = await put({ script_version: 2, scripts: [{ operation: 'wire_funds', calls: ['done'] }] });
    expect(unknownTool.statusCode).toBe(422);
    expect(unknownTool.json().details.problems).toEqual(['scripts[0]: wire_funds is not one of the template’s tools']);
    const keyed = await put({ script_version: 2, scripts: [{ operation: 'route_handoff', calls: [{ reply: 'ok', fields: { answer: 'route_filing_review' } }] }] });
    expect(keyed.json().details.problems).toEqual(['a script never carries a member named answer, expected, key, keys (answer-key content): script.scripts[0].calls[0].fields.answer']);
    const strict = await put({ ...OVERRIDE, engine_hint: 'x' });
    expect(strict.json().details.problems).toEqual(['the script has "engine_hint", which a script doesn\'t take']);
    expect((await call(app, 'PUT', pm, `${base}/I01-99`, { script: OVERRIDE })).statusCode).toBe(404);
    expect((await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } })).caseScriptOverrides).toBeNull();

    const set = await put(OVERRIDE);
    expect(set.statusCode, set.body).toBe(200);
    expect(set.json()).toEqual({ caseId: 'I01-05', sha256: jcsSha256(OVERRIDE), unchanged: false });
    expect((await put(OVERRIDE)).json()).toMatchObject({ unchanged: true });
    const audits = await db.auditEvent.findMany({ where: { entityId: taskId, action: 'task.case_script_overridden' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]!.before).toEqual({ caseId: 'I01-05', sha256: null, dataset: PIN_101 });
    // Set and cleared, then set again: each change audited.
    expect((await del(pm, `${base}/I01-05`)).json()).toEqual({ caseId: 'I01-05', cleared: true });
    expect((await del(pm, `${base}/I01-05`)).json()).toEqual({ caseId: 'I01-05', cleared: false });
    // The no-ops are recorded too (the same script again, a clear with nothing set).
    expect(await db.auditEvent.count({ where: { entityId: taskId, action: 'task.case_script_override_unchanged' } })).toBe(2);
    expect((await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } })).caseScriptOverrides).toBeNull();
    expect(await db.auditEvent.count({ where: { entityId: taskId, action: 'task.case_script_override_cleared' } })).toBe(1);
    expect((await put(OVERRIDE)).json().unchanged).toBe(false);
    // The SME sees the override (a script, never a key).
    expect((await get(sme, `/me/tasks/${taskId}`)).json().caseScriptOverrides).toEqual({ 'I01-05': { script: OVERRIDE, at: expect.any(String) } });

    const sub = await post(sme, `/me/tasks/${taskId}/submit`, { expectedRevision: (await get(sme, `/me/tasks/${taskId}`)).json().revision, flagExplanations: {}, syntheticDeclaration: true });
    expect(sub.statusCode, sub.body).toBe(200);
    // After submission a case's script doesn't change.
    const late = await put({ ...OVERRIDE, scripts: [{ operation: 'route_handoff', calls: ['accepted'] }] });
    expect(late.statusCode).toBe(409);
    expect(late.json().error).toBe('TASK_NOT_EDITABLE');
    expect((await get(pm, base)).json().canEdit).toBe(false);

    const { record, taskCases } = await approve(pid, taskId);
    const cases = (record.output as { sections: { cases: { cases: Record<string, any>[] } } }).sections.cases.cases;
    // The SME's typed clock (2026-11-12T09:30) and v1 scripts are gone: the dataset is the one source.
    expect(cases[0]).toMatchObject({ caseId: 'I01-01', clock: { now: '2026-06-10T10:00:00' }, script: [], caseScript: { source: 'dataset', sha256: PIN_101, script: SCRIPT_101 } });
    expect(cases[1]).toMatchObject({ caseId: 'I01-05', clock: { now: '2026-06-10T10:00:00' }, script: [], caseScript: { source: 'override', sha256: jcsSha256(OVERRIDE), script: OVERRIDE } });
    // The RL Gym gets the v2 script exactly, and the clock without its offset (the zone goes at reset).
    expect(taskCases.map((c) => [c.case_id, c.clock, c.script])).toEqual([
      ['I01-01', { now: '2026-06-10T10:00:00' }, SCRIPT_101],
      ['I01-05', { now: '2026-06-10T10:00:00' }, OVERRIDE],
    ]);
    expect(jcsSha256(taskCases[0]!.script)).toBe(PIN_101);
  });

  it('a job task: the keys’ clocks must be the dataset’s and their scripts are set aside; the key parts the RL Gym’s graders read are checked and exported verbatim', async () => {
    const { pid, taskId } = await timeLayerProject();
    const url = `/projects/${pid}/tasks/${taskId}/case-keys`;
    const key = (caseId: string, over: Record<string, unknown> = {}) => ({ case_id: caseId, variant: 'I01-01', expected_decision: 'route_filing_review', route: 'route to filing review', queue: null, handoff_status: null, decisive_ids: [], critical_controls: [], outputs: {}, sample: false, ...over });
    // The RL Gym's one build (rlgym-onebuild §5): E-032's search in the shared UC1–UC4 shape, the other values a case
    // allows, UC2's h05_answer and the phased key go verbatim; time_layer and h04_send stay with the key.
    const SEARCH = [{ table: 'roles', where: { account_id: 'ACC-T-2', active: true }, would_find: 'who owns the second account (TEST)', ids: ['ROLE-T-2'], phase: 'at_opening' }];
    const PARTS = { outputs_allowed: { decision: ['keep_open_for_evidence'] }, h05_answer: 'sent', phases: [{ phase: 'at_opening', clock: '2026-06-10T10:00:00', evidence_ids: [], outputs: { decision: 'keep_open_for_evidence' } }, { phase: 'after_update', clock: '2026-06-10T14:00:00', evidence_ids: ['H02-R'], outputs: { decision: 'route_filing_review' } }] };
    const rows = (over201: Record<string, unknown> = {}, search: unknown = SEARCH, parts: Record<string, unknown> = PARTS) => [
      key('INV-101', { clock_now: '2026-06-10T10:00:00', script: [{ operation_id: 'route_handoff', call_n: 1, returns: { status: 'accepted' } }], expected_search: search, ...parts, time_layer: { shape: 'TEST' }, h04_send: 2, sample: true }),
      key('INV-201', { variant: 'X-STALE', expected_decision: 'recommend_closure', route: 'recommend closure', clock_now: '2026-06-11T09:00:00', ...over201 }),
    ];
    const file = (r: unknown[]) => ({ fileName: 'keys-grader.json', content: JSON.stringify({ what: 'TEST keys (grader-only)', cases: r.length, samples: 1, keys: r }) });

    // Until the scripts load, the clocks can't be checked: the keys wait.
    const early = await post(admin, url, file(rows()));
    expect(early.statusCode).toBe(422);
    expect(early.json().details.problems).toEqual([`The case scripts of ${ALIAS} version 1 haven’t loaded from Studio yet. Load them again, then load the keys.`]);
    scriptsAnswer = { status: 200, body: served() };
    expect((await post(pm, `/projects/${pid}/case-scripts/load`, { alias: ALIAS, version: 1 })).json().state).toBe('loaded');

    const offClock = await post(admin, url, file(rows({ clock_now: '2026-06-11T10:00:00' })));
    expect(offClock.statusCode).toBe(422);
    expect(offClock.json().details.problems).toEqual([`INV-201: clock_now is 2026-06-11T10:00:00, but ${ALIAS} version 1 gives this case 2026-06-11T09:00:00 (${CLOCK_201}); leave clock_now out, or give the dataset’s.`]);
    const v4Shape = await post(admin, url, file(rows({}, [{ table: 'submission', condition: 'the receipt status (TEST)', finds: [] }])));
    expect(v4Shape.json().details.problems).toEqual(['INV-101: expected_search entry 1 must be {"table": …, "where": {column: text, number or true/false}, "would_find"?, "ids"?, "phase"?}.']);
    // outputs_allowed names output-contract fields only (the RL Gym's import refuses any other).
    const notContract = await post(admin, url, file(rows({}, SEARCH, { ...PARTS, outputs_allowed: { edd_request: ['H03'] } })));
    expect(notContract.statusCode).toBe(422);
    expect(notContract.json().details.problems).toEqual(['INV-101: outputs_allowed names edd_request, which the template’s output contract doesn’t have.']);

    const ok = await post(admin, url, file(rows()));
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ count: 2, unchanged: false, extraFields: ['expected_search', 'h04_send', 'h05_answer', 'outputs_allowed', 'phases', 'time_layer'], scriptsFromDataset: true, scriptsSetAside: 1 });
    expect((await db.auditEvent.findFirstOrThrow({ where: { entityId: taskId, action: 'task.case_keys_loaded' } })).after).toMatchObject({ scriptsFromDataset: true, scriptsSetAside: 1 });

    const sme = await smeOn(pid, taskId);
    // The job's cases, each with its variant from the manifest: the SME opens each one's timeline.
    expect((await get(sme, `/me/tasks/${taskId}`)).json().jobCases).toEqual({ count: 2, cases: [{ caseId: 'INV-101', variant: 'I01-01' }, { caseId: 'INV-201', variant: 'X-STALE' }] });
    const o = i01Output();
    const sub = await saveAndSubmit(sme, taskId, { ...o, sections: { ...o.sections, cases: {} } });
    expect(sub.statusCode, sub.body).toBe(200);

    const { taskCases } = await approve(pid, taskId);
    expect(taskCases.map((c) => [c.case_id, c.clock, c.script])).toEqual([
      ['INV-101', { now: '2026-06-10T10:00:00' }, SCRIPT_101],
      ['INV-201', { now: '2026-06-11T09:00:00' }, []],
    ]);
    expect(taskCases[0]!.expected).toMatchObject({ expected_search: SEARCH, ...PARTS });
    for (const k of ['expected_search', 'outputs_allowed', 'h05_answer', 'phases']) expect(taskCases[1]!.expected).not.toHaveProperty(k);
    // Never a script inside expected (the RL Gym refuses expected.script); time_layer and h04_send aren't sent.
    for (const c of taskCases) expect(c.expected).not.toHaveProperty('script');
    expect(JSON.stringify(taskCases)).not.toMatch(/time_layer|h04_send/);
    expect(JSON.stringify(taskCases)).not.toContain('operation_id');
  });

  it('a project whose dataset has no time layer is as before: no scripts panel, typed clocks and v1 scripts exported', async () => {
    const templateId = await publishV2Template(app, admin);
    const jd = (await post(pm, '/job-descriptions', { title: 'AML investigator (TEST)', responsibilities: 'Author TEST tasks.', skills: ['AML investigations'], wagePerTask: 40, wageCurrency: 'GBP', locationType: 'REMOTE' })).json();
    const pid = (await post(pm, '/projects', { testOnly: true, authoringExperience: 'CLASSIC', reviewRoute: 'SME_PM', templateId, name: `TEST UC2 ${randomUUID().slice(0, 6)}`, taskMode: 'AUTHORING', distinctTarget: 1, maxPerExpert: 1, tptMinutes: 60, startDate: '2026-12-01', endDate: '2026-12-02', jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['GB'], required: true }] })).json().id as string;
    expect((await post(pm, `/projects/${pid}/submit`)).statusCode).toBe(200);
    await makeReady(app, pm, pid, US_BANK);
    expect((await get(pm, `/projects/${pid}/forge-tasks`)).statusCode).toBe(200);
    const taskId = (await db.taskInstance.findMany({ where: { projectId: pid }, orderBy: { id: 'asc' } }))[0]!.id;
    expect((await get(pm, `/projects/${pid}/tasks/${taskId}/case-scripts`)).json()).toMatchObject({ applies: false, cases: [] });
    const sme = await smeOn(pid, taskId);
    const view = (await get(sme, `/me/tasks/${taskId}`)).json();
    expect(view.taskContext.dataset.versions[0].caseScripts).toBeUndefined();
    expect(view.caseScriptOverrides).toEqual({});
    expect((await saveAndSubmit(sme, taskId, i01Output())).statusCode).toBe(200);
    const { taskCases } = await approve(pid, taskId);
    expect(taskCases[0]).toMatchObject({ case_id: 'I01-01', clock: { now: '2026-11-12T09:30:00' }, script: [{ operation_id: 'route_handoff', call_n: 1, returns: { receipt_status: 'accepted' } }] });
    expect(calls).toEqual([]);
  });
});
