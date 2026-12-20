import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { jcsSha256 } from '../src/anvil/jcs';
import type { EnvironmentReader } from '../src/anvil/studio-environment';
import type { StudioClient } from '../src/anvil/studio-client';
import { createCandidateSession, createInternalSession, CANDIDATE_SESSION_COOKIE, CONSOLE_OIDC_COOKIE } from '../src/auth/sessions';
import { MockV4Assistant } from '../src/benchmark-v3/v4-assistant';
import { MemoryStorage } from '../src/candidate/storage';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { withForge } from '../src/forge/settings';
import { sha256 } from '../src/lib/crypto';

/**
 * 20 Dec 2026 (owner): Admin → Rule libraries, end to end through the product's own routes, on a disposable scratch
 * database (never the pilot's). An Admin creates a library, imports the library, requirements and fact catalog files,
 * approves, excludes with a reason and publishes; two projects name it in Setup; an SME associates its rules; the
 * export carries the named revision; and a project's own imported library moves into a record with nothing copied.
 * The template and library are test inputs read from files; product code names none of them.
 */
const fixture = JSON.parse(readFileSync(new URL('../../../contracts/studio-shared/fixtures/shared/release-handoff/valid/valid.json', import.meta.url), 'utf8'));
const LIB_DIR = process.env.AUTHORING_SETUP_SME_LIBRARY_DIR ?? '';
const TEMPLATE_FILE = process.env.AUTHORING_SETUP_SME_TEMPLATE ?? '';
const SOP_FILE = process.env.AUTHORING_SETUP_SME_SOP ?? '';
const OUT = process.env.AUTHORING_SETUP_SME_OUT ?? '';
const EXPORT_OUT = process.env.AUTHORING_SETUP_SME_EXPORT_OUT ?? '';
const clientId = randomUUID();
const tenant = randomUUID();
const credential = 'studio-v4-release-' + 'e'.repeat(64);
const gymCredential = 'c4-anvil-export-' + 'a'.repeat(64);
const gymWorkspace = 'fixture-workspace';
const issuer = 'http://127.0.0.1:8280/realms/adi-v3-build';
const origin = 'http://authoring.localhost:19102';
const env = {
  NODE_ENV: 'test', APP_ENV: 'local', CONSOLE_AUTH_MODE: 'oidc',
  // Config literals only, to pass the build's isolation check: the app is given the scratch database below and never
  // connects with these (no Redis, no pilot database).
  DATABASE_URL: 'postgresql://fixture@127.0.0.1:55442/praxis_authoring_v3_build', REDIS_URL: 'redis://127.0.0.1:56389', API_PORT: '19142', OIDC_ISSUER: issuer,
  OIDC_CLIENT_ID: 'authoring-build', OIDC_CLIENT_SECRET: 'fixture', OIDC_CONSOLE_ORIGIN: origin,
  STUDIO_RELEASE_PEER_SHA256: sha256(credential), STUDIO_RELEASE_PEER_CLIENT_ID: clientId, STUDIO_TENANT_ID: tenant,
  // The RL Gym's trusted link (send-backs); no RL Gym address, so nothing is delivered anywhere.
  C4_ANVIL_EXPORT_PEER_SHA256: sha256(gymCredential), C4_ANVIL_EXPORT_PEER_CLIENT_ID: clientId, RLGYM_WORKSPACE: gymWorkspace,
};
const target = new URL(process.env.AUTHORING_SETUP_SME_SCRATCH_URL ?? 'postgresql://x@127.0.0.1:1/missing');
if (target.hostname !== '127.0.0.1' || ['5432', '5442', '5542', '55432', '55441', '55442', '55443'].includes(target.port) || !/^\/scratch_authoring_[a-f0-9]+$/.test(target.pathname)) {
  throw new Error('Use a disposable scratch database on an isolated loopback port.');
}
const config = loadConfig(env);
const db = createDb(target.toString());
const key = () => ({ 'idempotency-key': randomUUID() });
const j = (f: string) => JSON.parse(readFileSync(`${LIB_DIR}/${f}`, 'utf8'));

const storage = new MemoryStorage();
const studioSent: { body: Record<string, unknown>; key: string }[] = [];
const fakeStudio = { sendInboxItem: async (body: Record<string, unknown>, idem: string) => { studioSent.push({ body, key: idem }); return { ok: true, httpStatus: 202, data: { id: `inb-${String(studioSent.length).padStart(4, '0')}` } }; } } as unknown as StudioClient;
const environments: EnvironmentReader = { tools: async () => ({ ok: true, tools: ['application.read', 'document.read', 'policy.read', 'case.note', 'decision.record'] }) };

let app: FastifyInstance;
let templateId: string;
let template: Record<string, unknown>;
const evidence: Record<string, unknown> = {};

async function consoleUser(roles: ('ADMIN' | 'PM')[], name: string) {
  const user = await db.user.create({ data: { clientId, name, email: `${randomUUID()}@example.test`, roles, passwordHash: 'fixture' } });
  const { token } = await createInternalSession(db, { clientId, userId: user.id, ttlHours: 1, oidc: { issuer, clientId: 'authoring-build', sid: randomUUID() } });
  return { user, headers: { cookie: `${CONSOLE_OIDC_COOKIE}=${token}`, origin } };
}
let admin: Awaited<ReturnType<typeof consoleUser>>;
let pm: Awaited<ReturnType<typeof consoleUser>>;
const call = (who: { headers: Record<string, string> }, method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  app.inject({ method, url: `/api/v1${url}`, headers: { ...who.headers, ...(method === 'GET' ? {} : key()) }, ...(payload === undefined ? {} : { payload: payload as object }) });

function multipart(name: string, buf: Buffer) {
  const boundary = `----sme${randomUUID()}`;
  return { boundary, payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\n`), buf, Buffer.from(`\r\n--${boundary}--\r\n`)]) };
}

beforeAll(async () => {
  if (!existsSync(`${LIB_DIR}/nb-us-kyc-aml.policy-library.draft.json`) || !existsSync(TEMPLATE_FILE) || !existsSync(SOP_FILE)) throw new Error('Set the library, template and SOP test inputs.');
  await db.client.create({ data: { id: clientId, name: `Rule libraries fixture ${clientId}`, settings: withForge({}, { newFlow: true, candidateSignIn: 'OFFLINE' }) } });
  admin = await consoleUser(['ADMIN'], 'Fixture Admin');
  pm = await consoleUser(['PM'], 'Fixture PM');
  app = await buildApp({
    config, db, logger: process.env.DEBUG_LOG === '1', pingRedis: async () => true, storage,
    selectionGate: { check: async () => ({ ok: true, enrollmentId: null, snapshot: {} }) },
    v4Assistant: new MockV4Assistant(), environmentReader: environments, toolRequestStudio: fakeStudio,
  });
  await app.ready();
  const { digest: _d, ...body } = structuredClone(fixture);
  template = JSON.parse(readFileSync(TEMPLATE_FILE, 'utf8'));
  body.release.id = randomUUID();
  body.release.tenant = tenant;
  body.template = { key: (template.template as { key: string }).key, version: (template.template as { version: number }).version };
  body.compiled.template = template;
  // Studio's compiled rules projection of the template (release-handoff.v1: rules are compiled from the template).
  const members = ['name', 'needs_first', 'applies_to', 'mandatory', 'finishing', 'result_kind', 'parts', 'rule_refs'];
  body.compiled.rules = {
    steps: (template.steps as Record<string, unknown>[]).map((st) => Object.fromEntries(members.filter((m) => m in st).map((m) => [m, st[m]]))),
    decisions: template.decisions, reviews: template.reviews, safety_gates: template.safety_gates,
  };
  const intake = await app.inject({ method: 'POST', url: '/api/v1/integrations/studio/v4-releases', headers: { authorization: `Bearer ${credential}`, ...key() }, payload: { ...body, digest: jcsSha256(body) } });
  expect(intake.statusCode, intake.body).toBe(201);
  templateId = intake.json().template_version_id;
  expect((await call(admin, 'POST', `/templates/${templateId}/publish`)).statusCode).toBe(200);
}, 120_000);
afterAll(async () => {
  if (OUT) writeFileSync(OUT, JSON.stringify(evidence, null, 1));
  await app?.close();
  await db.$disconnect();
});


const files = () => ({ library: j('nb-us-kyc-aml.policy-library.draft.json'), requirements: j('nb-us-kyc-aml.requirements.draft.json'), factCatalog: j('nb-us-kyc-aml.fact-catalog.draft.json') });
type Shown = { versionId: string; version: number; contentHash: string; importId: string | null };
const strip = ({ importId: _i, ...d }: Shown) => d;
let library: { id: string; name: string };
let firstRevision: { revision: number; sha256: string; rules: number };
const projects: { id: string; name: string }[] = [];
const steps = () => (template.steps as { name: string }[]).map((s) => s.name);

/** Approve every draft the screen shows, then publish; the rules the export refuses are excluded with a reason first. */
async function approveAndPublish(base: string, exclude: (ruleId: string, ruleKey: string) => Promise<void>) {
  const view = (await call(admin, 'GET', base === 'record' ? `/rule-libraries/${library.id}` : base)).json();
  const v = base === 'record' ? view.view : view;
  const shown: Shown[] = v.rules.flatMap((r: { draftVersions: Shown[] }) => r.draftVersions);
  const approvals = base === 'record' ? `/rule-libraries/${library.id}/approvals` : `${base}/approvals`;
  const approved: string[] = [];
  for (const importId of new Set(shown.map((s) => s.importId!))) {
    const mine = shown.filter((s) => s.importId === importId);
    for (let i = 0; i < mine.length; i += 300) {
      const r = await call(admin, 'POST', approvals, { importId, versions: mine.slice(i, i + 300).map(strip) });
      expect(r.statusCode, r.body.slice(0, 400)).toBe(200);
      approved.push(...r.json().approved);
    }
  }
  const publications = base === 'record' ? `/rule-libraries/${library.id}/publications` : `${base}/publications`;
  let published = await call(admin, 'POST', publications, {});
  const excluded: string[] = [];
  if (published.statusCode === 422) {
    const problems: string[] = published.json().details?.problems ?? [];
    for (const k of [...new Set(problems.map((p) => p.split(/[ :]/)[0]!))]) {
      const scope = base === 'record' ? library.id : base.split('/')[2]!;
      const rule = await db.policyRule.findFirst({ where: { projectId: scope === library?.id ? (await db.ruleLibrary.findUniqueOrThrow({ where: { id: library.id } })).scopeId : scope, ruleKey: k } });
      if (!rule) continue;
      await exclude(rule.id, k);
      excluded.push(k);
    }
    published = await call(admin, 'POST', publications, {});
  }
  expect(published.statusCode, published.body.slice(0, 800)).toBe(201);
  return { approved: approved.length, excluded, published: published.json() };
}

/** A project on the published template, its Setup filled and saved (not confirmed), naming the given library. */
async function setupNaming(name: string, lib: Record<string, unknown>, existing?: { id: string; name: string }) {
  const project = existing ?? await db.project.create({ data: { clientId, ownerId: pm.user.id, templateId, templateVersion: 1, name, status: 'IN_PROGRESS' } });
  const { boundary, payload } = multipart(basename(SOP_FILE), readFileSync(SOP_FILE));
  const up = await app.inject({ method: 'POST', url: `/api/v1/projects/${project.id}/setup/documents`, headers: { ...pm.headers, ...key(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
  expect(up.statusCode, up.body).toBe(201);
  const doc = { id: 'sop-0001', kind: 'sop', note: '', ...up.json().document };
  const stepContent = Object.fromEntries(steps().map((s) => [s, { sop: [], notInSop: true, findingValues: ['Met', 'Not met', 'Not applicable'], values: [], meaning: `What ${s.toLowerCase()} decides at this bank.` }]));
  const accepted = (template.case_kinds as { name: string; required_documents: string[] }[]).flatMap((k) => k.required_documents.map((d) => ({ caseKind: k.name, document: d, accepted: `Bank-accepted ${d}`, source: 'Fixture SOP' })));
  const content = { documents: [doc], library: lib, steps: stepContent, routing: { queues: [{ name: 'Fixture review queue', usedFor: 'Referrals', acknowledgement: '30 minutes', source: 'SOP' }], roles: [{ role: 'Analyst', who: 'Fixture analyst', mayDecide: 'Prepares', source: 'SOP' }], timeZone: 'America/Los_Angeles' }, accepted };
  return { project, content };
}

describe('Admin → Rule libraries: create, import, approve, exclude, publish', () => {
  it('the Admin creates a library with just a name and a description; a PM reads but cannot create', async () => {
    expect((await call(pm, 'POST', '/rule-libraries', { name: 'Fixture library', description: '' })).statusCode).toBe(403);
    const made = await call(admin, 'POST', '/rule-libraries', { name: 'Common KYC and AML rules', description: 'The bank’s common rule library, from its policy and the regulations.' });
    expect(made.statusCode, made.body).toBe(201);
    library = made.json();
    expect((await call(admin, 'POST', '/rule-libraries', { name: ' common kyc and aml RULES ', description: '' })).statusCode).toBe(409);
    const list = (await call(pm, 'GET', '/rule-libraries')).json();
    expect(list.libraries).toHaveLength(1);
    expect(list.libraries[0]).toMatchObject({ name: 'Common KYC and AML rules', counts: { rules: 0, approved: 0, draft: 0, excluded: 0 }, lastImport: null, published: null, movedFrom: null, createdBy: 'Fixture Admin' });
    expect(list.movable).toEqual([]);
    const rec = await db.ruleLibrary.findUniqueOrThrow({ where: { id: library.id } });
    expect(rec.scopeId).toBe(rec.id);
    // Records are added, never changed or deleted (database trigger).
    await expect(db.ruleLibrary.update({ where: { id: library.id }, data: { name: 'Renamed' } })).rejects.toThrow(/APPEND_ONLY_VIOLATION/);
    evidence.created = { id: library.id, name: library.name };
  });

  it('imports the library, requirements and fact catalog: every rule a draft; the same files again change nothing; a PM may not import', async () => {
    expect((await call(pm, 'POST', `/rule-libraries/${library.id}/imports`, files())).statusCode).toBe(403);
    const first = await call(admin, 'POST', `/rule-libraries/${library.id}/imports`, files());
    expect(first.statusCode, first.body.slice(0, 800)).toBe(201);
    const out = first.json();
    expect(out.rules).toBe(files().library.rules.length);
    const again = await call(admin, 'POST', `/rule-libraries/${library.id}/imports`, files());
    expect(again.statusCode).toBe(201);
    expect(again.json().report.created.versions).toBe(0);
    const page = (await call(pm, 'GET', `/rule-libraries/${library.id}`)).json();
    expect(page.view.counts).toMatchObject({ rules: out.rules, approved: 0, draft: out.rules });
    expect(page.library.lastImport.rules).toBe(out.rules);
    evidence.import = { schema: out.schemaVersion, rules: out.rules, versions: out.versions, requirements: out.requirements, documents: out.documents, warnings: out.report.warnings.length };
  }, 300_000);

  it('approves all with the content-hash checks, excludes with a reason what the export refuses, and publishes revision 1 (v1.4)', async () => {
    const page = (await call(admin, 'GET', `/rule-libraries/${library.id}`)).json();
    const shown: Shown[] = page.view.rules.flatMap((r: { draftVersions: Shown[] }) => r.draftVersions);
    expect((await call(pm, 'POST', `/rule-libraries/${library.id}/approvals`, { importId: shown[0]!.importId, versions: [strip(shown[0]!)] })).statusCode).toBe(403);
    const stale = await call(admin, 'POST', `/rule-libraries/${library.id}/approvals`, { importId: shown[0]!.importId, versions: [{ ...strip(shown[0]!), contentHash: 'e'.repeat(64) }] });
    expect(stale.json()).toMatchObject({ approved: [], refused: [{ reasons: [expect.stringMatching(/changed since it was shown/)] }] });
    // Approve one rule on its own first (the row's Approve), then all the rest.
    const one = await call(admin, 'POST', `/rule-libraries/${library.id}/approvals`, { importId: shown[0]!.importId, versions: [strip(shown[0]!)] });
    expect(one.json().approved).toHaveLength(1);
    const reasons: Record<string, string> = {};
    const done = await approveAndPublish('record', async (ruleId, ruleKey) => {
      const r = await db.policyRule.findUniqueOrThrow({ where: { id: ruleId }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
      expect((await call(pm, 'POST', `/rule-libraries/${library.id}/exclusions`, { ruleId, expectedContentHash: r.versions[0]!.contentHash, reason: 'x' })).statusCode).toBe(403);
      const ex = await call(admin, 'POST', `/rule-libraries/${library.id}/exclusions`, { ruleId, expectedContentHash: r.versions[0]!.contentHash, reason: 'The fact catalog does not list a value this rule uses; excluded until the catalog is fixed.' });
      expect(ex.statusCode, ex.body).toBe(200);
      reasons[ruleKey] = ex.json().state;
    });
    expect(done.published).toMatchObject({ revision: 1, unchanged: false });
    const row = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId: library.id, revision: 1 } });
    const lib = JSON.parse(row.bytes);
    expect(lib.schema_version).toBe('adi.utility.policy-library.v1.4');
    firstRevision = { revision: 1, sha256: row.bytesSha256, rules: lib.rules.length };
    const list = (await call(admin, 'GET', '/rule-libraries')).json().libraries[0];
    expect(list.published).toMatchObject({ revision: 1, sha256: row.bytesSha256 });
    expect(list.counts.approved + list.counts.excluded).toBe(list.counts.rules);
    evidence.published = { revision: 1, rules_in_revision: lib.rules.length, approved: list.counts.approved, excluded: done.excluded, sha256: row.bytesSha256, with_requirement_check: lib.rules.flatMap((r: { versions: { requirement_check?: unknown }[] }) => r.versions.filter((v) => v.requirement_check)).length };
  }, 300_000);
});

describe('Two projects name the library in Setup; an SME associates its rules; the export carries the named revision', () => {
  it('Setup offers the library and its published revisions, refuses anything else, and confirms on revision 1, in two projects', async () => {
    const rec = await db.ruleLibrary.findUniqueOrThrow({ where: { id: library.id } });
    const named = { projectId: rec.scopeId, libraryId: 'x', recordId: rec.id, revision: 1 };
    for (const name of ['First project', 'Second project']) {
      const { project, content } = await setupNaming(name, named);
      const view0 = (await call(pm, 'GET', `/projects/${project.id}/setup/brief`)).json();
      const offered = view0.libraries.find((l: { recordId: string | null }) => l.recordId === rec.id);
      expect(offered).toMatchObject({ name: 'Common KYC and AML rules', projectId: rec.scopeId, revision: 1, revisions: [1], heldBy: null });
      // Refused: a revision never published, a record named with the wrong scope, a library no record holds.
      expect((await call(pm, 'PUT', `/projects/${project.id}/setup/brief`, { expectedRevision: 0, content: { ...content, library: { ...named, revision: 99 } } })).statusCode).toBe(422);
      expect((await call(pm, 'PUT', `/projects/${project.id}/setup/brief`, { expectedRevision: 0, content: { ...content, library: { ...named, projectId: randomUUID() } } })).statusCode).toBe(422);
      expect((await call(pm, 'PUT', `/projects/${project.id}/setup/brief`, { expectedRevision: 0, content: { ...content, library: { projectId: randomUUID(), libraryId: 'x' } } })).statusCode).toBe(422);
      const saved = await call(pm, 'PUT', `/projects/${project.id}/setup/brief`, { expectedRevision: 0, content: { ...content, library: { ...named, libraryId: offered.libraryId } } });
      expect(saved.statusCode, saved.body).toBe(200);
      const view = (await call(pm, 'GET', `/projects/${project.id}/setup/brief`)).json();
      expect(view.checks.filter((c: { ok: boolean }) => !c.ok), JSON.stringify(view.checks)).toEqual([]);
      expect(view.checks.map((c: { text: string }) => c.text)).toContain('Revision 1 of the library "Common KYC and AML rules" is named, and it is published');
      const confirmed = await call(pm, 'POST', `/projects/${project.id}/setup/brief/confirm`, { expectedRevision: 1 });
      expect(confirmed.statusCode, confirmed.body).toBe(200);
      // Setup associates no rules.
      expect(JSON.stringify(content)).not.toMatch(/"ruleKey"|"rule_id"/);
      projects.push({ id: project.id, name });
    }
    const list = (await call(pm, 'GET', '/rule-libraries')).json().libraries[0];
    expect(list.namedBy.map((p: { name: string }) => p.name).sort()).toEqual(['First project', 'Second project']);
    expect(list.namedBy.every((p: { revision: number; confirmed: boolean }) => p.revision === 1 && p.confirmed)).toBe(true);
    evidence.namedBy = list.namedBy;
  }, 120_000);

  it('the SME associates the library’s rules on every step; the PM approves; the export ships revision 1 of the library; a later revision changes nothing until Setup names it', async () => {
    const project = projects[0]!;
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Fixture SME', contactEmail: `${randomUUID()}@example.test`, identityStatus: 'VERIFIED' } });
    const candidate = await db.candidate.create({ data: { clientId, smeUserId: sme.id, country: 'US' } });
    await db.projectAssignment.create({ data: { clientId, projectId: project.id, candidateId: candidate.id } });
    const { token } = await createCandidateSession(db, { clientId, smeUserId: sme.id, ttlHours: 1 });
    const cookie = `${CANDIDATE_SESSION_COOKIE}=${token}`;
    const task = await db.taskInstance.create({ data: { clientId, projectId: project.id, taskType: 'AUTHORING', assignedToId: candidate.id, status: 'ASSIGNED' } });
    const base = `/api/v1/me/tasks/${task.id}`;
    const me = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url: `${base}${url}`, headers: { cookie, ...(method === 'GET' ? {} : key()) }, ...(payload === undefined ? {} : { payload: payload as object }) });
    const ctx = (await me('GET', '/v4/authoring')).json();
    expect(ctx.usesLibrary).toBe(true);
    const rules = ctx.library.rules as { ruleKey: string; version: number }[];
    // The SME is offered exactly the rules revision 1 ships.
    expect(rules.length).toBe(firstRevision.rules);
    const stepNames: string[] = ctx.setup.steps.map((s: { name: string }) => s.name);
    const stepsAuth = Object.fromEntries(stepNames.map((s, i) => {
      const keys = (ctx.suggestions[s] as string[]).slice(0, 3);
      const pick = keys.length ? keys : [rules[i % rules.length]!.ruleKey];
      return [s, { rules: pick.map((k) => ({ ruleKey: k, version: rules.find((r) => r.ruleKey === k)!.version, appliesTo: '', rationale: 'Governs this step.', exception: '' })), duties: [] }];
    }));
    const fact = (ctx.facts as { id: string; type: string; allowed: unknown[] }[]).find((f) => f.type === 'boolean') ?? ctx.facts[0];
    const authoring = {
      assignment: { title: 'Review a new application', trigger: 'A customer submits an application', businessContext: 'Fixture context.', deliverable: 'A recommendation with the audit trail.', caseKinds: [ctx.setup.caseKinds[0]], scope: 'Fixture scope.', language: 'English' },
      inputs: { inputContract: 'The application id.', environment: ctx.environments[0].id, failure: 'retry_once_could_not_complete' },
      steps: stepsAuth,
      rights: [{ action: 'Recommend a decision', who: 'agent', approval: 'An officer', irreversible: false, escalateWhen: '', escalateTo: '' }],
      reviews: [{ name: 'Approval before opening', who: 'An officer', where: 'Approval record' }],
      situations: [{ facts: [{ fact: fact.id, value: fact.type === 'boolean' ? true : fact.allowed[0] }], cases: 3, note: '' }],
      output: { evidence: true, items_to_ask: true, per_party: false, reasons_not_applied: true, timeline: false },
      provenance: { sources: 'Fixture checklist.', reviewerNotes: '', privateNotes: '' },
    };
    const before = (await me('GET', '')).json();
    const procedure = Object.fromEntries(before.procedure.items.map((i: { id: string; subject: string }) => [i.id, `Our words for ${i.subject}.`]));
    const saved = await me('PUT', '/v4', { expectedRevision: before.revision, output: {}, procedure, authoring });
    expect(saved.statusCode, saved.body).toBe(200);
    const signed = await me('POST', '/v4/sign-off', { expectedRevision: saved.json().revision, confirm: true });
    expect(signed.statusCode, signed.body).toBe(200);
    const boundary = `----sheet${randomUUID()}`;
    const sheet = await app.inject({ method: 'POST', url: `${base}/v4/signed-sheet`, headers: { cookie, ...key(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="verifiedBy"\r\n\r\nFixture Verifier\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="signed.pdf"\r\nContent-Type: application/pdf\r\n\r\n`), Buffer.from('%PDF-1.4 fixture'), Buffer.from(`\r\n--${boundary}--\r\n`),
    ]) });
    expect(sheet.statusCode, sheet.body).toBe(201);
    expect((await me('POST', '/v4/check')).json().problems).toEqual([]);
    const submitted = await me('POST', '/submit', { expectedRevision: sheet.json().revision, syntheticDeclaration: true });
    expect(submitted.statusCode, submitted.body).toBe(200);
    const review = (await call(pm, 'GET', `/projects/${project.id}/forge-tasks/${task.id}`)).json();
    const decided = await call(pm, 'POST', `/projects/${project.id}/tasks/${task.id}/decision`, { decision: 'APPROVE', expectedVersion: 1, expectedRevision: review.expectedRevision, comments: [] });
    expect(decided.statusCode, decided.body).toBe(200);

    // The Admin excludes one rule the task names and publishes revision 2: the project still ships revision 1.
    const named = stepsAuth[stepNames[0]!]!.rules[0]!.ruleKey;
    const rec = await db.ruleLibrary.findUniqueOrThrow({ where: { id: library.id } });
    const rule = await db.policyRule.findFirstOrThrow({ where: { projectId: rec.scopeId, ruleKey: named }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
    const ex = await call(admin, 'POST', `/rule-libraries/${library.id}/exclusions`, { ruleId: rule.id, expectedContentHash: rule.versions[0]!.contentHash, reason: 'Superseded by the bank’s new policy (fixture).' });
    expect(ex.statusCode, ex.body).toBe(200);
    const rev2 = await call(admin, 'POST', `/rule-libraries/${library.id}/publications`, {});
    expect(rev2.json()).toMatchObject({ revision: 2, unchanged: false });

    const state = (await call(pm, 'GET', `/projects/${project.id}/v4-export`)).json();
    expect(state.reasons).toEqual([]);
    const exported = await call(pm, 'POST', `/projects/${project.id}/v4-exports`, {});
    expect(exported.statusCode, exported.body).toBe(201);
    const row = await db.benchmarkV3Export.findFirstOrThrow({ where: { clientId, sha256: exported.json().export_sha256 } });
    const body = row.body as Record<string, any>;
    expect(body.rule_library).toMatchObject({ source_project_id: rec.scopeId, library_record_id: rec.id, library_name: 'Common KYC and AML rules', revision: 1, sha256: firstRevision.sha256 });
    expect(body.rule_library.library.schema_version).toBe('adi.utility.policy-library.v1.4');
    expect(body.setup_brief.content.library).toMatchObject({ recordId: rec.id, revision: 1 });
    expect(body.tasks[0].steps[0].rules[0]).toMatchObject({ rule_id: named });
    // The SME on the second project, still on revision 1, is still offered that rule; revision 2 does not offer it.
    const rev2Rules = JSON.parse((await db.policyLibraryExport.findFirstOrThrow({ where: { projectId: rec.scopeId, revision: 2 } })).bytes).rules.map((r: { rule_id: string }) => r.rule_id);
    expect(rev2Rules).not.toContain(named);
    evidence.sme = { project: project.name, rules_offered: rules.length, rules_associated: Object.values(stepsAuth).reduce((n, s) => n + s.rules.length, 0), export_sha256: row.sha256, rule_library: { revision: body.rule_library.revision, sha256: body.rule_library.sha256, library_record_id: body.rule_library.library_record_id }, revision_2_excludes: named };
  }, 180_000);
});

describe('Move a project-held library into a library record (the stopgap)', () => {
  it('moves the same rules, versions, approvals and revisions with nothing copied or changed, under the Admin’s name; the project then names it and its own library is read-only', async () => {
    // A project that imported, approved and published its own library before libraries had records.
    const holder = await db.project.create({ data: { clientId, ownerId: pm.user.id, templateId, templateVersion: 1, name: 'Holding project', status: 'IN_PROGRESS' } });
    const imp = await call(admin, 'POST', `/projects/${holder.id}/policy/library-imports`, files());
    expect(imp.statusCode, imp.body.slice(0, 400)).toBe(201);
    await approveAndPublish(`/projects/${holder.id}/policy/library`, async (ruleId) => {
      const r = await db.policyRule.findUniqueOrThrow({ where: { id: ruleId }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
      if (r.versions[0]!.state === 'REVIEWED') expect((await call(admin, 'PUT', `/projects/${holder.id}/policy/rules/${ruleId}/applied`, { applied: false, expectedContentHash: r.versions[0]!.contentHash })).statusCode).toBe(200);
      const latest = await db.policyRuleVersion.findFirstOrThrow({ where: { ruleId }, orderBy: { version: 'desc' } });
      expect((await call(admin, 'POST', `/projects/${holder.id}/policy/rule-versions/${latest.id}/exclude`, { expectedContentHash: latest.contentHash, reason: 'Catalog value gap (fixture).' })).statusCode).toBe(200);
    });
    // Its Setup named its own library, as Setups did before this change (written as the earlier code wrote it).
    const { content } = await setupNaming(holder.name, { projectId: holder.id, libraryId: 'held' }, holder);
    await db.v4ProjectSetupBrief.create({ data: { projectId: holder.id, revision: 1, templateId, content: { ...content, library: { projectId: holder.id, libraryId: 'held' } }, confirmed: false, actorId: pm.user.id, actorName: 'Fixture PM' } });
    const heldView = (await call(pm, 'GET', `/projects/${holder.id}/setup/brief`)).json();
    expect(heldView.libraries.find((l: { projectId: string }) => l.projectId === holder.id)).toMatchObject({ recordId: null, heldBy: 'Holding project' });

    const snapshot = async () => ({
      versions: (await db.policyRuleVersion.findMany({ where: { rule: { projectId: holder.id } }, orderBy: { id: 'asc' } })).map((v) => [v.id, v.version, v.state, v.contentHash, v.reviewedById, v.reviewedAt?.toISOString() ?? null, v.updatedAt.toISOString(), v.excludeReason]),
      rules: (await db.policyRule.findMany({ where: { projectId: holder.id }, orderBy: { id: 'asc' } })).map((r) => [r.id, r.ruleKey, r.latestVersion]),
      exports: (await db.policyLibraryExport.findMany({ where: { projectId: holder.id }, orderBy: { revision: 'asc' } })).map((e) => [e.revision, e.bytesSha256]),
      imports: await db.policyLibraryImport.count({ where: { projectId: holder.id } }),
      catalogs: await db.projectFactCatalog.count({ where: { projectId: holder.id } }),
      documents: await db.policyDocument.count({ where: { projectId: holder.id } }),
    });
    const before = await snapshot();
    const listed = (await call(admin, 'GET', '/rule-libraries')).json();
    expect(listed.movable.map((m: { projectId: string }) => m.projectId)).toEqual([holder.id]);
    expect((await call(pm, 'POST', '/rule-libraries/moves', { projectId: holder.id, name: 'Moved library', description: '' })).statusCode).toBe(403);
    expect((await call(admin, 'POST', '/rule-libraries/moves', { projectId: projects[0]!.id, name: 'Nothing here', description: '' })).statusCode).toBe(422);
    const moved = await call(admin, 'POST', '/rule-libraries/moves', { projectId: holder.id, name: 'Moved library', description: 'Moved from the holding project.' });
    expect(moved.statusCode, moved.body).toBe(201);
    expect((await call(admin, 'POST', '/rule-libraries/moves', { projectId: holder.id, name: 'Again', description: '' })).statusCode).toBe(409);
    const after = await snapshot();
    expect(after).toEqual(before);
    const rec = await db.ruleLibrary.findUniqueOrThrow({ where: { id: moved.json().id } });
    expect(rec).toMatchObject({ scopeId: holder.id, movedFromProjectId: holder.id, movedFromProjectName: 'Holding project', createdByName: 'Fixture Admin', createdById: admin.user.id });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { entityId: rec.id, action: 'rule_library.moved_from_project' } });
    expect(audit.actorId).toBe(admin.user.id);
    const entry = (await call(pm, 'GET', `/rule-libraries/${rec.id}`)).json();
    expect(entry.library).toMatchObject({ name: 'Moved library', movedFrom: { projectId: holder.id, name: 'Holding project' }, revisions: before.exports.map((e) => e[0]).reverse() });
    expect(entry.view.counts.rules).toBe(before.rules.length);

    // The project's own library routes now refuse changes and point to the library; reading still works.
    const refused = await call(admin, 'POST', `/projects/${holder.id}/policy/library-imports`, files());
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toContain('Moved library');
    expect((await call(admin, 'POST', `/projects/${holder.id}/policy/library/publications`, {})).statusCode).toBe(409);
    const anyRule = await db.policyRule.findFirstOrThrow({ where: { projectId: holder.id }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
    expect((await call(admin, 'POST', `/projects/${holder.id}/policy/rule-versions/${anyRule.versions[0]!.id}/exclude`, { expectedContentHash: anyRule.versions[0]!.contentHash, reason: 'x' })).statusCode).toBe(409);
    const old = (await call(admin, 'GET', `/projects/${holder.id}/policy/library`)).json();
    expect(old.movedTo).toMatchObject({ id: rec.id, name: 'Moved library', by: 'Fixture Admin' });
    // The record acts on the same rows: a publish with nothing changed keeps the same revision.
    const same = await call(admin, 'POST', `/rule-libraries/${rec.id}/publications`, {});
    expect(same.json()).toMatchObject({ revision: before.exports.at(-1)![0], unchanged: true });

    // The project's Setup, which named its own library, now names the record; it can pick the revision and confirm.
    const nowView = (await call(pm, 'GET', `/projects/${holder.id}/setup/brief`)).json();
    const offered = nowView.libraries.find((l: { projectId: string }) => l.projectId === holder.id);
    expect(offered).toMatchObject({ recordId: rec.id, name: 'Moved library', heldBy: null });
    const saved = await call(pm, 'PUT', `/projects/${holder.id}/setup/brief`, { expectedRevision: 1, content: { ...content, library: { projectId: holder.id, libraryId: offered.libraryId, recordId: rec.id, revision: offered.revision } } });
    expect(saved.statusCode, saved.body).toBe(200);
    expect((await call(pm, 'POST', `/projects/${holder.id}/setup/brief/confirm`, { expectedRevision: 2 })).statusCode).toBe(200);
    const list = (await call(pm, 'GET', '/rule-libraries')).json();
    expect(list.libraries.find((l: { id: string }) => l.id === rec.id).namedBy.map((p: { name: string }) => p.name)).toEqual(['Holding project']);
    expect(list.movable).toEqual([]);
    evidence.move = { project: 'Holding project', library: rec.id, rules: before.rules.length, versions: before.versions.length, revisions: before.exports, rows_unchanged: true, audit: { action: audit.action, actor: 'Fixture Admin' } };
  }, 300_000);
});
