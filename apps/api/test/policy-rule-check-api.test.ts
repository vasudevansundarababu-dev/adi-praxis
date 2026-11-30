import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { checkPackage } from '../src/policy/rule-check';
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
  expect((await app.inject({ method: 'PUT', url: `/api/v1/projects/${projectId}/policy/fact-catalog`, headers: { cookie, ...idem() }, payload: checkPackage().fact_catalog })).statusCode).toBe(201);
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
    expect(res.package).toMatchObject({ catalog: 'kyc-judgment-openenv.facts@1', projectCatalog: 'kyc-judgment-openenv.facts@1', sha256: checkPackage().package_sha256 });
    expect(await db.policyRuleVersion.findMany({ orderBy: { id: 'asc' }, select: { id: true, contentHash: true } })).toEqual(before);
  });

  it('only the PM or an Admin of the project can read it', async () => {
    const clientId = (await db.project.findUniqueOrThrow({ where: { id: projectId } })).clientId;
    const other = await createUser(clientId, ['PM']);
    const res = await app.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/policy/rule-check`, headers: { cookie: await login(app, other.email) } });
    expect(res.statusCode).toBe(404);
  });
});
