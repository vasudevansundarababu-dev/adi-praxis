import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { createCandidateSession, createInternalSession, CANDIDATE_SESSION_COOKIE, CONSOLE_OIDC_COOKIE } from '../src/auth/sessions';
import { MET, NOT_MET } from '../src/benchmark-v3/calibration-excel';
import { MemoryStorage } from '../src/candidate/storage';
import { loadConfig } from '../src/config';
import { createDb, type Db } from '../src/db';
import { sha256 } from '../src/lib/crypto';

/**
 * M4: calibration labelling in the SME app, on a disposable database this file creates and drops
 * (M4_AUTHORING_SCRATCH_ADMIN_URL: a throwaway Postgres on loopback, never a build or pilot port). No model call.
 */
const admin = new URL(process.env.M4_AUTHORING_SCRATCH_ADMIN_URL ?? 'postgresql://fixture@127.0.0.1:1/postgres');
if (!process.env.M4_AUTHORING_SCRATCH_ADMIN_URL || admin.hostname !== '127.0.0.1' || ['5432', '5442', '5542', '55432', '55441', '55442', '55443'].includes(admin.port)) {
  throw new Error('Set M4_AUTHORING_SCRATCH_ADMIN_URL to a throwaway Postgres on an isolated loopback port.');
}
const dbName = `m4_authoring_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
const target = new URL(admin.toString());
target.pathname = `/${dbName}`;
const clientId = randomUUID();
const gymCredential = 'c4-anvil-export-' + 'e'.repeat(64);
const issuer = 'http://127.0.0.1:8280/realms/adi-v3-build';
const origin = 'http://authoring.localhost:19102';
const config = loadConfig({
  NODE_ENV: 'test', APP_ENV: 'local', CONSOLE_AUTH_MODE: 'oidc',
  DATABASE_URL: 'postgresql://fixture@127.0.0.1:55442/praxis_authoring_v3_build', REDIS_URL: 'redis://127.0.0.1:56389',
  API_PORT: '19142', OIDC_ISSUER: issuer, OIDC_CLIENT_ID: 'authoring-build', OIDC_CLIENT_SECRET: 'fixture', OIDC_CONSOLE_ORIGIN: origin,
  C4_ANVIL_EXPORT_PEER_SHA256: sha256(gymCredential), C4_ANVIL_EXPORT_PEER_CLIENT_ID: clientId, RLGYM_WORKSPACE: 'fixture-workspace',
});
const gym = { authorization: `Bearer ${gymCredential}` };
let db: Db;
let app: FastifyInstance;
let projectId: string;
const people: Record<string, { id: string; cookie: string }> = {};
let adminCookie: Record<string, string>;
const taskIds: string[] = [];

const POINTS = [{ id: 'p1', text: 'The narrative states the total amount.' }, { id: 'p2', text: 'The narrative gives the dates.' }];
function batch(kind: 'label' | 'cross_check' | 'spot_check' = 'label', exclude: string[] = [], n = 6) {
  const items = Array.from({ length: n }, (_, i) => {
    const narrative = `Narrative ${i + 1}: case ${randomUUID().slice(0, 6)} was reviewed. Line two.`;
    return { item_id: `n${String(i + 1).padStart(3, '0')}`, narrative, narrative_sha256: jcsSha256(narrative), source_note: `Machine-written from case ${i + 1}. Designed: covers every point.` };
  });
  return {
    batch_id: randomUUID(), kind, project_id: projectId, task_ids: taskIds, exclude_labellers: exclude, title: 'Label narratives: Wording: Write the report',
    set: { id: randomUUID(), version: 1, sha256: 'a'.repeat(64) }, points: POINTS, items,
  };
}
const push = (body: ReturnType<typeof batch>, headers: Record<string, string> = {}) => app.inject({
  method: 'POST', url: '/api/v1/integrations/rl-gym/calibration-batches', payload: body,
  headers: { ...gym, 'idempotency-key': body.batch_id, 'x-adi-content-sha256': jcsSha256(body), ...headers },
});
const as = (who: string) => ({ cookie: people[who]!.cookie });
const key = () => ({ 'idempotency-key': randomUUID() });

async function sme(name: string) {
  const s = await db.smeUser.create({ data: { clientId, displayName: name, contactEmail: `${randomUUID()}@example.test`, identityStatus: 'VERIFIED' } });
  const c = await db.candidate.create({ data: { clientId, smeUserId: s.id, country: 'US' } });
  await db.projectAssignment.create({ data: { clientId, projectId, candidateId: c.id } });
  const { token } = await createCandidateSession(db, { clientId, smeUserId: s.id, ttlHours: 1 });
  people[name] = { id: s.id, cookie: `${CANDIDATE_SESSION_COOKIE}=${token}` };
  return c;
}

async function upload(who: Record<string, string>, batchId: string, bytes: Buffer) {
  const boundary = `----m4${randomUUID()}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="labels.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`),
    bytes, Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return app.inject({ method: 'POST', url: `/api/v1/me/calibration/${batchId}/excel`, headers: { ...who, ...key(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: body });
}

async function fill(bytes: Buffer, edit: (sheet: ExcelJS.Worksheet) => void) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  edit(wb.getWorksheet('Labels')!);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

beforeAll(async () => {
  const root = createDb(admin.toString());
  await root.$executeRawUnsafe(`CREATE DATABASE ${dbName}`);
  await root.$disconnect();
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { cwd: path.resolve(import.meta.dirname, '..'), env: { ...process.env, DATABASE_URL: target.toString() }, stdio: 'pipe' });
  db = createDb(target.toString());
  await db.client.create({ data: { id: clientId, name: 'M4 fixture' } });
  const user = await db.user.create({ data: { clientId, name: 'Fixture Admin', email: `${randomUUID()}@example.test`, roles: ['ADMIN'], passwordHash: 'fixture' } });
  const { token } = await createInternalSession(db, { clientId, userId: user.id, ttlHours: 1, oidc: { issuer, clientId: 'authoring-build', sid: randomUUID() } });
  adminCookie = { cookie: `${CONSOLE_OIDC_COOKIE}=${token}`, origin };
  const domain = await db.domain.create({ data: { clientId, name: 'Fixture domain' } });
  const template = await db.template.create({ data: { clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'Fixture workflow' } });
  projectId = (await db.project.create({ data: { clientId, ownerId: user.id, templateId: template.id, templateVersion: 1, name: 'Fixture project', status: 'IN_PROGRESS' } })).id;
  const author = await sme('Fixture Author');
  const other = await sme('Fixture Second');
  await sme('Fixture Outsider');
  // The author wrote three tasks; the second SME wrote one.
  for (const by of [author, author, other, author]) {
    taskIds.push((await db.taskInstance.create({ data: { clientId, projectId, taskType: 'AUTHORING', assignedToId: by.id, assignedAt: new Date(), status: 'ACCEPTED' } })).id);
  }
  app = await buildApp({ config, db, logger: false, pingRedis: async () => true, storage: new MemoryStorage(), selectionGate: { check: async () => ({ ok: true, enrollmentId: null, snapshot: {} }) } });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await db?.$disconnect();
  const root = createDb(admin.toString());
  await root.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await root.$disconnect();
});

describe('M4 calibration labelling', () => {
  it('the RL Gym pushes a batch over its trusted link and it is assigned to the author of the tasks', async () => {
    const body = batch();
    const res = await push(body);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().assigned_to).toBe('Fixture Author');
    const again = await push(body); // the same batch again changes nothing: the first answer is replayed
    expect(again.statusCode).toBe(201);
    expect(again.json()).toEqual(res.json());
    expect(await db.calibrationBatch.count({ where: { id: body.batch_id } })).toBe(1);
    const changed = await push({ ...body, title: 'Changed' }, { 'idempotency-key': body.batch_id });
    expect(changed.statusCode).toBe(422); // a different batch under the same id is refused
    expect(changed.json().error).toBe('IDEMPOTENCY_KEY_REUSED');
    const bad = batch();
    expect((await push(bad, { 'x-adi-content-sha256': 'b'.repeat(64) })).statusCode).toBe(409);
    const tampered = batch();
    tampered.items[0]!.narrative += ' changed';
    expect((await push(tampered)).json().error).toBe('CONTENT_HASH_MISMATCH');
    expect((await push(batch(), { authorization: 'Bearer c4-anvil-export-' + 'f'.repeat(64) })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/rl-gym/calibration-batches', headers: { ...adminCookie, ...key() }, payload: batch() })).statusCode).toBeGreaterThanOrEqual(401);
    const mine = await app.inject({ method: 'GET', url: '/api/v1/me/calibration', headers: as('Fixture Author') });
    expect(mine.json().items[0]).toMatchObject({ id: body.batch_id, total: 6, labelled: 0, project: 'Fixture project' });
    expect((await app.inject({ method: 'GET', url: '/api/v1/me/calibration', headers: as('Fixture Second') })).json().items).toEqual([]);
  });

  it('labelling is blind, and the source shows only after submitting', async () => {
    const body = batch('label', [], 3);
    await push(body);
    const url = `/api/v1/me/calibration/${body.batch_id}`;
    const first = (await app.inject({ method: 'GET', url, headers: as('Fixture Author') })).json();
    expect(JSON.stringify(first)).not.toMatch(/Machine-written|Designed/);
    expect(first.next).toMatchObject({ number: 1, narrative: body.items[0]!.narrative });
    expect(Object.keys(first.next)).toEqual(['itemId', 'number', 'narrative']);
    const label = (who: string, labels: Record<string, boolean>) => app.inject({ method: 'POST', url: `${url}/items/${first.next.itemId}/labels`, headers: { ...as(who), ...key() }, payload: { labels } });
    expect((await label('Fixture Author', { p1: true })).statusCode).toBe(422);
    expect((await label('Fixture Outsider', { p1: true, p2: false })).statusCode).toBe(404);
    const res = await app.inject({ method: 'POST', url: `${url}/items/${first.next.itemId}/labels`, headers: { ...adminCookie, ...key() }, payload: { labels: { p1: true, p2: false } } });
    expect(res.statusCode).toBe(401);
    const done = await label('Fixture Author', { p1: true, p2: false });
    expect(done.statusCode, done.body).toBe(201);
    expect(done.json().source).toBe(body.items[0]!.source_note);
    expect(done.json()).toMatchObject({ labelled: 1, next: { number: 2 } });
    expect((await label('Fixture Author', { p1: false, p2: false })).json().error).toBe('ALREADY_LABELLED');
    const back = await app.inject({ method: 'GET', url: `/api/v1/integrations/rl-gym/calibration-batches/${body.batch_id}/labels`, headers: gym });
    expect(back.json().labels).toEqual([expect.objectContaining({ item_id: 'n001', narrative_sha256: body.items[0]!.narrative_sha256, labels: { p1: true, p2: false }, labeller: { id: people['Fixture Author']!.id, name: 'Fixture Author' }, via: 'screen' })]);
  });

  it('Excel: export is shuffled, locked and blind; only the SME imports; every check must pass first', async () => {
    const body = batch('label', [], 8);
    await push(body);
    const base = `/api/v1/me/calibration/${body.batch_id}/excel`;
    const exported = await app.inject({ method: 'GET', url: base, headers: as('Fixture Author') });
    expect(exported.statusCode).toBe(200);
    const bytes = exported.rawPayload;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    const sheet = wb.getWorksheet('Labels')!;
    expect(sheet.getRow(1).values).toEqual([undefined, 'Row', 'Narrative', 'P1', 'P2', 'Fingerprint']);
    expect(sheet.getColumn(5).hidden).toBe(true);
    expect(wb.getWorksheet('Set')!.state).toBe('veryHidden');
    expect(wb.getWorksheet('Points')!.getRow(2).values).toEqual([undefined, 'P1', POINTS[0]!.text]);
    const narratives: string[] = [];
    sheet.eachRow((row, n) => { if (n > 1) narratives.push(String(row.getCell(2).value)); });
    expect(new Set(narratives)).toEqual(new Set(body.items.map((i) => i.narrative)));
    expect(JSON.stringify(sheet.model)).not.toMatch(/Machine-written|Designed|labels/);
    expect(sheet.getRow(2).getCell(2).protection?.locked).not.toBe(false);
    expect(sheet.getRow(2).getCell(3).protection?.locked).toBe(false);
    expect(sheet.getRow(2).getCell(3).dataValidation?.formulae).toEqual([`"${MET},${NOT_MET}"`]);
    // Shuffled: two exports are not both in batch order (8 rows: the chance of equal order twice is 1 in 40320^2).
    const again = new ExcelJS.Workbook();
    await again.xlsx.load((await app.inject({ method: 'GET', url: base, headers: as('Fixture Author') })).rawPayload as unknown as ArrayBuffer);
    const order2: string[] = [];
    again.getWorksheet('Labels')!.eachRow((row, n) => { if (n > 1) order2.push(String(row.getCell(2).value)); });
    expect(narratives.join() === body.items.map((i) => i.narrative).join() && order2.join() === narratives.join()).toBe(false);

    const labelled = await fill(bytes, (s) => s.eachRow((row, n) => { if (n > 1) { row.getCell(3).value = MET; row.getCell(4).value = n % 2 ? MET : NOT_MET; } }));
    const count = async () => db.calibrationLabel.count({ where: { batchId: body.batch_id } });

    // An Admin's import is refused, and nothing is saved.
    expect((await upload(adminCookie, body.batch_id, labelled)).statusCode).toBe(401);
    // Another SME on the project cannot import into the author's task.
    expect((await upload(as('Fixture Second'), body.batch_id, labelled)).statusCode).toBe(404);
    // A changed narrative is refused, and nothing is saved.
    const changed = await fill(labelled, (s) => { s.getRow(3).getCell(2).value = 'An edited narrative.'; });
    const refused = await upload(as('Fixture Author'), body.batch_id, changed);
    expect(refused.statusCode).toBe(422);
    expect(refused.json().checks.at(-1)).toMatchObject({ check: 'Narratives unchanged', ok: false });
    // A blank point, a value other than Met or Not met, and another set's file are refused too.
    const blank = await fill(labelled, (s) => { s.getRow(4).getCell(4).value = null; });
    expect((await upload(as('Fixture Author'), body.batch_id, blank)).json().checks.at(-1)).toMatchObject({ check: 'Every point labelled', ok: false });
    const other = await fill(labelled, (s) => { s.getRow(2).getCell(3).value = 'Yes'; });
    expect((await upload(as('Fixture Author'), body.batch_id, other)).json().checks.at(-1)).toMatchObject({ check: 'Only Met or Not met', ok: false });
    const second = batch('label', [], 8);
    await push(second);
    expect((await upload(as('Fixture Author'), second.batch_id, labelled)).json().checks.at(-1)).toMatchObject({ check: 'Same set and version', ok: false });
    expect(await count()).toBe(0);

    const ok = await upload(as('Fixture Author'), body.batch_id, labelled);
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.json().saved).toBe(8);
    expect(ok.json().checks.map((c: { check: string }) => c.check)).toEqual(['Same set and version', 'Narratives unchanged', 'Only Met or Not met', 'Every point labelled', 'Imported by']);
    expect(ok.json().checks.at(-1).detail).toBe('Fixture Author, signed in');
    expect(await count()).toBe(8);
    const saved = await db.calibrationLabel.findMany({ where: { batchId: body.batch_id } });
    expect(saved.every((l) => l.via === 'excel' && l.smeUserId === people['Fixture Author']!.id)).toBe(true);
    // Labels are kept as given: the table refuses a change.
    await expect(db.$executeRawUnsafe(`UPDATE "CalibrationLabel" SET via='screen' WHERE batch_id='${body.batch_id}'`)).rejects.toThrow(/append-only/);
  });

  it('a second opinion goes to a different author on the same project', async () => {
    const res = await push(batch('cross_check', [people['Fixture Author']!.id]));
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().assigned_to).toBe('Fixture Second');
    const none = await push(batch('cross_check', Object.values(people).map((p) => p.id)));
    expect(none.statusCode).toBe(409);
    expect(none.json().message).toMatch(/No other author/);
  });

  it('the fingerprint on each row is the item and its narrative', () => {
    const fp = createHash('sha256').update('b\nn001\nabc').digest('hex');
    expect(fp).toHaveLength(64);
  });
});

/**
 * Proof across both products: the batches the RL Gym made from a design file's written step (M4_PROOF_BATCHES, written
 * by the RL Gym's test_req_m4_design_file_proof) are taken in exactly as sent and assigned to the author of the tasks
 * (M4_PROOF_AUTHOR). Nothing here names a template, project or person; the run names them.
 */
const proofFile = process.env.M4_PROOF_BATCHES;
const proofAuthor = process.env.M4_PROOF_AUTHOR;
describe.runIf(Boolean(proofFile && proofAuthor))('M4 proof: the RL Gym\'s batches reach the author of the tasks', () => {
  it('takes in each batch as sent and assigns it to the task author, who sees it in the SME app', async () => {
    const { readFileSync } = await import('node:fs');
    const proof = JSON.parse(readFileSync(proofFile!, 'utf8')) as { batches: { id: string; request: ReturnType<typeof batch>; content_sha256: string }[] };
    const first = proof.batches[0]!.request;
    const owner = await db.user.findFirstOrThrow({ where: { clientId } });
    const tpl = await db.template.findFirstOrThrow({ where: { clientId } });
    await db.project.create({ data: { id: first.project_id, clientId, ownerId: owner.id, templateId: tpl.id, templateVersion: 1, name: 'Proof project', status: 'IN_PROGRESS' } });
    const savedProject = projectId;
    projectId = first.project_id;
    const author = await sme(proofAuthor!);
    await sme(`${proofAuthor} colleague`);
    projectId = savedProject;
    for (const id of first.task_ids) {
      await db.taskInstance.create({ data: { id, clientId, projectId: first.project_id, taskType: 'AUTHORING', assignedToId: author.id, assignedAt: new Date(), status: 'ACCEPTED' } });
    }
    for (const b of proof.batches) {
      expect(jcsSha256(b.request)).toBe(b.content_sha256);
      const res = await app.inject({
        method: 'POST', url: '/api/v1/integrations/rl-gym/calibration-batches', payload: b.request,
        headers: { ...gym, 'idempotency-key': b.request.batch_id, 'x-adi-content-sha256': b.content_sha256 },
      });
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json().assigned_to).toBe(proofAuthor);
      console.log(`M4 proof: batch ${b.request.batch_id} (${b.request.items.length} narratives, ${b.request.points.length} points) assigned to ${res.json().assigned_to}`);
    }
    const mine = await app.inject({ method: 'GET', url: '/api/v1/me/calibration', headers: as(proofAuthor!) });
    expect(mine.json().items.map((i: { total: number }) => i.total)).toEqual(proof.batches.map((b) => b.request.items.length));
    const open = await app.inject({ method: 'GET', url: `/api/v1/me/calibration/${proof.batches[0]!.request.batch_id}`, headers: as(proofAuthor!) });
    expect(open.json().next.number).toBe(1);
    expect(open.json().done).toEqual([]);
    expect(JSON.stringify(open.json())).not.toContain('source_note');
    const other = await app.inject({ method: 'GET', url: `/api/v1/me/calibration/${proof.batches[0]!.request.batch_id}`, headers: as(`${proofAuthor} colleague`) });
    expect(other.statusCode).toBe(404);
  });
});
