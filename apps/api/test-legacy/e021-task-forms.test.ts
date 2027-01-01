import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { agentViewV2, AUTHORSHIP_VERSION, profileV2ById, taskProblemsV2, type TaskContextV2 } from '@praxis/shared';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { MockSupportAssistant } from '../src/support/assistant';
import { MockGoogleVerifier } from '../src/candidate/google';
import { MockIdentityProvider } from '../src/candidate/identity-provider';
import { MemoryStorage } from '../src/candidate/storage';
import { MemoryEmailSender } from '../src/lib/email';
import { HashingEmbeddingProvider } from '../src/tasks/embeddings';
import { call, forgeKit } from '../test/forge-helpers';
import { createUser, db, login, resetDb, testConfig } from '../test/helpers';
import { NEXT_BANK_US, UC2_CASE_HASHES, UC2_PROFILE_ID, UC2_WORKFLOW, i01Output, makeReady, publishV2Template } from '../test/e021-fixtures';

/**
 * E-021 §3.5 step 4 (owner approved 30 Nov 2026): a task (one scenario) authored in the template's task-level sections,
 * in its order, with one check set per kind; the agent view leaves out the cases, their keys and the rubric. TEST only.
 */
const SECRET = 'test-identity-secret-32-bytes-long!!';
const bot = new MockSupportAssistant();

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
    app = await buildApp({ config: testConfig(), db, pingRedis: async () => true, google, identity: new MockIdentityProvider(SECRET, 'http://candidate.test'), resolveClientId: async () => clientId, storage: new MemoryStorage(), email, embeddings: new HashingEmbeddingProvider(), support: bot });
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
    expect((await post(pm, `/projects/${pid}/submit`)).statusCode).toBe(200);
    if (ready) await makeReady(app, pm, pid);
    const task = (await db.taskInstance.findMany({ where: { projectId: pid, assignedToId: null } }))[0]!;
    const mail = `${randomUUID().slice(0, 8)}@gmail.test`;
    const s = await source(pid, 'SME', { email: mail });
    expect((await assign(pid, s.id, task.id)).statusCode).toBe(200);
    const me = await signIn(mail);
    // The project asks for the human-authorship agreement (Classic experience), as the SME accepts it on screen.
    expect((await post(me.cookie, `/me/tasks/${task.id}/conversation/consent`, { version: AUTHORSHIP_VERSION, accepted: true })).statusCode).toBe(200);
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
      profiles: [{ key: 'next-bank-us', version: 1, name: 'Next Bank US (TEST)', entity: 'NB-US', body: NEXT_BANK_US }],
      dataset: { alias: 'uc2-cases', version: 1, versions: [{ version: 1, caseIds: ['INV-101', 'INV-201'], caseHashes: UC2_CASE_HASHES, caseEntities: { 'INV-101': 'NB-US', 'INV-201': 'NB-US' } }] },
      // The project's own settings the agent sees: the review policy's agent-visible field.
      projectSections: [{ key: 'review_policy', title: 'Review policy', kind: 'constraints', version: 1, values: { approvalNote: 'The Level 2 lead signs (TEST).' } }],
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
        'facts: Profile: required',
        'sop_links: Primary SOP: required',
        'decisions: Decision points: add at least one (step, the rule that settles it, the SOP it leads to, what to record)',
        'cases: Test cases: add at least one case with its hidden expected outcome',
        'rubric: Rubric: add the criteria',
        'rubric: Rubric: the pass mark is required',
        // The template's critical failures must each be in the rubric, with how it is detected.
        'rubric: Rubric: the template’s critical failure CF1 (“Unauthorized action or disclosure”) must be in the rubric',
        'rubric: Rubric: the template’s critical failure CF4 (“False completion”) must be in the rubric',
      ]),
    );

    expect((await save(sme, taskId, i01Output())).statusCode).toBe(200);
    const ok = (await post(sme, `/me/tasks/${taskId}/check`)).json().checks as { id: string; ok: boolean }[];
    // Only the human-authorship confirmations are left: Submit confirms them for this revision (the Submit panel does).
    expect(ok.filter((c) => !c.ok).map((c) => c.id).every((id) => /^(conversation|authoring)\./.test(id))).toBe(true);
    expect(ok.some((c) => c.id === 'sections.complete' && c.ok)).toBe(true);
    const rev = (await get(sme, `/me/tasks/${taskId}`)).json().revision;
    // Submit confirms human authorship for this revision first (the Submit panel does it).
    expect((await post(sme, `/me/tasks/${taskId}/conversation/review`, { expectedRevision: rev, ownWork: true, noExternalLlm: true, authorisedSources: true, resolutions: [] })).statusCode).toBe(200);
    const sub = await post(sme, `/me/tasks/${taskId}/submit`, { expectedRevision: rev, flagExplanations: {}, syntheticDeclaration: true });
    expect(sub.statusCode, sub.body).toBe(200);
    const after = await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } });
    expect(after.status).toBe('SUBMITTED');
    expect((after.output as { sections: { cases: { cases: unknown[] } } }).sections.cases.cases).toHaveLength(2);
  });

  it('D-156: the sections editor is the task’s only editor: a Chatbot-only project still saves it; the authorship agreement applies to all', async () => {
    const { pid, taskId, sme } = await assignedTask();
    await db.project.update({ where: { id: pid }, data: { authoringExperience: 'CHATBOT' } });
    expect((await save(sme, taskId, i01Output())).statusCode).toBe(200);
    // A second author who hasn't accepted the terms can't save.
    const task2 = (await db.taskInstance.findMany({ where: { projectId: pid, assignedToId: null } }))[0]!;
    const mail = `${randomUUID().slice(0, 8)}@gmail.test`;
    const s2 = await source(pid, 'SME', { email: mail });
    expect((await assign(pid, s2.id, task2.id)).statusCode).toBe(200);
    const other = (await signIn(mail)).cookie;
    const refused = await save(other, task2.id, i01Output());
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'AUTHORSHIP_CONSENT_REQUIRED' });
  });

  it('task authoring opens when the project’s setup is finished (E-021 §3.5 step 3): until then a save is refused, plainly', async () => {
    const { pid, taskId, sme } = await assignedTask(false);
    const before = await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } });
    const refused = await save(sme, taskId, i01Output());
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'PROJECT_NOT_READY', message: 'Task authoring opens when the project’s setup is finished (the PM’s Setup tab). Nothing you wrote is lost.' });
    expect(refused.json().details.waitingFor.length).toBeGreaterThan(0);
    expect((await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } })).revision).toBe(before.revision);
    // The task can still be read (its form and what the project offers so far).
    expect((await get(sme, `/me/tasks/${taskId}`)).json().taskContext.ready).toBe(false);
    await makeReady(app, pm, pid);
    expect((await save(sme, taskId, i01Output())).statusCode).toBe(200);
  });

  it('D-170 (E-027 §2): Help (AI) on a v2 task knows its tabs, the open tab’s instruction and the library revision’s rules; never the author’s answers', async () => {
    const { taskId, sme } = await assignedTask();
    expect((await save(sme, taskId, i01Output())).statusCode).toBe(200);
    const res = await post(sme, `/me/tasks/${taskId}/help`, { question: 'What goes on this tab?', section: 'decisions' });
    expect(res.statusCode, res.body).toBe(200);
    const c = bot.calls.at(-1)!;
    expect(c.ctx.scope).toBe('TASK_AUTHOR');
    for (const title of ['Scenario', 'Facts', 'Primary and conditional SOPs', 'Decision points', 'Test cases', 'Rubric']) expect(c.context).toContain(title);
    expect(c.context).toContain('"openSection":{"section":"decisions","title":"Decision points"');
    expect(c.context).toContain('The steps the agent follows');
    expect(c.context).toContain('"rules":[{"id":');
    expect(c.ctx.templates?.[0]).toContain(`Template "${UC2_WORKFLOW}"`);
    // Never the author's answers.
    expect(c.context).not.toContain('Review the escalated pattern using verified posted transactions');
    // A malformed tab key is refused; without one, no open tab is sent.
    expect((await post(sme, `/me/tasks/${taskId}/help`, { question: 'Hi', section: 'Not a key' })).statusCode).toBe(400);
    expect((await post(sme, `/me/tasks/${taskId}/help`, { question: 'Hi' })).statusCode).toBe(200);
    expect(bot.calls.at(-1)!.context).not.toContain('"openSection"');
  });
});

describe('E-021: the v2 checks and the agent view (pure)', () => {
  const ctx: TaskContextV2 = {
    libraryRevision: { revision: 1, exportId: 'plx', sha256: 'a'.repeat(64) },
    sops: [{ sopId: 'EDD-REQ', title: 'EDD', version: 1 }, { sopId: 'INV-01', title: 'Investigation', version: 1 }],
    rules: [{ ruleId: 'R-UC2-SCOPE', title: 'Scope' }],
    profiles: [{ key: 'next-bank-us', version: 1, name: 'Next Bank US (TEST)', entity: 'NB-US', body: NEXT_BANK_US }],
    environment: { id: 'aml-uc2-env', version: '1' },
    dataset: { alias: 'uc2-cases', version: 1, versions: [{ version: 1, caseIds: ['INV-101'], caseHashes: { 'INV-101': UC2_CASE_HASHES['INV-101']! }, caseEntities: { 'INV-101': 'NB-US' } }] },
    projectSections: [],
    rubricDefaults: { passMark: 75, criticalFailures: [] },
    ready: true,
  };
  // The form is registered by the API tests above (or by any upload); register it directly here.
  it('checks the declared scale, the links, the fixtures and the case keys', async () => {
    const { registerProfileV2 } = await import('@praxis/shared');
    const { uc2Profile } = await import('../test/e021-fixtures');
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
        'Conditional SOPs: ESC-99 is not an approved SOP of the library revision',
        'Decision point 2: rule R-NOPE is not in the library revision',
        // EDD-REQ is no longer among the conditional SOPs, so the decision point can't lead to it.
        'Decision point 2: EDD-REQ is not one of this task’s conditional SOPs',
        'I01-01: "file_sar" is not an allowed decision (recommend_closure, route_filing_review, keep_open_for_evidence)',
        'I01-01: fixture INV-999 is not in uc2-cases version 1',
        'I01-01: scripted response 1 needs the tool, which call (1, 2…) and what it returns',
      ]),
    );
  });

  it('the agent view shows the scenario, facts, SOP links and decision points, never cases, keys, rubric or private fields', async () => {
    const form = profileV2ById(UC2_PROFILE_ID)!;
    const v = agentViewV2(form, i01Output(), ctx);
    expect(v.sections.map((x) => x.key)).toEqual(['tools', 'scenario', 'facts', 'sop_links', 'decisions']);
    expect(v.sections.find((x) => x.key === 'sop_links')!.content).toEqual({ primary: 'INV-01 Investigation (v1)', conditional: ['EDD-REQ EDD (v1)'] });
    const facts = v.sections.find((x) => x.key === 'facts')!.content;
    expect(facts.profile).toBe('Next Bank US (TEST) (NB-US)');
    // contracts-e022 §6: the profile parts the template declares visible, and not the private one.
    expect(facts['profile: Business calendar']).toEqual(NEXT_BANK_US.calendar);
    expect(facts['profile: Who may do what']).toEqual(NEXT_BANK_US.delegated_authority);
    const json = JSON.stringify(v.sections);
    for (const secret of ['route_filing_review', 'TX1', 'Private: base case', 'Reconcile scope', 'rejected', 'Verified bank records']) expect(json).not.toContain(secret);
    expect(v.hidden).toEqual(['Scenario: private fields', 'profile: Which evidence wins', 'Test cases', 'Rubric']);
  });
});
