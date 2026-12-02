import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { createClient, createUser, db, idem, login, resetDb, testConfig } from './helpers';

/**
 * D-163 (R-9, the UC2–UC4 rehearsal, 1 Dec 2026): the console's "Add a rule by hand" sends the smallest request the
 * route takes (title, the quoted words, the kind of rule, condition null for "applies always") and relies on the body's
 * defaults for the rest. That request is accepted as a draft, keyed exactly as the PM typed it (D-180: no R- prefix),
 * audited, and approved the usual way once its library details are filled in. A quote the document does not contain
 * leaves the rule in Needs definition. Synthetic text only.
 */
const BANK = ['TEST bank policy (synthetic). Next Bank India: AML investigations.', 'An investigator escalates an alerted case for filing review when the account’s activity has no clear lawful purpose.'].join('\n');
const QUOTE = BANK.split('\n')[1]!;
const LIB = { kind: 'business_rule', issuer: 'bank', jurisdiction: 'IN', subject: 'case', scope: { process: 'transaction_monitoring' } };

let app: FastifyInstance;
let pmCookie: string;
let projectId: string;
let versionId: string;
const api = (cookie: string) => ({
  get: (url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: { cookie } }),
  post: (url: string, payload: unknown) => app.inject({ method: 'POST', url: `/api/v1${url}`, headers: { cookie, ...idem() }, payload: payload as object }),
  put: (url: string, payload: unknown) => app.inject({ method: 'PUT', url: `/api/v1${url}`, headers: { cookie, ...idem() }, payload: payload as object }),
});
/** Exactly what manualRuleRequest (apps/web/components/policy/add-rule.tsx) builds for these inputs. */
const consoleRequest = (quote: string, ruleKey: string | null, always = true) => ({ documentVersionId: versionId, ruleKey, body: { title: 'Escalate for filing review', requirement: quote, requirementType: 'obligation', ...(always ? { applicability: { universal: true }, condition: null } : {}) }, citations: [{ fieldPath: 'requirement', role: 'supports', quote }] });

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
  const template = await db.template.create({ data: { clientId, domainId: domain.id, lineageId: randomUUID(), workflowName: 'AML UC2 investigation (TEST)' } });
  projectId = (await db.project.create({ data: { clientId, ownerId: pm.id, templateId: template.id, templateVersion: 1, name: 'AML UC2 India (TEST)', testOnly: true } })).id;
  pmCookie = await login(app, pm.email);
  const d = await api(pmCookie).post(`/projects/${projectId}/policy/documents/text`, { title: 'TEST bank policy (synthetic)', text: BANK, format: 'txt', granularity: 'line', jurisdiction: 'IN', effectiveFrom: '2026-01-01' });
  expect(d.statusCode, d.body).toBe(201);
  versionId = d.json().version.id;
});

describe('D-163: a rule added by hand from the console', () => {
  it('is a draft keyed as asked, audited, and approved the usual way once its library details are set', async () => {
    const r = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest(QUOTE, 'AML-TEST-ESC-01'));
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject({ ruleKey: 'AML-TEST-ESC-01', state: 'DRAFT' });
    const audit = await db.auditEvent.findFirstOrThrow({ where: { action: 'policy.rule_created' } });
    expect(audit.after).toMatchObject({ ruleKey: 'AML-TEST-ESC-01', state: 'DRAFT' });
    const v = await db.policyRuleVersion.findFirstOrThrow({ where: { ruleId: r.json().ruleId } });
    expect(v.body).toMatchObject({ title: 'Escalate for filing review', requirement: QUOTE, requirementType: 'obligation', applicability: { universal: true }, condition: null });
    // The rule's page then sets its library details (a new draft version), and the PM's tick approves it.
    const edit = await api(pmCookie).put(`/projects/${projectId}/policy/rules/${r.json().ruleId}`, { expectedContentHash: r.json().contentHash, body: { ...(v.body as object), library: LIB }, citations: [{ documentVersionId: versionId, fieldPath: 'requirement', role: 'supports', quote: QUOTE }] });
    expect(edit.statusCode, edit.body).toBe(200);
    const applied = await api(pmCookie).put(`/projects/${projectId}/policy/rules/${r.json().ruleId}/applied`, { applied: true, expectedContentHash: edit.json().contentHash });
    expect(applied.statusCode, applied.body).toBe(200);
    const rules = (await api(pmCookie).get(`/projects/${projectId}/policy/rules`)).json().items as { ruleKey: string; state: string; applied: boolean }[];
    expect(rules.map((x) => [x.ruleKey, x.state, x.applied])).toEqual([['AML-TEST-ESC-01', 'REVIEWED', true]]);
  });

  it('without a key, the key is made from the title; a quote the document lacks, or no scope yet, needs definition first', async () => {
    const plain = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest(QUOTE, null));
    expect(plain.statusCode, plain.body).toBe(201);
    expect(plain.json()).toMatchObject({ ruleKey: 'R-ESCALATE-FOR-FILING-REVIEW', state: 'DRAFT' });
    const wrong = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest('Words that are not in the document.', 'AML-TEST-X'));
    expect(wrong.statusCode, wrong.body).toBe(201);
    expect(wrong.json()).toMatchObject({ ruleKey: 'AML-TEST-X', state: 'NEEDS_DEFINITION' });
    // "It applies always" unticked: the scope and condition are set on the rule's page.
    const open = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest(QUOTE, 'AML-TEST-Y', false));
    expect(open.statusCode, open.body).toBe(201);
    expect(open.json()).toMatchObject({ ruleKey: 'AML-TEST-Y', state: 'NEEDS_DEFINITION' });
  });
});

describe('D-180: a typed rule key is the rule id exactly as typed', () => {
  it('keeps the key as typed (no R-, no suffix), refuses a key already used and a key that is not an id, and saves nothing then', async () => {
    const typed = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest(QUOTE, 'PIL-TRG-US-01'));
    expect(typed.statusCode, typed.body).toBe(201);
    expect(typed.json()).toMatchObject({ ruleKey: 'PIL-TRG-US-01', state: 'DRAFT' });
    expect(await db.policyRule.findFirstOrThrow({ where: { projectId } })).toMatchObject({ ruleKey: 'PIL-TRG-US-01', sourceKey: 'PIL-TRG-US-01' });
    // A key typed with R- keeps it; spaces around a key are not part of it.
    expect((await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest(QUOTE, '  R-AML-ESC-01 '))).json()).toMatchObject({ ruleKey: 'R-AML-ESC-01' });
    const again = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest(QUOTE, 'PIL-TRG-US-01'));
    expect(again.statusCode).toBe(409);
    expect(again.json().message).toBe('A rule with the id PIL-TRG-US-01 is already in this project. Open that rule to change it, or give this one another id.');
    const bad = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest(QUOTE, 'PIL TRG/01'));
    expect(bad.statusCode).toBe(422);
    expect(bad.json()).toMatchObject({ error: 'INVALID_RULE_KEY', message: expect.stringContaining('can’t be a rule id') });
    // An id may be 80 characters long; a longer one is refused by the request's schema.
    const long80 = `PIL-${'A'.repeat(76)}`;
    expect((await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest(QUOTE, long80))).json()).toMatchObject({ ruleKey: long80 });
    expect((await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest(QUOTE, `${long80}B`))).statusCode).toBe(400);
    expect(await db.policyRule.count({ where: { projectId } })).toBe(3);
  });

  it('a key made from the title keeps whole words (no 40-character cut) and stays within an 80-character id', async () => {
    const title = 'PIL-TRG-US-01 Count to baseline threshold for qualifying inbound payments from distinct verified senders';
    const r = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, { ...consoleRequest(QUOTE, null), body: { ...consoleRequest(QUOTE, null).body, title } });
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json().ruleKey).toBe('R-PIL-TRG-US-01-COUNT-TO-BASELINE-THRESHOLD-FOR-QUALIFYING-INBOUND');
    expect(r.json().ruleKey.length).toBeLessThanOrEqual(80);
    // The same title again: the made key takes the next free suffix, as before.
    const twice = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, { ...consoleRequest(QUOTE, null), body: { ...consoleRequest(QUOTE, null).body, title } });
    expect(twice.json().ruleKey).toBe('R-PIL-TRG-US-01-COUNT-TO-BASELINE-THRESHOLD-FOR-QUALIFYING-INBOUND-2');
    expect(await db.policyRule.findFirstOrThrow({ where: { ruleKey: twice.json().ruleKey } })).toMatchObject({ sourceKey: null });
  });
});

describe('D-173: a project without a regulations library', () => {
  it('refuses a rule that names a regulation it implements', async () => {
    const r = await api(pmCookie).post(`/projects/${projectId}/policy/rules`, consoleRequest(QUOTE, 'AML-TEST-REG'));
    expect(r.statusCode, r.body).toBe(201);
    const v = await db.policyRuleVersion.findFirstOrThrow({ where: { ruleId: r.json().ruleId } });
    const edit = await api(pmCookie).put(`/projects/${projectId}/policy/rules/${r.json().ruleId}`, { expectedContentHash: r.json().contentHash, body: { ...(v.body as object), library: { ...LIB, implementsRegulation: 'US-BSA-SAR' } }, citations: [{ documentVersionId: versionId, fieldPath: 'requirement', role: 'supports', quote: QUOTE }] });
    expect(edit.statusCode).toBe(422);
    expect(edit.json().error).toBe('UNKNOWN_REGULATION');
  });
});
