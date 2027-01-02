import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CANDIDATE_SESSION_COOKIE, createCandidateSession } from '../src/auth/sessions';
import { CHECKLIST } from '../src/tasks/review-service';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { sha256 } from '../src/lib/crypto';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { createCandidate, createClient, createUser, db, idem, login, resetDb, testConfig } from '../test/helpers';

type RequestMethod = 'GET' | 'POST' | 'PUT';

describe('REQ-B2 Authoring archive', () => {
  let app: FastifyInstance;
  const storage = new MemoryStorage();

  beforeAll(async () => {
    await resetDb();
    app = await buildApp({ config: testConfig(), db, storage, selectionGate: stubSelectionGate, pingRedis: async () => true });
  });
  afterAll(async () => app.close());

  it('REQ-B2 archives both parent types once, preserves stored task data, and blocks archive writes', async () => {
    const client = await createClient();
    const staff = await createUser(client.id, ['ADMIN']);
    const consoleSession = await login(app, staff.email);
    const author = await createCandidate(client.id);
    const { token: authorSession } = await createCandidateSession(db, { smeUserId: author.smeUserId, clientId: client.id, ttlHours: 1 });
    const externalReviewer = await createCandidate(client.id);
    const { token: reviewerSession } = await createCandidateSession(db, { smeUserId: externalReviewer.smeUserId, clientId: client.id, ttlHours: 1 });
    const authorHeader = `${CANDIDATE_SESSION_COOKIE}=${authorSession}`;
    const reviewerHeader = `${CANDIDATE_SESSION_COOKIE}=${reviewerSession}`;
    const domain = await db.domain.create({ data: { clientId: client.id, name: 'Archive fixture' } });
    const template = await db.template.create({
      data: { clientId: client.id, domainId: domain.id, lineageId: domain.id, workflowName: 'Archive fixture', status: 'PUBLISHED', taskModes: ['AUTHORING'] },
    });
    const project = await db.project.create({
      data: { clientId: client.id, ownerId: staff.id, templateId: template.id, templateVersion: template.version, name: 'Archive project', status: 'COMPLETED' },
    });
    const task = await db.taskInstance.create({
      data: {
        clientId: client.id, projectId: project.id, taskType: 'AUTHORING', status: 'ACCEPTED',
        assignedToId: author.id, reviewerSmeUserId: externalReviewer.smeUserId, output: { header: { title: 'Stored task' } },
      },
    });
    const approved = await db.approvedTaskRecord.create({
      data: {
        schemaVersion: 1, contentHash: sha256('synthetic approved record'), taskInstanceId: task.id, taskMode: 'AUTHORING',
        input: {}, output: { header: { title: 'Stored task' } }, activeSeconds: 2, submittedAt: new Date(),
        candidateId: author.id, reviewerId: staff.id, reviewDecisionAt: new Date(), clientId: client.id,
        projectId: project.id, templateId: template.id, templateVersion: template.version, domain: 'Fixture', workflow: 'Archive fixture',
      },
    });
    const generation = await db.compilerGenerationRun.create({
      data: { clientId: client.id, templateId: template.id, templateVersion: template.version, provider: 'mock', model: 'fixture', promptHash: sha256('fixture'), requestedById: staff.id },
    });
    const storedExport = '{"fixture":"stored export"}\n';
    const fileKey = 'archive-test/stored.ndjson';
    await storage.put(fileKey, Buffer.from(storedExport), 'application/x-ndjson');
    const receipt = await db.projectValidationRun.create({
      data: {
        clientId: client.id, projectId: project.id, kind: 'EXPORT', validator: 'fixture', validatorVersion: '1',
        recordIds: [], results: [], fileKey, fileSha256: sha256(storedExport), requestedById: staff.id,
      },
    });
    const p = `/projects/${project.id}`;
    const decision = { expectedRevision: 0, expectedVersion: 1 };
    const actions: [RequestMethod, string, object, string][] = [
      ['PUT', `/me/tasks/${task.id}`, { output: {}, expectedRevision: 0 }, authorHeader],
      ['POST', `/me/projects/${project.id}/tasks/next`, {}, authorHeader],
      ['POST', `/me/tasks/${task.id}/submit`, { expectedRevision: 0, syntheticDeclaration: true }, authorHeader],
      ['POST', `${p}/tasks/${task.id}/decision`, { ...decision, decision: 'APPROVE' }, consoleSession],
      ['POST', `${p}/tasks/${task.id}/send-back`, { expectedRevision: 0, notes: 'Synthetic archive test' }, consoleSession],
      ['POST', `${p}/tasks/${task.id}/correct`, { expectedRevision: 0, section: 'S1', field: 'title', value: 'New', reason: 'Synthetic archive test' }, consoleSession],
      ['POST', `/me/reviews/${task.id}/decision`, { ...decision, decision: 'PASS' }, reviewerHeader],
      ['POST', `/review/tasks/${task.id}/decision`, { expectedRevision: 0, decision: 'ACCEPT', checklist: Object.fromEntries(CHECKLIST.map(({ key }) => [key, true])) }, consoleSession],
      ['POST', `/review/tasks/${task.id}/stage-decision`, { ...decision, stage: 'PM_APPROVAL', decision: 'APPROVE' }, consoleSession],
      ['POST', `/review/tasks/${task.id}/edit`, { ...decision, output: {}, reason: 'Synthetic archive test', material: false }, consoleSession],
      ['POST', `${p}/exports`, {}, consoleSession],
      ['POST', `${p}/rlgym-exports`, {}, consoleSession],
      ['POST', `/legacy${p}/exports`, {}, consoleSession],
      ['POST', `/dataset/records/${approved.id}/corrections`, { reason: 'Synthetic correction' }, consoleSession],
      ['POST', `/generations/${generation.id}/verifications`, {}, consoleSession],
      ['POST', `/templates/${template.id}/retire`, {}, consoleSession],
    ];

    const sql = readFileSync(new URL('../prisma/migrations/20261220000200_v3_archive_existing/migration.sql', import.meta.url), 'utf8');
    const updates = sql.split(';').map((statement) => statement.trim()).filter((statement) => statement.startsWith('UPDATE'));
    const archiveExisting = () => db.$transaction(updates.map((statement) => db.$executeRawUnsafe(statement)));
    expect(updates).toHaveLength(2);
    expect(await archiveExisting()).toEqual([1, 1]);
    expect(await archiveExisting()).toEqual([0, 0]);
    expect(await db.template.findMany({ where: { clientId: client.id } })).toEqual([{ ...template, status: 'ARCHIVED' }]);
    expect(await db.project.findMany({ where: { clientId: client.id } })).toEqual([{ ...project, status: 'ARCHIVED' }]);
    expect(await db.taskInstance.findMany({ where: { clientId: client.id } })).toEqual([task]);
    expect(await db.approvedTaskRecord.findMany({ where: { clientId: client.id } })).toEqual([approved]);
    expect(await db.projectValidationRun.findMany({ where: { clientId: client.id } })).toEqual([receipt]);

    async function inject(method: RequestMethod, path: string, session = consoleSession, payload?: object) {
      return app.inject({ method, url: `/api/v1${path}`, headers: { cookie: session, ...idem() }, payload });
    }

    for (const [method, path, payload, session] of actions) {
      const response = await inject(method, path, session, payload);
      expect(response.statusCode, `${method} ${path}: ${response.body}`).toBe(409);
      expect(response.json().error, `${method} ${path}`).toBe('ARCHIVED_SCHEMA');
    }
    expect(await db.taskInstance.findUnique({ where: { id: task.id } })).toEqual(task);
    const reads = [p, `${p}/export`, `${p}/rlgym-export`, `/legacy${p}/export`, `/templates/${template.id}`, `/dataset/records/${approved.id}`];
    for (const path of reads) expect((await inject('GET', path)).statusCode, path).toBe(200);
    const download = await inject('GET', `${p}/exports/${receipt.id}/download`);
    expect(download.statusCode).toBe(200);
    expect(download.body).toBe(storedExport);
    expect(download.headers['x-praxis-export-sha256']).toBe(receipt.fileSha256);
    expect((await inject('GET', `/me/tasks/${task.id}`, authorHeader)).json()).toMatchObject({ readOnly: true });
    expect((await inject('GET', '/projects')).json().items).toEqual([]);
    expect((await inject('GET', '/projects?status=ARCHIVED')).json().items).toMatchObject([{ id: project.id, status: 'ARCHIVED' }]);
    expect((await inject('GET', '/templates')).json().items).toEqual([]);
    expect((await inject('GET', '/templates?view=archived')).json().items).toMatchObject([{ id: template.id, status: 'ARCHIVED' }]);

    // A newly created fixture retains today's normal application behavior.
    await db.project.update({ where: { id: project.id }, data: { status: 'COMPLETED' } });
    const archivedTemplate = await inject('POST', `${p}/exports`, consoleSession, {});
    expect(archivedTemplate.statusCode).toBe(409);
    expect(archivedTemplate.json().error).toBe('ARCHIVED_SCHEMA');
    await db.template.update({ where: { id: template.id }, data: { status: 'PUBLISHED' } });
    for (const [method, path, payload, session] of actions) {
      const response = await inject(method, path, session, payload);
      expect(response.json().error, `${method} ${path}`).not.toBe('ARCHIVED_SCHEMA');
    }
  });
});
