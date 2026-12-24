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
import { docxWithText } from './documents';

/**
 * 20 Dec 2026: the policy library import with requirements, the new Project Setup and the new SME task authoring, end
 * to end through the product's own routes, on a disposable scratch database (never the pilot's). The model is the
 * mock; Studio is a fake that records what it is sent. The template and library are test inputs read from files
 * (AUTHORING_SETUP_SME_TEMPLATE, AUTHORING_SETUP_SME_LIBRARY_DIR); product code names none of them.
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
const draftJobs: Promise<void>[] = [];
const studioSent: { body: Record<string, unknown>; key: string }[] = [];
const fakeStudio = { sendInboxItem: async (body: Record<string, unknown>, idem: string) => { studioSent.push({ body, key: idem }); return { ok: true, httpStatus: 202, data: { id: `inb-${String(studioSent.length).padStart(4, '0')}` } }; } } as unknown as StudioClient;
// Readiness gap 6: a library task's environment version must have step.record. A version id put in this set answers
// without it, as a version Studio made without the tool would.
const withoutStepRecord = new Set<string>();
const environments: EnvironmentReader = { tools: async (id) => ({ ok: true, tools: ['application.read', 'document.read', 'policy.read', 'case.note', 'decision.record', ...(withoutStepRecord.has(id) ? [] : ['step.record'])] }) };

let app: FastifyInstance;
let body0Revision = -1;
/** The RL Gym's Setup shape (export_v4.Setup): revision int >= 0, digests, a confirmation with by/at/template_version. */
function expectGymSetup(body: Record<string, any>) {
  const hex = /^[a-f0-9]{64}$/;
  expect(Number.isInteger(body.setup.revision) && body.setup.revision >= 0, String(body.setup.revision)).toBe(true);
  expect(body.setup.declaration_sha256).toMatch(hex);
  expect(body.setup.entries_sha256).toMatch(hex);
  expect(body.setup.entries_sha256).toBe(jcsSha256(body.setup.entries));
  expect(typeof body.setup.entries === 'object' && body.setup.entries !== null && !Array.isArray(body.setup.entries)).toBe(true);
  expect(typeof body.setup.confirmed?.by === 'string' && body.setup.confirmed.by.length > 0).toBe(true);
  expect(body.setup.confirmed.at).toMatch(/(Z|[+-]\d{2}:\d{2})$/);
  expect(Number.isNaN(Date.parse(body.setup.confirmed.at))).toBe(false);
  expect(body.setup.confirmed.template_version).toBe(body.template.version);
}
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
  await db.client.create({ data: { id: clientId, name: `Setup SME fixture ${clientId}`, settings: withForge({}, { newFlow: true, candidateSignIn: 'OFFLINE' }) } });
  admin = await consoleUser(['ADMIN'], 'Fixture Admin');
  pm = await consoleUser(['PM'], 'Fixture PM');
  app = await buildApp({
    config, db, logger: process.env.DEBUG_LOG === '1', pingRedis: async () => true, storage,
    selectionGate: { check: async () => ({ ok: true, enrollmentId: null, snapshot: {} }) },
    v4Assistant: new MockV4Assistant(), environmentReader: environments, toolRequestStudio: fakeStudio,
    documentDraftBackground: (job) => { draftJobs.push(job()); },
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

// Owner, 20 Dec 2026: critical failures come from library rules. The test marks the file's first requirement critical
// and its second explicitly not critical (a false is dropped on import).
const files = () => {
  const requirements = j('nb-us-kyc-aml.requirements.draft.json');
  const [first, second] = Object.keys(requirements.requirements);
  requirements.requirements[first!] = { ...requirements.requirements[first!], critical: true };
  requirements.requirements[second!] = { ...requirements.requirements[second!], critical: false };
  return { library: j('nb-us-kyc-aml.policy-library.draft.json'), requirements, factCatalog: j('nb-us-kyc-aml.fact-catalog.draft.json') };
};
const criticalKey = () => Object.keys(files().requirements.requirements)[0]!.split('@') as [string, string];
let libraryProject: { id: string };
let lastExport: { sha256: string; taskId: string; cookie: string; steps: string[] } | null = null;
let setupProject: { id: string };

describe('policy library import with requirements', () => {
  it('imports every rule as a draft, with its requirement check; the same file again changes nothing; a PM may not import', async () => {
    libraryProject = await db.project.create({ data: { clientId, ownerId: pm.user.id, templateId, templateVersion: 1, name: 'Setup project', status: 'IN_PROGRESS' } });
    const f = files();
    expect((await call(pm, 'POST', `/projects/${libraryProject.id}/policy/library-imports`, f)).statusCode).toBe(403);
    const first = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library-imports`, f);
    expect(first.statusCode, first.body.slice(0, 2000)).toBe(201);
    const out = first.json();
    const versions = (f.library.rules as { versions: unknown[] }[]).reduce((n, r) => n + r.versions.length, 0);
    expect(out.rules).toBe(f.library.rules.length);
    expect(out.versions).toBe(versions);
    expect(out.requirements).toBe(Object.keys(f.requirements.requirements).length);
    expect(out.report.created.versions).toBe(versions);
    const states = await db.policyRuleVersion.groupBy({ by: ['state'], where: { rule: { projectId: libraryProject.id } }, _count: true });
    expect(states).toEqual([{ state: 'DRAFT', _count: versions }]);
    const again = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library-imports`, f);
    expect(again.statusCode, again.body.slice(0, 500)).toBe(201);
    expect(again.json().report).toMatchObject({ created: { documents: 0, rules: 0, versions: 0 }, unchanged: { versions } });
    // Review of PR #163: an import that is refused part-way leaves no document files behind.
    const clash = files();
    const doc = { ...clash.library.documents[0], document_id: randomUUID(), title: 'A new passage file.md', sha256: 'f'.repeat(64) };
    clash.library.documents = [...clash.library.documents, doc];
    const v0 = clash.library.rules[0].versions[0];
    clash.library.rules[0].versions[0] = { ...v0, requirement: `${v0.requirement} (changed)`, source: { ...v0.source, document_id: doc.document_id } };
    const before = storage.objects.size;
    const refusedImport = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library-imports`, clash);
    expect(refusedImport.statusCode, refusedImport.body.slice(0, 500)).toBe(409);
    expect(storage.objects.size).toBe(before);
    const otherPm = await consoleUser(['PM'], 'Other fixture PM');
    expect((await call(otherPm, 'GET', `/projects/${libraryProject.id}/policy/library`)).statusCode).toBe(404);
    const view = (await call(admin, 'GET', `/projects/${libraryProject.id}/policy/library`)).json();
    expect(view.counts).toMatchObject({ rules: f.library.rules.length, approved: 0, draft: f.library.rules.length });
    expect(view.counts.graded).toBeGreaterThan(0);
    // The critical flag is stored on the version that has it, and only there.
    expect(view.counts.critical).toBe(1);
    const [critRule, critVersion] = criticalKey();
    const stored = await db.policyRuleVersion.findFirstOrThrow({ where: { rule: { projectId: libraryProject.id, ruleKey: critRule }, version: Number(critVersion) } });
    expect((stored.body as any).library.requirementCheck.critical).toBe(true);
    const [secondKey] = Object.keys(f.requirements.requirements).slice(1);
    const [secRule, secVersion] = secondKey!.split('@');
    const notCritical = await db.policyRuleVersion.findFirstOrThrow({ where: { rule: { projectId: libraryProject.id, ruleKey: secRule }, version: Number(secVersion) } });
    expect((notCritical.body as any).library.requirementCheck).not.toHaveProperty('critical');
    expect(view.rules.find((r: { ruleKey: string }) => r.ruleKey === critRule).requirementCheck.critical).toBe(true);
    evidence.import = { file_rules: f.library.rules.length, file_versions: versions, requirements: out.requirements, documents: out.documents, warnings: out.report.warnings.length, notes: out.report.notes.map((n: string) => n.slice(0, 300)), counts: view.counts };
  }, 120_000);

  it('refuses a file whose requirement names a fact the catalog lacks, and writes nothing', async () => {
    const p = await db.project.create({ data: { clientId, ownerId: admin.user.id, templateId, templateVersion: 1, name: 'Broken library', status: 'IN_PROGRESS' } });
    const f = files();
    const first = Object.keys(f.requirements.requirements)[0]!;
    f.requirements.requirements[first] = { ...f.requirements.requirements[first], met: { fact: 'no_such_fact_here', op: 'eq', value: true } };
    const r = await call(admin, 'POST', `/projects/${p.id}/policy/library-imports`, f);
    expect(r.statusCode).toBe(422);
    expect(r.json().error).toBe('LIBRARY_NOT_IMPORTABLE');
    expect(await db.policyRule.count({ where: { projectId: p.id } })).toBe(0);
  });

  it('the Admin approves on the library screen (nothing was auto-approved), excludes what the export refuses, and publishes v1.4 with requirement checks', async () => {
    const view = (await call(admin, 'GET', `/projects/${libraryProject.id}/policy/library`)).json();
    type Shown = { versionId: string; version: number; contentHash: string; importId: string | null };
    const shown: Shown[] = view.rules.flatMap((r: { draftVersions: Shown[] }) => r.draftVersions);
    const importId = shown[0]!.importId!;
    expect(shown.every((d) => d.importId === importId)).toBe(true);
    const strip = ({ importId: _i, ...d }: Shown) => d;
    expect((await call(pm, 'POST', `/projects/${libraryProject.id}/policy/library/approvals`, { importId, versions: [strip(shown[0]!)] })).statusCode).toBe(403);
    // Review of PR #163: only what was shown (id, version, hash), and only from that import.
    const stale = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library/approvals`, { importId, versions: [{ ...strip(shown[0]!), contentHash: 'e'.repeat(64) }] });
    expect(stale.json()).toMatchObject({ approved: [], refused: [{ reasons: [expect.stringMatching(/changed since it was shown/)] }] });
    const other = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library/approvals`, { importId: randomUUID(), versions: [strip(shown[0]!)] });
    expect(other.statusCode).toBe(404);
    expect(await db.policyRuleVersion.count({ where: { rule: { projectId: libraryProject.id }, state: 'REVIEWED' } })).toBe(0);
    const approved: string[] = [];
    const refused: { ruleKey: string; reasons: string[] }[] = [];
    for (let i = 0; i < shown.length; i += 300) {
      const r = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library/approvals`, { importId, versions: shown.slice(i, i + 300).map(strip) });
      expect(r.statusCode, r.body.slice(0, 500)).toBe(200);
      approved.push(...r.json().approved);
      refused.push(...r.json().refused);
    }
    evidence.approval = { approved: approved.length, refused };
    let published = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library/publications`, {});
    const blocked: string[] = [];
    if (published.statusCode === 422) {
      const problems: string[] = published.json().details?.problems ?? [];
      evidence.publishProblems = problems;
      // The Admin excludes each rule the export refuses, with a reason (a person's decision on the library screen).
      const keys = [...new Set(problems.map((p) => p.split(/[ :]/)[0]!))];
      for (const k of keys) {
        const rule = await db.policyRule.findFirst({ where: { projectId: libraryProject.id, ruleKey: k }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
        if (!rule) continue;
        const v = rule.versions[0]!;
        const ex = v.state === 'REVIEWED'
          ? await call(admin, 'PUT', `/projects/${libraryProject.id}/policy/rules/${rule.id}/applied`, { applied: false, expectedContentHash: v.contentHash })
          : null;
        const latest = await db.policyRuleVersion.findFirstOrThrow({ where: { ruleId: rule.id }, orderBy: { version: 'desc' } });
        const r = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/rule-versions/${latest.id}/exclude`, { expectedContentHash: latest.contentHash, reason: 'Fact catalog does not list a value this rule uses; excluded until the catalog is fixed.' });
        expect(r.statusCode, `${ex?.body ?? ''} ${r.body}`).toBe(200);
        blocked.push(k);
      }
      published = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library/publications`, {});
    }
    expect(published.statusCode, published.body.slice(0, 1500)).toBe(201);
    const row = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId: libraryProject.id }, orderBy: { revision: 'desc' } });
    const lib = JSON.parse(row.bytes);
    expect(lib.schema_version).toBe('adi.utility.policy-library.v1.4');
    const checks = lib.rules.flatMap((r: { versions: { requirement_check?: unknown }[] }) => r.versions.filter((v) => v.requirement_check));
    expect(checks.length).toBeGreaterThan(0);
    for (const r of lib.rules) for (const v of r.versions) expect(v.approval.state).toBe('approved');
    // The export carries the critical flag on the version's requirement check.
    const [critRule, critVersion] = criticalKey();
    const shipped = lib.rules.find((r: { rule_id: string }) => r.rule_id === critRule)?.versions.find((v: { version: number }) => v.version === Number(critVersion));
    if (shipped) expect(shipped.requirement_check.critical).toBe(true);
    expect(lib.rules.flatMap((r: { versions: { requirement_check?: { critical?: unknown } }[] }) => r.versions).filter((v: { requirement_check?: { critical?: unknown } }) => v.requirement_check?.critical !== undefined).every((v: { requirement_check?: { critical?: unknown } }) => v.requirement_check!.critical === true)).toBe(true);
    evidence.critical = { rule: critRule, version: Number(critVersion), shipped: Boolean(shipped) };
    evidence.published = { revision: row.revision, rules: lib.rules.length, versions_with_requirement_check: checks.length, excluded_for_export: blocked, sha256: row.bytesSha256 };
  }, 300_000);
});

describe('new Project Setup', () => {
  it('upload, kind, library, propose (mock) and judge, steps, routing, accepted documents, then confirm with every check', async () => {
    setupProject = libraryProject;
    const view0 = (await call(pm, 'GET', `/projects/${setupProject.id}/setup/brief`)).json();
    const steps = (template.steps as { name: string; establishes: string }[]);
    expect(view0.shape.steps.map((s: { name: string }) => s.name)).toEqual(steps.map((s) => s.name));
    expect(view0.shape.steps[0].goalKey).toBe(steps[0]!.establishes);
    expect(view0.shape.steps[0].goal).not.toMatch(/^[a-z0-9]+(-[a-z0-9]+)+$/);
    expect(view0.libraries.map((l: { projectId: string }) => l.projectId)).toContain(libraryProject.id);
    // Confirm is refused before anything is saved.
    expect((await call(pm, 'POST', `/projects/${setupProject.id}/setup/brief/confirm`, { expectedRevision: 0 })).statusCode).toBe(409);
    const { boundary, payload } = multipart(basename(SOP_FILE), readFileSync(SOP_FILE));
    const up = await app.inject({ method: 'POST', url: `/api/v1/projects/${setupProject.id}/setup/documents`, headers: { ...pm.headers, ...key(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
    expect(up.statusCode, up.body).toBe(201);
    const doc = { id: 'sop-0001', kind: 'sop', note: '', ...up.json().document };
    const lib = view0.libraries.find((l: { projectId: string }) => l.projectId === libraryProject.id);
    let content: Record<string, unknown> = { documents: [doc], library: { projectId: lib.projectId, libraryId: lib.libraryId } };
    let saved = await call(pm, 'PUT', `/projects/${setupProject.id}/setup/brief`, { expectedRevision: 0, content });
    expect(saved.statusCode, saved.body).toBe(200);
    // Propose from the documents (the mock), then judge every item: nothing is kept without a judgement.
    const proposal = await call(pm, 'POST', `/projects/${setupProject.id}/setup/brief/proposals`, {});
    expect(proposal.statusCode, proposal.body).toBe(201);
    const items: { id: string; target: string; step?: string; value: unknown }[] = proposal.json().items;
    expect(items.length).toBeGreaterThan(0);
    const unchanged = (await call(pm, 'GET', `/projects/${setupProject.id}/setup/brief`)).json();
    expect(unchanged.revision).toBe(1);
    const partial = await call(pm, 'POST', `/projects/${setupProject.id}/setup/brief/proposals/${proposal.json().id}/judgements`, { judgements: [{ itemId: items[0]!.id, decision: 'correct' }] });
    expect(items.length === 1 || partial.statusCode === 422).toBe(true);
    const judged = items.length === 1 ? partial : await call(pm, 'POST', `/projects/${setupProject.id}/setup/brief/proposals/${proposal.json().id}/judgements`, {
      judgements: items.map((i, n) => ({ itemId: i.id, decision: n % 5 === 4 ? 'exclude' : 'correct' })),
    });
    expect(judged.statusCode, judged.body).toBe(200);
    const kept: typeof items = judged.json().kept;
    // The person applies what they kept, fills what the documents did not say, and saves.
    const stepContent: Record<string, { sop: { document: string; section: string }[]; notInSop: boolean; findingValues: string[]; values: unknown[]; meaning: string }> = {};
    for (const s of steps) stepContent[s.name] = { sop: [], notInSop: false, findingValues: [], values: [], meaning: '' };
    for (const k of kept) {
      if (k.target === 'step.sop') stepContent[k.step!]!.sop.push({ document: doc.id, section: String(k.value) });
      if (k.target === 'step.values') stepContent[k.step!]!.values.push(k.value);
      if (k.target === 'step.meaning') stepContent[k.step!]!.meaning = String(k.value);
    }
    for (const s of steps) {
      const b = stepContent[s.name]!;
      b.sop = [...new Map(b.sop.map((c) => [c.section, c])).values()];
      if (!b.sop.length) b.notInSop = true;
      b.findingValues = ['Met', 'Not met', 'Not applicable'];
      if (!b.meaning) b.meaning = `What ${s.name.toLowerCase()} decides at this bank.`;
    }
    const accepted = (template.case_kinds as { name: string; required_documents: string[] }[]).flatMap((k) => k.required_documents.map((d) => ({ caseKind: k.name, document: d, accepted: `Bank-accepted ${d}`, source: 'Fixture SOP' })));
    content = { ...content, steps: stepContent, routing: { queues: [{ name: 'Fixture review queue', usedFor: 'Referrals', acknowledgement: '30 minutes', source: 'SOP' }], roles: [{ role: 'Analyst', who: 'Fixture analyst', mayDecide: 'Prepares', source: 'SOP' }], timeZone: 'America/Los_Angeles' }, accepted };
    saved = await call(pm, 'PUT', `/projects/${setupProject.id}/setup/brief`, { expectedRevision: 1, content });
    expect(saved.statusCode, saved.body).toBe(200);
    // A citation to a section the SOP does not have is refused.
    const bad = await call(pm, 'PUT', `/projects/${setupProject.id}/setup/brief`, { expectedRevision: 2, content: { ...content, steps: { ...stepContent, [steps[0]!.name]: { ...stepContent[steps[0]!.name], notInSop: false, sop: [{ document: doc.id, section: 'No such section' }] } } } });
    expect(bad.statusCode).toBe(422);
    const view = (await call(pm, 'GET', `/projects/${setupProject.id}/setup/brief`)).json();
    const failing = view.checks.filter((c: { ok: boolean }) => !c.ok);
    expect(failing, JSON.stringify(failing)).toEqual([]);
    const confirmed = await call(pm, 'POST', `/projects/${setupProject.id}/setup/brief/confirm`, { expectedRevision: 2 });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    evidence.setup = { proposals: items.length, kept: kept.length, checks: view.checks.length, sop_cited_steps: Object.values(stepContent).filter((b) => b.sop.length).length, not_in_sop_steps: Object.values(stepContent).filter((b) => b.notInSop).length };
    // Setup associates no rules: there is no rule in what it saved.
    expect(JSON.stringify(content)).not.toMatch(/"ruleKey"|"rule_id"/);
  }, 120_000);
});

describe('new SME task authoring', () => {
  it('rules per step from the library only, tools locked with a tool request through the PM, coverage from catalog facts, fixed output, then check, sign-off, submit, approve, export', async () => {
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Fixture SME', contactEmail: `${randomUUID()}@example.test`, identityStatus: 'VERIFIED' } });
    const candidate = await db.candidate.create({ data: { clientId, smeUserId: sme.id, country: 'US' } });
    await db.projectAssignment.create({ data: { clientId, projectId: setupProject.id, candidateId: candidate.id } });
    const { token } = await createCandidateSession(db, { clientId, smeUserId: sme.id, ttlHours: 1 });
    const cookie = `${CANDIDATE_SESSION_COOKIE}=${token}`;
    const task = await db.taskInstance.create({ data: { clientId, projectId: setupProject.id, taskType: 'AUTHORING', assignedToId: candidate.id, status: 'ASSIGNED' } });
    const base = `/api/v1/me/tasks/${task.id}`;
    const me = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url: `${base}${url}`, headers: { cookie, ...(method === 'GET' ? {} : key()) }, ...(payload === undefined ? {} : { payload: payload as object }) });

    const ctx = (await me('GET', '/v4/authoring')).json();
    expect(ctx.usesLibrary).toBe(true);
    expect(ctx.setup.confirmed).toBe(true);
    // The step's goal for the SME is the senior SME's meaning from Setup; the template's tag travels beside it.
    expect(ctx.setup.steps.every((st: { meaning: string }) => st.meaning.trim().length > 0)).toBe(true);
    expect(ctx.library.rules.length).toBeGreaterThan(0);
    // The SME's rule list says which rules are critical.
    const crit = (ctx.library.rules as { ruleKey: string; critical: boolean }[]).find((r) => r.ruleKey === criticalKey()[0]);
    if (crit) expect(crit.critical).toBe(true);
    expect((ctx.library.rules as { critical: boolean }[]).filter((r) => r.critical).length).toBeLessThanOrEqual(1);
    expect(ctx.environments[0].tools).toContain('policy.read');
    const steps: string[] = ctx.setup.steps.map((s: { name: string }) => s.name);
    // The per-step rule item of the old procedure is gone: rules are associated instead.
    const v = (await me('GET', '')).json();
    expect(v.procedure.items.filter((i: { kind: string }) => i.kind === 'step_rule')).toEqual([]);

    // A rule outside the library is refused.
    const notInLibrary = await me('PUT', '/v4', { expectedRevision: v.revision, output: {}, procedure: {}, authoring: { steps: { [steps[0]!]: { rules: [{ ruleKey: 'R-NOT-IN-THE-LIBRARY', version: 1 }] } } } });
    expect(notInLibrary.statusCode).toBe(422);
    // Review of PR #163: a library rule at a version the library doesn't offer is refused too.
    const known = ctx.library.rules[0] as { ruleKey: string; version: number };
    const wrongVersion = await me('PUT', '/v4', { expectedRevision: v.revision, output: {}, procedure: {}, authoring: { steps: { [steps[0]!]: { rules: [{ ruleKey: known.ruleKey, version: 999 }] } } } });
    expect(wrongVersion.statusCode).toBe(422);
    expect(wrongVersion.body).toContain('saved v999');
    // No free text for coverage: a fact with no type or values the case model gives can't be put in a situation.
    const textFact = (ctx.facts as { id: string; type: string; allowed: unknown[] }[]).find((f) => f.type === 'string' && !f.allowed.length);
    if (textFact) {
      const free = await me('PUT', '/v4', { expectedRevision: v.revision, output: {}, procedure: {}, authoring: { situations: [{ facts: [{ fact: textFact.id, value: 'anything typed' }], cases: 1, note: '' }] } });
      expect(free.statusCode).toBe(422);
      expect(free.body).toMatch(/has no type or values in the case model/);
    }

    // Describe a scenario (mock model): only catalog facts and allowed values come back.
    const scenario = await me('POST', '/v4/scenario', { text: 'The applicant opens the account online. She has a utility bill. She has a criminal record.' });
    expect(scenario.statusCode, scenario.body).toBe(200);
    const facts = new Map(ctx.facts.map((f: { id: string }) => [f.id, f]));
    for (const f of scenario.json().facts) expect(facts.has(f.fact)).toBe(true);
    expect(scenario.json().notInModel.join(' ')).toMatch(/criminal record/);

    // Associate suggested (or else the first) library rules on every step; one situation from catalog facts.
    const rules = ctx.library.rules as { ruleKey: string; version: number; facts: string[] }[];
    const stepsAuth = Object.fromEntries(steps.map((s, i) => {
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
      situations: [{ facts: [{ fact: fact.id, value: fact.type === 'boolean' ? true : fact.allowed[0] }], cases: 3, note: 'From the description.' }],
      output: { evidence: true, items_to_ask: true, per_party: false, reasons_not_applied: true, timeline: false },
      provenance: { sources: 'Fixture checklist.', reviewerNotes: '', privateNotes: '' },
    };
    const before = (await me('GET', '')).json();
    const procedure = Object.fromEntries(before.procedure.items.map((i: { id: string; subject: string }) => [i.id, `Our words for ${i.subject}.`]));
    let saved = await me('PUT', '/v4', { expectedRevision: before.revision, output: {}, procedure, authoring });
    expect(saved.statusCode, saved.body).toBe(200);

    // Request a new tool: it waits with the PM; on the PM's OK Authoring sends it to Studio.
    expect((await me('POST', '/v4/tool-requests', { need: 'Read the image of a tax notice letter', environment: 'not-a-fitted-environment' })).statusCode).toBe(422);
    const reqd = await me('POST', '/v4/tool-requests', { need: 'Read the image of a tax notice letter', environment: ctx.environments[0].id });
    expect(reqd.statusCode, reqd.body).toBe(201);
    expect(studioSent).toHaveLength(0);
    const list = (await call(pm, 'GET', `/projects/${setupProject.id}/tool-requests`)).json();
    expect(list.requests[0]).toMatchObject({ status: 'PENDING', requestedBy: 'Fixture SME' });
    const ok = await call(pm, 'POST', `/projects/${setupProject.id}/tool-requests/${reqd.json().id}/decision`, { decision: 'approve' });
    expect(ok.statusCode, ok.body).toBe(200);
    // Review of PR #163: the decision only records the approval; the push is the separate send, after the commit.
    expect(ok.json()).toMatchObject({ status: 'APPROVED', decidedBy: 'Fixture PM', push: null });
    expect(studioSent).toHaveLength(0);
    const sent = await call(pm, 'POST', `/projects/${setupProject.id}/tool-requests/${reqd.json().id}/send`, {});
    expect(sent.json()).toMatchObject({ status: 'APPROVED', push: { itemId: 'inb-0001' } });
    expect((await call(pm, 'POST', `/projects/${setupProject.id}/tool-requests/${reqd.json().id}/send`, {})).json()).toMatchObject({ push: { itemId: 'inb-0001' } });
    expect(studioSent).toHaveLength(1);
    // A declined request never reaches Studio, even if "send" is pressed.
    const second = await me('POST', '/v4/tool-requests', { need: 'Read a scanned utility bill', environment: '' });
    expect((await call(pm, 'POST', `/projects/${setupProject.id}/tool-requests/${second.json().id}/decision`, { decision: 'decline', reason: 'Covered by the document reader.' })).statusCode).toBe(200);
    expect((await call(pm, 'POST', `/projects/${setupProject.id}/tool-requests/${second.json().id}/send`, {})).statusCode).toBe(409);
    expect((await call(pm, 'POST', `/projects/${setupProject.id}/tool-requests/${second.json().id}/decision`, { decision: 'approve' })).statusCode).toBe(409);
    expect(studioSent).toHaveLength(1);
    expect(studioSent[0]!.body).toMatchObject({ kind: 'new_tool', source: 'adi-forge', project_id: setupProject.id, summary: 'Read the image of a tax notice letter', environment_version: ctx.environments[0].id });
    expect((await call(pm, 'POST', `/projects/${setupProject.id}/tool-requests/${reqd.json().id}/decision`, { decision: 'decline', reason: 'x' })).statusCode).toBe(409);

    // Check, sign off, attach the signed sheet (Offline), submit.
    let check = (await me('POST', '/v4/check')).json();
    expect(check.problems.map((p: { text: string }) => p.text)).toEqual(expect.arrayContaining(['The procedure is not signed off yet.']));
    const signed = await me('POST', '/v4/sign-off', { expectedRevision: saved.json().revision, confirm: true });
    expect(signed.statusCode, signed.body).toBe(200);
    const boundary = `----sheet${randomUUID()}`;
    const sheet = await app.inject({ method: 'POST', url: `${base}/v4/signed-sheet`, headers: { cookie, ...key(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="verifiedBy"\r\n\r\nFixture Verifier\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="signed.pdf"\r\nContent-Type: application/pdf\r\n\r\n`), Buffer.from('%PDF-1.4 fixture'), Buffer.from(`\r\n--${boundary}--\r\n`),
    ]) });
    expect(sheet.statusCode, sheet.body).toBe(201);
    check = (await me('POST', '/v4/check')).json();
    expect(check.problems).toEqual([]);
    // A change after the sign-off clears it (the sign-off covers the authoring too).
    saved = await me('PUT', '/v4', { expectedRevision: sheet.json().revision, output: {}, procedure, authoring: { ...authoring, provenance: { ...authoring.provenance, reviewerNotes: 'Changed.' } } });
    expect(saved.json().signOff).toBeNull();
    const resigned = await me('POST', '/v4/sign-off', { expectedRevision: saved.json().revision, confirm: true });
    const done = await me('POST', '/submit', { expectedRevision: resigned.json().revision, syntheticDeclaration: true });
    expect(done.statusCode, done.body).toBe(200);

    // The PM approves; the export carries the Setup, the library (v1.4) and the situations as data requests.
    const review = (await call(pm, 'GET', `/projects/${setupProject.id}/forge-tasks/${task.id}`)).json();
    expect(review.v4?.authoring ?? review.authoring ?? null).not.toBeNull();
    const labels = review.v4?.authoringLabels ?? review.authoringLabels;
    expect(labels.failure.retry_once_could_not_complete).toMatch(/^Retry once/);
    expect(labels.environments[ctx.environments[0].id]).toContain('version');
    const decided = await call(pm, 'POST', `/projects/${setupProject.id}/tasks/${task.id}/decision`, { decision: 'APPROVE', expectedVersion: 1, expectedRevision: review.expectedRevision, comments: [] });
    expect(decided.statusCode, decided.body).toBe(200);
    const state = (await call(pm, 'GET', `/projects/${setupProject.id}/v4-export`)).json();
    expect(state.reasons).toEqual([]);
    const exported = await call(pm, 'POST', `/projects/${setupProject.id}/v4-exports`, {});
    expect(exported.statusCode, exported.body).toBe(201);
    const row = await db.benchmarkV3Export.findFirstOrThrow({ where: { clientId, sha256: exported.json().export_sha256 } });
    const body = row.body as Record<string, any>;
    if (EXPORT_OUT) writeFileSync(EXPORT_OUT, JSON.stringify(body, null, 1));
    lastExport = { sha256: row.sha256, taskId: task.id, cookie, steps };
    body0Revision = body.setup.revision;
    expect(body.setup_brief.content.library.projectId).toBe(libraryProject.id);
    // The RL Gym needs setup.confirmed: on the new Setup it comes from the confirmed brief, at its revision.
    expect(body.setup.confirmed).toEqual({ by: body.setup_brief.confirmed.by, at: new Date(body.setup_brief.confirmed.at).toISOString(), template_version: body.template.version });
    expect(body.setup.revision).toBe(body.setup_brief.revision);
    expectGymSetup(body);
    expect(body.rule_library.library.schema_version).toBe('adi.utility.policy-library.v1.4');
    // Review of PR #163: the SME's own words stay in Authoring; the RL Gym gets only the structured situation.
    expect(body.data_requests).toEqual([{ schema_version: 'adi.forge.coverage-situation.v1', task_id: task.id, situation: 1, facts: authoring.situations[0]!.facts, cases: 3 }]);
    expect(body.tasks[0].submission.authoring.situations[0]).toEqual({ facts: authoring.situations[0]!.facts, cases: 3 });
    expect(body.tasks[0].submission_sha256).toBe(jcsSha256(body.tasks[0].submission));
    expect(JSON.stringify(body)).not.toContain('From the description.');
    const kept = await db.taskSubmission.findFirstOrThrow({ where: { taskInstanceId: task.id }, orderBy: { version: 'desc' } });
    expect(JSON.stringify(kept.output)).toContain('From the description.');
    expect(body.tasks[0].submission.authoring.steps[steps[0]!].rules.length).toBeGreaterThan(0);
    // The step associations as the RL Gym reads them: template order, key = position, rules as {rule_id, version}.
    expect(body.tasks[0].steps.map((x: { key: string; name: string }) => [x.key, x.name])).toEqual(steps.map((n, i) => [String(i + 1), n]));
    expect(body.tasks[0].steps[0].rules[0]).toMatchObject({ rule_id: stepsAuth[steps[0]!]!.rules[0]!.ruleKey, version: stepsAuth[steps[0]!]!.rules[0]!.version, rationale: 'Governs this step.' });
    evidence.sme = { steps: steps.length, rules_associated: Object.values(stepsAuth).reduce((n, s) => n + s.rules.length, 0), scenario: scenario.json(), tool_request_sent: studioSent[0]!.body, export_sha256: row.sha256, data_requests: body.data_requests.length };
  }, 120_000);
});

describe('Send back to Setup, re-open, correct, re-confirm (owner, 20 Dec)', () => {
  it('the RL Gym sends Setup back; the PM re-opens it with a reason, corrects a step, confirms; the task is flagged; the re-export carries the new revision', async () => {
    expect(lastExport).not.toBeNull();
    const { sha256: exportSha, taskId, cookie, steps } = lastExport!;
    const url = '/api/v1/integrations/rl-gym/setup-send-backs';
    const gym = (payload: object) => app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${gymCredential}`, 'idempotency-key': randomUUID() }, payload });
    const body = {
      schema_version: 'adi.rlgym.setup-send-back.v1', send_back_id: `sb-${randomUUID()}`, export_sha256: exportSha, workspace: gymWorkspace,
      requested_by: { name: 'Fixture RL Admin', role: 'rl_admin' }, reason: 'Step 2 needs the bank\'s finding values for insufficient evidence.',
      items: [{ step_key: '2', part: 'finding_values', note: 'Add "Insufficient (items needed)".' }],
    };
    // Only the RL Gym's key, only an export Authoring sent, only a real step.
    expect((await app.inject({ method: 'POST', url, headers: { ...pm.headers, ...key() }, payload: body })).statusCode).toBe(403);
    expect((await gym({ ...body, send_back_id: 'x', export_sha256: 'f'.repeat(64) })).statusCode).toBe(404);
    expect((await gym({ ...body, send_back_id: 'y', items: [{ step_key: '99', part: 'meaning' }] })).statusCode).toBe(422);
    const sent = await gym(body);
    expect(sent.statusCode, sent.body).toBe(201);
    expect(sent.json().setup_url).toBe(`/projects/${setupProject.id}?tab=setup&send_back=${sent.json().id}`);
    const repeat = await gym(body);
    expect(repeat.json(), repeat.body).toEqual(sent.json());
    // The PM sees it in the inbox and on Setup.
    const inbox = (await call(pm, 'GET', '/me/inbox')).json();
    expect(inbox.items.some((i: { kind: string; href: string }) => i.kind === 'setup_sent_back' && i.href === `/projects/${setupProject.id}?tab=setup`)).toBe(true);
    let view = (await call(pm, 'GET', `/projects/${setupProject.id}/setup/brief`)).json();
    expect(view.sendBacks[0]).toMatchObject({ status: 'OPEN', requestedBy: 'Fixture RL Admin', items: [{ stepKey: '2', stepName: steps[1], part: 'finding_values' }] });
    // A confirmed Setup is not edited silently: re-open first, with a reason.
    expect((await call(pm, 'PUT', `/projects/${setupProject.id}/setup/brief`, { expectedRevision: view.revision, content: view.content })).statusCode).toBe(409);
    const reopened = await call(pm, 'POST', `/projects/${setupProject.id}/setup/brief/reopen`, { expectedRevision: view.revision, reason: 'The RL Gym asked for step 2\'s values.', sendBacks: [view.sendBacks[0].id] });
    expect(reopened.statusCode, reopened.body).toBe(200);
    view = (await call(pm, 'GET', `/projects/${setupProject.id}/setup/brief`)).json();
    expect(view.confirmed).toBeNull();
    expect(view.reopened).toMatchObject({ reason: 'The RL Gym asked for step 2\'s values.', fromRevision: view.revision - 1 });
    // While re-opened: tasks keep the last confirmed Setup, and the project can't be exported.
    expect((await call(pm, 'GET', `/projects/${setupProject.id}/v4-export`)).json().reasons).toContain('Setup is re-opened for correction. Confirm it again before exporting.');
    const content = structuredClone(view.content);
    content.steps[steps[1]!].findingValues = [...content.steps[steps[1]!].findingValues, 'Insufficient (items needed)'];
    const saved = await call(pm, 'PUT', `/projects/${setupProject.id}/setup/brief`, { expectedRevision: view.revision, content });
    expect(saved.statusCode, saved.body).toBe(200);
    const confirmed = await call(pm, 'POST', `/projects/${setupProject.id}/setup/brief/confirm`, { expectedRevision: saved.json().revision });
    expect(confirmed.statusCode, confirmed.body).toBe(200);
    view = (await call(pm, 'GET', `/projects/${setupProject.id}/setup/brief`)).json();
    expect(view.sendBacks[0]).toMatchObject({ status: 'ADDRESSED', addressedRevision: confirmed.json().revision });
    // The SME sees the new values, and the step they had rules on is flagged, not changed.
    const ctx = (await app.inject({ method: 'GET', url: `/api/v1/me/tasks/${taskId}/v4/authoring`, headers: { cookie } })).json();
    expect(ctx.setup.steps[1].findingValues).toContain('Insufficient (items needed)');
    expect(ctx.setupFlags).toEqual([{ step: steps[1], parts: ['finding_values'] }]);
    const review = (await call(pm, 'GET', `/projects/${setupProject.id}/forge-tasks/${taskId}`)).json();
    expect((review.v4 ?? review).setupFlags).toEqual([{ step: steps[1], parts: ['finding_values'] }]);
    // Review of PR #163: the export waits until the task's SME has looked at the changed step.
    const waiting = (await call(pm, 'GET', `/projects/${setupProject.id}/v4-export`)).json();
    expect(waiting.reasons.join(' ')).toMatch(/Setup changed on .* after it was authored/);
    expect((await call(pm, 'POST', `/projects/${setupProject.id}/v4-exports`, {})).statusCode).toBe(409);
    // The PM sends the approved task back; the SME looks, saves (which clears the flag), signs off and resubmits.
    const back = await call(pm, 'POST', `/projects/${setupProject.id}/tasks/${taskId}/send-back`, { notes: 'Setup changed on a step you have rules on; please look at it.', expectedRevision: review.expectedRevision });
    expect(back.statusCode, back.body).toBe(200);
    const meUrl = `/api/v1/me/tasks/${taskId}`;
    const asSme = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url: `${meUrl}${url}`, headers: { cookie, ...(method === 'GET' ? {} : key()) }, ...(payload === undefined ? {} : { payload: payload as object }) });
    const current = (await asSme('GET', '')).json();
    const mine = (await asSme('GET', '/v4/authoring')).json().authoring;
    const resaved = await asSme('PUT', '/v4', { expectedRevision: current.revision, output: {}, procedure: current.procedure.values, authoring: mine });
    expect(resaved.statusCode, resaved.body).toBe(200);
    expect((await asSme('GET', '/v4/authoring')).json().setupFlags).toEqual([]);
    const resigned = await asSme('POST', '/v4/sign-off', { expectedRevision: resaved.json().revision, confirm: true });
    expect(resigned.statusCode, resigned.body).toBe(200);
    const resubmitted = await asSme('POST', '/submit', { expectedRevision: resigned.json().revision, syntheticDeclaration: true });
    expect(resubmitted.statusCode, resubmitted.body).toBe(200);
    const reviewAgain = (await call(pm, 'GET', `/projects/${setupProject.id}/forge-tasks/${taskId}`)).json();
    const approvedAgain = await call(pm, 'POST', `/projects/${setupProject.id}/tasks/${taskId}/decision`, { decision: 'APPROVE', expectedVersion: 2, expectedRevision: reviewAgain.expectedRevision, comments: [] });
    expect(approvedAgain.statusCode, approvedAgain.body).toBe(200);
    // Re-export through the normal path: the new Setup revision and the send-back it answers travel with it.
    const again = await call(pm, 'POST', `/projects/${setupProject.id}/v4-exports`, {});
    expect(again.statusCode, again.body).toBe(201);
    const row = await db.benchmarkV3Export.findFirstOrThrow({ where: { clientId, sha256: again.json().export_sha256 } });
    const b = row.body as Record<string, any>;
    expect(b.setup_brief.revision).toBe(confirmed.json().revision);
    // The RL Gym refuses a changed Setup at the same revision: the re-export's Setup revision moves on with the brief.
    expectGymSetup(b);
    expect(b.setup.revision).toBe(confirmed.json().revision);
    expect(b.setup.revision).toBeGreaterThan(body0Revision);
    expect(b.setup_brief.addresses_send_backs).toEqual([body.send_back_id]);
    expect(b.setup_brief.content.correction).toMatchObject({ reason: 'The RL Gym asked for step 2\'s values.', sendBacks: [body.send_back_id] });
    evidence.sendBack = { sendBackId: body.send_back_id, reopenedFrom: view.reopened, addressedRevision: confirmed.json().revision, flags: ctx.setupFlags, reExportSha256: row.sha256 };
  }, 120_000);
});

describe('The export carries the library\'s fact catalog and the fact map for the template\'s case kinds (owner, 20 Dec)', () => {
  it('the Admin imports one map per set of case kinds; publishing carries them; the export ships the one covering the template, or says why none', async () => {
    const read = (f: string) => JSON.parse(readFileSync(`${LIB_DIR}/${f}`, 'utf8')) as { facts: Record<string, unknown>; case_kinds: string[]; catalog?: object };
    const kyc = read(process.env.AUTHORING_SETUP_SME_FACT_MAP ?? 'rlgym-fact-map.kyc4-application-file.draft.json');
    const aml = read(process.env.AUTHORING_SETUP_SME_OTHER_FACT_MAP ?? 'rlgym-fact-map.aml5-alert.draft.json');
    const kinds = ((template.case_kinds as { name: string }[]).map((k) => k.name)).sort();
    expect(kinds.every((k) => kyc.case_kinds.includes(k))).toBe(true);
    expect(kinds.some((k) => aml.case_kinds.includes(k))).toBe(false);
    const url = `/projects/${libraryProject.id}/policy/library/fact-maps`;
    // Only the Admin imports. Refused, with nothing stored: a fact the catalog lacks, no case_kinds, a map made for
    // another catalog version.
    expect((await call(pm, 'POST', url, { factMap: kyc })).statusCode).toBe(403);
    const bad = await call(admin, 'POST', url, { factMap: { ...kyc, facts: { ...kyc.facts, not_a_catalog_fact: { from: 'field', path: 'x.y' } } } });
    expect(bad.statusCode).toBe(422);
    expect(bad.body).toContain('not_a_catalog_fact');
    const { case_kinds: _k, ...noKinds } = kyc;
    expect((await call(admin, 'POST', url, { factMap: noKinds })).statusCode).toBe(422);
    const stale = await call(admin, 'POST', url, { factMap: { ...kyc, catalog: { ...kyc.catalog, facts_sha256: 'f'.repeat(64) } } });
    expect(stale.statusCode).toBe(422);
    expect(stale.body).toContain('made for a different version of the fact catalog');
    // Review of PR #170: a map that doesn't say which catalog it was made for is refused too.
    const { facts_sha256: _f, ...catalogBlock } = (kyc.catalog ?? {}) as Record<string, unknown>;
    const unsaid = await call(admin, 'POST', url, { factMap: { ...kyc, catalog: catalogBlock } });
    expect(unsaid.statusCode).toBe(422);
    expect(unsaid.body).toContain('doesn\'t say which fact catalog it was made for');
    expect(await db.policyFactMap.count({ where: { projectId: libraryProject.id } })).toBe(0);

    // Before any map: the Benchmark tab says the export goes without one, naming the template's case kinds.
    const before = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId: libraryProject.id }, orderBy: { revision: 'desc' } });
    let state = (await call(pm, 'GET', `/projects/${setupProject.id}/v4-export`)).json();
    expect(state.reasons).toEqual([]);
    expect(state.factMap).toBeNull();
    expect(state.notices).toEqual([`No fact map for the case kinds ${kinds.join(', ')} in library revision ${before.revision}. The export goes without a fact map, and the RL Gym shows the facts as unmapped.`]);

    // Two maps, for different case kinds, live side by side; a map sharing case kinds with another is refused.
    const one = await call(admin, 'POST', url, { factMap: kyc });
    expect(one.statusCode, one.body).toBe(201);
    expect(one.json()).toMatchObject({ version: 1, sha256: jcsSha256(kyc), facts: Object.keys(kyc.facts).length, caseKinds: [...kyc.case_kinds].sort(), unchanged: false });
    const two = await call(admin, 'POST', url, { factMap: aml });
    expect(two.statusCode, two.body).toBe(201);
    expect((await call(admin, 'POST', url, { factMap: kyc })).json()).toMatchObject({ version: 1, unchanged: true });
    const clash = await call(admin, 'POST', url, { factMap: { ...aml, case_kinds: [...aml.case_kinds, kinds[0]!] } });
    expect(clash.statusCode).toBe(422);
    expect(clash.body).toContain(`Fact map version 1 already serves ${kinds[0]}`);
    let view = (await call(admin, 'GET', `/projects/${libraryProject.id}/policy/library`)).json();
    expect(view.factMaps.map((m: { version: number; published: boolean }) => [m.version, m.published])).toEqual([[2, false], [1, false]]);
    expect(view.factMapUses).toEqual([expect.objectContaining({ projectId: setupProject.id, caseKinds: kinds, mapVersion: null, notice: expect.stringContaining(`No fact map for the case kinds ${kinds.join(', ')}`) })]);

    // Publishing with no rule changed makes a new revision only because the maps are new; again, nothing changes.
    const published = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library/publications`, {});
    expect(published.statusCode, published.body.slice(0, 300)).toBe(201);
    expect(published.json().revision).toBe(before.revision + 1);
    expect((await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library/publications`, {})).json()).toMatchObject({ unchanged: true, revision: before.revision + 1 });
    // Review of PR #170: a revision never pairs a catalog with a map made for another version of it. A newer catalog
    // (one fact's entry changed) stored after the map was imported: publishing is refused, naming the map.
    const stored = await db.projectFactCatalog.findFirstOrThrow({ where: { projectId: libraryProject.id }, orderBy: { version: 'desc' } });
    const cat = stored.catalog as { version: number; facts: { id: string; label?: string }[] };
    const mapped = Object.keys(kyc.facts)[0]!;
    const newer = await db.projectFactCatalog.create({ data: { clientId, projectId: libraryProject.id, version: stored.version + 1, createdById: admin.user.id,
      catalog: { ...cat, version: cat.version + 1, facts: cat.facts.map((f) => (f.id === mapped ? { ...f, label: `${f.label ?? f.id} (changed)` } : f)) } } });
    const offCatalog = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library/publications`, {});
    expect(offCatalog.statusCode).toBe(422);
    expect(offCatalog.body).toContain('Fact map version 1 does not fit the fact catalog this revision is written over');
    // The catalog tables are append-only: the original catalog is stored again as the newest, as the Admin would.
    await db.projectFactCatalog.create({ data: { clientId, projectId: libraryProject.id, version: newer.version + 1, createdById: admin.user.id, catalog: stored.catalog as object } });
    const row = await db.policyLibraryExport.findFirstOrThrow({ where: { projectId: libraryProject.id }, orderBy: { revision: 'desc' } });
    expect(row.contentSha256).toBe(before.contentSha256);
    expect((row.factMaps as { sha256: string }[]).map((m) => m.sha256).sort()).toEqual([jcsSha256(kyc), jcsSha256(aml)].sort());
    view = (await call(admin, 'GET', `/projects/${libraryProject.id}/policy/library`)).json();
    expect(view.factMaps.every((m: { published: boolean }) => m.published)).toBe(true);
    expect(view.factMapUses[0]).toMatchObject({ mapVersion: 1, notice: null });

    // The export picks the map covering the template's case kinds, and ships it with the catalog and who exported.
    state = (await call(pm, 'GET', `/projects/${setupProject.id}/v4-export`)).json();
    expect(state.notices).toEqual([]);
    expect(state.factMap).toMatchObject({ version: 1, sha256: jcsSha256(kyc) });
    const exported = await call(pm, 'POST', `/projects/${setupProject.id}/v4-exports`, {});
    expect([200, 201], exported.body.slice(0, 300)).toContain(exported.statusCode);
    const body = (await db.benchmarkV3Export.findFirstOrThrow({ where: { clientId, sha256: exported.json().export_sha256 } })).body as Record<string, any>;
    const catalog = files().factCatalog as { catalog_id: string; version: number };
    expect(body.rule_library.revision).toBe(row.revision);
    expect(body.rule_library.library.fact_catalog).toBe(`${catalog.catalog_id}@${catalog.version}`);
    expect(body.rule_library.catalog).toEqual({ name: body.rule_library.library.fact_catalog, sha256: jcsSha256(catalog), document: catalog });
    expect(body.rule_library.fact_map).toEqual({ sha256: jcsSha256(kyc), map: kyc });
    expect(body.exported_by).toEqual({ id: pm.user.id, name: 'Fixture PM', role: 'PM' });
    expect(Number.isNaN(Date.parse(body.exported_at))).toBe(false);
    expect(body.exported_at).toMatch(/Z$/);

    // None, or more than one, serving the case kinds: no map, and the reason names them.
    const { pickFactMap } = await import('../src/policy/fact-map');
    const m = (version: number, caseKinds: string[]) => ({ id: randomUUID(), version, sha256: String(version).repeat(64).slice(0, 64), caseKinds });
    expect(pickFactMap([m(1, ['a', 'b']), m(2, ['c'])], ['a', 'b'], 3).map?.version).toBe(1);
    expect(pickFactMap([m(1, ['a']), m(2, ['b'])], ['a', 'b'], 3)).toEqual({ map: null, notice: 'No fact map for the case kinds a, b in library revision 3. The export goes without a fact map, and the RL Gym shows the facts as unmapped.' });
    expect(pickFactMap([m(1, ['a', 'b']), m(2, ['a', 'b', 'c'])], ['a', 'b'], 3).notice).toBe('More than one fact map in library revision 3 serves the case kinds a, b (versions 1, 2). The export goes without a fact map, and the RL Gym shows the facts as unmapped.');
    evidence.exportCatalog = { revision: row.revision, catalog: body.rule_library.catalog.name, catalog_sha256: body.rule_library.catalog.sha256, fact_map_sha256: body.rule_library.fact_map.sha256, template_case_kinds: kinds, maps: view.factMaps.map((x: { version: number; caseKinds: string[]; sha256: string }) => ({ version: x.version, caseKinds: x.caseKinds, sha256: x.sha256 })) };
  }, 120_000);
});

describe('Review of PR #163: what the export can carry', () => {
  it('a rule excluded from the library after a task named it blocks the export; a newer draft does not hide an approved rule', async () => {
    const { taskId, cookie } = lastExport!;
    const authoring = (await app.inject({ method: 'GET', url: `/api/v1/me/tasks/${taskId}/v4/authoring`, headers: { cookie } })).json();
    const firstStep = Object.keys(authoring.authoring.steps).find((n) => authoring.authoring.steps[n].rules.length)!;
    const named = authoring.authoring.steps[firstStep].rules[0] as { ruleKey: string; version: number };
    const rule = await db.policyRule.findFirstOrThrow({ where: { projectId: libraryProject.id, ruleKey: named.ruleKey }, include: { versions: { orderBy: { version: 'asc' } } } });
    const top = rule.versions.at(-1)!;
    // A newer ordinary draft above the approved version: the SME's list still offers the approved one.
    await db.policyRuleVersion.create({ data: { clientId, ruleId: rule.id, version: top.version + 1, state: 'DRAFT', body: top.body as object, contentHash: 'd'.repeat(64), origin: 'edit', editedById: admin.user.id } });
    await db.policyRule.update({ where: { id: rule.id }, data: { latestVersion: top.version + 1 } });
    const offered = (await app.inject({ method: 'GET', url: `/api/v1/me/tasks/${taskId}/v4/authoring`, headers: { cookie } })).json().library.rules.find((r: { ruleKey: string }) => r.ruleKey === named.ruleKey);
    expect(offered).toMatchObject({ ruleKey: named.ruleKey, version: named.version });
    expect((await call(pm, 'GET', `/projects/${setupProject.id}/v4-export`)).json().reasons).toEqual([]);
    // The Admin excludes the rule and publishes the library again: the task names a rule the export no longer ships.
    const draft = await db.policyRuleVersion.findFirstOrThrow({ where: { ruleId: rule.id }, orderBy: { version: 'desc' } });
    const ex = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/rule-versions/${draft.id}/exclude`, { expectedContentHash: draft.contentHash, reason: 'Withdrawn by the bank.' });
    expect(ex.statusCode, ex.body).toBe(200);
    const published = await call(admin, 'POST', `/projects/${libraryProject.id}/policy/library/publications`, {});
    expect(published.statusCode, published.body.slice(0, 500)).toBe(201);
    const state = (await call(pm, 'GET', `/projects/${setupProject.id}/v4-export`)).json();
    expect(state.reasons.join(' ')).toContain(`names ${named.ruleKey} version ${named.version}, which is not in library revision`);
    const refused = await call(pm, 'POST', `/projects/${setupProject.id}/v4-exports`, {});
    expect(refused.statusCode).toBe(409);
    expect((await app.inject({ method: 'GET', url: `/api/v1/me/tasks/${taskId}/v4/authoring`, headers: { cookie } })).json().library.rules.some((r: { ruleKey: string }) => r.ruleKey === named.ruleKey)).toBe(false);
    evidence.review163 = { excluded: named.ruleKey, reasons: state.reasons };
  }, 120_000);

  it('fact values are typed; a different library flags every step', async () => {
    const { factUnusable, factValueFits } = await import('../src/benchmark-v3/v4-fact-values');
    const { stepChanges } = await import('../src/benchmark-v3/v4-setup-brief');
    expect(factUnusable({ type: 'string', allowed: [], label: 'Free words' })).toMatch(/can't be used/);
    expect(factUnusable({ type: 'string', allowed: ['a', 'b'], label: 'Choice' })).toBeNull();
    expect(factValueFits({ type: 'number', label: 'n' }, 3)).toBe(true);
    expect(factValueFits({ type: 'number', label: 'n' }, '3')).toBe(false);
    expect(factValueFits({ type: 'date', label: 'd' }, { from: '2026-01-01', to: '2026-03-31' })).toBe(true);
    expect(factValueFits({ type: 'date', label: 'd' }, { from: '2026-04-01', to: '2026-03-31' })).toBe(false);
    expect(factValueFits({ type: 'date', label: 'd' }, 'sometime in spring')).toBe(false);
    const step = { meaning: 'm', findingValues: ['a'], values: [], sop: [], notInSop: true };
    const base = { documents: [], library: { projectId: randomUUID(), libraryId: 'x' }, steps: { One: step, Two: step }, routing: { queues: [], roles: [], timeZone: '' }, accepted: [] };
    expect(stepChanges(base as never, { ...base, library: { projectId: randomUUID(), libraryId: 'y' } } as never)).toEqual({ One: ['library'], Two: ['library'] });
    expect(stepChanges(base as never, base as never)).toEqual({});
  });
});

describe('Judge disagreements as judged-point items of an SME review batch (20 Dec)', () => {
  it('the RL Gym sends a judged point; only the assigned SME decides met or not met; the decision goes back the existing way', async () => {
    const { taskId, cookie } = lastExport!;
    // A second app on the same scratch database, with a fake RL Gym that records what it is sent (never a live call).
    const sent: { url: string; body: Record<string, any> }[] = [];
    const gym = await buildApp({
      config: loadConfig({ ...env, RLGYM_API_URL: 'http://127.0.0.1:8200', RLGYM_FORGE_CLIENT_KEY: 'test-rlgym-forge-key' }), db, logger: false, pingRedis: async () => true, storage,
      selectionGate: { check: async () => ({ ok: true, enrollmentId: null, snapshot: {} }) }, v4Assistant: new MockV4Assistant(), environmentReader: environments,
      outboundFetch: (async (url: string, init: { body?: string }) => {
        const body = JSON.parse(init.body ?? '{}');
        sent.push({ url, body });
        return { status: 201, text: async () => JSON.stringify({ data: { batch_id: body.batch_id, state: 'decided' }, meta: { request_id: `req-${sent.length}` } }) };
      }) as never,
    });
    await gym.ready();
    try {
      const anvilKey = `rlgym-anvil-${randomUUID()}`;
      await db.apiClient.create({ data: { clientId, name: 'RL Gym (scratch)', kind: 'ANVIL', keyHash: sha256(anvilKey), issuedById: admin.user.id } });
      const point = { step_key: '2', step_name: lastExport!.steps[1]!, rule_id: 'R-FIXTURE', version: 1, point: 'The agent names which document proves the address.', agent_text: 'Address proven by the utility bill dated 2026-11-02.' };
      const itemId = `ep-1:2:R-FIXTURE@1`;
      const batch = (over: Record<string, unknown> = {}) => ({ schema: 'rlgym.sme-review-package.v1', batch_id: `smr-${randomUUID().slice(0, 8)}`, run_id: 'run-1', scoring_pass: { pass: 1, reason: 'placeholder' }, tasks: [{ task_id: taskId, revision: 2, episodes: [{ item_id: itemId, episode_id: 'ep-1', kind: 'judged_point', case_id: 'case-1', judged_point: point, ...over }] }] });
      const send = (body: object) => gym.inject({ method: 'POST', url: `/api/v1/projects/${setupProject.id}/run-reviews`, headers: { authorization: `Bearer ${anvilKey}`, ...key() }, payload: body });
      // A judged point without its fields is refused; a proper one is taken.
      expect((await send(batch({ judged_point: { ...point, point: '' } }))).statusCode).toBe(422);
      const taken = await send(batch());
      expect(taken.statusCode, taken.body).toBe(202);
      const ref = taken.json().forge_batch_ref;
      // The PM assigns the task's own SME as its reviewer (the existing flow).
      const t = await db.taskInstance.findFirstOrThrow({ where: { id: taskId }, include: { assignedTo: true } });
      const assigned = await gym.inject({ method: 'POST', url: `/api/v1/projects/${setupProject.id}/run-reviews/${ref}/assignments`, headers: { ...pm.headers, ...key() }, payload: { taskId, smeUserId: t.assignedTo!.smeUserId } });
      expect(assigned.statusCode, assigned.body).toBeLessThan(300);
      // The PM sees it but may not decide it.
      const staff = (await gym.inject({ method: 'GET', url: `/api/v1/projects/${setupProject.id}/run-reviews`, headers: pm.headers })).json();
      expect(staff.items.find((b: { ref: string }) => b.ref === ref).items[0].episode.judged_point).toMatchObject({ rule_id: 'R-FIXTURE' });
      const byPm = await gym.inject({ method: 'POST', url: `/api/v1/projects/${setupProject.id}/run-reviews/${ref}/decisions`, headers: { ...pm.headers, ...key() }, payload: { decisions: [{ itemId, decision: 'met', rationale: 'Looks fine.' }] } });
      expect(byPm.statusCode).toBe(403);
      const sme = (body: object) => gym.inject({ method: 'POST', url: `/api/v1/me/run-reviews/${ref}/decisions`, headers: { cookie, ...key() }, payload: body });
      // A judged point takes met / not met (or can't assess), never the score decisions.
      expect((await sme({ decisions: [{ itemId, decision: 'agent_failure', rationale: 'x' }] })).statusCode).toBe(422);
      const mine = (await gym.inject({ method: 'GET', url: '/api/v1/me/run-reviews', headers: { cookie } })).json();
      expect(mine.items.find((b: { ref: string }) => b.ref === ref).items[0].episode.kind).toBe('judged_point');
      const decided = await sme({ decisions: [{ itemId, decision: 'not_met', rationale: 'It names the bill but not that the bill is within 90 days, as the point asks.' }] });
      expect(decided.statusCode, decided.body).toBe(201);
      const out = sent.find((x) => x.url.includes('/sme-review-batches/'))!;
      expect(out.body).toMatchObject({ schema: 'rlgym.sme-decisions.v1', decisions: [{ item_id: itemId, decision: 'not_met', verdict: 'not_met', criterion_id: 'R-FIXTURE@1', rationale: expect.stringContaining('90 days') }] });
      expect(out.body.decisions[0].decided_by).toBeTruthy();
      expect(out.body.decisions[0]).not.toHaveProperty('score_pass');
      // An ordinary episode never takes met / not met.
      const plain = await send({ schema: 'rlgym.sme-review-package.v1', batch_id: `smr-${randomUUID().slice(0, 8)}`, run_id: 'run-1', tasks: [{ task_id: taskId, revision: 2, episodes: [{ item_id: 'ep-2', score: 40 }] }] });
      const plainRef = plain.json().forge_batch_ref;
      await gym.inject({ method: 'POST', url: `/api/v1/projects/${setupProject.id}/run-reviews/${plainRef}/assignments`, headers: { ...pm.headers, ...key() }, payload: { taskId, smeUserId: t.assignedTo!.smeUserId } });
      expect((await gym.inject({ method: 'POST', url: `/api/v1/me/run-reviews/${plainRef}/decisions`, headers: { cookie, ...key() }, payload: { decisions: [{ itemId: 'ep-2', decision: 'met', rationale: 'x' }] } })).statusCode).toBe(422);
      evidence.judgedPoint = { ref, sent: out.body };
    } finally {
      await gym.close();
    }
  }, 120_000);
});

describe('Environments the release fits later (owner, 20 Dec)', () => {
  it('the SME sees the frozen fits plus Studio\'s later_covered, once each, with tools; a later one is accepted for a tool request', async () => {
    const { taskId, cookie } = lastExport!;
    const url = `/api/v1/me/tasks/${taskId}/v4/authoring`;
    const before = (await app.inject({ method: 'GET', url, headers: { cookie } })).json().environments as { id: string; key: string; version: number }[];
    const later = { id: randomUUID(), key: 'later-environment', version: 3, model_ref: 'm', catalog_version: 1 };
    const dup = before[0] ? { id: before[0].id, key: before[0].key, version: before[0].version, model_ref: 'm', catalog_version: 1 } : null;
    await db.studioV4FitStatus.create({ data: { templateId, seq: BigInt(Date.now()), sha256: 'f'.repeat(64), fitted: [], laterCovered: [later, ...(dup ? [dup] : [])] } });
    const after = (await app.inject({ method: 'GET', url, headers: { cookie } })).json().environments as { id: string; key: string; version: number; tools: string[] | null }[];
    expect(after.map((e) => e.id)).toEqual([...before.map((e) => e.id), later.id]);
    expect(after.find((e) => e.id === later.id)).toMatchObject({ key: 'later-environment', version: 3, tools: expect.arrayContaining(['policy.read']) });
    // A release with no frozen fits (as all releases made before D-81): later_covered alone lists the environments.
    const release = await db.studioV4Release.findUniqueOrThrow({ where: { templateId } });
    const { environmentsOf } = await import('../src/routes/v4-sme-authoring');
    const only = await environmentsOf(db, { templateId, handoff: { ...(release.handoff as object), fits: [] } }, environments);
    expect(only.map((e) => e.id)).toEqual([later.id, ...(dup ? [dup.id] : [])]);
    expect(only.every((e) => Array.isArray(e.tools) && e.tools.length > 0)).toBe(true);
    const done = await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } });
    const open = await db.taskInstance.create({ data: { clientId, projectId: done.projectId, taskType: 'AUTHORING', assignedToId: done.assignedToId, status: 'ASSIGNED' } });
    const ask = (environment: string) => app.inject({ method: 'POST', url: `/api/v1/me/tasks/${open.id}/v4/tool-requests`, headers: { cookie, ...key() }, payload: { need: 'Read a scanned tax notice', environment } });
    const asked = await ask(later.id);
    expect(asked.statusCode, asked.body).toBe(201);
    expect((await ask(randomUUID())).statusCode).toBe(422);
  });
});

describe('Author from a document fills the new tabs (owner, 20 Dec)', () => {
  it('on a library project the AI proposes the tabs\' text parts with sources; the SME judges; kept values come back for the tabs, unsaved', async () => {
    const { taskId, cookie } = lastExport!;
    const done = await db.taskInstance.findUniqueOrThrow({ where: { id: taskId } });
    const open = await db.taskInstance.create({ data: { clientId, projectId: done.projectId, taskType: 'AUTHORING', assignedToId: done.assignedToId, status: 'ASSIGNED' } });
    const base = `/api/v1/me/tasks/${open.id}`;
    const text = [
      'Short name for the task: review of a new account application.',
      'What starts the work: an alert or request event arrives in the onboarding queue.',
      'Business context: this work matters because onboarding risk sits with the bank, in two or three sentences.',
      'Deliverable handed over at the end of the work: a recommendation with the audit trail.',
      'Scope covers individual accounts; business accounts are out of scope for this work.',
      'Input contract: the agent is given the application identifiers and the records it starts from.',
    ].join('\n');
    const boundary = `----doc${randomUUID()}`;
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="declaration"\r\n\r\ntrue\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="procedure.docx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n`),
      await docxWithText(text), Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const up = await app.inject({ method: 'POST', url: `${base}/v4/documents`, headers: { cookie, ...key(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
    expect(up.statusCode, up.body).toBe(201);
    const started = await app.inject({ method: 'POST', url: `${base}/v4/drafts`, headers: { cookie, ...key() }, payload: { sourceId: up.json().id } });
    expect(started.statusCode, started.body).toBe(202);
    await Promise.all(draftJobs.splice(0));
    const run = (await app.inject({ method: 'GET', url: `${base}/v4/drafts/latest`, headers: { cookie } })).json().run;
    expect(run.status, JSON.stringify(run)).toBe('READY');
    const tabs = (run.items as { itemId: string; target: string; label: string; source: { ref: string } }[]).filter((i) => i.target === 'authoring');
    expect(tabs.length).toBeGreaterThan(0);
    for (const i of tabs) {
      expect(i.itemId).toMatch(/^authoring:(assignment\.(title|trigger|businessContext|deliverable|scope)|inputs\.inputContract)$/);
      expect(i.label).toMatch(/^(Assignment|Inputs and tools) · /);
      expect(i.source.ref).toContain('procedure.docx');
    }
    const judge = (over: Record<string, unknown>) => app.inject({ method: 'POST', url: `${base}/v4/drafts/${run.id}/judgements`, headers: { cookie, ...key() }, payload: { judgements: (run.items as { itemId: string }[]).map((i) => over[i.itemId] ?? { itemId: i.itemId, decision: 'correct' }) } });
    // A changed value longer than its part allows is refused.
    const first = tabs[0]!;
    const tooLong = await judge({ [first.itemId]: { itemId: first.itemId, decision: 'change', value: 'x'.repeat(2001) } });
    expect(tooLong.statusCode).toBe(422);
    const kept = await judge({ [first.itemId]: { itemId: first.itemId, decision: 'change', value: 'The SME\'s own words.' } });
    expect(kept.statusCode, kept.body).toBe(200);
    const authoring = kept.json().authoring as Record<string, string>;
    expect(authoring[first.itemId.slice('authoring:'.length)]).toBe('The SME\'s own words.');
    expect(Object.keys(authoring).length).toBe(tabs.length);
    // Nothing is saved for the SME: the task's draft is unchanged until the SME saves.
    const after = await db.taskInstance.findUniqueOrThrow({ where: { id: open.id } });
    expect(JSON.stringify(after.drafting ?? null)).not.toContain('The SME\'s own words.');
    evidence.docToTabs = { items: run.items.length, tabs: tabs.map((i) => i.itemId) };
  }, 120_000);
});

describe('Reading an environment version\'s tools from Studio (20 Dec)', () => {
  it('asks Studio by version_id and reads each operation\'s tool_id', async () => {
    const { StudioEnvironmentReader } = await import('../src/anvil/studio-environment');
    const asked: string[] = [];
    const id = randomUUID();
    const reader = new StudioEnvironmentReader('http://127.0.0.1:19180', 'scratch-key', (async (url: string) => {
      asked.push(url);
      const ok = url === `http://127.0.0.1:19180/api/v1/registry/v4/environment-versions?version_id=${id}`;
      return { status: ok ? 200 : 404, text: async () => JSON.stringify(ok ? { environment: { id, key: 'env', version: 5, operations: [
        { kind: 'read', tool_id: 'account.read', entity: 'account' }, { kind: 'write', tool_id: 'case.note' }, { tool_id: 'account.read' },
      ] } } : { error: 'not found' }) };
    }) as never);
    expect(await reader.tools(id)).toEqual({ ok: true, tools: ['account.read', 'case.note'] });
    expect(asked).toHaveLength(1);
    expect((await reader.tools(randomUUID())).ok).toBe(false);
  });
});

describe('The submit check matches the SME task screen (readiness gap 6, owner 20 Dec)', () => {
  it('a library task with the tabs filled and an empty procedure submits; an unfitted environment, one without step.record, or no source is refused, tab by tab', async () => {
    const sme = await db.smeUser.create({ data: { clientId, displayName: 'Fixture SME Two', contactEmail: `${randomUUID()}@example.test`, identityStatus: 'VERIFIED' } });
    const candidate = await db.candidate.create({ data: { clientId, smeUserId: sme.id, country: 'US' } });
    await db.projectAssignment.create({ data: { clientId, projectId: setupProject.id, candidateId: candidate.id } });
    const { token } = await createCandidateSession(db, { clientId, smeUserId: sme.id, ttlHours: 1 });
    const cookie = `${CANDIDATE_SESSION_COOKIE}=${token}`;
    const task = await db.taskInstance.create({ data: { clientId, projectId: setupProject.id, taskType: 'AUTHORING', assignedToId: candidate.id, status: 'ASSIGNED' } });
    const base = `/api/v1/me/tasks/${task.id}`;
    const me = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url: `${base}${url}`, headers: { cookie, ...(method === 'GET' ? {} : key()) }, ...(payload === undefined ? {} : { payload: payload as object }) });
    const ctx = (await me('GET', '/v4/authoring')).json();
    const env = ctx.environments[0] as { id: string; key: string; version: number; tools: string[] };
    expect(env.tools).toContain('step.record');
    const docs = ctx.setup.documents as { id: string; name: string }[];
    expect(docs.length).toBeGreaterThan(0);
    const steps: string[] = ctx.setup.steps.map((x: { name: string }) => x.name);
    const rules = ctx.library.rules as { ruleKey: string; version: number }[];
    const fact = (ctx.facts as { id: string; type: string; allowed: unknown[] }[]).find((f) => f.type === 'boolean') ?? ctx.facts[0];
    const authoring = {
      assignment: { title: 'Review a new application', trigger: 'A customer submits an application', businessContext: '', deliverable: '', caseKinds: [ctx.setup.caseKinds[0]], scope: '', language: '' },
      inputs: { inputContract: 'The application id.', environment: env.id, failure: 'retry_once_could_not_complete' },
      steps: Object.fromEntries(steps.map((x, i) => [x, { rules: [{ ruleKey: rules[i % rules.length]!.ruleKey, version: rules[i % rules.length]!.version, appliesTo: '', rationale: '', exception: '' }], duties: [] }])),
      rights: [], reviews: [{ name: 'Approval before opening', who: 'An officer', where: 'Approval record' }],
      situations: [{ facts: [{ fact: fact.id, value: fact.type === 'boolean' ? true : fact.allowed[0] }], cases: 3, note: '' }],
      output: {}, provenance: { sources: '', reviewerNotes: '', privateNotes: '' },
    };
    // The procedure has no items on a library project: it is saved empty, as on the SME screen.
    const v = (await me('GET', '')).json();
    expect(v.procedure.items).toEqual([]);
    let rev = v.revision as number;
    const save = async (a: unknown) => { const r = await me('PUT', '/v4', { expectedRevision: rev, output: {}, procedure: {}, authoring: a }); if (r.statusCode === 200) rev = r.json().revision; return r; };
    const signAndSheet = async () => {
      const signed = await me('POST', '/v4/sign-off', { expectedRevision: rev, confirm: true });
      expect(signed.statusCode, signed.body).toBe(200);
      rev = signed.json().revision;
      const boundary = `----sheet${randomUUID()}`;
      const sheet = await app.inject({ method: 'POST', url: `${base}/v4/signed-sheet`, headers: { cookie, ...key(), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload: Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="verifiedBy"\r\n\r\nFixture Verifier\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="signed.pdf"\r\nContent-Type: application/pdf\r\n\r\n`), Buffer.from('%PDF-1.4 fixture'), Buffer.from(`\r\n--${boundary}--\r\n`),
      ]) });
      expect(sheet.statusCode, sheet.body).toBe(201);
      rev = sheet.json().revision;
    };
    const problems = async () => (await me('POST', '/v4/check')).json().problems as { where: string; text: string }[];

    // 1. No source: refused on "Provenance and submit". Notes stay optional.
    expect((await save(authoring)).statusCode).toBe(200);
    await signAndSheet();
    expect(await problems()).toEqual([{ where: 'Provenance and submit', text: 'Cite at least one source: a Setup document you relied on, or the source in words.' }]);
    const refused = await me('POST', '/submit', { expectedRevision: rev, syntheticDeclaration: true });
    expect(refused.statusCode).toBe(422);
    expect(refused.body).toContain('Cite at least one source');

    // A document not in the project's Setup can't be cited.
    expect((await save({ ...authoring, provenance: { ...authoring.provenance, documents: ['not-a-setup-document'] } })).statusCode).toBe(422);

    // 2. An environment version the template isn't fitted to: refused on "Inputs and tools", naming the version.
    const unfitted = randomUUID();
    expect((await save({ ...authoring, inputs: { ...authoring.inputs, environment: unfitted } })).statusCode).toBe(200);
    expect((await problems()).filter((p) => p.where === 'Inputs and tools')).toEqual([{ where: 'Inputs and tools', text: `The environment version ${unfitted} is not one this template is fitted to. Choose one from the list.` }]);

    // 3. A fitted version without step.record: refused, naming it.
    withoutStepRecord.add(env.id);
    try {
      expect((await save({ ...authoring, provenance: { ...authoring.provenance, documents: [docs[0]!.id] } })).statusCode).toBe(200);
      await signAndSheet();
      expect(await problems()).toEqual([{ where: 'Inputs and tools', text: `${env.key} version ${env.version} has no step.record tool, so the agent's step records can't be graded. Choose a version that has it, or request the tool.` }]);
      const noRecord = await me('POST', '/submit', { expectedRevision: rev, syntheticDeclaration: true });
      expect(noRecord.statusCode).toBe(422);
      expect(noRecord.body).toContain('has no step.record tool');
    } finally { withoutStepRecord.delete(env.id); }

    // Review of PR #171: the cited document is checked at Submit too. Setup confirmed again without it: the citation
    // no longer counts, and with no words either, Submit is refused.
    const brief = await db.v4ProjectSetupBrief.findFirstOrThrow({ where: { projectId: setupProject.id, confirmed: true }, orderBy: { revision: 'desc' } });
    const content = brief.content as { documents: { id: string }[]; steps: Record<string, { sop?: { document: string }[] }> };
    const latestRev = (await db.v4ProjectSetupBrief.findFirstOrThrow({ where: { projectId: setupProject.id }, orderBy: { revision: 'desc' } })).revision;
    const dropped = { ...content, documents: content.documents.filter((x) => x.id !== docs[0]!.id),
      steps: Object.fromEntries(Object.entries(content.steps).map(([k, v]) => [k, { ...v, sop: (v.sop ?? []).filter((c) => c.document !== docs[0]!.id) }])) };
    await db.v4ProjectSetupBrief.create({ data: { projectId: setupProject.id, revision: latestRev + 1, templateId: brief.templateId, content: dropped as object, confirmed: true, actorId: brief.actorId, actorName: brief.actorName } });
    try {
      expect(await problems()).toEqual([
        { where: 'Provenance and submit', text: 'A cited document is no longer in Project Setup. Choose again from Setup\'s documents.' },
        { where: 'Provenance and submit', text: 'Cite at least one source: a Setup document you relied on, or the source in words.' },
      ]);
      expect((await me('POST', '/submit', { expectedRevision: rev, syntheticDeclaration: true })).statusCode).toBe(422);
    } finally {
      // Setup revisions are append-only: the PM confirms Setup again with the document back.
      await db.v4ProjectSetupBrief.create({ data: { projectId: setupProject.id, revision: latestRev + 2, templateId: brief.templateId, content: content as object, confirmed: true, actorId: brief.actorId, actorName: brief.actorName } });
    }

    // An approved version changes while the task still has the old links in its saved draft.
    const linked = rules[0]!;
    const rule = await db.policyRule.findFirstOrThrow({ where: { projectId: libraryProject.id, ruleKey: linked.ruleKey }, include: { versions: { orderBy: { version: 'desc' } } } });
    const current = rule.versions.find((v) => v.version === linked.version)!;
    const nextVersion = rule.versions[0]!.version + 1;
    await db.policyRuleVersion.create({ data: {
      clientId, ruleId: rule.id, version: nextVersion, state: 'REVIEWED',
      body: { ...(current.body as object), requirement: 'Updated wording for the fixture rule.' },
      contentHash: '1'.repeat(64), origin: 'edit', editedById: admin.user.id,
    } });
    const stale = `${linked.ruleKey} saved v${linked.version}, the library's approved version is v${nextVersion}.`;
    const refreshed = (await me('GET', '/v4/authoring')).json();
    expect(refreshed.authoring.steps[steps[0]!].rules[0].version).toBe(linked.version);
    expect(refreshed.savedRuleTexts).toEqual(expect.arrayContaining([expect.objectContaining({ ruleKey: linked.ruleKey, version: linked.version, text: expect.any(String) })]));
    expect(refreshed.library.rules).toEqual(expect.arrayContaining([expect.objectContaining({ ruleKey: linked.ruleKey, version: nextVersion, text: 'Updated wording for the fixture rule.' })]));
    expect(await problems()).toEqual(expect.arrayContaining([expect.objectContaining({ where: 'Steps and rules', text: expect.stringContaining(stale) })]));
    const readiness = await call(pm, 'GET', `/projects/${setupProject.id}/v4-export`);
    expect(readiness.json().reasons.join(' ')).toContain(stale);

    const rejected = await save(refreshed.authoring);
    expect(rejected.statusCode).toBe(422);
    expect(rejected.json().details.problems.join(' ')).toContain(stale);
    for (const { rules } of Object.values(authoring.steps)) for (const link of rules) {
      if (link.ruleKey === linked.ruleKey) link.version = nextVersion;
    }
    expect((await save({ ...authoring, provenance: { ...authoring.provenance, documents: [docs[0]!.id] } })).statusCode).toBe(200);
    const update = await db.auditEvent.findFirstOrThrow({ where: { entityId: task.id, action: 'task.rule_versions_updated' } });
    expect(update.after).toMatchObject({ updates: expect.arrayContaining([{ step: steps[0], ruleKey: linked.ruleKey, fromVersion: linked.version, toVersion: nextVersion }]) });
    expect((await problems()).some((p) => p.text.includes(stale))).toBe(false);
    await signAndSheet();

    // 4. Fitted, with step.record, a Setup document cited, the procedure and screen entries empty: it submits.
    const done = await me('POST', '/submit', { expectedRevision: rev, syntheticDeclaration: true });
    expect(done.statusCode, done.body).toBe(200);
    const kept = await db.taskSubmission.findFirstOrThrow({ where: { taskInstanceId: task.id }, orderBy: { version: 'desc' } });
    const out = kept.output as { procedure: unknown; screenEntries: unknown; authoring: { provenance: { documents: string[] } } };
    expect(out.procedure).toEqual({});
    expect(out.screenEntries).toEqual({});
    expect(out.authoring.provenance.documents).toEqual([docs[0]!.id]);
    evidence.submitCheck = { refused: ['no source', 'unfitted environment', 'no step.record'], submitted: task.id };
  }, 120_000);
});

describe('Publish: a superseded version\'s value gap is a warning; the latest is checked in full (owner, 20 Dec)', () => {
  it('a rule whose version 1 uses a value the catalog no longer lists, superseded by an approved version 2, publishes with a warning; with version 1 alone it is refused', async () => {
    const { library, requirements, factCatalog } = files();
    const gs = (factCatalog.facts as { id: string; allowed_values?: unknown[] }[]).find((f) => f.id === 'governing_state');
    // Find a rule whose version 1 names a governing_state value the catalog doesn't list and whose later version does.
    const listed = new Set(gs?.allowed_values ?? []);
    const valuesOf = (c: unknown): unknown[] => (!c || typeof c !== 'object' ? [] : Array.isArray(c) ? c.flatMap(valuesOf)
      : (c as { fact?: string; value?: unknown }).fact === 'governing_state' ? [(c as { value?: unknown }).value].flat() : Object.values(c as object).flatMap(valuesOf));
    const rule = (library.rules as { rule_id: string; versions: { version: number; condition: unknown }[] }[]).find((r) => r.versions.length > 1
      && valuesOf(r.versions[0]!.condition).some((v) => !listed.has(v)) && valuesOf(r.versions.at(-1)!.condition).every((v) => listed.has(v)) && valuesOf(r.versions.at(-1)!.condition).length);
    expect(rule, 'the library has a rule whose version 1 names an unlisted governing_state value').toBeTruthy();
    const keep = (r: typeof rule) => Object.fromEntries(Object.entries(requirements.requirements ?? requirements).filter(([k]) => r!.versions.some((v) => k === `${r!.rule_id}@${v.version}`)));
    const publishOne = async (name: string, r: NonNullable<typeof rule>) => {
      const project = await db.project.create({ data: { clientId, ownerId: admin.user.id, templateId, templateVersion: 1, name, status: 'IN_PROGRESS' } });
      const imp = await call(admin, 'POST', `/projects/${project.id}/policy/library-imports`, { library: { ...library, rules: [r] }, requirements: { requirements: keep(r) }, factCatalog });
      expect(imp.statusCode, imp.body.slice(0, 400)).toBe(201);
      expect(imp.json().report.warnings.join(' ')).toContain('is not a valid value for');
      const view = (await call(admin, 'GET', `/projects/${project.id}/policy/library`)).json();
      const shown = view.rules.flatMap((x: { draftVersions: { versionId: string; version: number; contentHash: string; importId: string }[] }) => x.draftVersions);
      const ok = await call(admin, 'POST', `/projects/${project.id}/policy/library/approvals`, { importId: shown[0].importId, versions: shown.map(({ importId: _i, ...d }: { importId: string }) => d) });
      expect(ok.json().approved.length).toBe(1);
      return call(admin, 'POST', `/projects/${project.id}/policy/library/publications`, {});
    };
    // Both versions approved: version 1's gap is a warning, naming the version that supersedes it; nothing is rewritten.
    const both = await publishOne('Superseded value gap', rule!);
    expect(both.statusCode, both.body.slice(0, 400)).toBe(201);
    const warnings = both.json().warnings as string[];
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(new RegExp(`^${rule!.rule_id} v1 condition.*is not a valid value for Governing state\\. \\(superseded by version ${rule!.versions.at(-1)!.version}\\)$`));
    const row = await db.policyLibraryExport.findFirstOrThrow({ where: { clientId, exportId: both.json().exportId } });
    const shipped = (JSON.parse(row.bytes) as { rules: { rule_id: string; versions: { version: number; condition: unknown }[] }[] }).rules[0]!;
    expect(shipped.versions.map((v) => v.version)).toEqual(rule!.versions.map((v) => v.version));
    expect(shipped.versions[0]!.condition).toEqual(rule!.versions[0]!.condition);
    // Version 1 alone is the latest: it is checked in full, and publish is refused.
    const alone = await publishOne('Latest value gap', { ...rule!, versions: [rule!.versions[0]!] });
    expect(alone.statusCode).toBe(422);
    expect(alone.body).toContain(`${rule!.rule_id} v1 condition`);
    evidence.superseded = { rule: rule!.rule_id, warning: warnings[0] };
  }, 120_000);
});
