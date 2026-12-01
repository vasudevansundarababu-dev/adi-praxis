import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { templateCatalog } from '../src/policy/fact-catalog';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { createClient, createUser, db, idem, login, resetDb, testConfig } from './helpers';

/**
 * D-162 (UC2–UC4 rehearsal, 1 Dec 2026): Studio's AML TEST templates bind the environment's catalog with no facts
 * (`policy_bindings: {fact_catalog: "aml-test.facts@1", facts: []}`), because their rules have no conditions. "Load the
 * environment's fact catalog" loads it under that exact name, so every library revision names it as the environment
 * and the RL Gym's admission check need (G5). A name that can't be read is refused with the reason, and never replaced
 * by a project-scope catalog under another name. Synthetic text only.
 */
const BASE = { requirementType: 'obligation', visibility: 'agent_visible', applicability: { universal: true, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: null }, prerequisites: [], precedence: [], exceptions: { kind: 'none', items: [] }, effective: { from: null, to: null, conditionText: 'always' }, evidenceNeeds: ['case record'], verificationHint: null, uncertainty: [] };
const LIB = { kind: 'business_rule', issuer: 'bank', jurisdiction: 'US', subject: 'case', scope: { process: 'transaction_monitoring' } };
const BANK = ['TEST bank policy (synthetic)', 'Escalate an alert for filing review when the activity has no clear lawful purpose.'].join('\n');
const FULL_WIDTH = 'aml-test.facts＠1';

let app: FastifyInstance;
let pmCookie: string;
let pmId: string;
let projectId: string;
let templateId: string;
const api = (cookie: string) => ({
  get: (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { cookie } }),
  post: (url: string, payload: unknown) => app.inject({ method: 'POST', url: `/api/v1${url}`, headers: { cookie, ...idem() }, payload: payload as object }),
  put: (url: string, payload: unknown) => app.inject({ method: 'PUT', url: `/api/v1${url}`, headers: { cookie, ...idem() }, payload: payload as object }),
});
const bind = (policy_bindings: Prisma.InputJsonObject) => db.template.update({ where: { id: templateId }, data: { anvilSpec: { execution: { policy_bindings } } } });
const load = () => api(pmCookie).post(`/projects/${projectId}/policy/fact-catalog/from-template`, {});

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
  pmId = pm.id;
  const domain = await db.domain.create({ data: { clientId, name: 'Banking' } });
  templateId = (await db.template.create({ data: { clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'AML UC2 investigation (TEST)' } })).id;
  projectId = (await db.project.create({ data: { clientId, ownerId: pm.id, templateId, templateVersion: 1, name: 'AML UC2 India (TEST)', testOnly: true } })).id;
  pmCookie = await login(app, pm.email);
});

describe('D-162: the environment’s catalog with no facts', () => {
  it('loads under the template’s exact name, audited; rules are approved with the Apply tick, as for any project without bound facts', async () => {
    await bind({ fact_catalog: 'aml-test.facts@1', facts: [] });
    const r = await load();
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toEqual({ version: 1, catalog: 'aml-test.facts@1', facts: [] });
    const cat = (await api(pmCookie).get(`/projects/${projectId}/policy/fact-catalog`)).json();
    expect(cat.catalog).toEqual({ schema_version: 'adi.utility.fact-catalog.v1', catalog_id: 'aml-test.facts', version: 1, owner: { kind: 'environment_version', id: 'aml-test.facts@1' }, facts: [] });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: 'policy.fact_catalog_saved' } });
    expect(audit.after).toMatchObject({ version: 1, catalog: 'aml-test.facts@1', facts: [], from: 'template' });
    expect((await api(pmCookie).get(`/projects/${projectId}/policy/review-queue`)).json().approvalRoute).toBe('apply_tick');
    // Loading again is refused: the project has its catalog.
    expect((await load()).statusCode).toBe(409);
  });

  it('a rule with no condition, approved, publishes a library revision that names the catalog exactly', async () => {
    await bind({ fact_catalog: 'aml-test.facts@1', facts: [] });
    expect((await load()).statusCode).toBe(201);
    const d = await api(pmCookie).post(`/projects/${projectId}/policy/documents/text`, { title: 'TEST bank policy (synthetic)', text: BANK, format: 'txt', granularity: 'line', jurisdiction: 'US', effectiveFrom: '2026-01-01' });
    expect(d.statusCode, d.body).toBe(201);
    const documentId = (await db.policyDocumentVersion.findUniqueOrThrow({ where: { id: d.json().version.id } })).documentId;
    expect((await api(pmCookie).put(`/projects/${projectId}/policy/documents/${documentId}/library`, { kind: 'bank_policy' })).statusCode).toBe(200);
    const quote = BANK.split('\n')[1]!;
    const rule = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, { documentVersionId: d.json().version.id, ruleKey: 'AML-TEST-ESC-01', body: { ...BASE, title: 'Escalate for filing review', requirement: quote, condition: null, library: LIB }, citations: [{ fieldPath: 'requirement', role: 'supports', quote }] });
    expect(rule.statusCode, rule.body).toBe(201);
    const applied = await api(pmCookie).put(`/projects/${projectId}/policy/rules/${rule.json().ruleId}/applied`, { applied: true, expectedContentHash: rule.json().contentHash });
    expect(applied.statusCode, applied.body).toBe(200);
    const res = await api(pmCookie).post(`/projects/${projectId}/policy/library-exports`, {});
    expect(res.statusCode, res.body).toBe(201);
    const lib = res.json().library;
    expect(lib).toMatchObject({ fact_catalog: 'aml-test.facts@1', export: { project_id: projectId, library_revision: 1, exported_by: pmId } });
    // Authoring's rule ids carry the R- prefix: the key AML-TEST-ESC-01 is R-AML-TEST-ESC-01 in the revision.
    expect(lib.rules.map((x: { rule_id: string }) => x.rule_id)).toEqual(['R-AML-TEST-ESC-01']);
    expect(lib.rules[0].versions[0].condition).toBeNull();
  });

  it('a name that can’t be read is refused with the reason, with or without facts; nothing is saved and nothing replaces it', async () => {
    for (const facts of [[], [{ fact: 'alert_kind' }]]) {
      await bind({ fact_catalog: FULL_WIDTH, facts });
      const r = await load();
      expect(r.statusCode, r.body).toBe(422);
      expect(r.json().error).toBe('TEMPLATE_CATALOG_UNREADABLE');
      expect(r.json().message).toContain(`"${FULL_WIDTH}"`);
      expect(r.json().message).toContain('Character 15 is U+FF20, not plain ASCII.');
      expect(r.json().message).toContain('Studio corrects the template’s policy bindings.');
    }
    await bind({ fact_catalog: 'AML Test Facts v1', facts: [] });
    const plain = (await load()).json();
    expect(plain.error).toBe('TEMPLATE_CATALOG_UNREADABLE');
    expect(plain.message).not.toContain('not plain ASCII');
    expect(await db.projectFactCatalog.count({ where: { projectId } })).toBe(0);
    expect(await db.auditEvent.count({ where: { action: 'policy.fact_catalog_saved' } })).toBe(0);
  });

  it('unchanged: facts with no name give a project-scope catalog; no bindings, or no facts and no name, give nothing to start from', async () => {
    expect((await load()).json().error).toBe('NO_TEMPLATE_FACTS');
    await bind({ facts: [] });
    expect((await load()).json().error).toBe('NO_TEMPLATE_FACTS');
    await bind({ fact_catalog: 'aml-test.facts@1' });
    expect((await load()).json().error).toBe('NO_TEMPLATE_FACTS');
    await bind({ facts: [{ fact: 'alert_kind', type: 'enum', allowed_values: ['structuring', 'velocity'] }] });
    const r = await load();
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toEqual({ version: 1, catalog: 'project.facts@1', facts: ['alert_kind'] });
    const cat = (await api(pmCookie).get(`/projects/${projectId}/policy/fact-catalog`)).json().catalog;
    expect(cat).toMatchObject({ catalog_id: 'project.facts', owner: { kind: 'project_scope', id: projectId } });
  });
});

describe('templateCatalog (pure)', () => {
  it('an empty list only when the template binds an empty one: entries that were all unreadable are not "no facts"', () => {
    const spec = (facts: unknown[]) => ({ execution: { policy_bindings: { fact_catalog: 'aml-test.facts@1', facts } } });
    expect(templateCatalog(spec([]), 'p')).toMatchObject({ ok: true, catalog: { catalog_id: 'aml-test.facts', version: 1, facts: [] } });
    expect(templateCatalog(spec([{ fact: 'Not An Id' }]), 'p')).toMatchObject({ ok: false, code: 'NO_TEMPLATE_FACTS' });
    expect(templateCatalog(spec([{ fact: 'alert_kind' }, { fact: 'Bad Id' }]), 'p')).toMatchObject({ ok: true, catalog: { facts: [{ id: 'alert_kind' }] } });
    expect(templateCatalog({ execution: { policy_bindings: { fact_catalog: 'aml-test.facts@0', facts: [] } } }, 'p')).toMatchObject({ ok: false, code: 'TEMPLATE_CATALOG_UNREADABLE' });
    expect(templateCatalog(null, 'p')).toMatchObject({ ok: false, code: 'NO_TEMPLATE_FACTS' });
  });
});
