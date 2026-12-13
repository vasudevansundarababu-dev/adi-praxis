import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { InternalRole } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { CONSOLE_OIDC_COOKIE, createInternalSession } from '../src/auth/sessions';
import { MemoryStorage } from '../src/candidate/storage';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { projectCriteria } from '../src/forge/pool';
import { sha256 } from '../src/lib/crypto';
import { defaultProjectJdWriter, type ProjectJdWriter } from '../src/projects/jd-proposal';

const url = process.env.I3_AUTHORING_SCRATCH_URL;
const target = url ? new URL(url) : null;
if (target?.protocol !== 'postgresql:' || target.hostname !== '127.0.0.1' || target.port !== '55442' ||
    !/^\/i3_authoring_[a-f0-9]+$/.test(target.pathname) || target.search || target.hash) {
  throw new Error('Use the disposable Authoring scratch database on 55442.');
}
const db = createDb(target.toString());
const clientId = randomUUID();
const tenant = randomUUID();
const otherClientId = randomUUID();
const issuer = 'http://127.0.0.1:8280/realms/adi-v3-build';
const origin = 'http://authoring.localhost:19102';
const consoleClient = 'authoring-build';
const credential = 'studio-v4-release-' + 'd'.repeat(64);
const draftText = { title: 'Fixture contributor', responsibilities: 'Review sample records.' };
const writer = vi.fn<ProjectJdWriter['write']>(async () => draftText);
let app: FastifyInstance;
let templateId: string;
let publishedSteps: { name: string; establishes: string }[];
let admin: Awaited<ReturnType<typeof session>>;
let pm: typeof admin;
let reviewer: typeof admin;
let outsider: typeof admin;

async function session(role: InternalRole, client = clientId) {
  const user = await db.user.create({ data: { clientId: client, name: role, email: `${randomUUID()}@example.test`, roles: [role], passwordHash: 'fixture' } });
  const { token } = await createInternalSession(db, { clientId: client, userId: user.id, ttlHours: 1, oidc: { issuer, clientId: consoleClient, sid: randomUUID() } });
  return { userId: user.id, headers: { cookie: `${CONSOLE_OIDC_COOKIE}=${token}`, origin } };
}

const prefix = '/api/v1/projects';
const proposalPath = `${prefix}/job-description/propose`;
const criteria = [
  { id: randomUUID(), label: 'Sample activity', requirement: 'Review a sample worksheet', required: true, kind: 'yes_no' },
  { id: randomUUID(), label: 'Sample output', requirement: 'Describe a sample output', required: false, kind: 'short_text' },
] as const;
const basics = { authoringExperience: 'CLASSIC', distinctTarget: 1, maxPerExpert: 1, tptMinutes: 30, startDate: '2027-01-04', endDate: '2027-01-08' };
const terms = { wagePerTask: 10, wageCurrency: 'USD' };

function send(method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, user = pm, payload?: object, key = randomUUID()) {
  return app.inject({ method, url, headers: { ...user.headers, 'idempotency-key': key }, payload });
}

beforeAll(async () => {
  await db.client.createMany({ data: [{ id: clientId, name: 'G3h fixture' }, { id: otherClientId, name: 'Other G3h fixture' }] });
  [admin, pm, reviewer, outsider] = await Promise.all([session('ADMIN'), session('PM'), session('REVIEWER'), session('ADMIN', otherClientId)]);
  const config = loadConfig({
    NODE_ENV: 'test', APP_ENV: 'local', DATABASE_URL: 'postgresql://fixture@127.0.0.1:55442/praxis_authoring_v3_build',
    REDIS_URL: 'redis://127.0.0.1:56389', API_PORT: '19142',
    CONSOLE_AUTH_MODE: 'oidc', OIDC_ISSUER: issuer, OIDC_CLIENT_ID: consoleClient, OIDC_CLIENT_SECRET: 'fixture',
    OIDC_CONSOLE_ORIGIN: origin, STUDIO_RELEASE_PEER_SHA256: sha256(credential), STUDIO_RELEASE_PEER_CLIENT_ID: clientId, STUDIO_TENANT_ID: tenant,
  });
  app = await buildApp({ db, config, logger: false, storage: new MemoryStorage(), pingRedis: async () => true, projectJdWriter: { model: 'mock-g3h', write: writer } });
  await app.ready();
  const fixture = JSON.parse(readFileSync(new URL('../../../contracts/studio-shared/fixtures/shared/release-handoff/valid/valid.json', import.meta.url), 'utf8'));
  const { digest: _digest, ...body } = fixture;
  body.release.id = randomUUID();
  body.release.tenant = tenant;
  publishedSteps = body.compiled.template.steps.map(({ name, establishes }: { name: string; establishes: string }) => ({ name, establishes }));
  const received = await app.inject({ method: 'POST', url: '/api/v1/integrations/studio/v4-releases', headers: {
    authorization: `Bearer ${credential}`, 'idempotency-key': randomUUID(),
  }, payload: { ...body, digest: jcsSha256(body) } });
  expect(received.statusCode, received.body).toBe(201);
  templateId = received.json().template_version_id;
  const published = await send('POST', `/api/v1/templates/${templateId}/publish`, admin);
  expect(published.statusCode, published.body).toBe(200);
  expect(published.json().skills).toEqual([]);
});
afterAll(async () => { await app?.close(); await db.$disconnect(); });

describe('G3h', () => {
  it('the stand-in writer lists the published step names, not their keys', async () => {
    const stand = defaultProjectJdWriter({ assistantMode: 'mock', VERTEX_PROJECT_ID: '', VERTEX_LOCATION: '' }, 'none');
    const text = await stand.write({ procedure: { name: 'Fixture review', steps: [{ name: 'Confirm the scope', establishes: 'scope-confirmed' }] } } as never);
    expect(text).toMatchObject({ responsibilities: 'Confirm the scope' });
  });

  it('REQ-I4 drafts a V4 JD from the allowlist, replays without a second model call and leaves Discard without a JD', async () => {
    const payload = { templateId, projectDemographics: criteria, distinctTarget: 1, ...terms };
    const key = randomUUID();
    expect((await send('POST', proposalPath, reviewer, payload)).statusCode).toBe(401);
    expect((await send('POST', proposalPath, outsider, payload)).statusCode).toBe(404);
    expect((await send('POST', proposalPath, pm, { ...payload, setupDocuments: ['private material'] })).statusCode).toBe(400);
    expect(writer).not.toHaveBeenCalled();
    const first = await send('POST', proposalPath, pm, payload, key);
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject(draftText);
    expect(writer).toHaveBeenCalledExactlyOnceWith({
      procedure: { name: expect.any(String), steps: publishedSteps },
      demographics: { project: criteria.map(({ id: _id, ...row }) => row), taxonomy: [] },
      project: { distinctTarget: 1, ...terms },
    });
    const replay = await send('POST', proposalPath, pm, payload, key);
    expect(replay.json()).toEqual(first.json());
    expect(writer).toHaveBeenCalledTimes(1);
    expect((await send('POST', proposalPath, pm, { ...payload, distinctTarget: 2 }, key)).statusCode).toBe(422);
    expect(await db.project.count({ where: { clientId } })).toBe(0);
    expect(await db.jobDescription.count({ where: { clientId } })).toBe(0);
  });

  it('REQ-I4 keeps edited text with person provenance, submits it, and represents unmapped criteria as Not assessed', async () => {
    const proposal = await send('POST', proposalPath, pm, { templateId, projectDemographics: criteria, ...terms });
    const projectJd = { ...proposal.json(), responsibilities: 'Review and explain sample records.', ...terms };
    const payload = { ...basics, templateId, name: 'G3h AI project', projectDemographics: criteria, projectJd };
    const forged = await send('POST', prefix, admin, payload);
    expect(forged.statusCode, forged.body).toBe(400);
    const made = await send('POST', prefix, pm, payload);
    expect(made.statusCode, made.body).toBe(201);
    const project = made.json();
    expect(project).toMatchObject({ status: 'DRAFT', projectDemographics: criteria, demographicsRevision: 1 });
    const jd = await send('GET', `${prefix}/${project.id}/job-descriptions`);
    expect(jd.json().author).toMatchObject({ title: projectJd.title, responsibilities: projectJd.responsibilities, mandatorySkills: [],
      demographicProfile: criteria.map((row) => ({ label: row.label, text: row.requirement, required: row.required, manualReview: true })) });
    const kept = await db.auditEvent.findFirstOrThrow({ where: { entityId: project.jobDescriptionId, action: 'job_description.project_text_kept' } });
    expect(kept).toMatchObject({ actorId: pm.userId, after: { proposalId: projectJd.proposalId, edited: true, model: 'mock-g3h' } });
    // Opening the Tasks tab on a draft makes no task rows: Submit makes them from the saved target (here 1).
    await db.client.update({ where: { id: clientId }, data: { settings: { forge: { newFlow: true } } } });
    const tab = await send('GET', `${prefix}/${project.id}/forge-tasks`);
    expect(tab.statusCode, tab.body).toBe(200);
    expect(await db.coverageSlot.count({ where: { projectId: project.id } })).toBe(0);
    // The template lists no skills: the screen saves the JD with an empty list, and pay must still save.
    const pay = await send('PATCH', `/api/v1/job-descriptions/${project.jobDescriptionId}`, pm, {
      title: projectJd.title, responsibilities: projectJd.responsibilities, skills: [], wagePerTask: 40, wageCurrency: 'USD', locationType: 'REMOTE', location: null,
    });
    expect(pay.statusCode, pay.body).toBe(200);
    expect(pay.json()).toMatchObject({ skills: [], wagePerTask: 40, wageCurrency: 'USD' });
    const submitted = await send('POST', `${prefix}/${project.id}/submit`);
    expect(submitted.statusCode, submitted.body).toBe(200);
    expect(submitted.json()).toMatchObject({ demographicsSnapshot: { projectCriteria: criteria, revision: 1 }, jdSnapshot: { responsibilities: projectJd.responsibilities } });
    expect(await db.coverageSlot.count({ where: { projectId: project.id } })).toBe(basics.distinctTarget);
    expect(await db.taskInstance.count({ where: { projectId: project.id } })).toBe(basics.distinctTarget);
    expect((await db.project.findUniqueOrThrow({ where: { id: project.id } })).requiredWorkers).toBe(1);
    expect(await projectCriteria(db, { id: project.id, demographicsSnapshot: submitted.json().demographicsSnapshot })).toMatchObject({
      countries: null, minYears: null, notAssessed: criteria.map(({ id, label, requirement }) => ({ id, label, requirement })),
    });
  });

  it('REQ-I4 gives Admin a typed JD and accepts append-only edits only before assignment and at the current revision', async () => {
    const made = await send('POST', prefix, admin, { ...basics, templateId, name: 'G3h typed project', projectDemographics: criteria, projectJd: { ...draftText, ...terms } });
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().id;
    const view = `${prefix}/${id}/demographics`;
    const submit = await send('POST', `${prefix}/${id}/submit`, admin);
    expect(submit.statusCode, submit.body).toBe(200);
    const input = { expectedRevision: 1, criteria: [...criteria].reverse() };
    expect((await send('PUT', view, reviewer, input)).statusCode).toBe(401);
    expect((await send('PUT', view, pm, input)).statusCode).toBe(404);
    const key = randomUUID();
    const revised = await send('PUT', view, admin, input, key);
    expect(revised.statusCode, revised.body).toBe(200);
    expect(revised.json()).toEqual({ revision: 2, criteria: input.criteria, editable: true });
    expect((await send('PUT', view, admin, input, key)).json()).toEqual(revised.json());
    expect((await send('PUT', view, admin, input)).statusCode).toBe(409);
    const records = await db.projectDemographicsRevision.findMany({ where: { projectId: id }, orderBy: { revision: 'asc' } });
    expect(records.map((row) => ({ revision: row.revision, actorId: row.actorId }))).toEqual([
      { revision: 1, actorId: admin.userId }, { revision: 2, actorId: admin.userId },
    ]);
    await expect(db.projectDemographicsRevision.delete({ where: { projectId_revision: { projectId: id, revision: 1 } } })).rejects.toThrow('append-only');
    const project = await db.project.findUniqueOrThrow({ where: { id }, select: { demographicsSnapshot: true } });
    expect(project.demographicsSnapshot).toMatchObject({ revision: 1, projectCriteria: criteria });
    await db.taskInstance.create({ data: { projectId: id, clientId, taskType: 'AUTHORING', assignedAt: new Date() } });
    expect((await send('GET', view, admin)).json()).toMatchObject({ editable: false });
    expect((await send('PUT', view, admin, { ...input, expectedRevision: 2 })).statusCode).toBe(409);
  });
});
