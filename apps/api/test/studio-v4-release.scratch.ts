import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { storeDefaultScreens } from '../src/benchmark-v3/v4-screen-store';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { createCandidateSession, createInternalSession, CANDIDATE_SESSION_COOKIE, CONSOLE_OIDC_COOKIE } from '../src/auth/sessions';
import { routeAccessList } from '../src/auth/rbac';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { withForge } from '../src/forge/settings';
import { MemoryEmailSender } from '../src/lib/email';
import { sha256 } from '../src/lib/crypto';

const fixture = JSON.parse(readFileSync(new URL(
  '../../../contracts/studio-shared/fixtures/shared/release-handoff/valid/valid.json', import.meta.url,
), 'utf8'));
const clientId = randomUUID();
const tenant = randomUUID();
const credential = 'studio-v4-release-' + 'a'.repeat(64);
const issuer = 'http://127.0.0.1:8280/realms/adi-v3-build';
const origin = 'http://authoring.localhost:19102';
const consoleClient = 'authoring-build';
const intake = '/api/v1/integrations/studio/v4-releases';
const peer = { authorization: `Bearer ${credential}` };
const env = {
  NODE_ENV: 'test', APP_ENV: 'local', CONSOLE_AUTH_MODE: 'oidc',
  // Satisfy C4's startup configuration check. The injected database below is the only connection.
  DATABASE_URL: 'postgresql://fixture@127.0.0.1:55442/praxis_authoring_v3_build',
  REDIS_URL: 'redis://127.0.0.1:56389', API_PORT: '19142', OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: consoleClient, OIDC_CLIENT_SECRET: 'fixture', OIDC_CONSOLE_ORIGIN: origin,
  STUDIO_RELEASE_PEER_SHA256: sha256(credential), STUDIO_RELEASE_PEER_CLIENT_ID: clientId,
  STUDIO_TENANT_ID: tenant,
  STUDIO_API_URL: 'http://127.0.0.1:19991',
  STUDIO_INBOX_KEY: 'fixture-authoring',
};
const target = new URL(process.env.I3_AUTHORING_SCRATCH_URL ?? 'postgresql://fixture@127.0.0.1:1/missing');
if (!process.env.I3_AUTHORING_SCRATCH_URL || target.protocol !== 'postgresql:' ||
    target.hostname !== '127.0.0.1' || Number(target.port) < 1024 ||
    ['5432', '5442', '5542', '55432', '55441', '55442', '55443'].includes(target.port) ||
    !/^\/i3_authoring_[a-z0-9_]+$/.test(target.pathname) || target.search || target.hash) {
  throw new Error('Use a disposable I3 scratch database on a separately allocated loopback port.');
}
const config = loadConfig(env);
const db = createDb(target.toString());
let app: FastifyInstance;
let admin: { cookie: string; origin: string };
let pm: { cookie: string; origin: string };
let adminId: string;
const key = (value = randomUUID()) => ({ 'idempotency-key': value });

function handoff(version: number, studioTenant = tenant) {
  const { digest: _digest, ...body } = structuredClone(fixture);
  body.release.id = randomUUID();
  body.release.tenant = studioTenant;
  body.template.version = version;
  body.compiled.template.template.version = version;
  return { ...body, digest: jcsSha256(body) };
}

async function actor(role: 'ADMIN' | 'PM' | 'REVIEWER', actorClient: string = clientId) {
  const user = await db.user.create({ data: {
    clientId: actorClient, name: `Fixture ${role}`, email: `${randomUUID()}@example.test`, roles: [role], passwordHash: 'fixture',
  } });
  const { token } = await createInternalSession(db, {
    clientId: actorClient, userId: user.id, ttlHours: 1,
    oidc: { issuer, clientId: consoleClient, sid: randomUUID() },
  });
  return { user, headers: { cookie: `${CONSOLE_OIDC_COOKIE}=${token}`, origin } };
}

beforeAll(async () => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    expect(String(input)).toBe('http://127.0.0.1:19991/api/v1/registry/v4/publish-receipts');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer fixture-authoring');
    const receipt = JSON.parse(String(init?.body));
    const saved = await db.studioV4Publication.findUniqueOrThrow({ where: { templateId: receipt.authoring.template_version_id } });
    expect(saved.receipt).toEqual(receipt);
    return Response.json({ receipt_sha256: jcsSha256(receipt) });
  });
  await db.client.create({ data: { id: clientId, name: 'I3 fixture' } });
  const authority = await actor('ADMIN');
  admin = authority.headers;
  adminId = authority.user.id;
  pm = (await actor('PM')).headers;
  app = await buildApp({ config, db, logger: false, email: new MemoryEmailSender(), pingRedis: async () => true, selectionGate: { check: async () => ({ ok: true, enrollmentId: null, snapshot: {} }) } });
  await app.ready();
});

afterAll(async () => {
  vi.restoreAllMocks();
  await app?.close();
  await db.$disconnect();
});

describe('I3 Studio build peer and Authoring publication', () => {
  it('REQ-E01 confines the peer to release intake, receipt readback and fit intake', async () => {
    const paths = [
      { method: 'POST' as const, url: `/api/v1/templates/${randomUUID()}/publish` },
      { method: 'POST' as const, url: '/api/v1/integrations/anvil/templates/proposals' },
      { method: 'GET' as const, url: '/healthz' },
      { method: 'GET' as const, url: '/docs' },
      { method: 'GET' as const, url: '/api/v1/openapi.json' },
      { method: 'GET' as const, url: '/api/v1/templates' },
      { method: 'OPTIONS' as const, url: intake },
    ];
    for (const route of paths) {
      const response = await app.inject({ ...route, headers: { ...admin, ...peer, ...key() } });
      expect(response.statusCode, route.url).toBe(403);
    }
    expect(routeAccessList(app).filter((route) => route.access === 'studioReleasePeer').map(({ method, url }) => [method, url]))
      .toEqual([['POST', intake], ['POST', `${intake}/:id/fit-status`], ['GET', `${intake}/:id/receipt`]]);
    expect((await app.inject({ method: 'POST', url: intake, headers: { ...admin, ...key() }, payload: fixture })).statusCode)
      .toBe(401);
    expect((await app.inject({ method: 'POST', url: intake, headers: { ...peer, ...key() }, payload: handoff(1, randomUUID()) })).statusCode)
      .toBe(403);
    expect(() => loadConfig({ ...env, APP_ENV: 'production' })).toThrow(/isolated build/);
  });

  it('REQ-E01 REQ-D10 accepts two waiting versions, publishes once as the Admin, and replays the original mapping', async () => {
    const first = handoff(1);
    const second = handoff(2);
    const stable = key();
    const deliver = (payload: object, repeat = stable) => app.inject({
      method: 'POST', url: intake, headers: { ...peer, ...repeat }, payload,
    });
    const received = await deliver(first);
    expect(received.statusCode, received.body).toBe(201);
    const id = received.json().template_version_id;
    const next = await deliver(second, key());
    expect(next.statusCode, next.body).toBe(201);
    const nextId = next.json().template_version_id;
    expect(await db.template.findUnique({ where: { id } })).toMatchObject({ status: 'DRAFT', version: 1, clientId });
    expect(await db.template.findUnique({ where: { id: nextId } })).toMatchObject({ status: 'DRAFT', version: 2, clientId });
    const receiptUrl = `${intake}/${first.release.id}/receipt?template_version_id=${id}`;
    const read = (url = receiptUrl) => app.inject({ method: 'GET', url, headers: peer });
    expect((await read()).statusCode).toBe(204);
    expect((await read(receiptUrl.replace(id, nextId))).statusCode).toBe(404);
    expect((await app.inject({ method: 'HEAD', url: receiptUrl, headers: peer })).statusCode).toBe(403);
    expect((await deliver(handoff(1), key())).statusCode).toBe(409);
    expect((await deliver(second)).statusCode).toBe(422);

    const publish = (actorHeaders = admin) => app.inject({
      method: 'POST', url: `/api/v1/templates/${id}/publish`, headers: { ...actorHeaders, ...key() },
    });
    expect((await publish(pm)).statusCode).toBe(403);
    const results = await Promise.all([publish(), publish()]);
    expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409]);
    const signed = (await read()).json();
    expect(signed).toMatchObject({
      release: { id: first.release.id, digest: first.digest },
      authoring: { template_version_id: id },
      published: { by: { id: adminId, name: 'Fixture ADMIN' } },
    });
    expect(results.find((result) => result.statusCode === 200)?.json())
      .toMatchObject({ publishedBy: 'Fixture ADMIN', publishedAt: signed.published.at, studioDelivery: 'Studio received the publication.' });
    expect(await db.auditEvent.count({ where: { entityId: id, action: 'template.published', actorId: adminId } })).toBe(1);
    expect((await deliver(first)).json()).toEqual({ template_version_id: id });
    expect((await deliver(first, key())).json()).toEqual({ template_version_id: id });
    const fit = { seq: 1, release_digest: first.digest, fitted: [], later_covered: [] };
    const fitUrl = `${intake}/${first.release.id}/fit-status`;
    const fitKey = key();
    const pushFit = (payload: typeof fit & { retired?: boolean } = fit, headers: Record<string, string> = { ...peer, ...fitKey }) =>
      app.inject({ method: 'POST', url: fitUrl, headers, payload });
    expect((await pushFit(fit, { ...admin, ...fitKey })).statusCode).toBe(401);
    expect((await pushFit()).json()).toEqual({ sha256: jcsSha256(fit) });
    expect((await pushFit()).statusCode).toBe(201);
    expect((await pushFit({ ...fit, release_digest: '0'.repeat(64) }, { ...peer, ...key() })).statusCode).toBe(409);
    expect(await db.studioV4FitStatus.count({ where: { templateId: id } })).toBe(1);
    expect((await read()).json()).toEqual(signed);

    const pick = () => app.inject({
      method: 'GET', url: '/api/v1/templates?view=offerable', headers: pm,
    });
    const create = (templateId: string) => app.inject({
      method: 'POST', url: '/api/v1/projects', headers: { ...pm, ...key() },
      payload: { templateId, name: `Fixture ${randomUUID()}`, authoringExperience: 'CLASSIC', jdGenerated: false },
    });
    const offered = async () => (await pick()).json().items.map((template: { id: string }) => template.id);
    const legacy = await db.template.create({ data: {
      clientId, domainId: (await db.template.findUniqueOrThrow({ where: { id } })).domainId,
      lineageId: randomUUID(), version: 9, workflowName: 'Legacy fixture', status: 'PUBLISHED',
    } });
    expect(await offered()).toContain(id);
    expect(await offered()).not.toContain(legacy.id);
    expect((await create(legacy.id)).statusCode).toBe(409);
    const existing = await create(id);
    expect(existing.statusCode, existing.body).toBe(201);
    expect((await pushFit({ ...fit, seq: 3, retired: true }, { ...peer, ...key() })).statusCode).toBe(201);
    expect((await pushFit({ ...fit, seq: 2, retired: false }, { ...peer, ...key() })).statusCode).toBe(201);
    expect(await offered()).not.toContain(id);
    expect((await create(id)).statusCode).toBe(409);
    expect((await app.inject({ method: 'GET', url: `/api/v1/projects/${existing.json().id}`, headers: pm })).statusCode).toBe(200);
    expect((await read()).json()).toEqual(signed);
    expect((await pushFit({ ...fit, seq: 4, retired: false }, { ...peer, ...key() })).statusCode).toBe(201);
    expect(await offered()).toContain(id);
    expect((await create(id)).statusCode).toBe(201);
  });
});

describe('I4 stored screens', () => {
  function release(version: number, templateKey: string, zeroNeeds = false) {
    const { digest: _digest, ...body } = handoff(version);
    body.template.key = templateKey;
    body.compiled.template.template.key = templateKey;
    if (zeroNeeds) body.compiled.template.setup_needs = [];
    return { ...body, digest: jcsSha256(body) };
  }

  async function waiting(payload: ReturnType<typeof release>) {
    const response = await app.inject({ method: 'POST', url: intake, headers: { ...peer, ...key() }, payload });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().template_version_id as string;
  }

  const publish = async (id: string) => {
    const response = await app.inject({ method: 'POST', url: `/api/v1/templates/${id}/publish`, headers: { ...admin, ...key() } });
    expect(response.statusCode, response.body).toBe(200);
  };
  const url = (id: string, screen = 'sme_task') => `/api/v1/templates/${id}/screens/${screen}`;
  const read = (id: string, screen?: string, headers = admin) => app.inject({ method: 'GET', url: url(id, screen), headers });
  const approve = (id: string, payload: { expectedVersion: number; expectedDraft: number | null }, headers = admin, idem = key()) =>
    app.inject({ method: 'POST', url: `${url(id)}/approve`, headers: { ...headers, ...idem }, payload });

  const projectUrl = (projectId: string) => `/api/v1/projects/${projectId}`;
  const makeProject = async (templateId: string, headers = admin) => app.inject({
    method: 'POST', url: '/api/v1/projects', headers: { ...headers, ...key() },
    payload: { templateId, name: `Fixture ${randomUUID()}`, authoringExperience: 'CLASSIC', jdGenerated: false },
  });
  const getSetup = async (projectId: string, headers = admin) => {
    const result = await app.inject({ method: 'GET', url: `${projectUrl(projectId)}/setup`, headers });
    expect(result.statusCode, result.body).toBe(200);
    return result.json();
  };
  const expected = ({ revision: expectedRevision, declaration, templateId }: { revision: number; declaration: string; templateId: string }) =>
    ({ expectedRevision, declaration, templateId });
  const setupCommand = (projectId: string, action: 'draft' | 'confirm' | 'template-version', payload: object, headers = admin, idem: Record<string, string> = key()) =>
    app.inject({ method: action === 'draft' ? 'PUT' : 'POST', url: `${projectUrl(projectId)}/setup/${action}`, headers: { ...headers, ...idem }, payload });
  const selectNeeds = (version: number, family: string, ids: string[], extra: object[] = []) => {
    const { digest: _digest, ...body } = release(version, family);
    body.compiled.template.setup_needs = [
      ...body.compiled.template.setup_needs.filter((need: { id: string }) => ids.includes(need.id)), ...extra,
    ];
    return { ...body, digest: jcsSha256(body) };
  };

  it('REQ-E08 offers published versions to the Admin and PM and renders different setup tabs', async () => {
    const first = await waiting(selectNeeds(1, 'setup-tabs-first', ['procedure_document']));
    const second = await waiting(selectNeeds(1, 'setup-tabs-second', ['accepted_letter', 'reviewer_role']));
    expect((await makeProject(first)).statusCode).toBe(400);
    await publish(first);
    await publish(second);
    for (const [headers, templateId, tabs] of [[admin, first, ['document']], [pm, second, ['role', 'accepted_document']]] as const) {
      const list = await app.inject({ method: 'GET', url: '/api/v1/templates?view=offerable', headers });
      expect(list.json().items).toEqual(expect.arrayContaining([expect.objectContaining({ id: templateId })]));
      const project = await makeProject(templateId, headers);
      expect(project.statusCode, project.body).toBe(201);
      expect(project.json()).toMatchObject({ templateId, studioV4: true });
      const setup = await getSetup(project.json().id, headers);
      expect(setup.current.definition.tabs.map(({ id }: { id: string }) => id)).toEqual(tabs);
    }
  });

  it('REQ-E07 REQ-E09 saves attributed values, confirms a complete library and carries compatible fields to a newer version', async () => {
    const family = 'setup-carry';
    const v1 = await waiting(selectNeeds(1, family, ['procedure_document', 'limit_rule', 'reviewer_role']));
    await publish(v1);
    const project = await makeProject(v1);
    expect(project.statusCode, project.body).toBe(201);
    const id = project.json().id;
    const initial = await getSetup(id);
    expect((await setupCommand(id, 'confirm', expected(initial))).statusCode).toBe(400);
    const doc = { name: 'Procedure.md', sections: [{ number: '1.2', text: 'Fixture procedure.' }] };
    const entries = { procedure_document: doc, limit_rule: { document: doc, section_or_clause: '1.2' }, reviewer_role: 'Review officer' };
    const attempt = { ...expected(initial), entries };
    const idem = key();
    expect((await setupCommand(id, 'draft', attempt, admin, {})).statusCode).toBe(400);
    expect((await setupCommand(id, 'draft', attempt, pm)).statusCode).toBe(404);
    const saved = await setupCommand(id, 'draft', attempt, admin, idem);
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await setupCommand(id, 'draft', attempt, admin, idem)).json()).toEqual(saved.json());
    expect((await setupCommand(id, 'draft', { ...attempt, entries: {} }, admin, idem)).statusCode).toBe(422);
    expect((await setupCommand(id, 'draft', attempt)).statusCode).toBe(409);
    const draft = await getSetup(id);
    expect(draft.entries.procedure_document).toMatchObject({ value: doc, by: adminId, name: 'Fixture ADMIN' });
    const confirmation = await setupCommand(id, 'confirm', expected(draft));
    expect(confirmation.statusCode, confirmation.body).toBe(200);
    const confirmed = await getSetup(id);
    expect(confirmed.confirmed).toMatchObject({ by: 'Fixture ADMIN', templateVersion: 1, at: expect.any(String) });
    expect((await setupCommand(id, 'confirm', expected(confirmed))).json().revision).toBe(confirmed.revision);
    const changedRole = { ...fixture.compiled.template.setup_needs.find((need: { id: string }) => need.id === 'reviewer_role'), kind: 'value', value_kind: 'short_text' };
    const successor = selectNeeds(2, family, ['procedure_document', 'limit_rule', 'limit_amount'], [changedRole]);
    const v2 = await waiting(successor);
    await publish(v2);
    const setRetired = (seq: number, retired: boolean) => app.inject({
      method: 'POST', url: `${intake}/${successor.release.id}/fit-status`, headers: { ...peer, ...key() },
      payload: { seq, retired, release_digest: successor.digest, fitted: [], later_covered: [] },
    });
    expect((await setRetired(1, true)).statusCode).toBe(201);
    expect((await getSetup(id)).successors).toEqual([]);
    expect((await setupCommand(id, 'template-version', { ...expected(confirmed), toTemplateId: v2 })).statusCode).toBe(409);
    expect((await setRetired(2, false)).statusCode).toBe(201);
    expect((await getSetup(id)).successors).toEqual([{ templateId: v2, version: 2 }]);
    const move = await setupCommand(id, 'template-version', { ...expected(confirmed), toTemplateId: v2 });
    expect(move.statusCode, move.body).toBe(200);
    const next = await getSetup(id);
    expect(next).toMatchObject({ confirmed: null, templateId: v2, needsSetup: ['limit_amount', 'reviewer_role'] });
    expect(next.entries).toEqual({ procedure_document: confirmed.entries.procedure_document, limit_rule: confirmed.entries.limit_rule });
    expect(await db.v4ProjectSetupRevision.count({ where: { projectId: id, confirmed: true, templateId: v1 } })).toBe(1);
    await expect(db.v4ProjectSetupRevision.deleteMany({ where: { projectId: id } })).rejects.toThrow(/append-only/);
  });

  it('REQ-E09 confirms zero needs under the owning PM', async () => {
    const templateId = await waiting(release(1, 'empty-confirm-fixture', true));
    await publish(templateId);
    const project = await makeProject(templateId, pm);
    expect(project.statusCode, project.body).toBe(201);
    const id = project.json().id;
    const empty = await getSetup(id, pm);
    expect(empty.current).toBeNull();
    const confirmation = await setupCommand(id, 'confirm', expected(empty), pm);
    expect(confirmation.statusCode, confirmation.body).toBe(200);
    expect(confirmation.json().confirmed).toMatchObject({ by: 'Fixture PM', templateVersion: 1 });
  });

  it.each(['ADMIN', 'PM'] as const)('REQ-E13 adds a person and assigns a ready task as %s under their name', async (role) => {
    await db.client.update({ where: { id: clientId }, data: { settings: withForge({}, { newFlow: true, candidateSignIn: 'OFFLINE' }) } });
    const { user, headers } = await actor(role);
    const session = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers });
    expect(session.json().user).toMatchObject({ name: user.name, workspaceName: 'I3 fixture', roles: [role] });
    const otherPm = (await actor('PM')).headers;
    const reviewer = (await actor('REVIEWER')).headers;
    const family = `assignment-fixture-${role.toLowerCase()}`;
    const templateId = await waiting(release(1, family, true));
    const nextTemplateId = await waiting(release(2, family, true));
    await publish(templateId);
    const made = await makeProject(templateId, headers);
    expect(made.statusCode, made.body).toBe(201);
    const id = made.json().id as string;
    await publish(nextTemplateId);
    await db.project.update({ where: { id }, data: { status: 'READY_FOR_STAFFING' } });
    const task = await db.taskInstance.create({ data: { clientId, projectId: id, taskType: 'AUTHORING', status: 'CREATED' } });
    const profile = { projectId: id, firstName: 'Fixture', lastName: 'Expert', email: `${randomUUID()}@example.test`, role: 'SME' };
    const add = (from = headers, once = key()) => app.inject({ method: 'POST', url: '/api/v1/sourcing/people', headers: { ...from, ...once }, payload: profile });
    expect((await add(reviewer)).statusCode).toBe(401); // C4 excludes Reviewer from console sessions.
    expect((await add(otherPm)).statusCode).toBe(404);
    const addKey = key();
    const added = await add(headers, addKey);
    expect(added.statusCode, added.body).toBe(201);
    expect((await add(headers, addKey)).json()).toEqual(added.json());
    const personId = added.json().id as string;
    expect(added.json()).toMatchObject({ submittedBy: user.name, projectId: id, role: 'SME' });
    const assign = (from = headers, once = key()) => app.inject({
      method: 'POST', url: `${projectUrl(id)}/assignments/direct`, headers: { ...from, ...once },
      payload: { sourcedPersonId: personId, taskId: task.id },
    });
    const readiness = async () => {
      const response = await app.inject({ method: 'GET', url: `${projectUrl(id)}/assignable`, headers });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().readiness;
    };
    expect((await assign(reviewer)).statusCode).toBe(401);
    expect((await assign(otherPm)).statusCode).toBe(404);
    expect(await readiness()).toMatchObject({ setupReady: false, screenReady: true });
    const blocked = await assign();
    expect(blocked.statusCode, blocked.body).toBe(409);
    expect(blocked.json().message).toMatch(/Confirm Project Setup/);
    const initialConfirmation = await setupCommand(id, 'confirm', expected(await getSetup(id, headers)), headers);
    expect(initialConfirmation.statusCode, initialConfirmation.body).toBe(200);
    expect(await readiness()).toEqual({ setupReady: true, screenReady: true, reason: null });
    const move = await setupCommand(id, 'template-version', { ...expected(await getSetup(id, headers)), toTemplateId: nextTemplateId }, headers);
    expect(move.statusCode, move.body).toBe(200);
    expect(await readiness()).toMatchObject({ setupReady: false, screenReady: true });
    expect((await assign()).statusCode).toBe(409);
    expect(await db.taskInstance.findUnique({ where: { id: task.id } })).toMatchObject({ status: 'CREATED', assignedToId: null });
    const confirmation = await setupCommand(id, 'confirm', expected(await getSetup(id, headers)), headers);
    expect(confirmation.statusCode, confirmation.body).toBe(200);
    const assignKey = key();
    const assigned = await assign(headers, assignKey);
    expect(assigned.statusCode, assigned.body).toBe(200);
    expect(assigned.json()).toMatchObject({ taskId: task.id, status: 'ASSIGNED', sourcedPersonId: personId });
    expect((await assign(headers, assignKey)).json()).toEqual(assigned.json());
    expect(await db.sourcedPerson.findUnique({ where: { id: personId } })).toMatchObject({ submittedById: user.id, assignedById: user.id });
    for (const [entityId, action] of [[personId, 'sourcing.person_added'], [task.id, 'task.issued']]) {
      expect(await db.auditEvent.findMany({ where: { entityId, action } })).toMatchObject([
        { actorId: user.id, actorName: user.name, actorRole: role === 'ADMIN' ? 'authoring_admin' : 'pm' },
      ]);
    }
  });

  it('REQ-E10 REQ-E11 REQ-E12 saves only permitted wording and delivers it only to the matching SME project', async () => {
    const templateId = await waiting(release(1, 'project-wording-fixture'));
    await publish(templateId);
    const first = (await makeProject(templateId)).json().id as string;
    const other = (await makeProject(templateId)).json().id as string;
    const url = `${projectUrl(first)}/screen-wording/sme_task`;
    const initial = (await app.inject({ method: 'GET', url, headers: admin })).json();
    const wording = { ...initial.wording, fields: [{ field: 'notes', label: 'Bank notes', help: 'Read the reference.', help_steps: ['Read', 'Record'], examples: ['Example'], placeholder: 'Enter a note' }] };
    const put = (words: object, expectedRevision = 0) => app.inject({ method: 'PUT', url, headers: { ...admin, ...key() }, payload: { wording: words, expectedRevision } });
    for (const extra of [{ tabs: [] }, { steps: [] }, { scoring: {} }]) {
      expect((await put({ ...wording, ...extra })).statusCode).toBe(400);
    }
    for (const extra of [{ kind: 'number' }, { required: false }, { order: 3 }, { tab: 'understand' }, { field: 'extra_field' }]) {
      expect((await put({ ...wording, fields: [{ ...wording.fields[0], ...extra }] })).statusCode).toBe(400);
    }
    expect((await put({ ...wording, project: { id: other } })).statusCode).toBe(400);
    const saved = await put(wording);
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await put(wording)).statusCode).toBe(409);
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Fixture SME', identityStatus: 'VERIFIED' } });
    const candidate = await db.candidate.create({ data: { clientId, smeUserId: sme.id, country: 'US' } });
    const { token } = await createCandidateSession(db, { clientId, smeUserId: sme.id, ttlHours: 1 });
    for (const projectId of [first, other]) {
      await db.projectAssignment.create({ data: { clientId, projectId, candidateId: candidate.id } });
      const task = await db.taskInstance.create({ data: { clientId, projectId, taskType: 'AUTHORING', assignedToId: candidate.id, status: 'ASSIGNED' } });
      const result = await app.inject({ method: 'GET', url: `/api/v1/me/tasks/${task.id}`, headers: { cookie: `${CANDIDATE_SESSION_COOKIE}=${token}` } });
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json().screen.wording.fields).toEqual(projectId === first ? wording.fields : []);
    }
  });

  it('REQ-E02 REQ-E03 stores independently versioned defaults inside Publish', async () => {
    const id = await waiting(release(1, 'default-screen-fixture'));
    expect((await read(id)).statusCode).toBe(404);
    await publish(id);
    for (const screen of ['sme_task', 'project_setup']) {
      const response = await read(id, screen);
      expect(response.statusCode, response.body).toBe(200);
      const result = response.json();
      expect(result.fit).toEqual([]);
      expect(result.current.definition).toMatchObject({ screen, version: 1, default: true });
      expect(result.current.definition.approved).toBeUndefined();
    }
    expect(await db.studioV4ScreenRevision.count({ where: { templateId: id } })).toBe(2);
    const otherClient = await db.client.create({ data: { name: 'Other fixture client' } });
    const other = (await actor('ADMIN', otherClient.id)).headers;
    expect((await read(id, undefined, other)).statusCode).toBe(404);
    expect((await approve(id, { expectedVersion: 1, expectedDraft: null }, other)).statusCode).toBe(404);
    const response = await approve(id, { expectedVersion: 1, expectedDraft: null });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().definition).toMatchObject({
      version: 2, approved: { by: { name: 'Fixture ADMIN', email: expect.stringMatching(/@example\.test$/) } },
    });
    expect((await read(id, 'project_setup')).json().current.definition.version).toBe(1);
    await expect(db.studioV4ScreenRevision.deleteMany({ where: { templateId: id } })).rejects.toThrow(/append-only/);
    expect(await db.studioV4ScreenRevision.count({ where: { templateId: id } })).toBe(3);
  });

  it('REQ-E03 REQ-E05 leaves zero setup needs without a stored Project Setup definition', async () => {
    const id = await waiting(release(1, 'empty-setup-fixture', true));
    await publish(id);
    const response = await read(id, 'project_setup');
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ current: null, draft: null, fit: [] });
    expect(await db.studioV4ScreenRevision.count({ where: { templateId: id } })).toBe(1);
    const project = await db.project.create({ data: { clientId, ownerId: adminId, templateId: id, templateVersion: 1, name: 'Empty setup fixture' } });
    const setup = await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}/setup`, headers: admin });
    expect(setup.statusCode, setup.body).toBe(200);
    expect(setup.json()).toMatchObject({ model: 'v4', current: null, fit: [] });
  });

  it('REQ-E04 saves and approves the exact preview with actor, replay and revision guards', async () => {
    const id = await waiting(release(1, 'approval-screen-fixture'));
    await publish(id);
    expect((await read(id, undefined, pm)).statusCode).toBe(403);
    const preview = (await read(id)).json().current.definition;
    const payload = { expectedVersion: 1, expectedDraft: null };
    expect((await approve(id, payload, pm)).statusCode).toBe(403);
    expect((await approve(id, payload, { ...admin, ...peer } as typeof admin)).statusCode).toBe(403);
    const changedTabs = preview.tabs.map((tab: { id: string; label: string }) =>
      tab.id === 'author' ? { ...tab, label: 'Enter details' } : tab);
    const draft = await app.inject({
      method: 'PUT', url: `${url(id)}/draft`, headers: { ...admin, ...key() },
      payload: { ...payload, fields: preview.fields, tabs: changedTabs },
    });
    expect(draft.statusCode, draft.body).toBe(200);
    expect((await approve(id, payload)).statusCode).toBe(409);
    const exact = { ...payload, expectedDraft: draft.json().revision as number };
    const idem = key();
    const accepted = await approve(id, exact, admin, idem);
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json().definition).toMatchObject({ tabs: changedTabs, default: false, version: 2 });
    const replay = await approve(id, exact, admin, idem);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toEqual(accepted.json());
    expect((await approve(id, payload, admin, idem)).statusCode).toBe(422);
    const active = { expectedVersion: 2, expectedDraft: null };
    const concurrent = await Promise.all([approve(id, active), approve(id, active)]);
    expect(concurrent.map((result) => result.statusCode).sort()).toEqual([200, 409]);
    expect(await db.auditEvent.count({ where: { entityId: id, action: 'template.screen_approved', actorId: adminId } })).toBe(2);
  });

  it('REQ-E03 backfills published templates idempotently without issuing a second receipt', async () => {
    const payload = release(1, 'backfill-screen-fixture');
    const id = await waiting(payload);
    const pin = await db.studioV4Release.findUniqueOrThrow({ where: { templateId: id } });
    const receipt = {
      schema_version: 'adi.utility.publish-receipt.v1',
      release: { id: pin.releaseId, digest: pin.digest }, authoring: { template_version_id: id },
      published: { by: { id: adminId, name: 'Fixture ADMIN' }, at: new Date().toISOString() },
    };
    await db.$transaction([
      db.template.update({ where: { id }, data: { status: 'PUBLISHED' } }),
      db.studioV4Publication.create({ data: { templateId: id, receipt } }),
    ]);
    expect(await db.studioV4ScreenRevision.count({ where: { templateId: id } })).toBe(0);
    for (let attempt = 0; attempt < 2; attempt++) await db.$transaction((tx) => storeDefaultScreens(tx, pin));
    expect(await db.studioV4ScreenRevision.count({ where: { templateId: id } })).toBe(2);
    expect((await db.studioV4Publication.findUniqueOrThrow({ where: { templateId: id } })).receipt).toEqual(receipt);
  });

  it('REQ-E13 waits for a usable published SME screen even when Project Setup is confirmed', async () => {
    const id = await waiting(release(1, 'assignment-screen-fixture', true));
    const pin = await db.studioV4Release.findUniqueOrThrow({ where: { templateId: id } });
    await db.$transaction([
      db.template.update({ where: { id }, data: { status: 'PUBLISHED' } }),
      db.studioV4Publication.create({ data: { templateId: id, receipt: {
        schema_version: 'adi.utility.publish-receipt.v1',
        release: { id: pin.releaseId, digest: pin.digest }, authoring: { template_version_id: id },
        published: { by: { id: adminId, name: 'Fixture ADMIN' }, at: new Date().toISOString() },
      } } }),
    ]);
    const result = await makeProject(id);
    expect(result.statusCode, result.body).toBe(201);
    const projectId = result.json().id as string;
    const confirmation = await setupCommand(projectId, 'confirm', expected(await getSetup(projectId)));
    expect(confirmation.statusCode, confirmation.body).toBe(200);
    const readReadiness = async () => {
      const response = await app.inject({ method: 'GET', url: `${projectUrl(projectId)}/assignable`, headers: admin });
      expect(response.statusCode, response.body).toBe(200);
      return response.json().readiness;
    };
    expect(await readReadiness()).toMatchObject({ setupReady: true, screenReady: false, reason: expect.stringMatching(/published SME task screen/) });
    await db.$transaction((tx) => storeDefaultScreens(tx, pin));
    expect(await readReadiness()).toEqual({ setupReady: true, screenReady: true, reason: null });
  });

  it('REQ-E05 REQ-E07 reads the same stored revision in both products and preserves entries after a move', async () => {
    const id = await waiting(release(1, 'product-screen-fixture'));
    await publish(id);
    const project = await db.project.create({ data: { clientId, ownerId: adminId, templateId: id, templateVersion: 1, name: 'Fixture project', status: 'IN_PROGRESS' } });
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Fixture SME', identityStatus: 'VERIFIED' } });
    const candidate = await db.candidate.create({ data: { clientId, smeUserId: sme.id, country: 'US' } });
    await db.projectAssignment.create({ data: { clientId, projectId: project.id, candidateId: candidate.id } });
    const { token } = await createCandidateSession(db, { clientId, smeUserId: sme.id, ttlHours: 1 });
    const headers = { cookie: `${CANDIDATE_SESSION_COOKIE}=${token}` };
    const task = await db.taskInstance.create({
      data: { clientId, projectId: project.id, taskType: 'AUTHORING', assignedToId: candidate.id, status: 'ASSIGNED' },
    });
    const taskUrl = `/api/v1/me/tasks/${task.id}`;
    const taskView = () => app.inject({ method: 'GET', url: taskUrl, headers });
    const setupView = await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}/setup`, headers: admin });
    expect(setupView.statusCode, setupView.body).toBe(200);
    expect(setupView.json().current).toEqual((await read(id, 'project_setup')).json().current);
    const initial = (await taskView()).json();
    const definition = (await read(id)).json().current.definition;
    expect(initial.screen.current.definition).toEqual(definition);

    const output = { notes: 'A saved fixture note.' };
    const save = (expectedRevision: number, values = output) => app.inject({
      method: 'PUT', url: taskUrl, headers: { ...headers, ...key() }, payload: { expectedRevision, output: values },
    });
    const saved = await save(initial.revision);
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await save(initial.revision)).statusCode).toBe(409);
    expect((await save(saved.json().revision, { ...output, ghost: true } as typeof output)).statusCode).toBe(422);
    const moved = definition.fields.map((field: { field: string }) =>
      field.field === 'notes' ? { ...field, tab: 'understand', order: 1 } : field);
    const draft = await app.inject({
      method: 'PUT', url: `${url(id)}/draft`, headers: { ...admin, ...key() },
      payload: { expectedVersion: 1, expectedDraft: null, fields: moved, tabs: definition.tabs },
    });
    expect(draft.statusCode, draft.body).toBe(200);
    const approved = await approve(id, { expectedVersion: 1, expectedDraft: draft.json().revision });
    expect(approved.statusCode, approved.body).toBe(200);
    const final = (await taskView()).json();
    expect(final.screen.current.definition).toEqual(approved.json().definition);
    expect(final.entries).toEqual(output);
    expect(final.revision).toBe(saved.json().revision);
  });

  it('REQ-E06 carries the earlier approval without a new stamp on an unchanged publication', async () => {
    const family = 'carry-screen-fixture';
    const prior = await waiting(release(1, family));
    await publish(prior);
    const approval = await approve(prior, { expectedVersion: 1, expectedDraft: null });
    expect(approval.statusCode, approval.body).toBe(200);

    const next = await waiting(release(2, family));
    await publish(next);
    const result = (await read(next)).json().current;
    expect(result.definition).toMatchObject({ template: { version: 2 }, version: 1, default: true });
    expect(result.definition.approved).toBeUndefined();
    expect(result.inherited).toEqual({ templateVersion: 1, screenVersion: 2, approval: approval.json().definition.approved });
    expect(result.review.every((field: { changed: boolean }) => !field.changed)).toBe(true);
    expect((await read(prior)).json().current.definition).toEqual(approval.json().definition);
  });
});
