import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { checkPackages } from '../src/policy/rule-check';

const KYC = () => checkPackages().get('kyc-judgment-openenv.facts@1')!;
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { createClient, createUser, db, idem, login, resetDb, testConfig } from './helpers';

/**
 * E-012 §3.4 (owner, 28 Nov 2026), end to end through the API: a draft with a mechanical problem is fixed by the system
 * when it opens on the review screen (one audited system edit, shown as "Fixed for you"); the PM's list and the batched
 * questions come from GET /policy/rule-check; nothing is approved and nothing blocks the expert. Synthetic text only.
 */
let app: FastifyInstance;
let cookie: string;
let projectId: string;
let documentVersionId: string;
const api = {
  get: (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { cookie } }),
  post: (url: string, payload: unknown) => app.inject({ method: 'POST', url: `/api/v1${url}`, headers: { cookie, ...idem() }, payload: payload as object }),
};
const BANK = ['Synthetic bank rules, effective January 1, 2026.', 'California joint owners must each give a taxpayer ID.', 'Teen joint accounts need a parent as joint owner.', 'Accounts with a risk score above 70 need enhanced due diligence.'].join('\n');
const BASE = { requirementType: 'obligation', visibility: 'agent_visible', applicability: { universal: false, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: null }, prerequisites: [], precedence: [], exceptions: { kind: 'none', items: [] }, effective: { from: null, to: null, conditionText: null }, evidenceNeeds: [], verificationHint: null, uncertainty: [] };
const LIB = { kind: 'policy', issuer: 'bank', jurisdiction: 'US-CA', subject: 'case', scope: { process: 'account_opening' } };
const line = (n: number) => BANK.split('\n')[n]!;

beforeAll(async () => {
  app = await buildApp({ config: testConfig(), db, pingRedis: async () => true, selectionGate: stubSelectionGate, storage: new MemoryStorage() });
});
afterAll(async () => {
  await app.close();
});
beforeEach(async () => {
  await resetDb();
  const clientId = (await createClient()).id;
  const pm = await createUser(clientId, ['PM']);
  const domain = await db.domain.create({ data: { clientId, name: 'Banking' } });
  // A template that binds facts: the project reviews in the review queue (the KYC Judgment route).
  const template = await db.template.create({ data: { clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'KYC judgment', anvilSpec: { policies: { policy_bindings: { fact_catalog: 'kyc-judgment-openenv.facts@1', facts: [{ fact: 'process', allowed_values: ['account_opening'] }] } } } } });
  projectId = (await db.project.create({ data: { clientId, ownerId: pm.id, templateId: template.id, templateVersion: 1, name: 'KYC judgment' } })).id;
  cookie = await login(app, pm.email);
  expect((await app.inject({ method: 'PUT', url: `/api/v1/projects/${projectId}/policy/fact-catalog`, headers: { cookie, ...idem() }, payload: KYC().fact_catalog })).statusCode).toBe(201);
  // No in-force date on the document: the check takes the one the document states.
  const d = await api.post(`/projects/${projectId}/policy/documents/text`, { title: 'Synthetic bank rules', text: BANK, format: 'txt', granularity: 'line', jurisdiction: 'US-CA' });
  expect(d.statusCode, d.body).toBe(201);
  documentVersionId = d.json().version.id;
});

async function draft(key: string, n: number, extra: Record<string, unknown>) {
  const r = await api.post(`/projects/${projectId}/policy/rules`, { documentVersionId, ruleKey: key, body: { ...BASE, title: key, requirement: line(n), library: LIB, ...extra }, citations: [{ fieldPath: 'requirement', role: 'supports', quote: line(n) }] });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { ruleId: string; contentHash: string };
}

describe('E-012 §3.4 through the API', () => {
  it('the system fixes a draft when it opens (audited, a system edit, never an approval) and the rule shows "Fixed for you"', async () => {
    const r = await draft('R-CA-TIN', 1, { condition: { fact: 'governing_state', op: 'eq', value: 'California' } });
    const before = await api.get(`/projects/${projectId}/policy/rule-check`);
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json().willFix).toEqual([{ ruleId: r.ruleId, ruleKey: 'R-CA-TIN', title: 'R-CA-TIN', fixes: ['When it applies: governing state “California” is written as its code “CA”, the value the cases carry.', 'In force from 2026-01-01: the document says “effective January 1, 2026”.'] }]);
    const prep = await api.post(`/projects/${projectId}/policy/rules/${r.ruleId}/prepare`, { expectedContentHash: r.contentHash });
    expect(prep.statusCode, prep.body).toBe(200);
    expect(prep.json().changed).toBe(true);
    const v = await db.policyRuleVersion.findFirstOrThrow({ where: { ruleId: r.ruleId }, orderBy: { version: 'desc' } });
    expect(v.state).toBe('DRAFT');
    expect(v.body).toMatchObject({ condition: { fact: 'governing_state', op: 'eq', value: 'CA' }, effective: { from: '2026-01-01' } });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { entityId: v.id, action: 'policy.rule_edited' }, orderBy: { createdAt: 'desc' } });
    expect(audit.after).toMatchObject({ preparedBy: 'system', checkFixes: [{ code: 'value_code' }, { code: 'in_force_from_document' }] });
    const detail = await api.get(`/projects/${projectId}/policy/rules/${r.ruleId}`);
    expect(detail.json().checkFixes).toEqual(['When it applies: governing state “California” is written as its code “CA”, the value the cases carry.', 'In force from 2026-01-01: the document says “effective January 1, 2026”.']);
    expect((await api.get(`/projects/${projectId}/policy/rule-check`)).json().willFix).toEqual([]);
  });

  it('the PM list and one batched question list; read only', async () => {
    await draft('R-TEEN', 2, { condition: { all: [{ fact: 'product', op: 'eq', value: 'teen_joint' }, { fact: 'product', op: 'eq', value: 'custodial' }] }, effective: { from: '2026-01-01', to: null, conditionText: null } });
    await draft('R-RISK', 3, { condition: null, effective: { from: '2026-01-01', to: null, conditionText: null }, library: { kind: 'policy' } });
    const before = await db.policyRuleVersion.findMany({ orderBy: { id: 'asc' }, select: { id: true, contentHash: true } });
    const res = (await api.get(`/projects/${projectId}/policy/rule-check`)).json();
    expect(res.checked).toBe(2);
    expect(res.pm.map((p: { ruleKey: string; code: string }) => `${p.ruleKey} ${p.code}`)).toEqual(['R-RISK library_details']);
    expect(res.questions.map((q: { ruleKeys: string[]; code: string }) => `${q.ruleKeys.join('+')} ${q.code}`)).toEqual(['R-RISK needs_number', 'R-TEEN never_applies']);
    expect(res.package).toMatchObject({ catalog: 'kyc-judgment-openenv.facts@1', catalogId: 'kyc-judgment-openenv.facts', projectCatalog: 'kyc-judgment-openenv.facts', sha256: KYC().package_sha256, publisher: 'studio' });
    // D-153: the project's own save counter is not Studio's version: an edit of the catalog keeps Studio's package.
    const edited = { ...KYC().fact_catalog, facts: KYC().fact_catalog.facts.map((f, i) => (i === 0 ? { ...f, description: `${f.description ?? ''} (edited, TEST)` } : f)) };
    expect((await app.inject({ method: 'PUT', url: `/api/v1/projects/${projectId}/policy/fact-catalog`, headers: { cookie, ...idem() }, payload: edited })).json()).toMatchObject({ version: 2 });
    expect((await api.get(`/projects/${projectId}/policy/rule-check`)).json().package).toMatchObject({ publisher: 'studio', sha256: KYC().package_sha256 });
    // D-157: the environment's catalog keeps Studio's identity after the edit (the library names it and the environment
    // checks it); the project's save is counted on the row.
    const stored = await db.projectFactCatalog.findFirstOrThrow({ where: { projectId }, orderBy: { version: 'desc' } });
    expect([stored.version, (stored.catalog as { catalog_id: string; version: number }).catalog_id, (stored.catalog as { version: number }).version]).toEqual([2, 'kyc-judgment-openenv.facts', 1]);
    // The same catalog again is no change.
    expect((await app.inject({ method: 'PUT', url: `/api/v1/projects/${projectId}/policy/fact-catalog`, headers: { cookie, ...idem() }, payload: edited })).json()).toMatchObject({ version: 2, unchanged: true });
    expect(await db.policyRuleVersion.findMany({ orderBy: { id: 'asc' }, select: { id: true, contentHash: true } })).toEqual(before);
  });

  it('D-144: another workflow’s project is checked against its own fact catalog (no KYC codes); a project with no catalog has no package', async () => {
    const p0 = await db.project.findUniqueOrThrow({ where: { id: projectId } });
    const domain = await db.domain.findFirstOrThrow({ where: { clientId: p0.clientId } });
    const aml = { schema_version: 'adi.utility.fact-catalog.v1', catalog_id: 'test-aml-uc2.facts', version: 1, owner: { kind: 'environment_version', id: 'test-aml-uc2-env@1' }, facts: [{ id: 'customer_risk_rating', label: 'Customer risk rating', type: 'enum', allowed_values: ['low', 'medium', 'high'], availability: 'case_data' }, { id: 'residency', label: 'Country of residence', type: 'string', availability: 'case_data' }] };
    // The rule save itself refuses a fact the project's catalog doesn't have (governing_state here), so the rules use this
    // catalog's facts; "India" is a value no package code covers. Without a catalog no condition can be saved at all.
    const RULES = [
      { key: 'R-RES', condition: { all: [{ fact: 'residency', op: 'not_in', value: ['IN'] }, { fact: 'customer_risk_rating', op: 'eq', value: 'high' }] } },
      { key: 'R-NAME', condition: { fact: 'residency', op: 'eq', value: 'India' } },
    ];
    async function project(name: string, catalog: typeof aml | null) {
      const template = await db.template.create({ data: { clientId: p0.clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: `TEST ${name}`, anvilSpec: catalog ? { policies: { policy_bindings: { fact_catalog: `${catalog.catalog_id}@${catalog.version}`, facts: [] } } } : {} } });
      const id = (await db.project.create({ data: { clientId: p0.clientId, ownerId: p0.ownerId, templateId: template.id, templateVersion: 1, name: `TEST ${name}` } })).id;
      if (catalog) expect((await app.inject({ method: 'PUT', url: `/api/v1/projects/${id}/policy/fact-catalog`, headers: { cookie, ...idem() }, payload: catalog })).statusCode).toBe(201);
      const d = await api.post(`/projects/${id}/policy/documents/text`, { title: 'Synthetic bank rules', text: BANK, format: 'txt', granularity: 'line', jurisdiction: 'IN' });
      expect(d.statusCode, d.body).toBe(201);
      const docVersion = d.json().version.id as string;
      for (const r of RULES) {
        const rule = await api.post(`/projects/${id}/policy/rules`, { documentVersionId: docVersion, ruleKey: r.key, body: { ...BASE, title: r.key, requirement: line(1), library: LIB, condition: catalog ? r.condition : null }, citations: [{ fieldPath: 'requirement', role: 'supports', quote: line(1) }] });
        expect(rule.statusCode, rule.body).toBe(201);
      }
      return (await api.get(`/projects/${id}/policy/rule-check`)).json();
    }
    const own = await project('AML UC2', aml);
    expect(own.package).toMatchObject({ id: 'project:test-aml-uc2.facts', publisher: 'project', catalog: 'test-aml-uc2.facts@1', catalogId: 'test-aml-uc2.facts', projectCatalog: 'test-aml-uc2.facts' });
    // Only the document's in-force date is fixed: "India" stays as written (with the KYC package it would become "IN", a
    // code this project's cases may not use).
    const IN_FORCE = ['In force from 2026-01-01: the document says “effective January 1, 2026”.'];
    expect(own.willFix.map((w: { ruleKey: string; fixes: string[] }) => [w.ruleKey, w.fixes])).toEqual([['R-NAME', IN_FORCE], ['R-RES', IN_FORCE]]);
    expect(own.pm).toEqual([]);
    // "IN" on residency is India: no country-or-state question (this catalog holds no state codes).
    expect(own.questions).toEqual([]);
    const none = await project('no catalog', null);
    expect(none.package).toBeNull();
    // A project whose template binds KYC's catalog gets Studio's package even before it loads its own copy (D-153).
    const kycTemplate = await db.template.create({ data: { clientId: p0.clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'TEST KYC bound', anvilSpec: { policies: { policy_bindings: { fact_catalog: 'kyc-judgment-openenv.facts@1', facts: [{ fact: 'process' }] } } } } });
    const kycProject = (await db.project.create({ data: { clientId: p0.clientId, ownerId: p0.ownerId, templateId: kycTemplate.id, templateVersion: 1, name: 'TEST KYC no catalog yet' } })).id;
    expect((await api.get(`/projects/${kycProject}/policy/rule-check`)).json().package).toMatchObject({ publisher: 'studio', sha256: KYC().package_sha256, projectCatalog: null });
    expect(none.checked).toBe(2);
    expect(none.willFix.map((w: { ruleKey: string; fixes: string[] }) => [w.ruleKey, w.fixes])).toEqual([['R-NAME', IN_FORCE], ['R-RES', IN_FORCE]]);
    expect(none.pm).toEqual([]);
    expect(none.questions).toEqual([]);
  });

  it('only the PM or an Admin of the project can read it', async () => {
    const clientId = (await db.project.findUniqueOrThrow({ where: { id: projectId } })).clientId;
    const other = await createUser(clientId, ['PM']);
    const res = await app.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/policy/rule-check`, headers: { cookie: await login(app, other.email) } });
    expect(res.statusCode).toBe(404);
  });
});
