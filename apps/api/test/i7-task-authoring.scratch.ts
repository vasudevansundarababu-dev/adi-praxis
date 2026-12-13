import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { createCandidateSession, createInternalSession, CANDIDATE_SESSION_COOKIE, CONSOLE_OIDC_COOKIE } from '../src/auth/sessions';
import { routeAccessList } from '../src/auth/rbac';
import { MockV4TaskAuthor, procedureItems, type ProposalTarget, type V4TaskAuthor } from '../src/benchmark-v3/v4-task-authoring';
import { MemoryStorage } from '../src/candidate/storage';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { withForge } from '../src/forge/settings';
import { sha256 } from '../src/lib/crypto';
import { docxWithText } from './documents';

/**
 * I7 task authoring on a Studio V4 task, against a disposable scratch database on 55442 only. The model is the mock:
 * no live model call. The template is the neutral release fixture (no use case, template or bank name).
 */
const fixture = JSON.parse(readFileSync(new URL('../../../contracts/studio-shared/fixtures/shared/release-handoff/valid/valid.json', import.meta.url), 'utf8'));
const clientId = randomUUID();
const tenant = randomUUID();
const credential = 'studio-v4-release-' + 'b'.repeat(64);
const issuer = 'http://127.0.0.1:8280/realms/adi-v3-build';
const origin = 'http://authoring.localhost:19102';
const env = {
  NODE_ENV: 'test', APP_ENV: 'local', CONSOLE_AUTH_MODE: 'oidc',
  DATABASE_URL: 'postgresql://fixture@127.0.0.1:55442/praxis_authoring_v3_build',
  REDIS_URL: 'redis://127.0.0.1:56389', API_PORT: '19142', OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: 'authoring-build', OIDC_CLIENT_SECRET: 'fixture', OIDC_CONSOLE_ORIGIN: origin,
  STUDIO_RELEASE_PEER_SHA256: sha256(credential), STUDIO_RELEASE_PEER_CLIENT_ID: clientId, STUDIO_TENANT_ID: tenant,
};
const target = new URL(process.env.I3_AUTHORING_SCRATCH_URL ?? 'postgresql://fixture@127.0.0.1:55442/missing');
if (!process.env.I3_AUTHORING_SCRATCH_URL || target.protocol !== 'postgresql:' || target.hostname !== '127.0.0.1' || target.port !== '55442' ||
    !/^\/i3_authoring_[a-f0-9]+$/.test(target.pathname) || target.search || target.hash) {
  throw new Error('Use a disposable I3 scratch database on port 55442.');
}
const config = loadConfig(env);
const db = createDb(target.toString());
const key = () => ({ 'idempotency-key': randomUUID() });

/** Counts calls so a test can show the model was not called. */
class CountingAuthor implements V4TaskAuthor {
  readonly model = 'mock-v4-task-author-1';
  calls = 0;
  private readonly inner = new MockV4TaskAuthor();
  async propose(task: { template: string; steps: string[] }, targets: ProposalTarget[], doc: { name: string; text: string }) {
    this.calls++;
    return this.inner.propose(task, targets, doc);
  }
}
const author = new CountingAuthor();
const jobs: Promise<void>[] = [];
let app: FastifyInstance;
let admin: Record<string, string>;
let adminId: string;
let templateId: string;

const DOC = [
  'Procedure for handling a service request.',
  'Confirm the requester by checking the requester record against the request before anything else.',
  'Check the limit: the limit rule in the lending policy section four applies to every request.',
  'Refer for a second review: a team lead reviews before any approval, recorded in the review log.',
  'Decide whether to approve, refer or decline, and record the reason.',
  'Close or hand off the request to the next queue with the decision recorded.',
  'A standard request comes in from the main queue with the requester named on it.',
  'A request on behalf of another names a second party and carries a signed authority letter.',
].join('\n');

function release(templateKey: string) {
  const { digest: _digest, ...body } = structuredClone(fixture);
  body.release.id = randomUUID();
  body.release.tenant = tenant;
  body.template.key = templateKey;
  body.compiled.template.template.key = templateKey;
  return { ...body, digest: jcsSha256(body) };
}

beforeAll(async () => {
  await db.client.create({ data: { id: clientId, name: 'I7 fixture' } });
  const user = await db.user.create({ data: { clientId, name: 'Fixture Admin', email: `${randomUUID()}@example.test`, roles: ['ADMIN'], passwordHash: 'fixture' } });
  adminId = user.id;
  const { token } = await createInternalSession(db, { clientId, userId: user.id, ttlHours: 1, oidc: { issuer, clientId: 'authoring-build', sid: randomUUID() } });
  admin = { cookie: `${CONSOLE_OIDC_COOKIE}=${token}`, origin };
  app = await buildApp({
    config, db, logger: false, pingRedis: async () => true, storage: new MemoryStorage(),
    selectionGate: { check: async () => ({ ok: true, enrollmentId: null, snapshot: {} }) },
    v4TaskAuthor: author, documentDraftBackground: (job) => { jobs.push(job()); },
  });
  await app.ready();
  const intake = await app.inject({ method: 'POST', url: '/api/v1/integrations/studio/v4-releases', headers: { authorization: `Bearer ${credential}`, ...key() }, payload: release('i7-neutral-fixture') });
  expect(intake.statusCode, intake.body).toBe(201);
  templateId = intake.json().template_version_id;
  const published = await app.inject({ method: 'POST', url: `/api/v1/templates/${templateId}/publish`, headers: { ...admin, ...key() } });
  expect(published.statusCode, published.body).toBe(200);
});

afterAll(async () => {
  await app?.close();
  await db.$disconnect();
});

/** A fresh SME, signed in, with one assigned task on the published template. */
async function smeTask(name = 'Fixture SME', email = `${randomUUID()}@example.test`) {
  const project = await db.project.create({ data: { clientId, ownerId: adminId, templateId, templateVersion: 1, name: `Fixture project ${randomUUID().slice(0, 8)}`, status: 'IN_PROGRESS' } });
  const sme = await db.smeUser.create({ data: { clientId, displayName: name, contactEmail: email, identityStatus: 'VERIFIED' } });
  const candidate = await db.candidate.create({ data: { clientId, smeUserId: sme.id, country: 'US' } });
  await db.projectAssignment.create({ data: { clientId, projectId: project.id, candidateId: candidate.id } });
  const { token } = await createCandidateSession(db, { clientId, smeUserId: sme.id, ttlHours: 1 });
  const cookie = `${CANDIDATE_SESSION_COOKIE}=${token}`;
  const task = await db.taskInstance.create({ data: { clientId, projectId: project.id, taskType: 'AUTHORING', assignedToId: candidate.id, status: 'ASSIGNED' } });
  const base = `/api/v1/me/tasks/${task.id}`;
  const view = async () => (await app.inject({ method: 'GET', url: base, headers: { cookie } })).json();
  const send = (method: 'POST' | 'PUT', url: string, payload: unknown) => app.inject({ method, url: `${base}${url}`, headers: { cookie, ...key() }, payload: payload as object });
  const multipart = (url: string, parts: Record<string, string>, file: { name: string; buf: Buffer }) => {
    const boundary = `----i7${randomUUID()}`;
    const body = Buffer.concat([
      ...Object.entries(parts).map(([k, v]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      file.buf, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return app.inject({ method: 'POST', url: `${base}${url}`, headers: { cookie, ...key(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
  };
  return { task, sme, cookie, base, view, send, multipart };
}

/** A complete set of entries for the fixture's capture fields (the SME's own values). */
async function fullEntries() {
  const need = await db.studioV4Release.findFirst({ where: { templateId } });
  void need;
  return {
    limit_rule_used: 'The project limit rule.', review_needed_when: 'always', notes: 'Fixture note.',
    how_kinds_are_recognised: [{ case_kind: 'standard request', recognised_by: 'It comes from the main queue.' }, { case_kind: 'request on behalf of another', recognised_by: 'It names a second party.' }],
  };
}

async function propose(s: Awaited<ReturnType<typeof smeTask>>, text = DOC) {
  const up = await s.multipart('/v4/documents', { declaration: 'true' }, { name: 'procedure.docx', buf: await docxWithText(text) });
  if (up.statusCode !== 201) return { up, run: null };
  const started = await s.send('POST', '/v4/drafts', { sourceId: up.json().id });
  expect(started.statusCode, started.body).toBe(202);
  await Promise.all(jobs.splice(0));
  const latest = await app.inject({ method: 'GET', url: `${s.base}/v4/drafts/latest`, headers: { cookie: s.cookie } });
  return { up, run: latest.json().run };
}

describe('I7 task authoring (Studio V4 task, SME app)', () => {
  it('REQ-F02 REQ-F04 the task view carries the four groups and How it is scored, read-only, with no points, weights or pass rule', async () => {
    const s = await smeTask();
    const v = await s.view();
    expect(v.studioV4).toBe(true);
    expect(v.screen.current.definition.tabs.map((t: { group: string }) => t.group)).toEqual(expect.arrayContaining(['understand', 'author', 'how_it_is_scored', 'check_and_submit']));
    expect(v.scoring.steps.map((st: { name: string }) => st.name)).toEqual(fixture.compiled.template.steps.map((st: { name: string }) => st.name));
    expect(v.scoring.parts.map((p: { name: string }) => p.name)).toEqual(['Evidence', 'Rule', 'Performed', 'Order', 'Authority']);
    expect(v.scoring.criticalFailures).toHaveLength(7);
    expect(JSON.stringify(v.scoring)).not.toMatch(/points|weight|pass_mark|passMark|pass rule|threshold/i);
  });

  it('REQ-F03 the steps are read-only: no route changes them and the save route refuses them', async () => {
    const s = await smeTask();
    const v = await s.view();
    const withSteps = await s.send('PUT', '/v4', { expectedRevision: v.revision, output: {}, procedure: {}, steps: [{ name: 'A new step' }] });
    expect(withSteps.statusCode).toBe(400);
    const unknownItem = await s.send('PUT', '/v4', { expectedRevision: v.revision, output: {}, procedure: { 'step:A new step': 'x' } });
    expect(unknownItem.statusCode).toBe(422);
    const routes = routeAccessList(app).filter((r) => r.access === 'candidate' && r.url.startsWith('/api/v1/me/tasks/:id')).map((r) => r.url);
    // The I7 routes (under /v4) include none that writes steps or scoring.
    expect(routes.filter((u) => u.includes('/v4') && /step|scor|rubric/i.test(u))).toEqual([]);
    expect((await s.view()).scoring.steps).toEqual(v.scoring.steps);
  });

  it('REQ-F07 refuses a document that looks like it holds real identifiers; nothing is kept and the model is not called', async () => {
    const s = await smeTask();
    const before = author.calls;
    const { up } = await propose(s, `${DOC}\nCustomer IBAN GB82WEST12345698765432 on file.`);
    expect(up.statusCode).toBe(422);
    expect(up.json().error).toBe('REAL_IDENTIFIERS');
    expect(await db.taskSource.count({ where: { taskInstanceId: s.task.id } })).toBe(0);
    expect(author.calls).toBe(before);
  });

  it('REQ-F07 REQ-F08 REQ-F09 full Author-from-a-document run with the fake model on the neutral fixture', async () => {
    const s = await smeTask();
    const v0 = await s.view();
    const { run } = await propose(s);
    expect(run.status).toBe('READY');
    expect(run.items.length).toBeGreaterThan(0);
    for (const item of run.items) {
      expect(item.proposed).toBe(true);
      expect(item.source.ref).toContain('procedure.docx');
      expect(item.source.quote.length).toBeGreaterThan(0);
    }
    // F09: proposing wrote nothing into the draft.
    const v1 = await s.view();
    expect(v1.revision).toBe(v0.revision);
    expect(v1.entries).toEqual({});
    expect(v1.procedure.values).toEqual({});
    // F08: an unjudged value is not applied: judging only some is refused.
    const partial = await s.send('POST', `/v4/drafts/${run.id}/judgements`, { judgements: [{ itemId: run.items[0].itemId, decision: 'correct' }] });
    if (run.items.length > 1) expect(partial.statusCode).toBe(422);
    // Exclude needs a reason; Change needs the value.
    const noReason = await s.send('POST', `/v4/drafts/${run.id}/judgements`, { judgements: run.items.map((i: { itemId: string }) => ({ itemId: i.itemId, decision: 'exclude' })) });
    expect(noReason.statusCode).toBe(422);
    const procedureIds = run.items.filter((i: { target: string }) => i.target === 'procedure').map((i: { itemId: string }) => i.itemId);
    expect(procedureIds.length).toBeGreaterThan(1);
    const [changedId, excludedId] = procedureIds;
    // A changed value must still fit its field: a choice outside the allowed values is refused.
    const choice = run.items.find((i: { target: string; itemId: string }) => i.target === 'field' && i.itemId === 'review_needed_when');
    if (choice) {
      const bad = await s.send('POST', `/v4/drafts/${run.id}/judgements`, { judgements: run.items.map((i: { itemId: string }) => (i.itemId === choice.itemId ? { itemId: i.itemId, decision: 'change', value: 'sometimes' } : { itemId: i.itemId, decision: 'correct' })) });
      expect(bad.statusCode).toBe(422);
    }
    const judgements = run.items.map((i: { itemId: string }) =>
      i.itemId === changedId ? { itemId: i.itemId, decision: 'change', value: 'The SME’s own wording.' } : i.itemId === excludedId ? { itemId: i.itemId, decision: 'exclude', reason: 'Not how we do it.' } : { itemId: i.itemId, decision: 'correct' });
    const judged = await s.send('POST', `/v4/drafts/${run.id}/judgements`, { judgements });
    expect(judged.statusCode, judged.body).toBe(200);
    const kept = judged.json();
    const all = { ...kept.fields, ...kept.procedure };
    expect(all[changedId]).toBe('The SME’s own wording.');
    expect(all[excludedId]).toBeUndefined();
    // F09: judging does not save either; the person saves.
    const v2 = await s.view();
    expect(v2.revision).toBe(v0.revision);
    expect(v2.procedure.values).toEqual({});
    const saved = await s.send('PUT', '/v4', { expectedRevision: v2.revision, output: kept.fields, procedure: kept.procedure });
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await s.view()).procedure.values).toEqual(kept.procedure);
    const audits = await db.auditEvent.findMany({ where: { entityId: s.task.id }, select: { action: true, actorId: true } });
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(['task.document_draft.started', 'task.document_draft.proposed', 'task.document_draft.judged', 'task.saved']));
    // The person's actions are under their own name; the AI's proposal is recorded as the AI's.
    for (const a of audits) expect(a.actorId, a.action).toBe(a.action === 'task.document_draft.proposed' ? 'document-author' : s.sme.id);
  });

  it('REQ-F09 save, sign-off and submit each need the person’s own action and session', async () => {
    const s = await smeTask();
    const anonymous = await app.inject({ method: 'PUT', url: `${s.base}/v4`, headers: key(), payload: { expectedRevision: 0, output: {}, procedure: {} } });
    expect([401, 403]).toContain(anonymous.statusCode);
    const other = await smeTask();
    const foreign = await app.inject({ method: 'POST', url: `${s.base}/v4/sign-off`, headers: { cookie: other.cookie, ...key() }, payload: { expectedRevision: 0, confirm: true } });
    expect(foreign.statusCode).toBe(404);
    const submit = await app.inject({ method: 'POST', url: `${s.base}/submit`, headers: { cookie: other.cookie, ...key() }, payload: { expectedRevision: 0, syntheticDeclaration: true } });
    expect(submit.statusCode).toBe(404);
  });

  it('REQ-F01 REQ-F10 REQ-F11 Offline: sign-off on the SME’s behalf, the signed sheet with its verification, check, then submit', async () => {
    await db.client.update({ where: { id: clientId }, data: { settings: withForge({}, { newFlow: true, candidateSignIn: 'OFFLINE' }) } });
    const s = await smeTask('Fixture Expert', 'fixture.expert@example.test');
    const v = await s.view();
    expect(v.offline).toBe(true);
    expect(v.sme).toEqual({ name: 'Fixture Expert', email: 'fixture.expert@example.test' });
    const items = procedureItems(fixture.compiled.template);
    expect(items.length).toBeGreaterThan(0);
    // The fixture's own capture asks how each kind of case is recognised: no derived item repeats it.
    expect(items.some((i) => i.kind === 'case_recognised')).toBe(false);
    const check0 = (await s.send('POST', '/v4/check', {})).json();
    expect(check0.ready).toBe(false);
    const early = await s.send('POST', '/submit', { expectedRevision: v.revision, syntheticDeclaration: true });
    expect(early.statusCode).toBe(422);
    const procedure = Object.fromEntries(items.map((i) => [i.id, `Our rule for ${i.subject}.`]));
    const saved = await s.send('PUT', '/v4', { expectedRevision: v.revision, output: await fullEntries(), procedure });
    expect(saved.statusCode, saved.body).toBe(200);
    const signed = await s.send('POST', '/v4/sign-off', { expectedRevision: saved.json().revision, confirm: true });
    expect(signed.statusCode, signed.body).toBe(200);
    expect(signed.json().signOff).toMatchObject({ confirms: 'procedure', onBehalf: true, name: 'Fixture Expert', email: 'fixture.expert@example.test' });
    const signAudit = await db.auditEvent.findFirst({ where: { entityId: s.task.id, action: 'task.procedure_signed_off' } });
    expect((signAudit?.after as { onBehalf?: boolean }).onBehalf).toBe(true);
    // Still not ready: Offline needs the signed sheet with its verification.
    expect((await s.send('POST', '/v4/check', {})).json().problems.map((p: { text: string }) => p.text)).toContain('Attach the signed judgement sheet.');
    const sheetBytes = Buffer.from('%PDF-1.4 fixture signed sheet');
    const noBy = await s.multipart('/v4/signed-sheet', { verifiedBy: '', verification: '' }, { name: 'signed.pdf', buf: sheetBytes });
    expect(noBy.statusCode).toBe(400);
    const sheet = await s.multipart('/v4/signed-sheet', { verifiedBy: 'Fixture Verifier', verification: 'Checked the signature against the entries.' }, { name: 'signed.pdf', buf: sheetBytes });
    expect(sheet.statusCode, sheet.body).toBe(201);
    expect(sheet.json().signedSheet.verification).toMatchObject({ by: 'Fixture Verifier', note: 'Checked the signature against the entries.' });
    const read = await app.inject({ method: 'GET', url: `${s.base}/v4/signed-sheet`, headers: { cookie: s.cookie } });
    expect(read.statusCode).toBe(200);
    expect(read.rawPayload.equals(sheetBytes)).toBe(true);
    // A change to the procedure after sign-off needs a new sign-off.
    const changed = await s.send('PUT', '/v4', { expectedRevision: sheet.json().revision, output: await fullEntries(), procedure: { ...procedure, [items[0]!.id]: 'Changed.' } });
    expect(changed.json().signOff).toBeNull();
    const again = await s.send('POST', '/v4/sign-off', { expectedRevision: changed.json().revision, confirm: true });
    expect(again.statusCode).toBe(200);
    const check = (await s.send('POST', '/v4/check', {})).json();
    expect(check, JSON.stringify(check)).toEqual({ ready: true, problems: [] });
    const submitted = await s.send('POST', '/submit', { expectedRevision: again.json().revision, syntheticDeclaration: true });
    expect(submitted.statusCode, submitted.body).toBe(200);
    const after = await s.view();
    expect(after.status).toBe('SUBMITTED');
    expect(after.readOnly).toBe(true);
    const sub = await db.taskSubmission.findFirst({ where: { taskInstanceId: s.task.id } });
    expect(sub?.output).toMatchObject({ kind: 'studio_v4_task', submittedOnBehalf: true, signOff: { onBehalf: true }, signedSheet: { verification: { by: 'Fixture Verifier' } } });
    expect(JSON.stringify(sub?.output)).not.toMatch(/coverage/i);
  });

  it('REQ-F11 Online: the sign-off is the SME’s own, not marked as on their behalf', async () => {
    await db.client.update({ where: { id: clientId }, data: { settings: withForge({}, { newFlow: true, candidateSignIn: 'ONLINE' }) } });
    try {
      const s = await smeTask();
      const v = await s.view();
      expect(v.offline).toBe(false);
      const procedure = Object.fromEntries(procedureItems(fixture.compiled.template).map((i) => [i.id, 'Ours.']));
      const saved = await s.send('PUT', '/v4', { expectedRevision: v.revision, output: {}, procedure });
      const signed = await s.send('POST', '/v4/sign-off', { expectedRevision: saved.json().revision, confirm: true });
      expect(signed.json().signOff.onBehalf).toBe(false);
    } finally {
      await db.client.update({ where: { id: clientId }, data: { settings: withForge({}, { newFlow: true, candidateSignIn: 'OFFLINE' }) } });
    }
  });

  it('REQ-F06 the help has no write route on the task, and the check changes nothing', async () => {
    const s = await smeTask();
    const v = await s.view();
    const check = await s.send('POST', '/v4/check', {});
    expect(check.statusCode).toBe(200);
    expect((await s.view()).revision).toBe(v.revision);
    const help = routeAccessList(app).filter((r) => /help|support/.test(r.url) && r.url.includes('/me/'));
    expect(help.every((r) => r.method === 'POST' || r.method === 'GET')).toBe(true);
    expect(help.map((r) => r.url).filter((u) => u.startsWith('/api/v1/me/tasks/:id'))).toEqual(expect.not.arrayContaining([expect.stringMatching(/help.*(save|submit|sign|judge)/)]));
  });
});
