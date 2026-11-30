import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { agentViewV2, profileV2ById, taskProblemsV2, type TaskContextV2 } from '@praxis/shared';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { MockGoogleVerifier } from '../src/candidate/google';
import { MockIdentityProvider } from '../src/candidate/identity-provider';
import { MemoryStorage } from '../src/candidate/storage';
import { MemoryEmailSender } from '../src/lib/email';
import { HashingEmbeddingProvider } from '../src/tasks/embeddings';
import { call, forgeKit } from './forge-helpers';
import { createUser, db, login, resetDb, testConfig } from './helpers';
import { UC2_PROFILE_ID, i01Output, makeReady, publishV2Template } from './e021-fixtures';

/**
 * E-021 §3.5 step 4 (owner approved 30 Nov 2026): a task (one scenario) authored in the template's task-level sections,
 * in its order, with one check set per kind; the agent view leaves out the cases, their keys and the rubric. TEST only.
 */
const SECRET = 'test-identity-secret-32-bytes-long!!';

describe('E-021: task forms built from the template', () => {
  let app: FastifyInstance;
  const google = new MockGoogleVerifier(SECRET);
  const email = new MemoryEmailSender();
  let clientId: string;
  let admin: string;
  let pm: string;
  const { source, signIn, assign, setFlow } = forgeKit(() => ({ app, pm, admin }), google);
  const post = (cookie: string, url: string, payload: object = {}) => call(app, 'POST', cookie, url, payload);

  beforeAll(async () => {
    app = await buildApp({ config: testConfig(), db, pingRedis: async () => true, google, identity: new MockIdentityProvider(SECRET, 'http://candidate.test'), resolveClientId: async () => clientId, storage: new MemoryStorage(), email, embeddings: new HashingEmbeddingProvider() });
  });
  beforeEach(async () => {
    await resetDb();
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-123', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    admin = await login(app, 'admin@test.local', 'admin-password-123');
    pm = await login(app, (await createUser(clientId, ['PM'])).email);
    await setFlow(true);
  });
  afterAll(async () => {
    await app.close();
  });

  /** A submitted TEST project on the UC2 v2 template, its setup finished (or not), and one task assigned to an SME. */
  async function assignedTask(ready = true) {
    const templateId = await publishV2Template(app, admin);
    const jd = (await post(pm, '/job-descriptions', { title: 'AML investigator (TEST)', responsibilities: 'Author TEST investigation tasks.', skills: ['AML investigations'], wagePerTask: 40, wageCurrency: 'GBP', locationType: 'REMOTE' })).json();
    const created = await post(pm, '/projects', { authoringExperience: 'CLASSIC', reviewRoute: 'SME_PM', templateId, name: `TEST UC2 ${randomUUID().slice(0, 6)}`, taskMode: 'AUTHORING', distinctTarget: 2, maxPerExpert: 2, tptMinutes: 60, startDate: '2026-12-01', endDate: '2026-12-02', jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['GB'], required: true }] });
    expect(created.statusCode, created.body).toBe(201);
    const pid = created.json().id as string;
    await db.project.update({ where: { id: pid }, data: { authoringExperience: null } });
    expect((await post(pm, `/projects/${pid}/submit`)).statusCode).toBe(200);
    if (ready) await makeReady(app, pm, pid);
    const task = (await db.taskInstance.findMany({ where: { projectId: pid, assignedToId: null } }))[0]!;
    const mail = `${randomUUID().slice(0, 8)}@gmail.test`;
    const s = await source(pid, 'SME', { email: mail });
    expect((await assign(pid, s.id, task.id)).statusCode).toBe(200);
    const me = await signIn(mail);
    return { pid, taskId: task.id, sme: me.cookie };
  }
  const get = (cookie: string, url: string) => call(app, 'GET', cookie, url);
  const save = async (cookie: string, taskId: string, output: object) => {
    const rev = (await get(cookie, `/me/tasks/${taskId}`)).json().revision;
    return call(app, 'PUT', cookie, `/me/tasks/${taskId}`, { output, expectedRevision: rev, activeSecondsDelta: 5 });
  };

  it('serves the v2 form and what the project offers the task to link to', async () => {
    const { taskId, sme } = await assignedTask();
    const t = (await get(sme, `/me/tasks/${taskId}`)).json();
    expect(t.sectionsForm.profileId).toBe(UC2_PROFILE_ID);
    expect(t.sectionsForm.sections.filter((s: { level: string }) => s.level === 'task').map((s: { key: string }) => s.key)).toEqual(['scenario', 'facts', 'sop_links', 'decisions', 'cases', 'rubric']);
    expect(t.taskContext).toMatchObject({
      libraryRevision: { revision: 1, exportId: 'plx-test-r1' },
      sops: [{ sopId: 'EDD-REQ', version: 1 }, { sopId: 'INV-01', version: 1 }],
      rules: [{ ruleId: 'R-UC2-SCOPE' }],
      profiles: [{ key: 'next-bank-us', version: 1, name: 'Next Bank US (TEST)', entity: 'NB-US' }],
      dataset: { alias: 'uc2-cases', version: 1, caseIds: ['INV-101', 'INV-201'] },
      rubricDefaults: { passMark: 75 },
      ready: true,
    });
  });

  it('saves only this form’s shape; checks every kind and names what is missing; submits when complete', async () => {
    const { taskId, sme } = await assignedTask();
    const wrong = await save(sme, taskId, { profile: { id: 'another-form', version: 1, model: 'v2' }, header: {}, sections: {} });
    expect(wrong.statusCode).toBe(422);
    const stray = await save(sme, taskId, { profile: { id: UC2_PROFILE_ID, version: 1, model: 'v2' }, header: {}, sections: { S1: {} } });
    expect(stray.json().details.problems).toEqual(['sections.S1: not a task section of this form']);

    const partial = i01Output();
    const sections = partial.sections as Record<string, unknown>;
    for (const k of ['facts', 'sop_links', 'decisions', 'cases', 'rubric']) sections[k] = {};
    expect((await save(sme, taskId, partial)).statusCode).toBe(200);
    const checks = (await post(sme, `/me/tasks/${taskId}/check`)).json().checks as { id: string; section: string; ok: boolean; message: string }[];
    const failing = checks.filter((c) => !c.ok).map((c) => `${c.section}: ${c.message}`);
    expect(failing).toEqual(
      expect.arrayContaining([
        'facts: Case date: required',
        'facts: Bank profile: required',
        'sop_links: Primary SOP: required',
        'decisions: Decision points: add at least one (step, the rule that decides it, the SOP it leads to, what to record)',
        'cases: Test cases: add at least one case with its hidden expected outcome',
        'rubric: Rubric: add the criteria',
        'rubric: Rubric: the pass mark is required',
      ]),
    );

    expect((await save(sme, taskId, i01Output())).statusCode).toBe(200);
    const ok = (await post(sme, `/me/tasks/${taskId}/check`)).json().checks as { id: string; ok: boolean }[];
    expect(ok.filter((c) => !c.ok)).toEqual([]);
    expect(ok.some((c) => c.id === 'sections.complete' && c.ok)).toBe(true);
    const rev = (await get(sme, `/me/tasks/${taskId}`)).json().revision;
    const sub = await post(sme, `/me/tasks/${taskId}/submit`, { expectedRevision: rev, flagExplanations: {}, syntheticDeclaration: true });
    expect(sub.statusCode, sub.body).toBe(200);
    const after = await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } });
    expect(after.status).toBe('SUBMITTED');
    expect((after.output as { sections: { cases: { cases: unknown[] } } }).sections.cases.cases).toHaveLength(2);
  });

  it('a task can’t be submitted until the project’s setup is finished', async () => {
    const { taskId, sme } = await assignedTask(false);
    expect((await save(sme, taskId, i01Output())).statusCode).toBe(200);
    const checks = (await post(sme, `/me/tasks/${taskId}/check`)).json().checks as { id: string; ok: boolean; message: string }[];
    expect(checks.find((c) => c.id === 'sections.project.ready')).toMatchObject({ ok: false, message: 'The project’s setup is not finished yet (Setup tab); the PM finishes it before tasks are submitted' });
  });
});

describe('E-021: the v2 checks and the agent view (pure)', () => {
  const ctx: TaskContextV2 = {
    libraryRevision: { revision: 1, exportId: 'plx', sha256: 'a'.repeat(64) },
    sops: [{ sopId: 'EDD-REQ', title: 'EDD', version: 1 }, { sopId: 'INV-01', title: 'Investigation', version: 1 }],
    rules: [{ ruleId: 'R-UC2-SCOPE', title: 'Scope' }],
    profiles: [{ key: 'next-bank-us', version: 1, name: 'Next Bank US (TEST)', entity: 'NB-US' }],
    dataset: { alias: 'uc2-cases', version: 1, caseIds: ['INV-101'] },
    rubricDefaults: { passMark: 75, criticalFailures: [] },
    ready: true,
  };
  // The form is registered by the API tests above (or by any upload); register it directly here.
  it('checks the declared scale, the links, the fixtures and the case keys', async () => {
    const { registerProfileV2 } = await import('@praxis/shared');
    const { uc2Profile } = await import('./e021-fixtures');
    registerProfileV2(uc2Profile());
    const form = profileV2ById(UC2_PROFILE_ID)!;
    expect(taskProblemsV2(form, i01Output(), ctx)).toEqual([]);
    const o = i01Output();
    const s = o.sections as unknown as Record<string, Record<string, unknown>>;
    (s.rubric!.criteria as { points: number }[])[0]!.points = 30;
    (s.sop_links as { conditional: string[] }).conditional = ['INV-01', 'ESC-99'];
    (s.decisions!.decisionPoints as { sopId?: string; ruleId?: string }[])[1]!.ruleId = 'R-NOPE';
    const c0 = (s.cases!.cases as { expected: { decision: string }; baseFixture: { caseId: string }; script: unknown[] }[])[0]!;
    c0.expected.decision = 'file_sar';
    c0.baseFixture.caseId = 'INV-999';
    c0.script = [{ operationId: 'route_handoff', callN: 0, returns: {} }];
    const messages = taskProblemsV2(form, o, ctx).map((p) => p.message);
    expect(messages).toEqual(
      expect.arrayContaining([
        'C1: each criterion is worth 25 points in this template',
        'Rubric: points must add up to 100 (now 105)',
        'Conditional SOPs: INV-01 is already the primary SOP',
        'Conditional SOPs: ESC-99 is not an approved SOP of the published library revision',
        'Decision point 2: rule R-NOPE is not in the published library revision',
        'I01-01: "file_sar" is not an allowed decision (recommend_closure, route_filing_review, keep_open_for_evidence)',
        'I01-01: fixture INV-999 is not in dataset uc2-cases 1',
        'I01-01: scripted outcome 1 needs the operation, which call (1, 2…) and what it returns',
      ]),
    );
  });

  it('the agent view shows the scenario, facts, SOP links and decision points, never cases, keys, rubric or private fields', async () => {
    const form = profileV2ById(UC2_PROFILE_ID)!;
    const v = agentViewV2(form, i01Output(), ctx);
    expect(v.sections.map((x) => x.key)).toEqual(['tools', 'scenario', 'facts', 'sop_links', 'decisions']);
    expect(v.sections.find((x) => x.key === 'sop_links')!.content).toEqual({ primary: 'INV-01 Investigation (v1)', conditional: ['EDD-REQ EDD (v1)'] });
    expect(v.sections.find((x) => x.key === 'facts')!.content.bankProfile).toBe('Next Bank US (TEST) (NB-US)');
    const json = JSON.stringify(v.sections);
    for (const secret of ['route_filing_review', 'TX1', 'Private: base case', 'Reconcile scope', 'rejected']) expect(json).not.toContain(secret);
    expect(v.hidden).toEqual(['Scenario: private fields', 'Test cases', 'Rubric']);
  });
});
