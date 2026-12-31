import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { jcs, jcsSha256 } from '../src/anvil/jcs';
import { buildApp } from '../src/app';
import { CANDIDATE_SESSION_COOKIE, createCandidateSession } from '../src/auth/sessions';
import { exportedSubmission } from '../src/benchmark-v3/v4-review-export';
import { storeDefaultScreens } from '../src/benchmark-v3/v4-screen-store';
import { SmeAuthoring } from '../src/benchmark-v3/v4-sme-authoring';
import { withForge } from '../src/forge/settings';
import { sha256 } from '../src/lib/crypto';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { createClient, createUser, db, login, testConfig } from './helpers';

it('submits, approves and exports a library task with no coverage', async () => {
  const handoff = JSON.parse(readFileSync(new URL('../../../contracts/studio-shared/fixtures/shared/release-handoff/valid/valid.json', import.meta.url), 'utf8'));
  const client = await createClient();
  const clientId = client.id;
  await db.client.update({
    where: { id: clientId },
    data: { settings: withForge({}, { newFlow: true, candidateSignIn: 'ONLINE' }) },
  });
  const owner = await createUser(clientId, ['PM']);
  const domain = await db.domain.create({ data: { clientId, name: 'Fixture' } });
  const { id: templateId } = await db.template.create({
    data: { clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'Fixture procedure', status: 'PUBLISHED' },
  });
  const pin = await db.studioV4Release.create({
    data: {
      clientId, templateId, studioTenant: handoff.release.tenant, templateKey: handoff.template.key, version: 1,
      releaseId: handoff.release.id, digest: handoff.digest, handoff, publication: { create: { receipt: {} } },
    },
  });
  await db.$transaction((tx) => storeDefaultScreens(tx, pin));
  const { id: projectId } = await db.project.create({
    data: { clientId, templateId, templateVersion: 1, ownerId: owner.id, name: 'Fixture project', status: 'IN_PROGRESS' },
  });
  await db.v4ProjectSetupBrief.create({
    data: {
      projectId, templateId, revision: 1, confirmed: true, actorId: owner.id, actorName: owner.name,
      content: { library: { projectId, libraryId: 'fixture.library' } },
    },
  });
  await db.policyRule.create({
    data: {
      clientId, projectId, ruleKey: 'R-ONE', versions: { create: {
        clientId, version: 1, state: 'REVIEWED', body: { title: 'Review', requirement: 'Review the request.' },
        contentHash: 'fixture', origin: 'manual', editedById: owner.id,
      } },
    },
  });
  const sme = await db.smeUser.create({
    data: { clientId, displayName: 'Fixture SME', contactEmail: `${randomUUID()}@example.test`, identityStatus: 'VERIFIED' },
  });
  const candidate = await db.candidate.create({ data: { clientId, smeUserId: sme.id, country: 'US' } });
  await db.projectAssignment.create({ data: { clientId, projectId, candidateId: candidate.id } });
  const task = await db.taskInstance.create({
    data: { clientId, projectId, taskType: 'AUTHORING', assignedToId: candidate.id, status: 'ASSIGNED' },
  });
  const { token } = await createCandidateSession(db, { clientId, smeUserId: sme.id, ttlHours: 1 });
  const app = await buildApp({
    config: testConfig(), db, pingRedis: async () => true, selectionGate: stubSelectionGate,
    environmentReader: { tools: async () => ({ ok: true, tools: ['step.record'] }) },
  });
  const request = (method: 'POST' | 'PUT', path: string, payload: object) => app.inject({
    method, url: `/api/v1/me/tasks/${task.id}${path}`,
    headers: { cookie: `${CANDIDATE_SESSION_COOKIE}=${token}`, 'idempotency-key': randomUUID() }, payload,
  });
  try {
    const saved = await request('PUT', '/v4', {
      expectedRevision: task.revision,
      procedure: {},
      output: {
        limit_rule_used: 'The project limit rule.',
        review_needed_when: 'always',
        how_kinds_are_recognised: [
          { case_kind: 'standard request', recognised_by: 'It comes from the main queue.' },
          { case_kind: 'request on behalf of another', recognised_by: 'It names a second party.' },
        ],
      },
      authoring: {
        assignment: { title: 'Review', trigger: 'New request', caseKinds: ['standard request'] },
        inputs: { inputContract: 'Request ID', environment: handoff.fits[0].id },
        steps: Object.fromEntries(handoff.compiled.template.steps.map(({ name }: { name: string }) => [
          name, { rules: [{ ruleKey: 'R-ONE', version: 1 }] },
        ])),
        reviews: [{ name: 'Second review', who: 'Reviewer', where: 'Review record' }],
        provenance: { sources: 'Fixture SOP' },
      },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const signed = await request('POST', '/v4/sign-off', { expectedRevision: saved.json().revision, confirm: true });
    expect(signed.statusCode, signed.body).toBe(200);
    const checked = await request('POST', '/v4/check', {});
    expect(checked.json()).toEqual({ ready: true, problems: [] });
    const submitted = await request('POST', '/submit', { expectedRevision: signed.json().revision, syntheticDeclaration: true });
    expect(submitted.statusCode, submitted.body).toBe(200);
    const row = await db.taskSubmission.findFirstOrThrow({ where: { taskInstanceId: task.id } });
    expect(row.output).toMatchObject({ authoring: { situations: [] } });

    const exportId = 'fixture-library-1';
    const bytes = jcs({
      library_id: 'fixture.library',
      rules: [{ rule_id: 'R-ONE', versions: [{ version: 1 }] }],
      export: { project_id: projectId, library_revision: 1, export_id: exportId },
    });
    await db.policyLibraryExport.create({
      data: {
        clientId, projectId, revision: 1, exportId, bytes, bytesSha256: sha256(bytes), contentSha256: sha256(bytes),
        rules: 1, versions: 1, publishedRole: 'ADMIN', createdById: owner.id,
      },
    });
    const ownerCookie = await login(app, owner.email);
    const projectRequest = (path: string, payload: object) => app.inject({
      method: 'POST', url: `/api/v1/projects/${projectId}${path}`,
      headers: { cookie: ownerCookie, 'idempotency-key': randomUUID() }, payload,
    });
    const current = await db.taskInstance.findUniqueOrThrow({ where: { id: task.id } });
    const approved = await projectRequest(`/tasks/${task.id}/decision`, {
      decision: 'APPROVE', expectedVersion: row.version, expectedRevision: current.revision, comments: [],
    });
    expect(approved.statusCode, approved.body).toBe(200);
    const exported = await projectRequest('/v4-exports', {});
    expect(exported.statusCode, exported.body).toBe(201);
    const savedExport = await db.benchmarkV3Export.findFirstOrThrow({ where: { projectId } });
    const submission = exportedSubmission(row.output);
    expect(savedExport.body).toMatchObject({
      data_requests: [],
      tasks: [{ task_id: task.id, submission, submission_sha256: jcsSha256(submission) }],
    });
    expect(submission).not.toHaveProperty('authoring.situations');
  } finally {
    await app.close();
    await db.$disconnect();
  }
});

it('keeps legacy coverage readable in Authoring and omits it from the exported submission', () => {
  const situations = [{ facts: [{ fact: 'historical_fact', value: true }], cases: 3, note: 'Original notes' }];
  const authoring = SmeAuthoring.parse({ situations });
  const output = { kind: 'studio_v4_task', authoring };
  const { situations: _historical, ...rest } = authoring;
  expect(exportedSubmission(output)).toEqual({ ...output, authoring: rest });
  expect(output.authoring.situations).toEqual(situations);
});
