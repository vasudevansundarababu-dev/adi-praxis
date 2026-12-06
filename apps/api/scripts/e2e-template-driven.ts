import { randomUUID } from 'node:crypto';
import { seed } from '../prisma/seed';
import { buildApp } from '../src/app';
import { hashPassword } from '../src/auth/password';
import { MockGoogleVerifier } from '../src/candidate/google';
import { MockIdentityProvider } from '../src/candidate/identity-provider';
import { MemoryStorage } from '../src/candidate/storage';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { MemoryEmailSender } from '../src/lib/email';
import { HashingEmbeddingProvider } from '../src/tasks/embeddings';
import { makeReady, uc2Pack, uc2Profile } from '../test/e021-fixtures';

/**
 * E-021 fixture for the end-to-end run (e2e database only; TEST content, synthetic). The real API runs in-process with
 * mock sign-in; nothing reaches a live service.
 *   console          its own client (new flow on): an Admin uploads and publishes a TEST template with sections by kind;
 *                    a PM creates two TEST projects on it, one set up (Next Bank US confirmed, environment and dataset
 *                    bound, SOPs approved, library revision published) and one not. Prints { pm, ready, notReady }.
 *   sme <smeUserId> <ready|not-ready>
 *                    the default client (the SME app's): the same kind of template and a TEST project, set up or not,
 *                    with one task in progress for that SME. Prints { taskId, projectId }.
 */
const url = process.env.E2E_DATABASE_URL ?? 'postgresql://praxis:praxis@localhost:5442/praxis_e2e';
if (!/e2e/.test(new URL(url).pathname)) throw new Error('e2e-template-driven only runs against an e2e database');
const db = createDb(url);
const SECRET = 'e2e-template-driven-secret';
const tag = randomUUID().slice(0, 8);
const [mode, smeUserId, readiness] = process.argv.slice(2);

async function appFor(clientId: string) {
  const config = loadConfig({ ...process.env, NODE_ENV: 'test', DATABASE_URL: url, REDIS_URL: process.env.E2E_REDIS_URL ?? 'redis://localhost:6389/7', LOGIN_RATE_LIMIT_PER_MINUTE: '1000', TEMPLATE_EDITING_ENABLED: 'true' });
  return buildApp({ config, db, pingRedis: async () => true, google: new MockGoogleVerifier(SECRET), identity: new MockIdentityProvider(SECRET, 'http://candidate.test'), resolveClientId: async () => clientId, storage: new MemoryStorage(), email: new MemoryEmailSender(), embeddings: new HashingEmbeddingProvider() });
}
type App = Awaited<ReturnType<typeof appFor>>;
async function login(app: App, email: string, password: string) {
  const res = await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email, password } });
  if (res.statusCode !== 200) throw new Error(`login ${email} → ${res.statusCode}: ${res.body}`);
  return res.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
}
async function call(app: App, cookie: string, method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) {
  const res = await app.inject({ method, url: `/api/v1${path}`, headers: { cookie, ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }) }, ...(payload ? { payload } : {}) });
  if (res.statusCode >= 300) throw new Error(`${method} ${path} → ${res.statusCode}: ${res.body}`);
  return res.json();
}
/** Uploads and publishes a TEST template with sections by kind under its own form id; returns its id. */
async function template(app: App, admin: string) {
  const profileId = `e2e-uc2-${tag}`;
  const up = await call(app, admin, 'POST', '/template-profiles', uc2Pack(uc2Profile({ profileId, catalogWorkflowName: `TEST Escalated AML Investigation ${tag}` })));
  await call(app, admin, 'POST', `/templates/${up.createdTemplateId}/publish`);
  return up.createdTemplateId as string;
}

try {
  if (mode === 'console') {
    const PASSWORD = 'e2e-template-driven-password';
    const { client } = await seed(db, { SEED_CLIENT_NAME: `E2E template-driven ${tag}`, SEED_ADMIN_EMAIL: `admin.template-driven.${tag}@e2e.local`, SEED_ADMIN_PASSWORD: PASSWORD, TASKFLOW_PATH: '/none' });
    const pmEmail = `pm.template-driven.${tag}@e2e.local`;
    await db.user.create({ data: { clientId: client.id, email: pmEmail, name: 'Priya Menon', roles: ['PM'], passwordHash: await hashPassword(PASSWORD) } });
    const app = await appFor(client.id);
    const admin = await login(app, `admin.template-driven.${tag}@e2e.local`, PASSWORD);
    const pm = await login(app, pmEmail, PASSWORD);
    await call(app, admin, 'PUT', '/admin/forge-settings', { newFlow: true });
    const templateId = await template(app, admin);
    const jd = await call(app, pm, 'POST', '/job-descriptions', { title: 'AML investigator (TEST)', responsibilities: 'Author TEST investigation tasks.', skills: ['AML investigations'], wagePerTask: 40, wageCurrency: 'GBP', locationType: 'REMOTE' });
    const project = async (name: string) => {
      const p = await call(app, pm, 'POST', '/projects', { authoringExperience: 'CLASSIC', reviewRoute: 'SME_PM', templateId, name, taskMode: 'AUTHORING', distinctTarget: 2, maxPerExpert: 2, tptMinutes: 60, startDate: '2026-12-01', endDate: '2026-12-02', jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['GB'], required: true }] });
      await db.project.update({ where: { id: p.id }, data: { testOnly: true } });
      await call(app, pm, 'POST', `/projects/${p.id}/submit`);
      return p.id as string;
    };
    const ready = await project(`TEST UC2 set up ${tag}`);
    await makeReady(app, pm, ready, undefined, db);
    const notReady = await project(`TEST UC2 not set up ${tag}`);
    console.log(JSON.stringify({ pm: { email: pmEmail, password: PASSWORD }, ready, notReady }));
  } else if (mode === 'sme' && smeUserId && (readiness === 'ready' || readiness === 'not-ready')) {
    const client = await db.client.findFirstOrThrow({ orderBy: { createdAt: 'asc' } });
    const user = await db.smeUser.findFirstOrThrow({ where: { id: smeUserId, clientId: client.id } });
    const app = await appFor(client.id);
    const admin = await login(app, 'admin@e2e.local', 'e2e-admin-password');
    const pm = await login(app, 'pm@e2e.local', 'e2e-pm-password');
    const owner = await db.user.findFirstOrThrow({ where: { clientId: client.id, email: 'pm@e2e.local' } });
    const templateId = await template(app, admin);
    const t = await db.template.findUniqueOrThrow({ where: { id: templateId } });
    const project = await db.project.create({ data: { clientId: client.id, ownerId: owner.id, templateId, templateVersion: t.version, name: `TEST UC2 SME ${readiness} ${tag}`, status: 'IN_PROGRESS', reviewRoute: 'SME_PM', authoringExperience: 'BOTH', testOnly: true } });
    if (readiness === 'ready') await makeReady(app, pm, project.id, undefined, db);
    const candidate = await db.candidate.upsert({ where: { smeUserId: user.id }, create: { clientId: client.id, smeUserId: user.id, specialties: [], jurisdictions: [], skills: [] }, update: {} });
    const task = await db.taskInstance.create({ data: { clientId: client.id, projectId: project.id, taskType: 'AUTHORING', assignedToId: candidate.id, assignedAt: new Date(), status: 'IN_PROGRESS' } });
    console.log(JSON.stringify({ taskId: task.id, projectId: project.id }));
  } else {
    throw new Error('usage: e2e-template-driven console | sme <smeUserId> <ready|not-ready>');
  }
} finally {
  await db.$disconnect();
}
