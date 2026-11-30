import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import { MockGoogleVerifier } from '../src/candidate/google';
import { MockIdentityProvider } from '../src/candidate/identity-provider';
import { MemoryStorage } from '../src/candidate/storage';
import { MemoryEmailSender } from '../src/lib/email';
import { HashingEmbeddingProvider } from '../src/tasks/embeddings';
import { call, forgeKit } from './forge-helpers';
import { createUser, db, idem, login, resetDb, testConfig } from './helpers';
import { makeReady, publishV2Template } from './e021-fixtures';

/**
 * E-022 §3 (owner approved 30 Nov 2026): an edge case is content, not code. The SME's edge-case request goes straight to
 * Studio's inbox; Studio's new dataset version comes back through the API and is offered to the PM. Mocks only.
 */
const SECRET = 'test-mock-secret';
const STUDIO = 'http://127.0.0.1:8060';

describe('E-022: edge-case requests to Studio and dataset versions from Studio', () => {
  let app: FastifyInstance;
  const google = new MockGoogleVerifier(SECRET);
  let clientId: string;
  let admin: string;
  let pm: string;
  let serviceKey: string;
  const calls: { url: string; body: any; key: string | undefined }[] = [];
  let studioAnswer = { status: 201, body: { id: 'inbox-1', state: 'received' } as unknown };
  const fetchMock = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, body: init.body ? JSON.parse(init.body) : null, key: init.headers['Idempotency-Key'] ?? init.headers['idempotency-key'] });
    return { status: studioAnswer.status, text: async () => JSON.stringify(studioAnswer.body) };
  };
  const { source, signIn, assign, setFlow } = forgeKit(() => ({ app, pm, admin }), google);
  const post = (cookie: string, url: string, payload: object = {}) => call(app, 'POST', cookie, url, payload);
  const get = (cookie: string, url: string) => call(app, 'GET', cookie, url);
  const asStudio = (payload: object) => app.inject({ method: 'POST', url: '/api/v1/integrations/studio/dataset-versions', headers: { authorization: `Bearer ${serviceKey}`, ...idem() }, payload });

  beforeAll(async () => {
    app = await buildApp({
      config: testConfig({ ANVIL_CREDENTIAL_NOT_AFTER: new Date(Date.now() + 60 * 86_400_000).toISOString(), STUDIO_API_URL: STUDIO, STUDIO_TENANT_ID: '00000000-0000-4000-8000-0000000000aa', STUDIO_ACTOR_ID: '00000000-0000-4000-8000-0000000000bb' }),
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
    studioAnswer = { status: 201, body: { id: 'inbox-1', state: 'received' } };
    const { client } = await seed(db, { SEED_ADMIN_EMAIL: 'admin@test.local', SEED_ADMIN_PASSWORD: 'admin-password-123', TASKFLOW_PATH: '/none' });
    clientId = client.id;
    admin = await login(app, 'admin@test.local', 'admin-password-123');
    pm = await login(app, (await createUser(clientId, ['PM'])).email);
    serviceKey = (await post(admin, '/api-clients', { name: 'Studio (TEST)', kind: 'ANVIL' })).json().key;
    await setFlow(true);
  });
  afterAll(async () => app.close());

  async function smeOnV2Task() {
    const templateId = await publishV2Template(app, admin);
    const jd = (await post(pm, '/job-descriptions', { title: 'AML investigator (TEST)', responsibilities: 'Author TEST tasks.', skills: ['AML investigations'], wagePerTask: 40, wageCurrency: 'GBP', locationType: 'REMOTE' })).json();
    const created = await post(pm, '/projects', { authoringExperience: 'CLASSIC', reviewRoute: 'SME_PM', templateId, name: `TEST UC2 ${randomUUID().slice(0, 6)}`, taskMode: 'AUTHORING', distinctTarget: 2, maxPerExpert: 2, tptMinutes: 60, startDate: '2026-12-01', endDate: '2026-12-02', jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['GB'], required: true }] });
    const pid = created.json().id as string;
    await db.project.update({ where: { id: pid }, data: { authoringExperience: null } });
    expect((await post(pm, `/projects/${pid}/submit`)).statusCode).toBe(200);
    await makeReady(app, pm, pid);
    const task = (await db.taskInstance.findMany({ where: { projectId: pid } }))[0]!;
    const mail = `${randomUUID().slice(0, 8)}@gmail.test`;
    const s = await source(pid, 'SME', { email: mail });
    expect((await assign(pid, s.id, task.id)).statusCode).toBe(200);
    return { pid, taskId: task.id, sme: (await signIn(mail)).cookie };
  }

  it('receives Studio’s dataset versions: re-hashed, append-only, offered on Environment and data', async () => {
    const body = { case_ids: ['INV-101', 'INV-201', 'INV-301'], recipe: { id: 'uc2-recipe', version: 2 } };
    const envelope = { schema_version: 'adi.content.v1', content_type: 'dataset_version', id: 'uc2-cases', version: '2', sha256: jcsSha256(body), owner_app: 'studio', created_at: '2026-11-30T18:00:00Z', pins: [], body };
    expect((await asStudio({ ...envelope, content_type: 'dataset_case' })).statusCode).toBe(422);
    expect((await asStudio({ ...envelope, sha256: 'f'.repeat(64) })).json()).toMatchObject({ error: 'HASH_MISMATCH' });
    expect((await asStudio(envelope)).statusCode).toBe(201);
    expect((await asStudio(envelope)).json()).toMatchObject({ received: 'already' });
    const changed = { ...body, case_ids: ['INV-999'] };
    expect((await asStudio({ ...envelope, body: changed, sha256: jcsSha256(changed) })).statusCode).toBe(409);
    expect((await app.inject({ method: 'POST', url: '/api/v1/integrations/studio/dataset-versions', headers: { cookie: pm, ...idem() }, payload: envelope })).statusCode).toBe(403);

    const { pid } = await smeOnV2Task();
    const env = (await get(pm, `/projects/${pid}/setup/sections/environment`)).json();
    expect(env.datasets.map((d: { alias: string; version: number }) => `${d.alias} ${d.version}`)).toEqual(['uc2-cases 2', 'uc2-cases 1']);
  });

  it('an SME’s edge-case request goes straight to Studio’s inbox, once; the PM sees it and can send a failed one again', async () => {
    const { pid, taskId, sme } = await smeOnV2Task();
    const wanted = 'The duty officer rejects the urgent referral and the backup never acknowledges (TEST).';
    const r1 = await post(sme, `/me/tasks/${taskId}/edge-case-requests`, { wanted, example: 'route_urgent call 1 rejected, call 2 no answer' });
    expect(r1.statusCode, r1.body).toBe(201);
    expect(r1.json()).toMatchObject({ outcome: 'sent' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${STUDIO}/api/v1/inbox-items`);
    expect(calls[0]!.body).toMatchObject({ kind: 'edge_case_request', source: 'adi-forge', project_id: pid, summary: wanted, evidence: [{ request_id: r1.json().requestId, task: { id: taskId }, template: { id: 'AML-UC2-TEST' }, dataset: { alias: 'uc2-cases', version: 1 }, project: { id: pid }, wanted, raised_by_role: 'sme' }] });
    expect(calls[0]!.key).toBe(r1.json().requestId);
    // The same request again is not sent twice.
    expect((await post(sme, `/me/tasks/${taskId}/edge-case-requests`, { wanted, example: 'route_urgent call 1 rejected, call 2 no answer' })).json()).toMatchObject({ repeated: true });
    expect(calls).toHaveLength(1);

    studioAnswer = { status: 503, body: { error: { code: 'DOWN', message: 'Studio is restarting' } } };
    const r2 = await post(sme, `/me/tasks/${taskId}/edge-case-requests`, { wanted: 'A second test case: H02 times out and the receipt is unknown (TEST).' });
    expect(r2.json()).toMatchObject({ outcome: 'failed' });
    const list = (await get(pm, `/projects/${pid}/edge-case-requests`)).json();
    expect(list.items.map((i: { outcome: string; canResend: boolean }) => [i.outcome, i.canResend])).toEqual([['failed', true], ['sent', false]]);

    studioAnswer = { status: 201, body: { id: 'inbox-2', state: 'received' } };
    const failed = list.items[0];
    const again = await post(pm, `/projects/${pid}/edge-case-requests/${failed.id}/resend`, {});
    expect(again.statusCode, again.body).toBe(201);
    expect((await post(pm, `/projects/${pid}/edge-case-requests/${failed.id}/resend`, {})).statusCode).toBe(409);
    const after = (await get(pm, `/projects/${pid}/edge-case-requests`)).json();
    expect(after.items.filter((i: { outcome: string }) => i.outcome === 'sent')).toHaveLength(2);
    // Every attempt is kept (append-only).
    expect(await db.edgeCaseRequest.count({ where: { projectId: pid } })).toBe(3);
  });
});
