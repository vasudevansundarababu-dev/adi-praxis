import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { agentViewV2, checkGoldenPack, checkProfileV2, normaliseProfileV2, TemplateProfileV2Schema } from '@praxis/shared';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { loadVersionText } from '../src/policy/documents';
import { buildPolicyLibrary } from '../src/policy/library-export';
import { agentViewContextV2 } from '../src/projects/task-context';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { jcs, jcsSha256 } from '../src/anvil/jcs';
import { createClient, createUser, db, idem, login, resetDb, testConfig } from '../test/helpers';
import { NEXT_BANK_US, createProject, publishV2Template, uc2Pack, uc2Profile } from '../test/e021-fixtures';

/**
 * E-021 §3.5 steps 1–3 (owner approved 30 Nov 2026): a project built from a v2 template (sections by kind). Its setup is
 * one tab per project-level section, in the template's order, with a readiness check; profiles, section content and SOPs
 * are versioned, confirmed by a person and never overwritten; approved SOPs ship in the library revision.
 */
describe('E-021: the v2 form (sections by kind)', () => {
  it('accepts the UC2 form and refuses broken layouts with plain reasons', () => {
    expect(checkProfileV2(uc2Profile())).toEqual([]);
    const sections = uc2Profile().sections as Record<string, unknown>[];
    const without = (key: string) => sections.filter((s) => s.key !== key);
    expect(checkProfileV2(uc2Profile({ sections: [...sections, { key: 'sops', title: 'Again', kind: 'sop', level: 'project' }] }))).toEqual(expect.arrayContaining(['sections.sops: duplicate section key', 'sections: at most one project-level "sop" section (found 2)']));
    expect(checkProfileV2(uc2Profile({ sections: without('sops') })).join(' ')).toContain('needs a project-level "sop" section');
    // D-158: the SOPs are published with the approved rules, so a template with SOPs and no rules section is refused.
    expect(checkProfileV2(uc2Profile({ sections: without('rules') }))).toEqual(['sections: SOPs are published in the project’s library revision together with its approved rules, so a project-level "sop" section needs a project-level "rules" section']);
    expect(checkProfileV2(uc2Profile({ declaredScale: undefined })).join(' ')).toContain('a task-level rubric needs the template’s declared scale');
    expect(checkProfileV2(uc2Profile({ titleField: 'facts.caseDate' })).join(' ')).toContain('must be a text field');
    expect(checkProfileV2(uc2Profile({ sections: [...sections, { key: 'extra', title: 'Extra', kind: 'safety', level: 'task' }] })).join(' ')).toContain('needs fields');
    expect(checkProfileV2(uc2Profile({ sections: [...sections, { key: 'odd', title: 'Odd', kind: 'weather', level: 'task' }] })).join(' ')).toContain('sections.');
    expect(checkProfileV2(uc2Profile({ declaredScale: { kind: 'all_or_zero', criteria: 4, pointsEach: 20, total: 100, passMark: 75, criticalFailures: [] } })).join(' ')).toContain('is not the total 100');
  });

  it('a golden pack carries either form; the v2 pack refuses a case selector', () => {
    const ok = checkGoldenPack(uc2Pack(), () => false);
    expect(ok.ok).toBe(true);
    expect(ok.form).toMatchObject({ profileId: 'test-aml-uc2-investigation', model: 'v2' });
    const withSelector = uc2Pack();
    (withSelector.template as Record<string, unknown>).caseSelector = { field: 'state', source: 'S1.state', values: ['CA'] };
    expect(checkGoldenPack(withSelector, () => false).problems.join(' ')).toContain('has no case selector');
  });
});

describe('E-021: project setup from the template', () => {
  let app: FastifyInstance;
  const storage = new MemoryStorage();
  let clientId: string;
  let admin: string;
  let pm: string;
  let otherPm: string;
  let sme: string;
  let projectId: string;

  beforeAll(async () => {
    app = await buildApp({ config: testConfig(), db, pingRedis: async () => true, selectionGate: stubSelectionGate, storage });
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDb();
    const client = await createClient();
    clientId = client.id;
    const a = await createUser(clientId, ['ADMIN']);
    const p = await createUser(clientId, ['PM']);
    const o = await createUser(clientId, ['PM']);
    const s = await createUser(clientId, ['REVIEWER']);
    admin = await login(app, a.email);
    pm = await login(app, p.email);
    otherPm = await login(app, o.email);
    sme = await login(app, s.email);
    const templateId = await publishV2Template(app, admin);
    projectId = await createProject(app, pm, templateId);
  });

  const get = (url: string, cookie = pm) => app.inject({ method: 'GET', url: `/api/v1/projects/${projectId}${url}`, headers: { cookie } });
  const post = (url: string, payload?: unknown, cookie = pm) => app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}${url}`, headers: { cookie, ...idem() }, ...(payload === undefined ? {} : { payload: payload as object }) });

  it('lists the project-level sections in the template’s order, none done, task authoring not open', async () => {
    const r = await get('/setup');
    expect(r.statusCode).toBe(200);
    const s = r.json();
    expect(s.model).toBe('v2');
    expect(s.template).toMatchObject({ name: 'TEST Escalated AML Investigation', version: 1, studioKey: 'AML-UC2-TEST' });
    expect(s.sections.map((x: { key: string }) => x.key)).toEqual(['profiles', 'rules', 'sops', 'environment', 'rubric_defaults', 'review_policy']);
    expect(s.sections.map((x: { builtIn: boolean }) => x.builtIn)).toEqual([true, true, true, true, true, false]);
    expect(s.sections.every((x: { done: boolean }) => !x.done)).toBe(true);
    expect(s.ready).toBe(false);
    expect(s.taskSections.map((x: { kind: string }) => x.kind)).toEqual(['task', 'facts', 'sop', 'procedure', 'cases', 'rubric']);
    expect(s.templateSections).toEqual([{ key: 'tools', title: 'Tools', kind: 'tools' }]);
    expect(s.waitingFor[0]).toBe('Profiles: Add a profile for each bank entity and confirm it.');
  });

  it('D-172 (A2 §1): a table (the escalation matrix): rows under the family’s columns, the first column each row’s key; saved as versions and confirmed', async () => {
    const cols: [string, string][] = [['code', 'Code'], ['trigger', 'Trigger'], ['condition', 'Condition'], ['route_to', 'Route to'], ['urgency', 'Urgency'], ['due', 'Due within'], ['authority', 'Who decides'], ['sop', 'Conditional SOP']];
    const matrix = { key: 'escalation_matrix', title: 'Escalation matrix', kind: 'table', level: 'project', fields: cols.map(([key, label]) => ({ key, type: 'text', label, help: `${label} (TEST).` })) };
    const profile = uc2Profile({ profileId: 'test-aml-uc2-table', catalogWorkflowName: 'TEST Escalated AML Investigation with a matrix', sectionKinds: 'adi.section-kinds.v2', sections: (uc2Profile().sections as Record<string, unknown>[]).flatMap((x) => (x.key === 'review_policy' ? [x, matrix] : [x])) });
    projectId = await createProject(app, pm, await publishV2Template(app, admin, uc2Pack(profile)), 'TEST UC2 with an escalation matrix');
    const row = (code: string, extra: Record<string, unknown> = {}) => ({ code, trigger: 'Structuring alert (TEST)', condition: 'Cash under the threshold, 3 or more in 5 days', route_to: 'L2 investigations', urgency: 'High', due: '1 business day', authority: 'L2 lead', sop: 'INV-01', ...extra });
    const empty = await post('/setup/sections/escalation_matrix', { content: { rows: [] } });
    expect(empty.statusCode).toBe(422);
    expect(empty.json().details.problems).toEqual(['Escalation matrix: add at least one row']);
    const bad = await post('/setup/sections/escalation_matrix', { content: { rows: [row('ESC-1'), row('esc-1'), row('', { nope: 'x' })] } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().details.problems).toEqual(['Row 2: Code “esc-1” is also row 1’s; each row’s Code is different', 'Row 3: nope is not a column of Escalation matrix', 'Row 3: Code is the row’s key, so it is required']);
    const ok = await post('/setup/sections/escalation_matrix', { content: { rows: [row('ESC-1'), row('ESC-2', { urgency: 'Normal' })] } });
    expect(ok.statusCode, ok.body).toBe(201);
    // D-175 (A2 §3): a table with nothing confirmed can't be published.
    expect((await buildPolicyLibrary(db, clientId, projectId, { loadText: (dv) => loadVersionText(storage, dv) })).problems).toContain('Escalation matrix: no confirmed version yet. Confirm it, then publish.');
    expect((await post('/setup/sections/escalation_matrix/versions/1/confirm')).statusCode).toBe(201);
    const built = await buildPolicyLibrary(db, clientId, projectId, { loadText: (dv) => loadVersionText(storage, dv) });
    expect(built.content.schema_version).toBe('adi.utility.policy-library.v1.3');
    expect((built.content as unknown as { tables: unknown[] }).tables).toEqual([
      { table_key: 'escalation_matrix', title: 'Escalation matrix', version: 1, columns: cols.map(([key, label]) => ({ key, label, type: 'text' })), rows: [row('ESC-1'), row('ESC-2', { urgency: 'Normal' })], approved_by_role: 'pm', approved_at: expect.any(String) },
    ]);
    const setup = (await get('/setup')).json();
    expect(setup.sections.find((x: { key: string }) => x.key === 'escalation_matrix')).toMatchObject({ kind: 'table', builtIn: true, done: true, summary: 'Confirmed (version 1)' });
    // A table is a built-in screen: its rows reach the agent through the library revision (A2 §3), never as project settings.
    expect((await get('/setup/sections/escalation_matrix')).json().versions[0].content.rows).toHaveLength(2);
  });

  it('D-173 (A2 §2): the regulations library: text pasted as a regulation document (off the Policy page) or by reference; confirmed; a bank rule names a confirmed one', async () => {
    const regs = { key: 'regulations', title: 'Regulations', kind: 'regulations', level: 'project' };
    const profile = uc2Profile({ profileId: 'test-aml-uc2-regs', catalogWorkflowName: 'TEST Escalated AML Investigation with regulations', sectionKinds: 'adi.section-kinds.v2', sections: (uc2Profile().sections as Record<string, unknown>[]).flatMap((x) => (x.key === 'rules' ? [x, regs] : [x])) });
    projectId = await createProject(app, pm, await publishV2Template(app, admin, uc2Pack(profile)), 'TEST UC2 with regulations');
    // The text, pasted: a policy document of kind "regulation". The same text again is the same version.
    const text = 'A bank shall file a report of any suspicious transaction relevant to a possible violation of law (TEST).';
    const t1 = await post('/setup/regulations/text', { title: '31 CFR 1020.320 (TEST)', text, format: 'md' });
    expect(t1.statusCode, t1.body).toBe(201);
    const held = t1.json() as { documentId: string; version: number; sha256: string };
    expect((await post('/setup/regulations/text', { documentId: held.documentId, title: '31 CFR 1020.320 (TEST)', text, format: 'md' })).json()).toMatchObject({ version: 1, created: false });
    expect((await db.policyDocument.findUniqueOrThrow({ where: { id: held.documentId } })).libraryKind).toBe('regulation');
    // Kept apart from the bank's rules: not among the Policy page's documents.
    expect((await get('/policy/documents')).body).not.toContain(held.documentId);
    const ref = { documentId: held.documentId, documentVersion: held.version, sha256: held.sha256 };
    const reg = (over: Record<string, unknown>) => ({ regulationId: 'US-BSA-SAR', title: '31 CFR 1020.320, Reports by banks of suspicious transactions (TEST)', jurisdiction: 'US', version: 'current', effective: 'case-date specific', issuer: 'FinCEN', status: 'Published', source: 'https://www.ecfr.gov/ (TEST)', ...over });
    const wrong = await post('/setup/sections/regulations', { content: { regulations: [reg({ text: { ...ref, sha256: 'f'.repeat(64) } })] } });
    expect(wrong.statusCode).toBe(422);
    expect(wrong.json().details.problems).toEqual(['Regulation 1 (US-BSA-SAR): its text’s fingerprint is not version 1’s']);
    const ok = await post('/setup/sections/regulations', { content: { regulations: [reg({ text: ref }), reg({ regulationId: 'IN-PMLA-12', title: 'PMLA 2002, section 12 (TEST)', jurisdiction: 'IN', version: '2023', effective: '2023-03-07', issuer: 'Government of India', byReference: true })] } });
    expect(ok.statusCode, ok.body).toBe(201);
    // Only confirmed regulations can be named by a rule.
    expect((await get('/setup/regulations')).json()).toEqual({ regulations: [] });
    expect((await post('/setup/sections/regulations/versions/1/confirm')).statusCode).toBe(201);
    expect((await get('/setup/regulations')).json().regulations.map((g: { regulationId: string }) => g.regulationId)).toEqual(['US-BSA-SAR', 'IN-PMLA-12']);
    // D-175 (A2 §3): confirmed is not yet done: the regulations count once a published library revision carries them.
    expect((await get('/setup')).json().sections.find((x: { key: string }) => x.key === 'regulations')).toMatchObject({ kind: 'regulations', builtIn: true, done: false, summary: 'Version 1 confirmed', waitingFor: 'Publish a library revision so the regulations are in it.' });
    // A bank rule names the regulation it implements: a confirmed one only.
    const bank = 'TEST bank policy (synthetic).\nAn investigator files a suspicious activity report within 30 days of detection.';
    const quote = bank.split('\n')[1]!;
    const d = await post('/policy/documents/text', { title: 'TEST bank policy (synthetic)', text: bank, format: 'txt', granularity: 'line', jurisdiction: 'US', effectiveFrom: '2026-01-01' });
    expect(d.statusCode, d.body).toBe(201);
    const versionId = d.json().version.id as string;
    const r = await post('/policy/rules', { documentVersionId: versionId, ruleKey: 'AML-TEST-SAR-30', body: { title: 'File a SAR within 30 days', requirement: quote, requirementType: 'obligation', applicability: { universal: true }, condition: null }, citations: [{ fieldPath: 'requirement', role: 'supports', quote }] });
    expect(r.statusCode, r.body).toBe(201);
    const v = await db.policyRuleVersion.findFirstOrThrow({ where: { ruleId: r.json().ruleId } });
    const lib = { kind: 'business_rule', issuer: 'bank', jurisdiction: 'US', subject: 'case', scope: { process: 'transaction_monitoring' } };
    const put = (implementsRegulation: string) => app.inject({ method: 'PUT', url: `/api/v1/projects/${projectId}/policy/rules/${r.json().ruleId}`, headers: { cookie: pm, ...idem() }, payload: { expectedContentHash: r.json().contentHash, body: { ...(v.body as object), library: { ...lib, implementsRegulation } }, citations: [{ documentVersionId: versionId, fieldPath: 'requirement', role: 'supports', quote }] } });
    const unknown = await put('US-NOT-THERE');
    expect(unknown.statusCode).toBe(422);
    expect(unknown.json()).toMatchObject({ error: 'UNKNOWN_REGULATION' });
    const linked = await put('US-BSA-SAR');
    expect(linked.statusCode, linked.body).toBe(200);
    expect((await db.policyRuleVersion.findFirstOrThrow({ where: { ruleId: r.json().ruleId }, orderBy: { version: 'desc' } })).body).toMatchObject({ library: { implementsRegulation: 'US-BSA-SAR' } });

    // D-175 (A2 §3): the revision carries the confirmed regulations and the rule's link, as format v1.3.
    expect((await app.inject({ method: 'PUT', url: `/api/v1/projects/${projectId}/policy/rules/${r.json().ruleId}/applied`, headers: { cookie: pm, ...idem() }, payload: { applied: true, expectedContentHash: linked.json().contentHash } })).statusCode).toBe(200);
    const built = await buildPolicyLibrary(db, clientId, projectId, { loadText: (dv) => loadVersionText(storage, dv) });
    expect(built.content.schema_version).toBe('adi.utility.policy-library.v1.3');
    const published = built.content as unknown as { regulations: Record<string, unknown>[]; rules: { rule_id: string; versions: { implements_regulation?: unknown }[] }[] };
    expect(published.regulations).toEqual([
      expect.objectContaining({ regulation_id: 'US-BSA-SAR', jurisdiction: 'US', version: 'current', effective_note: 'case-date specific', issuer: 'FinCEN', by_reference: false, text, text_sha256: expect.stringMatching(/^[0-9a-f]{64}$/), approved_by_role: 'pm' }),
      expect.objectContaining({ regulation_id: 'IN-PMLA-12', effective_from: '2023-03-07', by_reference: true, approved_by_role: 'pm' }),
    ]);
    expect(published.regulations[1]).not.toHaveProperty('text');
    expect(published.rules.find((x) => x.rule_id === 'AML-TEST-SAR-30')!.versions.at(-1)).toMatchObject({ implements_regulation: { regulation_id: 'US-BSA-SAR' } });
    expect(built.problems.filter((p) => /regulation/i.test(p))).toEqual([]);
    expect(built.counts).toMatchObject({ regulations: 2, tables: 0 });
    // Published: the regulations section is done.
    await db.policyLibraryExport.create({ data: { clientId, projectId, revision: 1, exportId: 'plx-test-regs-r1', contentSha256: jcsSha256(built.content), bytes: jcs(built.content), bytesSha256: jcsSha256(built.content), rules: built.counts.rules, versions: built.counts.versions, createdById: (await db.user.findFirstOrThrow({ where: { clientId, roles: { has: 'PM' } } })).id } });
    expect((await get('/setup')).json().sections.find((x: { key: string }) => x.key === 'regulations')).toMatchObject({ done: true, summary: 'Revision 1 carries 2 regulations' });
    // D-177: View as agent, from the revision's own bytes: the RL Gym's lines, with each regulation's jurisdiction.
    const form = TemplateProfileV2Schema.parse(normaliseProfileV2(profile));
    expect(agentViewV2(form, {}, await agentViewContextV2(db, clientId, projectId, form)).sections.find((x) => x.key === 'regulations')?.lines).toEqual([
      'Regulations in force:',
      '- 31 CFR 1020.320, Reports by banks of suspicious transactions (TEST) (regulation US-BSA-SAR, US, version current)',
      '- PMLA 2002, section 12 (TEST) (regulation IN-PMLA-12, IN, version 2023)',
    ]);
  });

  it('only the owning PM and Admins see it; others get 404, other roles 403', async () => {
    expect((await get('/setup', otherPm)).statusCode).toBe(404);
    expect((await get('/setup', admin)).statusCode).toBe(200);
    expect((await get('/setup', sme)).statusCode).toBe(403);
  });

  it('profiles: checked, versioned, de-duplicated, confirmed once, newest only', async () => {
    const bad = await post('/setup/profiles', { profileKey: 'next-bank-us', body: { ...NEXT_BANK_US, queues: [{ ...NEXT_BANK_US.queues[0], backup_queue_id: 'US-NOWHERE' }] } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().details.problems).toEqual(['Queue US-L2-FIU: its backup US-NOWHERE is not one of the profile’s queues']);
    expect((await post('/setup/profiles', { profileKey: 'next-bank-us', body: { ...NEXT_BANK_US, time_zone: 'Mars/Olympus' } })).statusCode).toBe(422);

    const v1 = await post('/setup/profiles', { profileKey: 'next-bank-us', body: NEXT_BANK_US });
    expect(v1.statusCode).toBe(201);
    expect(v1.json()).toMatchObject({ version: 1, bodySha256: jcsSha256(NEXT_BANK_US), created: true });
    expect((await post('/setup/profiles', { profileKey: 'next-bank-us', body: NEXT_BANK_US })).json()).toMatchObject({ version: 1, created: false });
    const v2 = await post('/setup/profiles', { profileKey: 'next-bank-us', body: { ...NEXT_BANK_US, currency: 'USD', source_hierarchy: ['Verified bank records'] } });
    expect(v2.json()).toMatchObject({ version: 2, created: true });
    expect((await post('/setup/profiles/next-bank-us/versions/1/confirm')).statusCode).toBe(409);
    const c = await post('/setup/profiles/next-bank-us/versions/2/confirm', { note: 'TEST' });
    expect(c.statusCode).toBe(201);
    expect(c.json().confirmed.role).toBe('PM');
    expect((await post('/setup/profiles/next-bank-us/versions/2/confirm')).statusCode).toBe(409);

    const list = (await get('/setup/profiles')).json();
    expect(list.items).toHaveLength(1);
    expect(list.items[0].versions.map((v: { version: number; confirmed: unknown }) => [v.version, !!v.confirmed])).toEqual([[2, true], [1, false]]);
    const s = (await get('/setup')).json();
    expect(s.sections[0]).toMatchObject({ key: 'profiles', done: true, summary: '1 of 1 profile confirmed' });
    // Append-only in the database.
    await expect(db.projectProfile.updateMany({ where: { projectId }, data: { version: 9 } })).rejects.toThrow();
  });

  it('section content by kind: the binding, the rubric defaults in the declared scale, and declared fields', async () => {
    expect((await post('/setup/sections/environment', { content: { environment: { id: 'aml-uc2-env' }, dataset: { alias: 'uc2-cases', version: 1 } } })).statusCode).toBe(422);
    expect((await post('/setup/sections/environment', { content: { environment: { id: 'aml-uc2-env', version: '1' }, dataset: { alias: 'uc2-cases', version: 1 } } })).statusCode).toBe(201);
    expect((await post('/setup/sections/environment/versions/1/confirm')).statusCode).toBe(201);

    const high = await post('/setup/sections/rubric_defaults', { content: { passMark: 120, criticalFailures: [] } });
    expect(high.statusCode).toBe(422);
    expect(high.json().details.problems).toEqual(['The pass mark 120 is above the template’s total of 100 points']);
    expect((await post('/setup/sections/rubric_defaults', { content: { passMark: 75, criticalFailures: ['Tipping-off'] } })).statusCode).toBe(201);
    expect((await post('/setup/sections/rubric_defaults/versions/1/confirm')).statusCode).toBe(201);

    const missing = await post('/setup/sections/review_policy', { content: { values: {} } });
    expect(missing.statusCode).toBe(422);
    expect(missing.json().details.problems).toEqual(['Who signs a filing-review recommendation: required']);
    expect((await post('/setup/sections/review_policy', { content: { values: { nope: 1 } } })).json().details.problems[0]).toBe('nope: not a field of Review policy');
    expect((await post('/setup/sections/review_policy', { content: { values: { approvalNote: 'The Level 2 lead signs (TEST).' } } })).statusCode).toBe(201);
    expect((await post('/setup/sections/review_policy/versions/1/confirm')).statusCode).toBe(201);

    // Kinds with their own store are refused here.
    expect((await post('/setup/sections/sops', { content: {} })).statusCode).toBe(409);
    expect((await post('/setup/sections/nothing', { content: {} })).statusCode).toBe(404);

    const s = (await get('/setup')).json();
    const by = Object.fromEntries(s.sections.map((x: { key: string }) => [x.key, x]));
    expect(by.environment).toMatchObject({ done: true, summary: 'Environment aml-uc2-env 1 and dataset uc2-cases 1 bound' });
    expect(by.rubric_defaults).toMatchObject({ done: true, summary: '4 × 25, all or zero, pass 75' });
    expect(by.review_policy).toMatchObject({ done: true, summary: 'Confirmed (version 1)' });
  });

  it('SOPs: uploaded and versioned like policy documents, approved newest-first, kept out of rule extraction', async () => {
    const t1 = await post('/setup/sops/text', { sopId: 'INV-01', title: 'Escalated investigation (TEST)', text: '# INV-01\n1. Accept and scope.\n2. Reconstruct activity.' });
    expect(t1.statusCode).toBe(201);
    const esc = await post('/setup/sops/text', { sopId: 'EDD-REQ', title: 'EDD request (TEST)', text: 'Request scoped EDD via H03.' });
    expect(esc.statusCode).toBe(201);
    expect((await post('/setup/sops/text', { sopId: 'bad id', title: 'x', text: 'x' })).statusCode).toBe(400);

    let s = (await get('/setup')).json();
    expect(s.sections[2]).toMatchObject({ key: 'sops', done: false, summary: '0 of 2 SOPs approved · EDD-REQ, INV-01 are drafts' });

    const inv = t1.json();
    expect((await post(`/setup/sops/${inv.documentId}/versions/${inv.versionId}/approve`)).statusCode).toBe(201);
    expect((await post(`/setup/sops/${inv.documentId}/versions/${inv.versionId}/approve`)).statusCode).toBe(409);
    const v2 = await post('/setup/sops/text', { sopId: 'INV-01', title: 'Escalated investigation (TEST)', text: '# INV-01\n1. Accept and scope.\n2. Reconstruct activity.\n3. Test explanations.' });
    expect(v2.json()).toMatchObject({ version: 2, created: true });
    expect((await post(`/setup/sops/${inv.documentId}/versions/${inv.versionId}/approve`)).statusCode).toBe(409);
    expect((await post(`/setup/sops/${inv.documentId}/versions/${v2.json().versionId}/approve`)).statusCode).toBe(201);
    expect((await post(`/setup/sops/${esc.json().documentId}/versions/${esc.json().versionId}/approve`)).statusCode).toBe(201);

    const list = (await get('/setup/sops')).json();
    expect(list.items.map((d: { sopId: string; versions: { version: number; approved: unknown }[] }) => [d.sopId, d.versions.map((v) => [v.version, !!v.approved])])).toEqual([
      ['EDD-REQ', [[1, true]]],
      ['INV-01', [[2, true], [1, true]]],
    ]);
    // SOP documents never appear among the documents rules are extracted from.
    expect((await get('/policy/documents')).json().items).toEqual([]);

    s = (await get('/setup')).json();
    expect(s.sections[2]).toMatchObject({ done: false, summary: '2 of 2 SOPs approved · 2 not yet in a published revision' });

    // The library revision carries the newest approved version of each SOP with its text (format v1.2).
    const built = await buildPolicyLibrary(db, clientId, projectId, { loadText: (v) => loadVersionText(storage, v) });
    expect(built.content.schema_version).toBe('adi.utility.policy-library.v1.2');
    const sops = (built.content as { sops: { sop_id: string; version: number; text: string; text_sha256: string; approved_by_role: string }[] }).sops;
    expect(sops.map((x) => [x.sop_id, x.version, x.approved_by_role])).toEqual([['EDD-REQ', 1, 'pm'], ['INV-01', 2, 'pm']]);
    expect(sops[1]!.text).toContain('3. Test explanations.');
    expect(sops[1]!.text_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(built.counts.sops).toBe(2);
  });

  it('a library without SOPs keeps format v1.1 with no sops key (KYC’s bytes cannot move)', async () => {
    const built = await buildPolicyLibrary(db, clientId, projectId, { loadText: (v) => loadVersionText(storage, v) });
    expect(built.content.schema_version).toBe('adi.utility.policy-library.v1.1');
    expect('sops' in built.content).toBe(false);
  });

  it('readiness opens task authoring once every project-level section passes', async () => {
    await post('/setup/profiles', { profileKey: 'next-bank-us', body: NEXT_BANK_US });
    await post('/setup/profiles/next-bank-us/versions/1/confirm');
    await post('/setup/sections/environment', { content: { environment: { id: 'aml-uc2-env', version: '1' }, dataset: { alias: 'uc2-cases', version: 1 } } });
    await post('/setup/sections/environment/versions/1/confirm');
    await post('/setup/sections/rubric_defaults', { content: { passMark: 75, criticalFailures: [] } });
    await post('/setup/sections/rubric_defaults/versions/1/confirm');
    await post('/setup/sections/review_policy', { content: { values: { approvalNote: 'Level 2 lead (TEST)' } } });
    await post('/setup/sections/review_policy/versions/1/confirm');
    const sop = (await post('/setup/sops/text', { sopId: 'INV-01', title: 'Escalated investigation (TEST)', text: 'Steps (TEST).' })).json();
    await post(`/setup/sops/${sop.documentId}/versions/${sop.versionId}/approve`);
    let s = (await get('/setup')).json();
    expect(s.ready).toBe(false);
    expect(s.waitingFor).toEqual(['Rules: Approve the rules and publish a library revision.', 'SOPs: Publish a library revision so the approved SOPs are in it.']);

    // A published revision with rules and this SOP (as the Export & publish step stores it).
    const lib = { schema_version: 'adi.utility.policy-library.v1.2', rules: [{ rule_id: 'R-TEST' }], sops: [{ sop_id: 'INV-01', document_version_id: sop.versionId }] };
    const bytes = jcs(lib);
    const user = await db.user.findFirstOrThrow({ where: { clientId, roles: { has: 'PM' } } });
    await db.policyLibraryExport.create({ data: { clientId, projectId, revision: 1, exportId: 'plx-test-r1', contentSha256: jcsSha256(lib), bytes, bytesSha256: jcsSha256(lib), rules: 1, versions: 1, createdById: user.id } });
    s = (await get('/setup')).json();
    expect(s.waitingFor).toEqual([]);
    expect(s.ready).toBe(true);
    expect(s.sections.map((x: { summary: string }) => x.summary)).toEqual([
      '1 of 1 profile confirmed',
      'Revision 1 published (1 rule)',
      '1 of 1 SOP approved',
      'Environment aml-uc2-env 1 and dataset uc2-cases 1 bound',
      '4 × 25, all or zero, pass 75',
      'Confirmed (version 1)',
    ]);

    // D-153: a newer version waiting for the PM never closes authoring: tasks keep the confirmed one meanwhile.
    await post('/setup/profiles', { profileKey: 'next-bank-us', body: { ...NEXT_BANK_US, source_hierarchy: ['Verified bank records'] } });
    await post('/setup/sections/rubric_defaults', { content: { passMark: 80, criticalFailures: [] } });
    const sop2 = (await post('/setup/sops/text', { sopId: 'INV-01', title: 'Escalated investigation (TEST)', text: 'Steps, revised (TEST).' })).json();
    s = (await get('/setup')).json();
    expect(s.ready).toBe(true);
    const by = Object.fromEntries(s.sections.map((x: { key: string; done: boolean; pending: string | null }) => [x.key, [x.done, x.pending]]));
    expect(by.profiles).toEqual([true, 'Confirm Next Bank US (TEST) (version 2).']);
    expect(by.rubric_defaults).toEqual([true, 'Confirm version 2; tasks use version 1 until then.']);
    expect(by.sops).toEqual([true, 'Approve INV-01.']);
    expect(sop2.versionId).toBeTruthy();
  });
});

describe('E-021: help for every new term', () => {
  it('is in the staff help pack, one paragraph per term, with no internal product names', async () => {
    const { PROJECT_SETUP_HELP, policyHelpSections } = await import('@praxis/shared');
    const { STAFF_HELP } = await import('../src/support/help-pack');
    expect(STAFF_HELP).toContain(PROJECT_SETUP_HELP);
    const headings = policyHelpSections(PROJECT_SETUP_HELP).map((s) => s.heading);
    for (const h of ['PROJECT SETUP (PM, Admin)', 'SECTION KIND', 'PROJECT READINESS', 'CONFIRM A VERSION', 'OPERATING PROFILE', 'BUSINESS HOURS AND BUSINESS DAYS', 'SOP', 'SOP LIBRARY', 'PRIMARY AND CONDITIONAL SOPS', 'ENVIRONMENT AND DATA', 'RUBRIC DEFAULTS', 'DECLARED SCALE']) expect(headings).toContain(h);
    expect(PROJECT_SETUP_HELP).not.toMatch(/praxis|anvil|adi-labs/i);
  });

  it('task authors (SME pack) and staff get the task-section terms; staff get the export and move terms', async () => {
    const { TASK_SECTIONS_HELP, PROJECT_EXPORT_HELP, policyHelpSections } = await import('@praxis/shared');
    const { STAFF_HELP, SME_HELP } = await import('../src/support/help-pack');
    expect(SME_HELP).toContain(TASK_SECTIONS_HELP);
    expect(STAFF_HELP).toContain(TASK_SECTIONS_HELP);
    expect(STAFF_HELP).toContain(PROJECT_EXPORT_HELP);
    expect(SME_HELP).not.toContain(PROJECT_EXPORT_HELP);
    const headings = [...policyHelpSections(TASK_SECTIONS_HELP), ...policyHelpSections(PROJECT_EXPORT_HELP)].map((s) => s.heading);
    for (const h of ['TASK SECTIONS', 'DECISION POINT', 'TEST CASE', 'HIDDEN EXPECTED OUTCOME', 'SCRIPTED SYSTEM RESPONSES', 'VIEW AS AGENT', 'PROJECT EXPORT TARGET (PM, Admin)', 'EXPORTED TASK CONTENT', 'MOVE TO THE NEWER VERSION (PM, Admin)']) expect(headings).toContain(h);
    expect(`${TASK_SECTIONS_HELP}${PROJECT_EXPORT_HELP}`).not.toMatch(/praxis|anvil|adi-labs/i);
  });
});
