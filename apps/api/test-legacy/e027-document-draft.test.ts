import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyDocItems, AUTHORSHIP_VERSION, ProjectRuleSetContent, profileV2ById, registerProfileV2, taskProblemsV2, type DocFit, type DocItem, type TaskContextV2 } from '@praxis/shared';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { MockGoogleVerifier } from '../src/candidate/google';
import { MockIdentityProvider } from '../src/candidate/identity-provider';
import { MemoryStorage } from '../src/candidate/storage';
import { MemoryEmailSender } from '../src/lib/email';
import { MockSupportAssistant } from '../src/support/assistant';
import { DOCUMENT_DRAFT_PROMPT_VERSION, FIT_SYSTEM, MockDocumentAuthor, DocumentAuthorUnavailableError, fitUser, PROPOSE_SYSTEM, proposeUser, type AuthorBrief, type DocumentAuthor, type DocumentInput } from '../src/tasks/document-draft/author';
import { appliesWhenOf, bankCaseIds, briefFor, caseFromDocument, itemsFromProposal } from '../src/tasks/document-draft/service';
import { HashingEmbeddingProvider } from '../src/tasks/embeddings';
import { docxWithText } from '../test/documents';
import { call, forgeKit } from '../test/forge-helpers';
import { createUser, db, idem, login, resetDb, testConfig } from '../test/helpers';
import { makeReady, publishV2Template, uc2Pack, uc2Profile, UC2_PROFILE_ID } from '../test/e021-fixtures';

/**
 * E-027 §7 (owner, 2 Dec 2026): "Author with AI from my document" on a v2 task. Upload (Word or PDF), a fit check
 * before any fill, a proposal for every tab with each value's source, the SME's Correct / Change / Exclude, and the kept
 * items applied into the SME's own draft, which they save. The AI never saves or submits. Mock model only. TEST data.
 */
const SECRET = 'test-identity-secret-32-bytes-long!!';
const DOC = [
  'Escalated investigation procedure (TEST, synthetic). Next Bank US.',
  'Task title: Escalated alert on a personal account with incoming transfers.',
  'What the agent is asked to do: investigate the escalated alert, reconstruct the activity and decide the next action.',
  'Decision points: scope the case, test explanations against evidence, then decide and route.',
  'Rubric: the decision matches the key; the evidence cited is decisive.',
].join('\n');
/** D-192: with no case picked, the document must name the task's case (one of the dataset's for the task's bank). */
const DOC1 = `${DOC}\nThis task is about case INV-101 (TEST).`;

/**
 * D-195: the UC2 TEST template with an Applicable rules tab (a task-level rules section, as UC1 v3 has), and the
 * project's published rule as the library revision and the rule set hold it (TEST, synthetic).
 */
const RULES_PROFILE_ID = 'test-aml-uc2-applicable-rules';
function rulesProfile() {
  const sections = [...(uc2Profile().sections as Record<string, unknown>[])];
  sections.splice(sections.findIndex((s) => s.key === 'sop_links') + 1, 0, {
    key: 'applicable_rules',
    title: 'Applicable rules',
    kind: 'rules',
    level: 'task',
    fields: [{ key: 'rules', type: 'policy_citation', label: 'Applicable rules', help: 'Picked from the project’s published library (TEST).', required: true }],
  });
  return uc2Profile({ profileId: RULES_PROFILE_ID, sections });
}
const RULE = {
  id: 'R-UC2-SCOPE',
  title: 'Scope the investigation before acting (TEST)',
  text: 'R-UC2-SCOPE. Scope the case before any action (TEST).',
  sha: 'e'.repeat(64),
  doc: 'Design import: NB-US rules (TEST)',
  locator: 'document version 1: line 5; characters 152-281',
  applies: 'Every escalated alert (TEST)',
};
/** What "Add rule" writes as the rule's source page / clause (the document's title and the rule's place in it). */
const LIBRARY_LOCATOR = `${RULE.doc} · ${RULE.locator}`;
/** A document with no rule citations: it names no rule, page or clause for any rule. */
const DOC_NO_RULES = DOC1;

/** The mock model, with a switch to fail like a busy provider and a count of calls. */
class TestAuthor implements DocumentAuthor {
  readonly model = 'mock-document-author-1';
  calls = 0;
  busy = false;
  /** D-192: the case id the fit check says the document names, as a model may write it. */
  partCase: string | null = null;
  /** D-194: the last brief the model got (the job, and the dataset cases it listed). */
  lastBrief: AuthorBrief | null = null;
  /** D-195: the applicable rules the model proposes, as a model may write them (null: the mock's own). */
  rules: unknown[] | null = null;
  private readonly inner = new MockDocumentAuthor();
  async fit(brief: AuthorBrief, doc: DocumentInput) {
    this.calls++;
    this.lastBrief = brief;
    if (this.busy) throw new DocumentAuthorUnavailableError('Gemini call failed (429) RESOURCE_EXHAUSTED');
    const r = await this.inner.fit(brief, doc);
    return this.partCase ? { ...r, fit: { ...r.fit, part: { label: `The part about ${this.partCase}`, caseId: this.partCase, where: 'line 1' } } } : r;
  }
  async propose(brief: AuthorBrief, doc: DocumentInput, fit: DocFit) {
    this.calls++;
    const r = await this.inner.propose(brief, doc, fit);
    return this.rules ? { ...r, raw: { ...(r.raw as Record<string, unknown>), rules: this.rules } } : r;
  }
}

describe('E-027 §7: Author with AI from my document', () => {
  let app: FastifyInstance;
  const google = new MockGoogleVerifier(SECRET);
  const author = new TestAuthor();
  const jobs: (() => Promise<void>)[] = [];
  let clientId: string;
  let admin: string;
  let pm: string;
  const { source, signIn, assign, setFlow } = forgeKit(() => ({ app, pm, admin }), google);
  const post = (cookie: string, url: string, payload: object = {}) => call(app, 'POST', cookie, url, payload);
  const get = (cookie: string, url: string) => call(app, 'GET', cookie, url);
  const settle = async () => {
    while (jobs.length) await jobs.shift()!();
  };

  beforeAll(async () => {
    app = await buildApp({
      config: testConfig(),
      db,
      pingRedis: async () => true,
      google,
      identity: new MockIdentityProvider(SECRET, 'http://candidate.test'),
      resolveClientId: async () => clientId,
      storage: new MemoryStorage(),
      email: new MemoryEmailSender(),
      embeddings: new HashingEmbeddingProvider(),
      support: new MockSupportAssistant(),
      documentAuthor: author,
      // Tests advance the background runner explicitly after checking the immediate response.
      documentDraftBackground: (job) => void jobs.push(job),
    });
  });
  beforeEach(async () => {
    await resetDb();
    author.calls = 0;
    author.busy = false;
    author.partCase = null;
    author.rules = null;
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-123', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    admin = await login(app, 'admin@test.local', 'admin-password-123');
    pm = await login(app, (await createUser(clientId, ['PM'])).email);
    await setFlow(true);
  });
  afterEach(settle);
  afterAll(async () => {
    await app.close();
  });

  async function assignedTask(pack?: Record<string, unknown>) {
    const templateId = await publishV2Template(app, admin, pack);
    const jd = (await post(pm, '/job-descriptions', { title: 'AML investigator (TEST)', responsibilities: 'Author TEST investigation tasks.', skills: ['AML investigations'], wagePerTask: 40, wageCurrency: 'GBP', locationType: 'REMOTE' })).json();
    const created = await post(pm, '/projects', { authoringExperience: 'CLASSIC', reviewRoute: 'SME_PM', templateId, name: `TEST UC2 ${randomUUID().slice(0, 6)}`, taskMode: 'AUTHORING', distinctTarget: 2, maxPerExpert: 2, tptMinutes: 60, startDate: '2026-12-01', endDate: '2026-12-02', jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['GB'], required: true }] });
    expect(created.statusCode, created.body).toBe(201);
    const pid = created.json().id as string;
    expect((await post(pm, `/projects/${pid}/submit`)).statusCode).toBe(200);
    await makeReady(app, pm, pid);
    if (pack) await publishRule(pid);
    const task = (await db.taskInstance.findMany({ where: { projectId: pid, assignedToId: null } }))[0]!;
    const mail = `${randomUUID().slice(0, 8)}@gmail.test`;
    const s = await source(pid, 'SME', { email: mail });
    expect((await assign(pid, s.id, task.id)).statusCode).toBe(200);
    const me = await signIn(mail);
    expect((await post(me.cookie, `/me/tasks/${task.id}/conversation/consent`, { version: AUTHORSHIP_VERSION, accepted: true })).statusCode).toBe(200);
    return { pid, taskId: task.id, sme: me.cookie };
  }

  async function upload(cookie: string, taskId: string, buf: Buffer, filename = 'procedure.docx', declaration = true) {
    const boundary = `----praxis${randomUUID()}`;
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="declaration"\r\n\r\n${declaration}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      buf,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return app.inject({ method: 'POST', url: `/api/v1/me/tasks/${taskId}/document-drafts/sources`, headers: { cookie, ...idem(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
  }

  /**
   * D-195: the project's rule as published: a library revision whose rule has its version, text, source document,
   * locator and quote, and a rule set whose same rule version says when it applies (a design import's `applies`).
   */
  async function publishRule(pid: string) {
    const { jcs, jcsSha256 } = await import('../src/anvil/jcs');
    const project = await db.project.findUniqueOrThrow({ where: { id: pid } });
    const r1 = JSON.parse((await db.policyLibraryExport.findFirstOrThrow({ where: { projectId: pid, revision: 1 } })).bytes) as Record<string, unknown>;
    const lib = {
      ...r1,
      documents: [{ document_id: 'doc-rules-test', document_version: 1, title: RULE.doc, jurisdiction: 'US', sha256: 'd'.repeat(64) }],
      rules: [{ rule_id: RULE.id, title: RULE.title, versions: [{ version: 1, text_sha256: RULE.sha, requirement: RULE.text, text: RULE.text, source: { document_id: 'doc-rules-test', document_version: 1, locator: RULE.locator, quote: RULE.text } }] }],
    };
    await db.policyLibraryExport.create({ data: { clientId: project.clientId, projectId: pid, revision: 2, exportId: 'plx-test-r2', contentSha256: jcsSha256(lib), bytes: jcs(lib), bytesSha256: jcsSha256(lib), rules: 1, versions: 1, createdById: project.ownerId } });
    const content = ProjectRuleSetContent.parse({ rules: [{ ruleId: randomUUID(), ruleKey: RULE.id, ruleVersionId: randomUUID(), version: 1, contentHash: 'f'.repeat(64), body: { title: RULE.title, requirement: RULE.text, applicability: { conditionText: RULE.applies } }, sources: [] }] });
    await db.projectRuleSet.create({ data: { clientId: project.clientId, projectId: pid, version: 1, ruleVersionIds: [], content: content as never, digest: 'a'.repeat(64), publishedById: project.ownerId } });
  }

  async function proposal(text = DOC1, caseId?: string, pack?: Record<string, unknown>) {
    const t = await assignedTask(pack);
    const up = await upload(t.sme, t.taskId, await docxWithText(text));
    expect(up.statusCode, up.body).toBe(201);
    const rev0 = (await db.taskInstance.findUniqueOrThrow({ where: { id: t.taskId } })).revision;
    const start = await post(t.sme, `/me/tasks/${t.taskId}/document-drafts`, { sourceIds: [up.json().id], ...(caseId ? { caseId } : {}) });
    expect(start.statusCode, start.body).toBe(202);
    expect(start.json()).toMatchObject({ status: 'RUNNING', stage: 'fit' });
    await settle();
    const run = (await get(t.sme, `/me/tasks/${t.taskId}/document-drafts/${start.json().id}`)).json();
    return { ...t, run, rev0, sourceId: up.json().id as string };
  }

  it('checks the fit first, then proposes every tab with sources; the SME judges, and the kept items go into their draft', async () => {
    const { taskId, sme, run, rev0 } = await proposal();
    expect(run.status, JSON.stringify(run.error)).toBe('READY');
    expect(run.fit).toMatchObject({ fits: true });
    expect(author.calls).toBe(2);
    const items = run.items as DocItem[];
    const sections = new Set(items.map((i) => i.section));
    for (const s of ['scenario', 'sop_links', 'decisions', 'cases', 'rubric']) expect(sections, s).toContain(s);
    expect(items.every((i) => i.sources.length > 0)).toBe(true);
    expect(items.find((i) => i.id === 'scenario.title')!.sources[0]).toMatchObject({ kind: 'document' });
    expect(items.find((i) => i.target.kind === 'sop')!.value).toMatchObject({ primary: 'EDD-REQ' });
    expect(items.find((i) => i.target.kind === 'case')!.value).toMatchObject({ caseId: 'INV-101', baseFixture: { datasetAlias: 'uc2-cases', datasetVersion: 1, caseId: 'INV-101' }, expected: { decision: 'recommend_closure' } });
    expect(items.filter((i) => i.target.kind === 'criterion')).toHaveLength(4);
    // The task's own checks ran on the proposal: what is still missing is listed with its tab.
    expect(Array.isArray(run.problems)).toBe(true);
    // Nothing was written to the task by the AI.
    expect((await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } })).revision).toBe(rev0);
    // The screen marks when the SME first saw it (for the owner's timing comparison).
    const shown = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/shown`);
    expect(shown.json()).toMatchObject({ first: true });
    expect((await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/shown`)).json()).toMatchObject({ first: false, shownAt: shown.json().shownAt });

    const judgements = items.map((i) => (i.id === 'scenario.title' ? { itemId: i.id, decision: 'change', value: 'Escalated alert on a personal account (TEST)' } : i.id === 'scenario.brief' ? { itemId: i.id, decision: 'exclude' } : { itemId: i.id, decision: 'correct' }));
    const missing = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/judgements`, { judgements: judgements.slice(1) });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().error).toBe('JUDGEMENT_MISSING');
    const judged = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/judgements`, { judgements });
    expect(judged.statusCode, judged.body).toBe(200);
    const kept = judged.json().kept as DocItem[];
    expect(kept.find((i) => i.id === 'scenario.title')!.value).toBe('Escalated alert on a personal account (TEST)');
    expect(kept.some((i) => i.id === 'scenario.brief')).toBe(false);
    // Repeating it returns the same kept items.
    const again = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/judgements`, { judgements });
    expect(again.json()).toMatchObject({ repeated: true });
    expect((again.json().kept as DocItem[]).map((i) => i.id)).toEqual(kept.map((i) => i.id));

    // The screen applies the kept items into the SME's draft; the SME saves it as usual.
    const t = (await get(sme, `/me/tasks/${taskId}`)).json();
    const form = t.sectionsForm;
    const output = applyDocItems(form, t.output, kept, t.taskContext.rubricDefaults);
    expect(output.header.title).toBe('Escalated alert on a personal account (TEST)');
    expect((output.sections.rubric as { passMark?: number }).passMark).toBe(75);
    expect((output.sections.rubric as { criticalFailures?: unknown[] }).criticalFailures).toHaveLength(4);
    const saved = await call(app, 'PUT', sme, `/me/tasks/${taskId}`, { output, expectedRevision: t.revision, activeSecondsDelta: 5 });
    expect(saved.statusCode, saved.body).toBe(200);

    const actions = (await db.auditEvent.findMany({ where: { entityId: taskId, action: { startsWith: 'task.document_draft' } }, orderBy: { createdAt: 'asc' } })).map((a) => a.action);
    expect(actions).toEqual(['task.document_draft.requested', 'task.document_draft.proposed', 'task.document_draft.shown', 'task.document_draft.shown', 'task.document_draft.judged', 'task.document_draft.reapplied']);
    // On the task's history, for the owner's comparison: the counts per tab and the times.
    const judgedAudit = await db.auditEvent.findFirstOrThrow({ where: { entityId: taskId, action: 'task.document_draft.judged' } });
    expect(judgedAudit.after).toMatchObject({ change: 1, exclude: 1, perTab: { scenario: { change: 1, exclude: 1 } }, keyDisagreements: 0 });
    for (const k of ['uploadedAt', 'proposedAt', 'shownAt', 'judgedAt']) expect((judgedAudit.after as Record<string, unknown>)[k], k).toEqual(expect.any(String));
    const row = await db.taskDocumentDraft.findUniqueOrThrow({ where: { id: run.id } });
    expect(row.status).toBe('JUDGED');
    expect(row.judgements).toEqual(expect.arrayContaining([expect.objectContaining({ itemId: 'scenario.title', decision: 'change', changed: true }), expect.objectContaining({ itemId: 'scenario.brief', decision: 'exclude' })]));
  });

  it('a document that does not fit gets the reasons and no proposal', async () => {
    const { run } = await proposal('Holiday rota for the canteen. Lunch is served from noon until two.');
    expect(run.status).toBe('NOT_A_FIT');
    expect(run.fit.fits).toBe(false);
    expect(run.fit.reasons.join(' ')).toMatch(/shares nothing/);
    expect(run.items).toEqual([]);
    expect(author.calls).toBe(1);
  });

  it('a document for another bank does not fit', async () => {
    const { run } = await proposal(`BANK: NB-IN\n${DOC}`);
    expect(run.status).toBe('NOT_A_FIT');
    expect(run.fit.reasons.join(' ')).toContain('NB-IN');
  });

  it('a document that looks like it holds real identifiers is refused before any model call', async () => {
    const { run } = await proposal(`${DOC}\nCustomer IBAN GB82WEST12345698765432 on file.`);
    expect(run.status).toBe('NOT_A_FIT');
    expect(run.fit.reasons.join(' ')).toMatch(/synthetic/);
    expect(author.calls).toBe(0);
  });

  it('a busy model is shown as busy, with nothing changed', async () => {
    author.busy = true;
    const { taskId, run, rev0 } = await proposal();
    expect(run.status).toBe('FAILED');
    expect(run.error).toMatchObject({ kind: 'quota' });
    expect(run.error.message).toContain('Try again in about a minute');
    expect((await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } })).revision).toBe(rev0);
    expect(await db.auditEvent.count({ where: { entityId: taskId, action: 'task.document_draft.failed' } })).toBe(1);
  });

  it('refuses a file that is not Word or PDF, a missing declaration, a second run while one runs, and a read-only task', async () => {
    const { pid, taskId, sme } = await assignedTask();
    const txt = await upload(sme, taskId, Buffer.from(DOC, 'utf8'), 'procedure.txt');
    expect(txt.statusCode).toBe(415);
    expect(txt.json().message).toBe('Upload a Word (.docx) or PDF file.');
    const undeclared = await upload(sme, taskId, await docxWithText(DOC), 'procedure.docx', false);
    expect(undeclared.statusCode).toBe(400);
    const up = await upload(sme, taskId, await docxWithText(DOC));
    expect(up.statusCode).toBe(201);
    const first = await post(sme, `/me/tasks/${taskId}/document-drafts`, { sourceIds: [up.json().id] });
    expect(first.statusCode, first.body).toBe(202);
    const firstId = first.json().id as string;
    expect(await db.taskDocumentDraft.findUniqueOrThrow({ where: { id: firstId } })).toMatchObject({ status: 'RUNNING' });
    const second = await post(sme, `/me/tasks/${taskId}/document-drafts`, { sourceIds: [up.json().id] });
    expect(second.statusCode, second.body).toBe(409);
    expect(second.json()).toMatchObject({ error: 'DRAFT_IN_PROGRESS', details: { runId: firstId } });
    expect(jobs).toHaveLength(1);
    await settle();
    await db.taskInstance.update({ where: { id: taskId }, data: { status: 'SUBMITTED' } });
    const ro = await post(sme, `/me/tasks/${taskId}/document-drafts`, { sourceIds: [up.json().id] });
    expect(ro.statusCode).toBe(409);
    expect(ro.json().error).toBe('READ_ONLY');
    expect(pid).toBeTruthy();
  });

  const MULTI = `${DOC}\nTD-01 is about case INV-101: the customer explains the transfers.\nTD-02 is about case INV-201: the evidence is missing.`;
  it('E-027 §7.1: one document for several tasks: the AI uses the part about the task’s case and says which', async () => {
    const { run } = await proposal(MULTI, 'INV-201');
    expect(run.status, JSON.stringify(run.fit)).toBe('READY');
    expect(run.caseId).toBe('INV-201');
    expect(run.fit.part).toMatchObject({ caseId: 'INV-201' });
    expect((run.items as DocItem[]).find((i) => i.target.kind === 'case')!.value).toMatchObject({ caseId: 'INV-201' });
  });

  it('E-027 §7.1: with several parts and no case picked, nothing is guessed', async () => {
    const { run } = await proposal(MULTI);
    expect(run.status).toBe('NOT_A_FIT');
    expect(run.fit.reasons.join(' ')).toContain('No part of the document matches this task’s case');
    expect(run.fit.reasons.join(' ')).toContain('INV-101, INV-201');
  });

  it('E-027 §7.1: a case outside the bank’s dataset can’t be picked', async () => {
    const t = await assignedTask();
    const up = await upload(t.sme, t.taskId, await docxWithText(MULTI));
    const bad = await post(t.sme, `/me/tasks/${t.taskId}/document-drafts`, { sourceIds: [up.json().id], caseId: 'INV-999' });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error).toBe('UNKNOWN_CASE');
  });

  it('E-027 §7.1: a document the project can’t support yet fills nothing; each gap and the change it needs goes on the task’s history', async () => {
    const { taskId, run } = await proposal(`${DOC}\nNEEDS record_kind_or_tool: screening records\nNEEDS sop_queue_decision: a Sanctions Review queue`);
    expect(run.status).toBe('NOT_A_FIT');
    expect(run.items).toEqual([]);
    expect(run.fit.gaps).toEqual([
      { need: 'screening records', change: 'record_kind_or_tool', detail: '' },
      { need: 'a Sanctions Review queue', change: 'sop_queue_decision', detail: '' },
    ]);
    const a = await db.auditEvent.findFirstOrThrow({ where: { entityId: taskId, action: 'task.document_draft.not_a_fit' } });
    expect(a.after).toMatchObject({ gaps: [{ need: 'screening records', change: 'record_kind_or_tool' }, { need: 'a Sanctions Review queue', change: 'sop_queue_decision' }] });
    expect(author.calls).toBe(1);
    const h = (await get(admin, `/review/tasks/${taskId}`)).json().drafting.documentDrafts as Record<string, unknown>[];
    expect(h[0]).toMatchObject({ status: 'NOT_A_FIT', proposedAt: null, judgedAt: null, perTab: {}, gaps: [{ need: 'screening records', change: 'record_kind_or_tool' }, { need: 'a Sanctions Review queue', change: 'sop_queue_decision' }] });
  });

  it('E-027 §7.1: several files are read together; a file over 20 MB is refused with what to do', async () => {
    const t = await assignedTask();
    const a = await upload(t.sme, t.taskId, await docxWithText(DOC1), 'procedure.docx');
    const b = await upload(t.sme, t.taskId, await docxWithText('Notes on the escalated investigation (TEST): scope the case first.'), 'notes.docx');
    const start = await post(t.sme, `/me/tasks/${t.taskId}/document-drafts`, { sourceIds: [a.json().id, b.json().id] });
    expect(start.statusCode, start.body).toBe(202);
    await settle();
    const run = (await get(t.sme, `/me/tasks/${t.taskId}/document-drafts/${start.json().id}`)).json();
    expect(run.status).toBe('READY');
    expect(run.sourceIds).toEqual([a.json().id, b.json().id]);
    expect(run.fit.summary).toContain('procedure.docx + notes.docx');
    // Up to 20 MB passes the size check (this one then fails as not a real PDF); more is refused with what to do.
    const mid = await upload(t.sme, t.taskId, Buffer.alloc(15 * 1024 * 1024, 1), 'mid.pdf');
    expect(mid.statusCode, mid.body).not.toBe(413);
    const big = await upload(t.sme, t.taskId, Buffer.alloc(20 * 1024 * 1024 + 10, 1), 'big.pdf');
    expect(big.statusCode).toBe(413);
    expect(big.json().message).toBe('big.pdf: the file is larger than 20 MB. Split it, or upload the part about this task.');
  });

  it('E-027 §7.1: a change that disagrees with the computed key needs one line of reason, and goes to the Admin', async () => {
    const { taskId, sme, run } = await proposal();
    const items = (run.items as DocItem[]).map((i) => (i.target.kind === 'case' ? { ...i, key: { path: 'expected.decision', value: 'recommend_closure' } } : i));
    await db.taskDocumentDraft.update({ where: { id: run.id }, data: { items: items as never } });
    const c = items.find((i) => i.target.kind === 'case')!;
    const changed = { ...(c.value as Record<string, unknown>), expected: { ...((c.value as { expected: Record<string, unknown> }).expected), decision: 'route_filing_review' } };
    const judgements = (reason?: string) => items.map((i) => (i.id === c.id ? { itemId: i.id, decision: 'change', value: changed, ...(reason ? { reason } : {}) } : { itemId: i.id, decision: 'correct' }));
    const noReason = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/judgements`, { judgements: judgements() });
    expect(noReason.statusCode).toBe(422);
    expect(noReason.json().error).toBe('REASON_REQUIRED');
    const ok = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/judgements`, { judgements: judgements('The customer evidence contradicts the explanation (TEST).') });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((ok.json().kept as DocItem[]).find((i) => i.id === c.id)!.value).toMatchObject({ expected: { decision: 'route_filing_review' } });
    const d = await db.auditEvent.findFirstOrThrow({ where: { entityId: taskId, action: 'task.document_draft.key_disagreement' } });
    expect(d.after).toMatchObject({ itemId: c.id, key: 'recommend_closure', value: 'route_filing_review', reason: 'The customer evidence contradicts the explanation (TEST).' });
    // The Admin sees the run under "How this task was made": the files, the times, the marks per tab and the SME's reason.
    const review = await get(admin, `/review/tasks/${taskId}`);
    expect(review.statusCode, review.body).toBe(200);
    const h = review.json().drafting.documentDrafts as Record<string, unknown>[];
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ id: run.id, status: 'JUDGED', files: ['procedure.docx'], items: items.length, perTab: { cases: { correct: 0, change: 1, exclude: 0 } }, keyDisagreements: [{ itemId: c.id, reason: 'The customer evidence contradicts the explanation (TEST).' }], gaps: [], error: null });
    for (const k of ['uploadedAt', 'requestedAt', 'proposedAt', 'judgedAt']) expect(h[0]![k], k).toEqual(expect.any(String));
    expect(h[0]!.shownAt).toBeNull();
    expect(JSON.stringify(h)).not.toContain('Escalated');
  });

  it('D-192: with no case picked, the case the document names is the task’s case; the history says so, with when the items were applied', async () => {
    const { taskId, sme, run } = await proposal();
    expect(run.status, JSON.stringify(run.fit)).toBe('READY');
    expect(run.caseId).toBeNull();
    expect(run.fit.part).toMatchObject({ caseId: 'INV-101' });
    expect((run.items as DocItem[]).find((i) => i.target.kind === 'case')!.value).toMatchObject({ caseId: 'INV-101' });
    // Apply is recorded only after judging.
    const early = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/applied`);
    expect(early.statusCode).toBe(409);
    expect(early.json().error).toBe('NOT_JUDGED');
    const judged = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/judgements`, { judgements: (run.items as DocItem[]).map((i) => ({ itemId: i.id, decision: 'correct' })) });
    expect(judged.statusCode, judged.body).toBe(200);
    const applied = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/applied`);
    expect(applied.statusCode, applied.body).toBe(200);
    expect(applied.json()).toMatchObject({ first: true, appliedAt: expect.any(String) });
    // Recorded once: a repeat returns the first time.
    expect((await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/applied`)).json()).toEqual({ first: false, appliedAt: applied.json().appliedAt });
    expect(await db.auditEvent.count({ where: { entityId: taskId, action: 'task.document_draft.applied' } })).toBe(2);
    const a = await db.auditEvent.findFirstOrThrow({ where: { entityId: taskId, action: 'task.document_draft.applied' }, orderBy: { createdAt: 'asc' } });
    expect(a.after).toMatchObject({ runId: run.id, first: true, secondsAfterJudged: expect.any(Number) });
    // The owner's record of the run: the case and where it came from, the fit check's result, and every time.
    const h = (await get(admin, `/review/tasks/${taskId}`)).json().drafting.documentDrafts as Record<string, unknown>[];
    expect(h[0]).toMatchObject({ status: 'JUDGED', caseId: 'INV-101', caseFrom: 'document', fit: { fits: true, part: { caseId: 'INV-101' } }, appliedAt: applied.json().appliedAt });
    for (const k of ['uploadedAt', 'requestedAt', 'proposedAt', 'judgedAt', 'appliedAt']) expect(h[0]![k], k).toEqual(expect.any(String));
    expect((h[0]!.fit as { summary: string }).summary).toEqual(expect.any(String));
    // The screen's view of the run carries it too.
    expect((await get(sme, `/me/tasks/${taskId}/document-drafts/${run.id}`)).json()).toMatchObject({ appliedAt: applied.json().appliedAt });
  });

  it('D-192: with no case picked and none named in the document, nothing is filled and the card says why', async () => {
    const { taskId, run, rev0 } = await proposal(DOC);
    expect(run.status).toBe('NOT_A_FIT');
    expect(run.items).toEqual([]);
    expect(run.fit.fits).toBe(false);
    expect(run.fit.reasons[0]).toBe('The document doesn’t name a case from the project’s dataset for Next Bank US (TEST) (NB-US), and no case was picked. Nothing was filled. Name the case in the document, or pick it from the list of cases, and try again.');
    expect(author.calls).toBe(1);
    expect((await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } })).revision).toBe(rev0);
    const h = (await get(admin, `/review/tasks/${taskId}`)).json().drafting.documentDrafts as Record<string, unknown>[];
    expect(h[0]).toMatchObject({ status: 'NOT_A_FIT', caseId: null, caseFrom: null, fit: { fits: false, part: null }, proposedAt: null, appliedAt: null });
  });

  it('D-192: a case the document names that the bank’s dataset lacks fills nothing, nor does another bank’s case', async () => {
    author.partCase = 'INV-999';
    const unknown = await proposal(DOC);
    expect(unknown.run.status).toBe('NOT_A_FIT');
    expect(unknown.run.items).toEqual([]);
    expect(unknown.run.fit.reasons[0]).toBe('The document names case INV-999, which isn’t in the project’s dataset for Next Bank US (TEST) (NB-US). Nothing was filled. Check the case id in the document, or pick the case from the list, and try again.');
    expect((await db.taskInstance.findUniqueOrThrow({ where: { id: unknown.taskId } })).revision).toBe(unknown.rev0);
    // Another bank's case is not in this project's dataset either (a second run on the same task).
    author.partCase = 'INV-IN-101';
    const up = await upload(unknown.sme, unknown.taskId, await docxWithText(DOC));
    const start = await post(unknown.sme, `/me/tasks/${unknown.taskId}/document-drafts`, { sourceIds: [up.json().id] });
    expect(start.statusCode, start.body).toBe(202);
    await settle();
    const other = (await get(unknown.sme, `/me/tasks/${unknown.taskId}/document-drafts/${start.json().id}`)).json();
    expect(other.status).toBe('NOT_A_FIT');
    expect(other.fit.reasons[0]).toContain('names case INV-IN-101, which isn’t in the project’s dataset');
  });

  it('D-192: the dataset’s own case id is used when the document writes it in another letter case', async () => {
    author.partCase = 'inv-201';
    const lower = await proposal(DOC);
    expect(lower.run.status, JSON.stringify(lower.run.fit)).toBe('READY');
    expect(lower.run.fit.part).toMatchObject({ caseId: 'INV-201' });
    expect((lower.run.items as DocItem[]).find((i) => i.target.kind === 'case')!.value).toMatchObject({ caseId: 'INV-201' });
    const h = (await get(admin, `/review/tasks/${lower.taskId}`)).json().drafting.documentDrafts as Record<string, unknown>[];
    expect(h[0]).toMatchObject({ caseId: 'INV-201', caseFrom: 'document' });
    // With the case picked, the model's id in another letter case is the picked case too.
    const up = await upload(lower.sme, lower.taskId, await docxWithText(DOC));
    const start = await post(lower.sme, `/me/tasks/${lower.taskId}/document-drafts`, { sourceIds: [up.json().id], caseId: 'INV-201' });
    expect(start.statusCode, start.body).toBe(202);
    await settle();
    const picked = (await get(lower.sme, `/me/tasks/${lower.taskId}/document-drafts/${start.json().id}`)).json();
    expect(picked.status, JSON.stringify(picked.fit)).toBe('READY');
    expect(picked.fit.part).toMatchObject({ caseId: 'INV-201' });
    const h2 = (await get(admin, `/review/tasks/${lower.taskId}`)).json().drafting.documentDrafts as Record<string, unknown>[];
    expect(h2[1]).toMatchObject({ caseId: 'INV-201', caseFrom: 'picked' });
  });

  it('D-194: a job task (its cases are the queue) needs no case: a picked case is ignored, the AI gets the job and no dataset cases, and proposes no case', async () => {
    const t = await assignedTask();
    // The Admin loads the job's case keys (grader-only) onto the task.
    const keyRow = (caseId: string, decision: string, ids: string[], controls: string[], sample: boolean) => ({ case_id: caseId, variant: 'I01-01', expected_decision: decision, route: 'TEST route', queue: null, handoff_status: null, decisive_ids: ids, critical_controls: controls, outputs: {}, sample });
    const content = JSON.stringify({ what: 'TEST keys', cases: 2, samples: 1, keys: [keyRow('INV-101', 'route_filing_review', ['TX1'], ['CF1'], true), keyRow('INV-201', 'recommend_closure', ['TX9'], [], false)] });
    const keys = await post(admin, `/projects/${t.pid}/tasks/${t.taskId}/case-keys`, { fileName: 'keys-grader.json', content });
    expect(keys.statusCode, keys.body).toBe(200);
    // A document that names no case: a task with a fixed case would get "Name the case" (D-192); a job does not.
    author.partCase = 'INV-201';
    const up = await upload(t.sme, t.taskId, await docxWithText(DOC));
    expect(up.statusCode, up.body).toBe(201);
    const start = await post(t.sme, `/me/tasks/${t.taskId}/document-drafts`, { sourceIds: [up.json().id], caseId: 'INV-201' });
    expect(start.statusCode, start.body).toBe(202);
    await settle();
    const run = (await get(t.sme, `/me/tasks/${t.taskId}/document-drafts/${start.json().id}`)).json();
    expect(run.status, JSON.stringify(run.fit)).toBe('READY');
    expect(run.caseId).toBeNull();
    expect(run.fit.part).toMatchObject({ caseId: null });
    expect((run.items as DocItem[]).some((i) => i.target.kind === 'case')).toBe(false);
    expect((run.problems as { section: string }[]).filter((p) => p.section === 'cases')).toEqual([]);
    expect(author.lastBrief).toMatchObject({ job: { count: 2 }, cases: [], slot: { caseId: null } });
  });

  it('D-194: without keys the same document is a fixed-case task’s, as before (D-192): the brief lists the bank’s cases and no job', async () => {
    const { run } = await proposal(DOC);
    expect(run.status).toBe('NOT_A_FIT');
    expect(author.lastBrief?.job).toBeUndefined();
    expect(author.lastBrief?.cases.map((c) => c.caseId)).toEqual(['INV-101', 'INV-201']);
  });

  it('D-195: a document with no rule citations: each applicable rule’s source page / clause, quotation and applicability rationale are proposed from the rule library, marked so; the SME judges them and the tab’s checks pass', async () => {
    registerProfileV2(rulesProfile());
    // What a model writes when the document names no rule, page or clause: the rule, and no place, words or rationale.
    author.rules = [{ tab: 'applicable_rules', ruleId: RULE.id, appliesTo: 'This task (TEST)', rationale: '', exception: '', source: { kind: 'rule', ref: RULE.id } }];
    const { taskId, sme, run } = await proposal(DOC_NO_RULES, undefined, uc2Pack(rulesProfile()));
    expect(run.status, JSON.stringify(run.error ?? run.fit)).toBe('READY');
    const rule = (run.items as DocItem[]).find((i) => i.section === 'applicable_rules')!;
    expect(rule).toMatchObject({ id: 'applicable_rules.rule.0', target: { kind: 'citation', field: 'rules' }, label: `Rule ${RULE.id}` });
    // The same identity and place as "Add rule" gives; the rationale is the rule's own "applies when".
    expect(rule.value).toMatchObject({ ruleId: RULE.id, ruleVersion: 1, textSha256: RULE.sha, locator: LIBRARY_LOCATOR, quote: RULE.text, appliesTo: 'This task (TEST)', rationale: RULE.applies, exception: '' });
    // Nothing silent: each part the library gave is named on the item's library source (the chip).
    expect(rule.sources).toEqual([{ kind: 'rule', ref: RULE.id }, { kind: 'library', ref: RULE.id, quote: RULE.text, fills: ['locator', 'quote', 'rationale'] }]);
    const messages = (run.problems as { section: string; message: string }[]).filter((p) => p.section === 'applicable_rules').map((p) => p.message);
    expect(messages.join(' ')).not.toMatch(/Source page \/ clause|Applicability rationale/);

    // The SME marks it Correct; the kept item goes into the Applicable rules tab as the library gave it, and saves.
    const judgements = (run.items as DocItem[]).map((i) => ({ itemId: i.id, decision: 'correct' }));
    const judged = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/judgements`, { judgements });
    expect(judged.statusCode, judged.body).toBe(200);
    const t = (await get(sme, `/me/tasks/${taskId}`)).json();
    const output = applyDocItems(t.sectionsForm, t.output, judged.json().kept as DocItem[], t.taskContext.rubricDefaults);
    expect((output.sections.applicable_rules as { rules: unknown[] }).rules).toEqual([rule.value]);
    expect(taskProblemsV2(t.sectionsForm, output, t.taskContext).filter((p) => p.section === 'applicable_rules')).toEqual([]);
    const saved = await call(app, 'PUT', sme, `/me/tasks/${taskId}`, { output, expectedRevision: t.revision, activeSecondsDelta: 5 });
    expect(saved.statusCode, saved.body).toBe(200);
  });

  it('D-195: where the document cites the rule, its page and words come first and the AI’s rationale is kept; a Change keeps the place and words locked and takes the SME’s notes', async () => {
    registerProfileV2(rulesProfile());
    const cites = `${DOC1}\nSection 3.1, page 2: every alert is scoped before any action, as rule R-UC2-SCOPE says (TEST).`;
    author.rules = [{ tab: 'applicable_rules', ruleId: RULE.id, appliesTo: 'This task (TEST)', rationale: 'The procedure scopes every alert first (TEST).', exception: '', source: { kind: 'document', ref: 'procedure.docx, page 2, section 3.1', quote: 'every alert is scoped before any action' } }];
    const { taskId, sme, run } = await proposal(cites, undefined, uc2Pack(rulesProfile()));
    expect(run.status).toBe('READY');
    const rule = (run.items as DocItem[]).find((i) => i.section === 'applicable_rules')!;
    expect(rule.value).toMatchObject({ ruleId: RULE.id, ruleVersion: 1, textSha256: RULE.sha, locator: 'procedure.docx, page 2, section 3.1', quote: 'every alert is scoped before any action', rationale: 'The procedure scopes every alert first (TEST).' });
    expect(rule.sources).toEqual([{ kind: 'document', ref: 'procedure.docx, page 2, section 3.1', quote: 'every alert is scoped before any action' }]);

    // Change: the SME rewrites the notes (and can't move the rule's place or words: they stay the proposal's).
    const judgements = (run.items as DocItem[]).map((i) => (i.id === rule.id ? { itemId: i.id, decision: 'change', value: { ...(rule.value as object), locator: 'somewhere else (TEST)', quote: 'other words (TEST)', rationale: 'Every escalated alert is scoped first (TEST).' } } : { itemId: i.id, decision: 'correct' }));
    const judged = await post(sme, `/me/tasks/${taskId}/document-drafts/${run.id}/judgements`, { judgements });
    expect(judged.statusCode, judged.body).toBe(200);
    expect((judged.json().kept as DocItem[]).find((i) => i.id === rule.id)!.value).toMatchObject({ ruleId: RULE.id, ruleVersion: 1, textSha256: RULE.sha, locator: 'procedure.docx, page 2, section 3.1', quote: 'every alert is scoped before any action', rationale: 'Every escalated alert is scoped first (TEST).' });
  });

  it('the latest run and the task’s documents are listed for the screen', async () => {
    const { taskId, sme, run, sourceId } = await proposal();
    const latest = (await get(sme, `/me/tasks/${taskId}/document-drafts/latest`)).json();
    expect(latest.run).toMatchObject({ id: run.id, status: 'READY' });
    expect(latest.sources).toEqual([expect.objectContaining({ id: sourceId, fileName: 'procedure.docx' })]);
  });
});

describe('itemsFromProposal (pure): only what the template declares and the project holds survives', () => {
  const ctx: TaskContextV2 = {
    libraryRevision: { revision: 1, exportId: 'plx-test-r1', sha256: 'a'.repeat(64) },
    sops: [
      { sopId: 'EDD-REQ', title: 'EDD', version: 1 },
      { sopId: 'INV-01', title: 'Investigation', version: 1 },
    ],
    rules: [{ ruleId: 'R-UC2-SCOPE', title: 'Scope' }],
    profiles: [{ key: 'next-bank-us', version: 1, name: 'Next Bank US (TEST)', entity: 'NB-US', body: {} }],
    environment: { id: 'aml-uc2-env', version: '1' },
    dataset: { alias: 'uc2-cases', version: 1, versions: [{ version: 1, caseIds: ['INV-101', 'INV-201', 'IN-301'], caseHashes: {}, caseEntities: { 'IN-301': 'NB-IN' }, workItems: { 'INV-201': [{ label: 'Alert', value: 'ALT-201' }] } }] },
    rubricDefaults: { passMark: 75, criticalFailures: [] },
    projectSections: [],
    ready: true,
  };
  it('drops unknown ids, wrong-shaped values and other banks’ cases, scrubs real values, and keeps each source', async () => {
    const { uc2Profile } = await import('../test/e021-fixtures');
    const { registerProfileV2 } = await import('@praxis/shared');
    registerProfileV2(uc2Profile());
    const f = profileV2ById(UC2_PROFILE_ID)!;
    const r = itemsFromProposal(
      f,
      ctx,
      {
        fields: [
          { tab: 'scenario', field: 'title', value: 'Alert on account GB82WEST12345698765432', source: { kind: 'document', ref: 'p. 1', quote: 'Alert on account' } },
          { tab: 'scenario', field: 'nope', value: 'x' },
          { tab: 'facts', field: 'caseDate', value: 'yesterday' },
          { tab: 'facts', field: 'caseDate', value: '2026-11-18', source: { kind: 'case', ref: 'INV-101' } },
        ],
        sop: { tab: 'sop_links', primary: 'INV-01', conditional: ['EDD-REQ', 'MADE-UP'], source: { kind: 'sop', ref: 'INV-01' } },
        decisionPoints: [{ tab: 'decisions', step: 'Decide the next action', ruleId: 'R-NOPE', sopId: 'EDD-REQ', record: ['the decision'], source: { kind: 'rule', ref: 'R-NOPE' } }],
        cases: [
          { tab: 'cases', caseId: 'INV-101', change: 'None.', decision: 'route_filing_review', criticalControls: ['CF1', 'CF99'], evidenceIds: ['TXN-1'] },
          { tab: 'cases', caseId: 'IN-301', decision: 'recommend_closure' },
          { tab: 'cases', caseId: 'INV-201', decision: 'approve_everything' },
        ],
        criteria: [{ tab: 'rubric', criterionId: 'C1', text: 'What is assessed: the decision.', grader: 'field_match' }],
      },
      ['GB82WEST12345698765432'],
    );
    expect(r.items.find((i) => i.id === 'scenario.title')!.value).toBe('Alert on account [removed]');
    expect(r.items.some((i) => i.id === 'scenario.nope')).toBe(false);
    expect(r.items.find((i) => i.id === 'facts.caseDate')).toMatchObject({ value: '2026-11-18', sources: [{ kind: 'case', ref: 'INV-101' }] });
    expect(r.items.find((i) => i.target.kind === 'sop')!.value).toEqual({ primary: 'INV-01', conditional: ['EDD-REQ'] });
    const dp = r.items.find((i) => i.target.kind === 'decision_point')!;
    expect(dp.value).toEqual({ step: 'Decide the next action', sopId: 'EDD-REQ', record: ['the decision'] });
    expect(dp.sources).toEqual([{ kind: 'document', ref: 'the document' }]);
    const cases = r.items.filter((i) => i.target.kind === 'case').map((i) => i.value as { caseId: string; expected: { decision?: string; criticalControls: string[] } });
    expect(cases.map((c) => c.caseId)).toEqual(['INV-101', 'INV-201']);
    expect(cases[0]!.expected).toMatchObject({ decision: 'route_filing_review', criticalControls: ['CF1'] });
    expect(cases[1]!.expected.decision).toBeUndefined();
    expect(r.items.find((i) => i.target.kind === 'criterion')!.value).toMatchObject({ criterionId: 'C1', points: 25, award: 'all_or_zero', grader: { kind: 'field_match' } });
    expect(r.dropped.join(' ')).toMatch(/MADE-UP/);
    expect(r.dropped.join(' ')).toMatch(/IN-301/);
    expect(r.dropped.join(' ')).toMatch(/approve_everything/);
  });

  it('puts the task’s case first (adding it when the model left it out) and keeps a record source only for a known record', async () => {
    const { uc2Profile } = await import('../test/e021-fixtures');
    const { registerProfileV2 } = await import('@praxis/shared');
    registerProfileV2(uc2Profile());
    const f = profileV2ById(UC2_PROFILE_ID)!;
    const r = itemsFromProposal(
      f,
      ctx,
      {
        fields: [
          { tab: 'scenario', field: 'title', value: 'Alert review (TEST)', source: { kind: 'record', ref: 'ALT-201' } },
          { tab: 'scenario', field: 'brief', value: 'Review the alert (TEST).', source: { kind: 'record', ref: 'ALT-404', quote: 'Review the alert' } },
        ],
        cases: [{ tab: 'cases', caseId: 'INV-101', decision: 'recommend_closure' }],
      },
      [],
      { slotCaseId: 'INV-201' },
    );
    expect(r.items.filter((i) => i.target.kind === 'case').map((i) => (i.value as { caseId: string }).caseId)).toEqual(['INV-201', 'INV-101']);
    expect(r.items.find((i) => i.id === 'cases.case.0')!.sources).toEqual([{ kind: 'case', ref: 'INV-201' }]);
    expect(r.items.find((i) => i.id === 'scenario.title')!.sources).toEqual([{ kind: 'record', ref: 'ALT-201' }]);
    expect(r.items.find((i) => i.id === 'scenario.brief')!.sources).toEqual([{ kind: 'document', ref: 'the document', quote: 'Review the alert' }]);
  });

  it('D-192: the case found in the document: the dataset’s own id, a case the bank’s dataset lacks named, and a not-a-fit without a case left to the fit check', () => {
    const base: DocFit = { fits: true, summary: 'TEST', reasons: ['Its own reason (TEST).'], covers: [], part: { label: 'TD-02', caseId: 'inv-201', where: 'page 1' } };
    expect(caseFromDocument(base, ctx)).toEqual({ ...base, part: { ...base.part!, caseId: 'INV-201' } });
    expect(caseFromDocument({ ...base, fits: false }, ctx)).toEqual({ ...base, fits: false, part: { ...base.part!, caseId: 'INV-201' } });
    // A case the dataset lacks, or another bank's (IN-301 is NB-IN's), is named, whatever the model said.
    for (const id of ['INV-999', 'IN-301'])
      for (const fits of [true, false]) {
        const r = caseFromDocument({ ...base, fits, part: { ...base.part!, caseId: id } }, ctx);
        expect(r.fits).toBe(false);
        expect(r.reasons).toEqual([`The document names case ${id}, which isn’t in the project’s dataset for Next Bank US (TEST) (NB-US). Nothing was filled. Check the case id in the document, or pick the case from the list, and try again.`, 'Its own reason (TEST).']);
      }
    // None named: said so when the model thought it fitted; left to its own reasons when it did not.
    expect(caseFromDocument({ ...base, part: null }, ctx).reasons[0]).toBe('The document doesn’t name a case from the project’s dataset for Next Bank US (TEST) (NB-US), and no case was picked. Nothing was filled. Name the case in the document, or pick it from the list of cases, and try again.');
    expect(caseFromDocument({ ...base, fits: false, part: null }, ctx)).toEqual({ ...base, fits: false, part: null });
  });

  it('D-191: when the template checks C1, the model is told which trigger values each case gives, and only the contract’s survive', async () => {
    const { uc2Profile } = await import('../test/e021-fixtures');
    const { registerProfileV2 } = await import('@praxis/shared');
    const C1 = { kind: 'field_match', params: { all: true, fields: [{ field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' }, { field: 'trigger_checks', from_key: 'outputs.trigger_checks', compare: 'by_id', id_field: 'id', match: ['met'] }] }, summary: 'Trigger result and each trigger check’s met value equal the key.' };
    const contract = { type: 'object', properties: { decision: { enum: ['recommend_closure', 'route_filing_review', 'keep_open_for_evidence'] }, trigger_verification: { type: 'string', enum: ['met', 'not_met', 'unable_to_verify'] }, trigger_checks: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', enum: ['credit_count', 'distinct_senders', 'ratio_to_average'] }, met: { type: ['boolean', 'null'] } } } } } };
    const base = uc2Profile({ profileId: 'test-aml-uc2-doc-c1', outputContract: contract }) as Record<string, unknown> & { declaredScale: Record<string, unknown> };
    registerProfileV2({ ...base, declaredScale: { ...base.declaredScale, criterionChecks: [{ id: 'C1', check: C1 }] } });
    registerProfileV2(uc2Profile());
    const f = profileV2ById('test-aml-uc2-doc-c1')!;
    const r = itemsFromProposal(f, ctx, {
      cases: [
        { tab: 'cases', caseId: 'INV-101', decision: 'route_filing_review', outputs: { trigger_verification: 'unable_to_verify', trigger_checks: [{ id: 'ratio_to_average', met: null, observed: 2.2 }, { id: 'credit_count', met: true }, { id: 'distinct_senders', met: 'mostly' }] }, outputsSource: { kind: 'document', ref: 'write-up, page 2', quote: 'The 90-day average can’t be computed: the history has a gap (TEST).' } },
        // D-192: values without the document's own words are not proposed; the SME picks them.
        { tab: 'cases', caseId: 'INV-201', decision: 'route_filing_review', outputs: { trigger_verification: 'met' }, outputsSource: { kind: 'case', ref: 'INV-201' } },
      ],
    });
    const caseItems = r.items.filter((i) => i.target.kind === 'case');
    const cases = caseItems.map((i) => (i.value as { expected: { outputs?: unknown } }).expected.outputs);
    expect(cases).toEqual([{ trigger_verification: 'unable_to_verify', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'ratio_to_average', met: null }] }, undefined]);
    expect(r.dropped).toContain('Case INV-101: Trigger checks: distinct_senders met “mostly” isn’t yes, no or can’t tell; the SME picks it.');
    expect(caseItems[0]!.sources).toContainEqual({ kind: 'document', ref: 'write-up, page 2', quote: 'The 90-day average can’t be computed: the history has a gap (TEST).' });
    expect(r.dropped).toContain('Case INV-201: Trigger verification and Trigger checks came without the document’s own words, so the SME picks them.');
    expect(caseItems[1]!.sources.some((s) => s.kind === 'document' && s.quote)).toBe(false);
    // The model's request names the fields, their values and ids; the instructions say how to give them.
    const fit: DocFit = { fits: true, summary: 'TEST', reasons: [], covers: [] };
    const brief = briefFor(f, ctx);
    expect(brief.keyOutputs.map((k) => [k.field, k.compare])).toEqual([['trigger_verification', 'exact'], ['trigger_checks', 'by_id']]);
    expect(JSON.parse(proposeUser(brief, { name: 'write-up.docx', text: 'TEST' }, fit)).template.keyOutputs).toEqual(brief.keyOutputs);
    expect(PROPOSE_SYSTEM).toContain('When template.keyOutputs lists fields, each case gives them in "outputs"');
    expect(PROPOSE_SYSTEM).toContain('Give "outputs" only with "outputsSource": the document\'s own words');
    // A template without checks: the request is as before.
    const plain = briefFor(profileV2ById(UC2_PROFILE_ID)!, ctx);
    expect(plain.keyOutputs).toEqual([]);
    expect(JSON.parse(proposeUser(plain, { name: 'write-up.docx', text: 'TEST' }, fit)).template).not.toHaveProperty('keyOutputs');
  });

  it('D-193 (the C1 contract §9): each case is kept to its own scenario’s checks, and the model is given each case’s checks', async () => {
    const { uc2Profile } = await import('../test/e021-fixtures');
    const { registerProfileV2 } = await import('@praxis/shared');
    const C1 = { kind: 'field_match', params: { all: true, fields: [{ field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' }, { field: 'trigger_checks', from_key: 'outputs.trigger_checks', compare: 'by_id', id_field: 'id', match: ['met'] }] }, summary: 'Trigger result and each trigger check’s met value equal the key.' };
    // §9: the id is a plain string; the case's scenario gives the ids.
    const contract = { type: 'object', properties: { decision: { enum: ['recommend_closure', 'route_filing_review', 'keep_open_for_evidence'] }, trigger_verification: { type: 'string', enum: ['met', 'not_met', 'unable_to_verify'] }, trigger_checks: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, met: { type: ['boolean', 'null'] } } } } } };
    const base = uc2Profile({ profileId: 'test-aml-uc2-doc-d193', outputContract: contract }) as Record<string, unknown> & { declaredScale: Record<string, unknown> };
    registerProfileV2({ ...base, declaredScale: { ...base.declaredScale, criterionChecks: [{ id: 'C1', check: C1 }] } });
    const f = profileV2ById('test-aml-uc2-doc-d193')!;
    const RM = { id: 'US-SCN-RM', version: '1', checks: ['incoming_total', 'outflow_share', 'distinct_beneficiaries'] };
    const P2P = { id: 'US-SCN-06-P2P', version: '1', checks: ['credit_count', 'distinct_senders', 'ratio_to_average'] };
    const sctx: TaskContextV2 = { ...ctx, dataset: { ...ctx.dataset!, versions: ctx.dataset!.versions.map((v) => ({ ...v, caseScenarios: { 'INV-101': RM, 'INV-201': P2P } })) } };
    const quote = { kind: 'document', ref: 'write-up, page 2', quote: 'Inflows of 40,000 then most of it sent on to six payees (TEST).' };
    const proposal = { cases: [{ tab: 'cases', caseId: 'INV-101', decision: 'route_filing_review', outputs: { trigger_verification: 'met', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'outflow_share', met: true }, { id: 'incoming_total', met: true }] }, outputsSource: quote }] };
    const outputsOf = (r: ReturnType<typeof itemsFromProposal>) => r.items.filter((i) => i.target.kind === 'case').map((i) => (i.value as { expected: { outputs?: unknown } }).expected.outputs);
    // INV-101 is an RM alert: only its checks survive, in its scenario's order; a P2P check is named and dropped.
    const r = itemsFromProposal(f, sctx, proposal);
    expect(outputsOf(r)).toEqual([{ trigger_verification: 'met', trigger_checks: [{ id: 'incoming_total', met: true }, { id: 'outflow_share', met: true }] }]);
    expect(r.dropped).toContain('Case INV-101: Trigger checks: “credit count” isn’t one of the checks of scenario US-SCN-RM (incoming_total, outflow_share, distinct_beneficiaries).');
    // A dataset that gives no scenario for the case: no check value is kept, and the SME is told why.
    const none = itemsFromProposal(f, ctx, proposal);
    expect(outputsOf(none)).toEqual([{ trigger_verification: 'met' }]);
    expect(none.dropped).toContain('Case INV-101: the project’s dataset doesn’t give the checks of this case’s scenario, so no Trigger checks value was kept.');
    // The request: each case with its own checks; the fit check's case list is as before.
    const fit: DocFit = { fits: true, summary: 'TEST', reasons: [], covers: [] };
    const doc = { name: 'write-up.docx', text: 'TEST' };
    const brief = briefFor(f, sctx);
    expect(brief.cases.find((c) => c.caseId === 'INV-101')).toMatchObject({ checks: RM.checks });
    expect(brief.cases.find((c) => c.caseId === 'INV-201')).toMatchObject({ checks: P2P.checks });
    expect(JSON.parse(proposeUser(brief, doc, fit)).dataset.cases.find((c: { caseId: string }) => c.caseId === 'INV-101').checks).toEqual(RM.checks);
    expect(JSON.parse(fitUser(brief, doc)).project.cases.some((c: Record<string, unknown>) => 'checks' in c)).toBe(false);
    expect(PROPOSE_SYSTEM).toContain('a "by_id" field is a list with one item per id: the case\'s own "checks" (dataset.cases) when it has them, else the field\'s "ids"');
    // Without scenarios, a case carries no checks in the request.
    expect(briefFor(f, ctx).cases.some((c) => 'checks' in c)).toBe(false);
  });

  it('D-194: no 120-case limit: the AI’s case list and the cases a task may pick hold every case of the bank; a job’s brief holds none', async () => {
    const { uc2Profile } = await import('../test/e021-fixtures');
    const { registerProfileV2 } = await import('@praxis/shared');
    registerProfileV2(uc2Profile());
    const f = profileV2ById(UC2_PROFILE_ID)!;
    const ids = Array.from({ length: 240 }, (_, i) => `TRG-US-${1001 + i}`);
    const big: TaskContextV2 = { ...ctx, dataset: { alias: 'uc1-us-v3', version: 1, versions: [{ version: 1, caseIds: ids, caseHashes: {}, caseEntities: {} }] } };
    expect(briefFor(f, big).cases).toHaveLength(240);
    expect(bankCaseIds(big)).toHaveLength(240);
    expect(bankCaseIds(big)).toContain('TRG-US-1240');
    const job = briefFor(f, big, { caseId: 'TRG-US-1001', title: 'Investigate the case assigned to you (TEST)' }, { count: 240 });
    expect(job).toMatchObject({ cases: [], slot: { caseId: null, title: 'Investigate the case assigned to you (TEST)' }, job: { count: 240 } });
    const doc = { name: 'job.docx', text: 'TEST' };
    expect(JSON.parse(fitUser(job, doc)).job).toEqual({ count: 240 });
    expect(JSON.parse(proposeUser(job, doc, { fits: true, summary: 'TEST', reasons: [], covers: [] })).job).toEqual({ count: 240 });
    expect(FIT_SYSTEM).toContain('4. When "job" is given, the task is the job, not one case');
    expect(PROPOSE_SYSTEM).toContain('When "job" is given, the task is the job');
    expect(DOCUMENT_DRAFT_PROMPT_VERSION).toBe('v2-document-draft/6');
    // A proposed case in a job is left out, and the SME is told why.
    const r = itemsFromProposal(f, ctx, { cases: [{ tab: 'cases', caseId: 'INV-101', decision: 'recommend_closure' }] }, [], { job: true });
    expect(r.items.filter((i) => i.target.kind === 'case')).toEqual([]);
    expect(r.dropped).toContain('Cases: this task is the job, and its cases come from the case keys the Admin loads, so the proposed cases were left out.');
  });

  describe('D-195: an applicable rule the document is silent on is proposed from the published rule library', () => {
    const lib = (over: Partial<NonNullable<TaskContextV2['ruleLibrary']>['documents'][number]['rules'][number]> = {}) => ({ ruleKey: RULE.id, ruleVersionId: `${RULE.id}@2`, contentHash: null, version: 2, textSha256: RULE.sha, title: RULE.title, requirement: RULE.text, marking: null, appliesWhen: RULE.applies, quote: null, locator: { page: 4, clause: '3.1' }, ...over });
    const rctx = (rule = lib()): TaskContextV2 => ({
      ...ctx,
      rules: [
        { ruleId: RULE.id, title: RULE.title, versions: [{ version: 1, textSha256: 'c'.repeat(64) }, { version: 2, textSha256: RULE.sha }] },
        { ruleId: 'R-UC2-NOSRC', title: 'A rule the library view lacks (TEST)', versions: [{ version: 1, textSha256: 'b'.repeat(64) }] },
      ],
      ruleLibrary: { setVersion: 2, documents: [{ documentVersionId: 'doc-rules-test@1', title: RULE.doc, jurisdiction: 'US', category: null, effectiveFrom: null, policyId: 'doc-rules-test', version: '1', publicationRef: 'library revision 2', sha256: 'd'.repeat(64), rules: [rule] }] },
    });
    const form = () => {
      registerProfileV2(rulesProfile());
      return profileV2ById(RULES_PROFILE_ID)!;
    };
    const one = (c: TaskContextV2, x: Record<string, unknown>) => itemsFromProposal(form(), c, { rules: [{ tab: 'applicable_rules', ruleId: RULE.id, appliesTo: 'This task (TEST)', exception: '', ...x }] }).items.find((i) => i.section === 'applicable_rules')!;
    const WHERE = `${RULE.doc} · page 4 · clause 3.1`;

    it('silent: the rule’s place (as "Add rule" writes it), its text and its "applies when", at the newest version, each named on the library source', () => {
      const item = one(rctx(), { rationale: '', source: { kind: 'rule', ref: RULE.id } });
      expect(item.value).toMatchObject({ ruleId: RULE.id, ruleVersion: 2, textSha256: RULE.sha, locator: WHERE, quote: RULE.text, appliesTo: 'This task (TEST)', rationale: RULE.applies, exception: '', hardFailure: false });
      expect(item.sources).toEqual([{ kind: 'rule', ref: RULE.id }, { kind: 'library', ref: RULE.id, quote: RULE.text, fills: ['locator', 'quote', 'rationale'] }]);
      // The library's own quotation wins over the requirement's text when it has one.
      expect(one(rctx(lib({ quote: 'Scope first (TEST).' })), { rationale: '' }).value).toMatchObject({ quote: 'Scope first (TEST).' });
    });

    it('cited: each part the document gives is kept (its page, its words, the AI’s rationale), and only the rest comes from the library', () => {
      const cited = one(rctx(), { rationale: 'The write-up scopes every alert first (TEST).', source: { kind: 'document', ref: 'page 2, section 3.1', quote: 'every alert is scoped first' } });
      expect(cited.value).toMatchObject({ locator: 'page 2, section 3.1', quote: 'every alert is scoped first', rationale: 'The write-up scopes every alert first (TEST).' });
      expect(cited.sources.some((s) => s.kind === 'library')).toBe(false);
      // A page but no words: the library's text, and the rule's "applies when" for the empty rationale.
      const place = one(rctx(), { rationale: '', source: { kind: 'document', ref: 'page 2' } });
      expect(place.value).toMatchObject({ locator: 'page 2', quote: RULE.text, rationale: RULE.applies });
      expect(place.sources).toEqual([{ kind: 'document', ref: 'page 2' }, { kind: 'library', ref: RULE.id, quote: RULE.text, fills: ['quote', 'rationale'] }]);
      // Words but no page: the library's place, the document's words.
      const words = one(rctx(), { rationale: 'Given (TEST).', source: { kind: 'document', quote: 'scope it first' } });
      expect(words.value).toMatchObject({ locator: WHERE, quote: 'scope it first', rationale: 'Given (TEST).' });
      expect(words.sources).toEqual([{ kind: 'document', ref: 'the document', quote: 'scope it first' }, { kind: 'library', ref: RULE.id, fills: ['locator'] }]);
    });

    it('the model can’t claim the library, and a rule the library view lacks (or a library with no "applies when") gets nothing filled', () => {
      const claimed = one(rctx(), { rationale: 'Mine (TEST).', locator: 'made up (TEST)', quote: 'made up (TEST)', source: { kind: 'library', ref: RULE.id, fills: ['rationale'] } });
      expect(claimed.value).toMatchObject({ locator: WHERE, quote: RULE.text, rationale: 'Mine (TEST).' });
      expect(claimed.sources).toEqual([{ kind: 'document', ref: 'the document' }, { kind: 'library', ref: RULE.id, quote: RULE.text, fills: ['locator', 'quote'] }]);
      const none = itemsFromProposal(form(), rctx(), { rules: [{ tab: 'applicable_rules', ruleId: 'R-UC2-NOSRC', rationale: '' }] }).items.find((i) => i.section === 'applicable_rules')!;
      expect(none.value).toMatchObject({ ruleId: 'R-UC2-NOSRC', ruleVersion: 1, locator: '', quote: '', rationale: '' });
      expect(none.sources.some((s) => s.kind === 'library')).toBe(false);
      expect(one(rctx(lib({ appliesWhen: null })), { rationale: '' }).value).toMatchObject({ locator: WHERE, rationale: '' });
    });

    it('the model is asked for a rule’s place, words and rationale only as the document gives them', () => {
      expect(PROPOSE_SYSTEM).toContain('When the document doesn\'t cite the rule or say why it applies, give the rule as the source (kind "rule") and leave "rationale" empty');
      expect(PROPOSE_SYSTEM).toContain('"rationale": "<why it applies, as the document says it, or empty>"');
    });

    it('a rule’s "applies when": its annotation’s, else its applicability in words, else none', () => {
      const a = (x: Record<string, unknown> = {}) => ({ universal: false, actions: [], channels: [], locales: [], conditionText: null, ...x });
      expect(appliesWhenOf({ applicability: a({ conditionText: ' Every escalated alert (TEST) ' }) })).toBe('Every escalated alert (TEST)');
      expect(appliesWhenOf({ applicability: a({ universal: true, conditionText: 'ignored' }) })).toBe('Always applies');
      expect(appliesWhenOf({ applicability: a({ actions: ['close', 'escalate'], channels: ['wire'], locales: ['US'], conditionText: 'over USD 10,000 (TEST)' }) })).toBe('when the agent close / escalate; on wire; for US; over USD 10,000 (TEST)');
      expect(appliesWhenOf({ applicability: a(), annotation: { appliesWhen: 'A screening flag on the case (TEST)' } })).toBe('A screening flag on the case (TEST)');
      expect(appliesWhenOf({ applicability: a(), annotation: { appliesWhen: null } })).toBeNull();
      expect(appliesWhenOf({ applicability: a() })).toBeNull();
      // The rule set's own body parses to that shape.
      const body = ProjectRuleSetContent.parse({ rules: [{ ruleId: randomUUID(), ruleKey: RULE.id, ruleVersionId: randomUUID(), version: 1, contentHash: 'f'.repeat(64), body: { title: RULE.title, requirement: RULE.text, applicability: { conditionText: RULE.applies } }, sources: [] }] }).rules[0]!.body;
      expect(appliesWhenOf(body)).toBe(RULE.applies);
    });
  });

  describe('D-196: one decision point per conditional SOP, and the template’s grader kind for the criteria it checks', () => {
    const SOPS = ['ESC-02', 'ESC-03', 'ESC-04', 'US-SAN-REVIEW'];
    const dctx: TaskContextV2 = { ...ctx, sops: [...ctx.sops, ...SOPS.map((sopId) => ({ sopId, title: `${sopId} (TEST)`, version: 1 }))] };
    const points = (r: ReturnType<typeof itemsFromProposal>) => r.items.filter((i) => i.target.kind === 'decision_point');

    it('a step the model gives several SOPs becomes one point per SOP, each with the same step, rule and record, so every SOP is reached', async () => {
      const { uc2Profile } = await import('../test/e021-fixtures');
      registerProfileV2(uc2Profile());
      const f = profileV2ById(UC2_PROFILE_ID)!;
      const r = itemsFromProposal(f, dctx, {
        sop: { tab: 'sop_links', primary: 'INV-01', conditional: SOPS, source: { kind: 'sop', ref: 'INV-01' } },
        decisionPoints: [
          // SOP v0.3 step 1 (TEST): two SOPs run together in one id.
          { tab: 'decisions', step: 'Step 1: screen the parties (TEST)', ruleId: 'R-UC2-SCOPE', sopId: 'ESC-03, US-SAN-REVIEW', record: ['the screening result'], source: { kind: 'document', ref: 'SOP v0.3, step 1' } },
          // Step 6 (TEST): a list, with one SOP the proposal doesn't hold.
          { tab: 'decisions', step: 'Step 6: hand off (TEST)', sopIds: ['ESC-02', 'ESC-04', 'MADE-UP'], record: ['the handoff'] },
          { tab: 'decisions', step: 'Step 3: ids run together with “and” (TEST)', sopId: 'ESC-02 and esc-04', record: [] },
          { tab: 'decisions', step: 'Step 4: an id in another letter case (TEST)', sopId: 'esc-02', record: [] },
          { tab: 'decisions', step: 'Step 5: no SOP (TEST)', sopId: '', record: [] },
        ],
      });
      expect(points(r).map((i) => [i.id, i.label, (i.value as { step: string }).step, (i.value as { sopId?: string }).sopId ?? null])).toEqual([
        ['decisions.decision_point.0', 'Decision point 1', 'Step 1: screen the parties (TEST)', 'ESC-03'],
        ['decisions.decision_point.1', 'Decision point 2', 'Step 1: screen the parties (TEST)', 'US-SAN-REVIEW'],
        ['decisions.decision_point.2', 'Decision point 3', 'Step 6: hand off (TEST)', 'ESC-02'],
        ['decisions.decision_point.3', 'Decision point 4', 'Step 6: hand off (TEST)', 'ESC-04'],
        ['decisions.decision_point.4', 'Decision point 5', 'Step 3: ids run together with “and” (TEST)', 'ESC-02'],
        ['decisions.decision_point.5', 'Decision point 6', 'Step 4: an id in another letter case (TEST)', null],
        ['decisions.decision_point.6', 'Decision point 7', 'Step 5: no SOP (TEST)', null],
      ]);
      // The same step, rule, record and source on each point of the step.
      expect(points(r)[0]!.value).toEqual({ step: 'Step 1: screen the parties (TEST)', ruleId: 'R-UC2-SCOPE', sopId: 'ESC-03', record: ['the screening result'] });
      expect(points(r)[1]!.value).toEqual({ step: 'Step 1: screen the parties (TEST)', ruleId: 'R-UC2-SCOPE', sopId: 'US-SAN-REVIEW', record: ['the screening result'] });
      expect(points(r)[1]!.sources).toEqual(points(r)[0]!.sources);
      // What was left out is said, once per id.
      expect(r.dropped).toContain('Decision point “Step 6: hand off (TEST)”: MADE-UP isn’t one of the proposed conditional SOPs, so it was left out.');
      expect(r.dropped).toContain('Decision point “Step 4: an id in another letter case (TEST)”: esc-02 isn’t one of the proposed conditional SOPs, so it was left out.');
      // Only the words shaped like an SOP id count in a run-together text ("and", a lower-case id: not SOP ids).
      expect(r.dropped.filter((d) => d.includes('Step 3'))).toEqual([]);
      // Applied, every conditional SOP is reached: the tab's check no longer says one isn't.
      const out = applyDocItems(f, null, r.items, dctx.rubricDefaults);
      expect(taskProblemsV2(f, out, dctx).filter((p) => /no decision point leads to/.test(p.message))).toEqual([]);
      // As the model was asked.
      expect(PROPOSE_SYSTEM).toContain('give one decision point per SOP, each with the same step text, rule and record, so that every SOP in "sop.conditional" is reached by a decision point');
      expect(PROPOSE_SYSTEM).toContain('"sopId": "<one conditional SOP id, or empty>"');
    });

    it('D-197 (UC3): five conditional SOPs, each reached; a step a document leads to the primary SOP keeps its point without an SOP, and says so', async () => {
      const { uc2Profile } = await import('../test/e021-fixtures');
      registerProfileV2(uc2Profile());
      const f = profileV2ById(UC2_PROFILE_ID)!;
      const FIVE = ['RPT-CLOCK', 'RPT-RETURN', 'SUBMIT-VERIFY', 'ACK-RECONCILE', 'CORRECT-REPORT'];
      const c5: TaskContextV2 = { ...ctx, sops: [...ctx.sops, ...['RPT-01', ...FIVE].map((sopId) => ({ sopId, title: `${sopId} (TEST)`, version: 1 }))] };
      const r = itemsFromProposal(f, c5, {
        sop: { tab: 'sop_links', primary: 'RPT-01', conditional: FIVE, source: { kind: 'sop', ref: 'RPT-01' } },
        decisionPoints: [
          // UC3's worked example gives a step with no conditional SOP the primary.
          { tab: 'decisions', step: 'Step 1: open the report (TEST)', sopId: 'RPT-01', record: ['the report'] },
          { tab: 'decisions', step: 'Step 2: set the clock (TEST)', sopId: 'RPT-CLOCK', record: [] },
          { tab: 'decisions', step: 'Step 3: a returned payment (TEST)', sopId: 'RPT-RETURN', record: [] },
          { tab: 'decisions', step: 'Step 4: submit and reconcile (TEST)', sopIds: ['SUBMIT-VERIFY', 'ACK-RECONCILE'], record: ['the receipt'] },
          { tab: 'decisions', step: 'Step 5: correct (TEST)', sopId: 'CORRECT-REPORT', record: [] },
        ],
      });
      expect(points(r).map((i) => [(i.value as { step: string }).step.slice(0, 7), (i.value as { sopId?: string }).sopId ?? null])).toEqual([
        ['Step 1:', null],
        ['Step 2:', 'RPT-CLOCK'],
        ['Step 3:', 'RPT-RETURN'],
        ['Step 4:', 'SUBMIT-VERIFY'],
        ['Step 4:', 'ACK-RECONCILE'],
        ['Step 5:', 'CORRECT-REPORT'],
      ]);
      expect(r.dropped).toContain('Decision point “Step 1: open the report (TEST)”: RPT-01 isn’t one of the proposed conditional SOPs, so it was left out.');
      const out = applyDocItems(f, null, r.items, c5.rubricDefaults);
      expect(taskProblemsV2(f, out, c5).filter((p) => /no decision point leads to|is not one of this task’s conditional SOPs/.test(p.message))).toEqual([]);
    });

    it('a criterion the template checks takes the check’s kind; any other only a kind the template allows, never a default; the model is told which the template checks', async () => {
      const { uc2Profile } = await import('../test/e021-fixtures');
      const C1 = { kind: 'field_match', params: { all: true, fields: [{ field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' }] }, summary: 'Trigger result equals the key (TEST).' };
      const contract = { type: 'object', properties: { decision: { enum: ['recommend_closure', 'route_filing_review', 'keep_open_for_evidence'] }, trigger_verification: { type: 'string', enum: ['met', 'not_met'] } } };
      const base = uc2Profile({ profileId: 'test-aml-uc2-d196', outputContract: contract }) as Record<string, unknown> & { declaredScale: Record<string, unknown> };
      registerProfileV2({ ...base, declaredScale: { ...base.declaredScale, criterionChecks: [{ id: 'C1', check: C1 }] } });
      registerProfileV2(uc2Profile());
      const f = profileV2ById('test-aml-uc2-d196')!;
      const r = itemsFromProposal(f, ctx, {
        criteria: [
          { tab: 'rubric', criterionId: 'C1', text: 'Scenario verification (TEST).', grader: 'evidence' },
          { tab: 'rubric', criterionId: 'C2', text: 'Evidence and SOP (TEST).', grader: 'nope' },
          { tab: 'rubric', criterionId: 'C3', text: 'Priority and disposition (TEST).', grader: 'field_match' },
          { tab: 'rubric', criterionId: 'C4', text: 'Handoff or case state (TEST).', grader: '' },
        ],
      });
      const kinds = r.items.filter((i) => i.target.kind === 'criterion').map((i) => [(i.value as { criterionId: string }).criterionId, (i.value as { grader?: { kind: string } }).grader?.kind ?? null]);
      expect(kinds).toEqual([['C1', 'field_match'], ['C2', null], ['C3', 'field_match'], ['C4', null]]);
      // Applied onto an empty rubric: the scale's four criteria, the pass mark and CF1–CF4 are all stored; C2 and C4 wait for the SME's kind.
      const out = applyDocItems(f, null, r.items, ctx.rubricDefaults);
      const rubric = out.sections.rubric as { criteria: unknown[]; passMark: number; criticalFailures: unknown[] };
      expect([rubric.criteria.length, rubric.passMark, rubric.criticalFailures.length]).toEqual([4, 75, 4]);
      const messages = taskProblemsV2(f, out, ctx).filter((p) => p.section === 'rubric').map((p) => p.message);
      expect(messages.filter((m) => /choose how it is scored/.test(m)).map((m) => m.split(':')[0])).toEqual(['C2', 'C4']);
      expect(messages.some((m) => /add the criteria|pass mark is required|must be in the rubric/.test(m))).toBe(false);
      // The brief names the criteria the template checks, with the check's kind and summary; a template without checks is as before.
      const fit: DocFit = { fits: true, summary: 'TEST', reasons: [], covers: [] };
      const brief = briefFor(f, ctx);
      expect(brief.scale!.criterionChecks).toEqual([{ id: 'C1', kind: 'field_match', summary: 'Trigger result equals the key (TEST).' }]);
      expect(JSON.parse(proposeUser(brief, { name: 'write-up.docx', text: 'TEST' }, fit)).template.scale.criterionChecks).toEqual(brief.scale!.criterionChecks);
      expect(briefFor(profileV2ById(UC2_PROFILE_ID)!, ctx).scale).not.toHaveProperty('criterionChecks');
      expect(PROPOSE_SYSTEM).toContain('The document need not contain a rubric: say what earns each criterion\'s points');
      expect(PROPOSE_SYSTEM).toContain('A criterion in "criterionChecks" is checked by the template itself');
      expect(PROPOSE_SYSTEM).toContain('"grader": "<a grader kind, or empty>"');
      // The mock model follows it: no default kind.
      const mock = await new MockDocumentAuthor().propose(brief, { name: 'write-up.docx', text: 'What is assessed: the outcome (TEST).' }, fit);
      expect(((mock.raw as { criteria: { grader: string }[] }).criteria ?? []).map((c) => c.grader)).toEqual(['', '', '', '']);
    });
  });
});
