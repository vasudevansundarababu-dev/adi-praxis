import { readFileSync } from 'node:fs';
import { PolicyRuleBody } from '@praxis/shared';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { jcsSha256 } from '../src/anvil/jcs';
import { createClient, createUser, db, idem, login, resetDb, testConfig } from '../test/helpers';
import { NEXT_BANK_US, createProject, publishV2Template, uc2Pack, uc2Profile } from '../test/e021-fixtures';

/**
 * E-030 "Import from design" (the owner's "both, start with B", 2 Dec 2026). The PM picks the design agent's setup
 * values for a bank; the review shows, per part, what importing it adds; only the ticked parts are imported, as new
 * versions and drafts the PM still confirms, ticks or approves. What the project holds wins. Synthetic (TEST) values only:
 * the fixture is the coordinator's uc1-us-setup-values.json.
 */
const UC1_US = JSON.parse(readFileSync(new URL('../../../packages/shared/test/fixtures/design-setup-uc1-us.json', import.meta.url), 'utf8')) as Record<string, unknown> & { values: Record<string, unknown> };
const RUN = 'uc1-design-20261201-1743';
const COLS: [string, string][] = [['code', 'Code (e.g. ESC-02)'], ['trigger', 'Trigger'], ['condition', 'Condition'], ['route_to', 'Route to (queue)'], ['urgency', 'Urgency'], ['due', 'Due within'], ['authority', 'Who decides'], ['sop', 'Conditional SOP']];
/** A UC1-shaped form: the six project-level sections the design fills, then UC2's template and task sections. */
const uc1Profile = () =>
  uc2Profile({
    profileId: 'test-aml-uc1-design-import',
    catalogWorkflowName: 'TEST UC1 alert triage (design import)',
    sectionKinds: 'adi.section-kinds.v2',
    sections: [
      { key: 'bank', title: 'Bank profile', kind: 'profile', level: 'project' },
      { key: 'regulations', title: 'Regulations', kind: 'regulations', level: 'project' },
      { key: 'rules', title: 'Bank rules', kind: 'rules', level: 'project' },
      { key: 'sops', title: 'SOPs', kind: 'sop', level: 'project' },
      { key: 'escalation', title: 'Escalation matrix', kind: 'table', level: 'project', fields: COLS.map(([key, label], i) => ({ key, type: 'text', label, help: `${label} (TEST).`, ...(i === 0 ? { required: true } : {}) })) },
      { key: 'data', title: 'Environment and data', kind: 'inputs', level: 'project' },
      ...(uc2Profile().sections as { level: string }[]).filter((s) => s.level !== 'project'),
    ],
  });

type Part = { part: string; title: string; willChange: boolean; suggested: boolean; changes: string[]; keeps: string[]; notes: string[]; problems: string[] };

describe('E-030: Import from design', () => {
  let app: FastifyInstance;
  const storage = new MemoryStorage();
  let clientId: string;
  let admin: string;
  let pm: string;
  let otherPm: string;
  let reviewer: string;
  let projectId: string;
  let templateId: string;

  beforeAll(async () => {
    app = await buildApp({ config: testConfig(), db, pingRedis: async () => true, selectionGate: stubSelectionGate, storage });
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDb();
    clientId = (await createClient()).id;
    admin = await login(app, (await createUser(clientId, ['ADMIN'])).email);
    pm = await login(app, (await createUser(clientId, ['PM'])).email);
    otherPm = await login(app, (await createUser(clientId, ['PM'])).email);
    reviewer = await login(app, (await createUser(clientId, ['REVIEWER'])).email);
    templateId = await publishV2Template(app, admin, uc2Pack(uc1Profile()));
    projectId = await createProject(app, pm, templateId, 'TEST UC1 US (design import)');
  });

  const get = (url: string, cookie = pm) => app.inject({ method: 'GET', url: `/api/v1/projects/${projectId}${url}`, headers: { cookie } });
  const post = (url: string, payload?: unknown, cookie = pm) => app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}${url}`, headers: { cookie, ...idem() }, ...(payload === undefined ? {} : { payload: payload as object }) });
  const preview = (file: unknown, extra: Record<string, unknown> = {}, cookie = pm) => post('/setup/design-import?dryRun=1', { file, ...extra }, cookie);
  const importParts = (file: unknown, parts: string[], extra: Record<string, unknown> = {}, cookie = pm) => post('/setup/design-import', { file, parts, ...extra }, cookie);
  const partOf = (plan: { parts: Part[] }, p: string) => plan.parts.find((x) => x.part === p)!;
  const counts = async () => ({
    profiles: await db.projectProfile.count(),
    sections: await db.projectSectionContent.count(),
    rules: await db.policyRule.count(),
    documents: await db.policyDocument.count(),
    imports: await db.projectDesignImport.count(),
    approvals: await db.projectContentApproval.count(),
    audits: await db.auditEvent.count(),
  });

  it('the review shows what importing each part adds, ticks those that add something, and saves nothing', async () => {
    const before = await counts();
    const r = await preview(UC1_US);
    expect(r.statusCode, r.body).toBe(200);
    const plan = r.json() as { designRun: string; bank: string | null; banks: string[]; fileSha256: string; parts: Part[] };
    expect(plan).toMatchObject({ designRun: RUN, bank: null, banks: [], fileSha256: jcsSha256(UC1_US) });
    expect(plan.parts.map((p) => [p.part, p.title, p.willChange, p.suggested, p.problems])).toEqual([
      ['profile', 'Bank profile', true, true, []],
      ['regulations', 'Regulations', true, true, []],
      ['rules', 'Bank rules', true, true, []],
      ['sops', 'SOPs', true, true, []],
      ['tables', 'Escalation matrix', true, true, []],
      ['data', 'Environment and data', false, false, []],
    ]);
    expect(partOf(plan, 'profile').changes).toEqual(['Adds the bank profile NB US, N.A. (TEST) (NB-US) as nb-us, version 1.', 'You confirm it on the Bank profile tab.']);
    expect(partOf(plan, 'profile').notes).toContain('Holidays: the design says “11 in 2026” but lists no dates; add them on the bank profile.');
    expect(partOf(plan, 'regulations').changes[0]).toBe(
      'Adds 2 regulations by reference: US-FINCEN (31 CFR 1020.320 · U.S. bank SAR rule); US-FFIEC (FFIEC BSA/AML Examination Manual · suspicious activity reporting and alert management). The design gives no text: upload or paste it on the Regulations tab, or keep them by reference.',
    );
    expect(partOf(plan, 'regulations').notes).toContain('US-FINCEN: the design gives no id, so it is made from the jurisdiction and issuer. Change it before you confirm if you prefer another.');
    expect(partOf(plan, 'rules').changes).toEqual([
      'Adds 3 rules, not ticked: PIL-TRG-US-01, PIL-CLS-01, PIL-EVD-01. Each keeps its id exactly as the design gives it.',
      'Their words go in the policy document “Design import: NB-US rules”, so each rule quotes its source.',
      'PIL-TRG-US-01, PIL-CLS-01 and PIL-EVD-01 take the bank profile’s jurisdiction, US.',
      'You review and tick them on the Policy page, then publish a library revision.',
    ]);
    // D-215: what the policy library export needs and this file doesn't give is said per rule.
    const gaps = 'kind, issuer, subject, scope, condition and in-force date, which the policy library export needs on every approved version: add them on the rule’s page before you tick it.';
    expect(partOf(plan, 'rules').notes).toEqual([
      'The design doesn’t say whether PIL-TRG-US-01, PIL-CLS-01, PIL-EVD-01 are an obligation, prohibition, permission or definition (must, must not, may): choose it on each rule’s page. Until then they need definition.',
      `The design doesn’t give PIL-TRG-US-01’s ${gaps}`,
      `The design doesn’t give PIL-CLS-01’s ${gaps}`,
      `The design doesn’t give PIL-EVD-01’s ${gaps}`,
    ]);
    expect(partOf(plan, 'sops').changes[0]).toBe('Lists 4 SOPs on the SOPs tab as “Text needed”: SOP-L1-TRIAGE (Level 1 alert triage (steps 1–7)); ESC-02 (Level 2 escalation); ESC-03 (Urgent routing with approved backup); ESC-04 (Designated reviewer / evidence request).');
    expect(partOf(plan, 'tables').changes).toEqual(['Escalation matrix: adds 4 rows (ESC-03, ESC-04, ESC-02, Closure). You confirm version 1 on its tab.']);
    expect(partOf(plan, 'data').keeps).toEqual(['Environment and data stays as it is: it is bound only to versions Studio has released.']);
    expect(partOf(plan, 'data').notes).toEqual(['The environment has no released version yet (the design says “(released after Environment Studio)”).', 'Studio hasn’t sent the dataset uc1_us_cases yet.', 'Dataset version: “UC1 US fixtures · 60 cases (TD-01…TD-06 × 10), banking-canonical@3” is not a version number; the newest version Studio has sent for the dataset is used, if there is one.']);
    expect(await counts()).toEqual(before);
  });

  it('imports the ticked parts as drafts and new versions, confirms nothing, and says which design run each came from', async () => {
    const r = await importParts(UC1_US, ['profile', 'regulations', 'rules', 'sops', 'tables']);
    expect(r.statusCode, r.body).toBe(201);
    expect(r.json()).toMatchObject({ designRun: RUN, applied: ['profile', 'regulations', 'rules', 'sops', 'tables'], importId: expect.any(String) });

    // The bank profile: version 1, not confirmed.
    const profiles = (await get('/setup/profiles')).json();
    expect(profiles.items).toEqual([expect.objectContaining({ key: 'nb-us', versions: [expect.objectContaining({ version: 1, confirmed: null, fromDesignRun: RUN })] })]);
    expect(profiles.items[0].versions[0].body).toMatchObject({ name: 'NB US, N.A. (TEST)', entity: 'NB-US', calendar: { holidays: [] } });
    // Regulations: by reference (the design gives no text), not confirmed.
    const regs = (await get('/setup/sections/regulations')).json();
    expect(regs.versions).toEqual([expect.objectContaining({ version: 1, confirmed: null, fromDesignRun: RUN, problems: [] })]);
    expect(regs.versions[0].content.regulations.map((g: { regulationId: string; byReference?: boolean }) => [g.regulationId, g.byReference])).toEqual([
      ['US-FINCEN', true],
      ['US-FFIEC', true],
    ]);
    // Bank rules: the design's ids exactly, not ticked, each quoting the generated document word for word.
    const rules = ((await get('/policy/rules')).json().items as { ruleKey: string; state: string; applied: boolean }[]).map((x) => [x.ruleKey, x.state, x.applied]).sort();
    expect(rules).toEqual([
      ['PIL-CLS-01', 'NEEDS_DEFINITION', false],
      ['PIL-EVD-01', 'NEEDS_DEFINITION', false],
      ['PIL-TRG-US-01', 'NEEDS_DEFINITION', false],
    ]);
    const doc = await db.policyDocument.findFirstOrThrow({ where: { projectId, title: 'Design import: NB-US rules' }, include: { versions: true } });
    expect(doc).toMatchObject({ libraryKind: 'bank_policy', jurisdiction: 'US', sopId: null });
    expect(doc.versions.map((v) => [v.version, v.origin, v.fileName])).toEqual([[1, 'MANUAL_TEXT', 'design-import-rules.md']]);
    const versions = await db.policyRuleVersion.findMany({ where: { rule: { projectId } }, include: { citations: true, rule: true } });
    expect(versions.map((v) => v.origin)).toEqual([`design:${RUN}`, `design:${RUN}`, `design:${RUN}`]);
    expect(versions.flatMap((v) => v.citations.map((c) => c.resolution))).toEqual(Array(6).fill('RESOLVED'));
    expect(versions.every((v) => v.rule.sourceKey === v.rule.ruleKey)).toBe(true);
    expect(versions.find((v) => v.rule.ruleKey === 'PIL-TRG-US-01')!.body).toMatchObject({ requirement: 'US-SCN-06-P2P: ≥8 qualifying incoming P2P in the 24-hour window, ≥3× the 30-day daily average, ≥5 verified senders', applicability: { conditionText: 'Every US-SCN-06 alert' }, library: { jurisdiction: 'US' } });
    // The escalation matrix: four rows under the template's columns; the design's "—" is an empty cell.
    const esc = (await get('/setup/sections/escalation')).json();
    expect(esc.versions).toEqual([expect.objectContaining({ version: 1, confirmed: null, fromDesignRun: RUN, problems: [] })]);
    expect(esc.versions[0].content.rows.map((x: { code: string }) => x.code)).toEqual(['ESC-03', 'ESC-04', 'ESC-02', 'Closure']);
    expect(esc.versions[0].content.rows[3]).toEqual({ code: 'Closure', trigger: 'Closure criteria satisfied', condition: 'Last', route_to: 'Q-US-CLOSURE-REVIEW', urgency: 'Standard', due: '72 hours', authority: 'Authorized closure reviewer' });
    // SOPs: no document without its text; each listed as "Text needed".
    const sops = (await get('/setup/sops')).json();
    expect(sops.items).toEqual([]);
    expect(sops.textNeeded.map((s: { sopId: string; title: string; designRun: string }) => [s.sopId, s.title, s.designRun])).toEqual([
      ['SOP-L1-TRIAGE', 'Level 1 alert triage (steps 1–7)', RUN],
      ['ESC-02', 'Level 2 escalation', RUN],
      ['ESC-03', 'Urgent routing with approved backup', RUN],
      ['ESC-04', 'Designated reviewer / evidence request', RUN],
    ]);
    // Environment and data were not ticked (and not released): nothing bound.
    expect((await get('/setup/sections/data')).json().versions).toEqual([]);

    // Nothing confirmed, approved, ticked or published; setup still waits for the PM.
    expect(await db.projectContentApproval.count({ where: { projectId } })).toBe(0);
    expect(await db.projectRuleSet.count({ where: { projectId } })).toBe(0);
    expect(await db.policyLibraryExport.count({ where: { projectId } })).toBe(0);
    const setup = (await get('/setup')).json();
    expect(setup.ready).toBe(false);
    expect(setup.sections.find((s: { key: string }) => s.key === 'bank')).toMatchObject({ done: false, waitingFor: 'Confirm NB US, N.A. (TEST) (version 1).' });

    // The import is kept with its design run, audited, and can't be changed.
    const imp = await db.projectDesignImport.findFirstOrThrow({ where: { projectId } });
    expect(imp).toMatchObject({ designRun: RUN, bank: null, fileSha256: jcsSha256(UC1_US) });
    expect(await db.auditEvent.count({ where: { action: 'project_setup.design_imported', entityId: imp.id } })).toBe(1);
    expect(await db.auditEvent.count({ where: { action: 'policy.rule_created' } })).toBe(3);
    await expect(db.$executeRawUnsafe(`UPDATE "ProjectDesignImport" SET design_run = 'x' WHERE id = '${imp.id}'`)).rejects.toThrow();
    await expect(db.$executeRawUnsafe(`DELETE FROM "ProjectDesignImport" WHERE id = '${imp.id}'`)).rejects.toThrow();
    const list = (await get('/setup/design-imports')).json();
    expect(list.items).toEqual([expect.objectContaining({ id: imp.id, designRun: RUN, summary: expect.objectContaining({ parts: ['profile', 'regulations', 'rules', 'sops', 'tables'] }) })]);
  });

  it('the same file again adds nothing: the review says what is already held, and importing only those parts is refused', async () => {
    expect((await importParts(UC1_US, ['profile', 'regulations', 'rules', 'tables'])).statusCode).toBe(201);
    const plan = (await preview(UC1_US)).json() as { parts: Part[] };
    expect(partOf(plan, 'profile')).toMatchObject({ willChange: false, suggested: false, keeps: ['NB US, N.A. (TEST) (NB-US): version 1 already holds everything the design gives.'] });
    expect(partOf(plan, 'regulations')).toMatchObject({ willChange: false, keeps: ['31 CFR 1020.320 · U.S. bank SAR rule: already in the library as US-FINCEN.', 'FFIEC BSA/AML Examination Manual · suspicious activity reporting and alert management: already in the library as US-FFIEC.'] });
    expect(partOf(plan, 'rules')).toMatchObject({ willChange: false, keeps: ['PIL-TRG-US-01: already a rule in this project; left as it is.', 'PIL-CLS-01: already a rule in this project; left as it is.', 'PIL-EVD-01: already a rule in this project; left as it is.'] });
    expect(partOf(plan, 'tables')).toMatchObject({ willChange: false, keeps: ['Escalation matrix: ESC-03, ESC-04, ESC-02, Closure are already rows; left as they are.'] });
    const before = await counts();
    const again = await importParts(UC1_US, ['profile', 'rules']);
    expect(again.statusCode).toBe(422);
    expect(again.json()).toMatchObject({ error: 'NOTHING_TO_IMPORT', message: 'Nothing to import: the parts you chose already hold what the design gives.' });
    expect(await counts()).toEqual(before);
  });

  it('what the project already holds wins: the design adds only what is missing, as new versions to confirm', async () => {
    // The PM's own setup: a confirmed profile for NB-US, a regulation, one escalation row and a rule typed by hand.
    expect((await post('/setup/profiles', { profileKey: 'next-bank-us', body: NEXT_BANK_US })).statusCode).toBe(201);
    expect((await post('/setup/profiles/next-bank-us/versions/1/confirm')).statusCode).toBe(201);
    const sar = { regulationId: 'US-BSA-SAR', title: '31 CFR 1020.320, Reports by banks of suspicious transactions (TEST)', jurisdiction: 'US', version: 'current', effective: 'case-date specific', issuer: 'FinCEN', status: 'Published', source: 'https://www.ecfr.gov/ (TEST)', byReference: true };
    expect((await post('/setup/sections/regulations', { content: { regulations: [sar] } })).statusCode).toBe(201);
    expect((await post('/setup/sections/escalation', { content: { rows: [{ code: 'ESC-02', trigger: 'Saved by the PM (TEST)' }] } })).statusCode).toBe(201);
    const text = 'TEST bank policy (synthetic).\nClosure needs the authorized reviewer’s approval under the approved SOP.';
    const d = await post('/policy/documents/text', { title: 'TEST bank policy (synthetic)', text, format: 'txt', granularity: 'line', jurisdiction: 'US' });
    expect(d.statusCode, d.body).toBe(201);
    const typed = await post('/policy/rules', { documentVersionId: d.json().version.id, ruleKey: 'PIL-CLS-01', body: { title: 'Closure approval', requirement: text.split('\n')[1], requirementType: 'obligation', applicability: { universal: true }, condition: null }, citations: [{ fieldPath: 'requirement', role: 'supports', quote: text.split('\n')[1] }] });
    expect(typed.json()).toMatchObject({ ruleKey: 'PIL-CLS-01' });

    const plan = (await preview(UC1_US)).json() as { parts: Part[] };
    const profile = partOf(plan, 'profile');
    expect(profile).toMatchObject({ willChange: true, suggested: false });
    expect(profile.changes[0]).toBe(
      'Saves Next Bank US (TEST) (NB-US) as version 2, adding queues Q-US-L1-REVIEW, Q-US-L2-INVESTIGATION, Q-US-DUTY-OFFICER, Q-US-DUTY-BACKUP, Q-US-DESIGNATED-REVIEWER, Q-US-CLOSURE-REVIEW, Q-US-FIU-FILING, authority for Level 1 analyst, Authorized closure reviewer, Duty officer, 4 sources in the hierarchy from the design. The values already saved stay.',
    );
    expect(profile.notes).toContain('Version 1 is confirmed; tasks keep using it until you confirm the new version.');
    expect(partOf(plan, 'regulations').keeps).toEqual(['31 CFR 1020.320 · U.S. bank SAR rule: already in the library as US-BSA-SAR.']);
    expect(partOf(plan, 'rules')).toMatchObject({ keeps: ['PIL-CLS-01: already a rule in this project; left as it is.'] });
    expect(partOf(plan, 'rules').changes[0]).toBe('Adds 2 rules, not ticked: PIL-TRG-US-01, PIL-EVD-01. Each keeps its id exactly as the design gives it.');
    expect(partOf(plan, 'tables').keeps).toEqual(['Escalation matrix: ESC-02 is already a row; left as it is.']);

    const r = await importParts(UC1_US, ['profile', 'regulations', 'rules', 'tables']);
    expect(r.statusCode, r.body).toBe(201);
    const versions = (await get('/setup/profiles')).json().items[0].versions as { version: number; body: typeof NEXT_BANK_US; confirmed: unknown; fromDesignRun: string | null }[];
    expect(versions.map((v) => [v.version, !!v.confirmed, v.fromDesignRun])).toEqual([
      [2, false, RUN],
      [1, true, null],
    ]);
    expect(versions[0]!.body).toMatchObject({ name: 'Next Bank US (TEST)', calendar: NEXT_BANK_US.calendar, internal_due_times: NEXT_BANK_US.internal_due_times });
    expect(versions[0]!.body.queues.slice(0, 2)).toEqual(NEXT_BANK_US.queues);
    expect(versions[0]!.body.queues).toHaveLength(9);
    expect((await get('/setup/sections/regulations')).json().versions[0].content.regulations.map((g: { regulationId: string }) => g.regulationId)).toEqual(['US-BSA-SAR', 'US-FFIEC']);
    expect((await get('/setup/sections/escalation')).json().versions[0].content.rows.map((x: { code: string; trigger: string }) => [x.code, x.trigger])).toEqual([
      ['ESC-02', 'Saved by the PM (TEST)'],
      ['ESC-03', 'Authenticated referral supports immediate attention'],
      ['ESC-04', 'A missing or conflicting fact may change routing, or no approved rule resolves'],
      ['Closure', 'Closure criteria satisfied'],
    ]);
    const cls = await db.policyRule.findFirstOrThrow({ where: { projectId, ruleKey: 'PIL-CLS-01' }, include: { versions: true } });
    expect(cls.versions.map((v) => [v.version, v.origin])).toEqual([[1, 'manual']]);
    // Tasks keep the confirmed profile until the PM confirms version 2.
    expect((await get('/setup')).json().sections.find((s: { key: string }) => s.key === 'bank')).toMatchObject({ done: true, pending: 'Confirm Next Bank US (TEST) (version 2).' });
  });

  // ───────── D-215 (2 Dec 2026): the fields the policy library export needs, per rule ─────────
  const RULE_ROWS = UC1_US.values.rules as string[][];
  /** UC1's three rules as object rows, with fields added per rule id (TEST values). */
  const withRuleFields = (fields: Record<string, Record<string, unknown>>) => ({
    ...UC1_US,
    values: { ...UC1_US.values, rules: RULE_ROWS.map(([id, text, applies, source, status]) => ({ id, text, applies, source, status, ...(fields[id!] ?? {}) })) },
  });
  const ALL = { requirement_type: 'must', kind: 'business rule', issuer: 'bank', subject: 'case', scope: { process: 'transaction_monitoring' }, condition: null, in_force_from: '2026-01-01' };
  const ruleNow = async (ruleKey: string) => {
    const r = await db.policyRule.findFirstOrThrow({ where: { projectId, ruleKey }, include: { versions: { orderBy: { version: 'desc' } } } });
    return { id: r.id, versions: r.versions.map((v) => [v.version, v.state]), hash: r.versions[0]!.contentHash, body: PolicyRuleBody.parse(r.versions[0]!.body) };
  };
  const put = (url: string, payload: unknown, cookie = pm) => app.inject({ method: 'PUT', url: `/api/v1/projects/${projectId}${url}`, headers: { cookie, ...idem() }, payload: payload as object });

  it('D-215: new rules take the kind, issuer, jurisdiction, subject, scope, condition and in-force date the design gives; the bank profile’s jurisdiction where it gives none', async () => {
    const file = withRuleFields({ 'PIL-TRG-US-01': { ...ALL, jurisdiction: 'US-NY' }, 'PIL-CLS-01': { kind: 'policy', condition: 'always within its process' } });
    const rules = partOf((await preview(file)).json(), 'rules');
    expect(rules.problems).toEqual([]);
    expect(rules.changes).toEqual([
      'Adds 3 rules, not ticked: PIL-TRG-US-01, PIL-CLS-01, PIL-EVD-01. Each keeps its id exactly as the design gives it.',
      'Their words go in the policy document “Design import: NB-US rules”, so each rule quotes its source.',
      'PIL-TRG-US-01 comes with its kind, issuer, jurisdiction, subject, scope, condition and in-force date.',
      'PIL-CLS-01 comes with its kind and condition.',
      'PIL-CLS-01 and PIL-EVD-01 take the bank profile’s jurisdiction, US.',
      'You review and tick them on the Policy page, then publish a library revision.',
    ]);
    expect(rules.notes).toEqual([
      'The design doesn’t say whether PIL-CLS-01, PIL-EVD-01 are an obligation, prohibition, permission or definition (must, must not, may): choose it on each rule’s page. Until then they need definition.',
      'The design doesn’t give PIL-CLS-01’s issuer, subject, scope and in-force date, which the policy library export needs on every approved version: add them on the rule’s page before you tick it.',
      'The design doesn’t give PIL-EVD-01’s kind, issuer, subject, scope, condition and in-force date, which the policy library export needs on every approved version: add them on the rule’s page before you tick it.',
    ]);
    expect((await importParts(file, ['rules'])).statusCode).toBe(201);
    expect((await ruleNow('PIL-TRG-US-01')).body).toMatchObject({ requirementType: 'obligation', library: { kind: 'business_rule', issuer: 'bank', jurisdiction: 'US-NY', subject: 'case', scope: { process: 'transaction_monitoring' } }, condition: null, effective: { from: '2026-01-01', to: null } });
    expect((await ruleNow('PIL-CLS-01')).body).toMatchObject({ requirementType: 'unknown', library: { kind: 'policy', jurisdiction: 'US' }, condition: null, effective: { from: null } });
    const evd = (await ruleNow('PIL-EVD-01')).body;
    expect([evd.library, evd.condition]).toEqual([{ jurisdiction: 'US' }, undefined]);
    // Nothing is ticked or published.
    expect(await db.policyRuleVersion.count({ where: { rule: { projectId }, state: 'REVIEWED' } })).toBe(0);
    expect(await db.policyLibraryExport.count({ where: { projectId } })).toBe(0);
  });

  it('D-215: importing again fills only what draft rules leave empty; what the PM set stays; an approved rule is not filled', async () => {
    expect((await importParts(UC1_US, ['rules'])).statusCode).toBe(201);
    // The PM sets PIL-CLS-01's requirement type and issuer by hand.
    const cls0 = await ruleNow('PIL-CLS-01');
    const own = await put(`/policy/rules/${cls0.id}`, { expectedContentHash: cls0.hash, body: { ...cls0.body, requirementType: 'prohibition', library: { ...cls0.body.library, issuer: 'federal' } } });
    expect(own.statusCode, own.body).toBe(200);
    // PIL-EVD-01 is defined and approved, with no in-force date of its own.
    const evd0 = await ruleNow('PIL-EVD-01');
    const defined = await put(`/policy/rules/${evd0.id}`, { expectedContentHash: evd0.hash, body: { ...evd0.body, requirementType: 'definition', library: { kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'case', scope: { process: 'transaction_monitoring' } }, condition: null } });
    expect(defined.statusCode, defined.body).toBe(200);
    const ticked = await put(`/policy/rules/${evd0.id}/applied`, { applied: true, expectedContentHash: defined.json().contentHash });
    expect(ticked.statusCode, ticked.body).toBe(200);
    const approved = await ruleNow('PIL-EVD-01');

    const file = withRuleFields({ 'PIL-TRG-US-01': ALL, 'PIL-CLS-01': ALL, 'PIL-EVD-01': ALL });
    const rules = partOf((await preview(file)).json(), 'rules');
    expect(rules).toMatchObject({ willChange: true, suggested: true, keeps: ['PIL-EVD-01: already a rule in this project; left as it is.'] });
    expect(rules.changes).toEqual([
      'Fills only what draft rules leave empty: PIL-TRG-US-01 (requirement type, kind, issuer, subject, scope, condition and in-force date); PIL-CLS-01 (kind, subject, scope, condition and in-force date). What they already hold is kept, and nothing is ticked.',
    ]);
    expect(rules.notes).toEqual(['PIL-EVD-01 is approved, so the design’s in-force date isn’t filled in: only a draft rule is filled.']);

    const r = await importParts(file, ['rules']);
    expect(r.statusCode, r.body).toBe(201);
    const trg = await ruleNow('PIL-TRG-US-01');
    expect(trg.versions).toHaveLength(1);
    expect(trg.body).toMatchObject({ requirementType: 'obligation', library: { kind: 'business_rule', issuer: 'bank', jurisdiction: 'US', subject: 'case', scope: { process: 'transaction_monitoring' } }, condition: null, effective: { from: '2026-01-01' } });
    const cls = await ruleNow('PIL-CLS-01');
    expect(cls.versions).toHaveLength(1);
    expect(cls.body).toMatchObject({ requirementType: 'prohibition', library: { kind: 'business_rule', issuer: 'federal', jurisdiction: 'US', subject: 'case', scope: { process: 'transaction_monitoring' } }, condition: null, effective: { from: '2026-01-01' } });
    // The approved rule is exactly as it was; nothing is ticked.
    expect(await ruleNow('PIL-EVD-01')).toEqual(approved);
    expect(await db.policyRuleVersion.count({ where: { rule: { projectId }, state: 'REVIEWED' } })).toBe(1);
    expect((await db.auditEvent.findMany({ where: { action: 'policy.rule_filled_from_design' } })).map((a) => (a.after as { ruleKey: string; fields: string[] }).ruleKey).sort()).toEqual(['PIL-CLS-01', 'PIL-TRG-US-01']);
    // The same file again has nothing left to fill.
    const again = await importParts(file, ['rules']);
    expect(again.statusCode).toBe(422);
    expect(again.json()).toMatchObject({ error: 'NOTHING_TO_IMPORT' });
  });

  it('D-215: a condition the fact catalog can’t check, or a regulation not yet confirmed, is left out with the reason; importing again fills it', async () => {
    const cond = { fact: 'alert_scenario', op: 'eq', value: 'US-SCN-06' };
    const file = withRuleFields({ 'PIL-TRG-US-01': { condition: cond, implements_regulation: 'US-FFIEC' } });
    expect(partOf((await preview(file)).json(), 'rules').notes).toEqual(
      expect.arrayContaining([
        'PIL-TRG-US-01: its condition is left out for now: condition: the project has no fact catalog yet, so conditions cannot be checked (setup needed). Import again to fill it once the project’s fact catalog has these facts.',
        'PIL-TRG-US-01: the regulation it implements, US-FFIEC, is left out for now: it isn’t a confirmed regulation of this project. Confirm it on the Regulations tab, then import again to fill it.',
      ]),
    );
    expect((await importParts(file, ['regulations', 'rules'])).statusCode).toBe(201);
    const first = (await ruleNow('PIL-TRG-US-01')).body;
    expect([first.condition, first.library]).toEqual([undefined, { jurisdiction: 'US' }]);
    // The PM confirms the regulations and saves a fact catalog with the fact; importing again fills both, and nothing else.
    expect((await post('/setup/sections/regulations/versions/1/confirm')).statusCode).toBe(201);
    const catalog = { schema_version: 'adi.utility.fact-catalog.v1', catalog_id: 'test.uc1.facts', version: 1, owner: { kind: 'project_scope', id: projectId }, facts: [{ id: 'alert_scenario', label: 'Alert scenario (TEST)', type: 'string', availability: 'alert' }] };
    expect((await put('/policy/fact-catalog', catalog)).statusCode).toBe(201);
    const rules = partOf((await preview(file)).json(), 'rules');
    expect(rules.changes).toEqual(['Fills only what a draft rule leaves empty: PIL-TRG-US-01 (regulation it implements and condition). What it already holds is kept, and nothing is ticked.']);
    expect(rules.notes.filter((n) => n.startsWith('PIL-TRG-US-01:'))).toEqual([]);
    expect((await importParts(file, ['rules'])).statusCode).toBe(201);
    expect((await ruleNow('PIL-TRG-US-01')).body).toMatchObject({ library: { jurisdiction: 'US', implementsRegulation: 'US-FFIEC' }, condition: cond });
  });

  it('a bundle asks which bank first; a file that isn’t setup values is refused with the reason', async () => {
    const bundle = { design_run: RUN, setup_values: { 'NB-US': UC1_US, 'NB-IN': UC1_US } };
    const r = await preview(bundle);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: 'DESIGN_FILE_INVALID', message: 'The bundle has setup values for 2 banks (NB-US, NB-IN): choose one.', details: { banks: ['NB-US', 'NB-IN'] } });
    const ok = await preview(bundle, { bank: 'NB-US' });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({ designRun: RUN, bank: 'NB-US', banks: ['NB-US', 'NB-IN'] });
    expect((await importParts(bundle, ['rules'], { bank: 'NB-US' })).json()).toMatchObject({ bank: 'NB-US', applied: ['rules'] });
    expect(await db.projectDesignImport.findFirstOrThrow({ where: { projectId } })).toMatchObject({ bank: 'NB-US' });
    expect((await preview({ hello: 'world' })).json()).toMatchObject({ error: 'DESIGN_FILE_INVALID', message: 'The file has no setup values: expected "values", or "setup_values" in a bundle.' });
  });

  it('environment and data are bound only to the template’s environment and to versions Studio has released', async () => {
    await db.template.update({ where: { id: templateId }, data: { anvilSpec: { execution: { environments: [{ environment_key: 'uc1-us-a2@1' }] } } } });
    for (const version of [1, 2]) await db.studioDatasetVersion.create({ data: { clientId, alias: 'uc1_us_cases', version, sha256: String(version).repeat(64), envelope: { content_type: 'dataset_version', id: 'uc1_us_cases', version: String(version) } } });
    const withData = (data: Record<string, string>) => ({ ...UC1_US, values: { ...UC1_US.values, data } });
    const dataPart = async (data: Record<string, string>) => partOf((await preview(withData(data))).json(), 'data');

    expect((await dataPart({ Environment: 'uc1-us-env', 'Environment version': '3', 'Dataset alias': 'uc1_us_cases', 'Dataset version': '1' })).notes).toEqual(['The design names the environment uc1-us-env, but this template’s environment is uc1-us-a2.']);
    expect((await dataPart({ Environment: 'uc1-us-a2', 'Environment version': '3', 'Dataset alias': 'uc1_us_cases', 'Dataset version': '7' })).notes).toEqual(['Studio hasn’t sent version 7 of uc1_us_cases (it has sent 2, 1).']);
    const released = withData({ Environment: 'uc1-us-a2', 'Environment version': 'v3', 'Dataset alias': 'uc1_us_cases', 'Dataset version': '' });
    const p = partOf((await preview(released)).json(), 'data');
    expect(p).toMatchObject({ willChange: true, suggested: true, changes: ['Binds the environment uc1-us-a2 version 3 and the dataset uc1_us_cases version 2. You confirm it on its tab.'] });
    expect(p.notes).toEqual(['The design gives no dataset version number, so the newest version Studio has sent (2) is used.']);
    expect((await importParts(released, ['data'])).statusCode).toBe(201);
    expect((await get('/setup/sections/data')).json().versions).toEqual([expect.objectContaining({ version: 1, confirmed: null, fromDesignRun: RUN, content: { environment: { id: 'uc1-us-a2', version: '3' }, dataset: { alias: 'uc1_us_cases', version: 2 } } })]);
  });

  it('a part that can’t be imported stops the import with its reason and saves nothing', async () => {
    const bad = { ...UC1_US, values: { ...UC1_US.values, bank: { ...(UC1_US.values.bank as Record<string, unknown>), identity: { ...((UC1_US.values.bank as Record<string, unknown>).identity as Record<string, unknown>), 'Time zone': 'Mars/Olympus' } } } };
    const plan = (await preview(bad)).json() as { parts: Part[] };
    expect(partOf(plan, 'profile')).toMatchObject({ willChange: false, suggested: false, problems: ['Bank profile time_zone: an IANA time zone, for example Asia/Kolkata'] });
    const before = await counts();
    const r = await importParts(bad, ['rules', 'profile']);
    expect(r.statusCode).toBe(422);
    expect(r.json()).toMatchObject({ error: 'DESIGN_PART_BLOCKED', message: 'Bank profile can’t be imported: Bank profile time_zone: an IANA time zone, for example Asia/Kolkata' });
    expect(await counts()).toEqual({ ...before, audits: before.audits });
  });

  it('only the project’s PM or an Admin may import, the parts must be ticked, and a replay does not import twice', async () => {
    expect((await preview(UC1_US, {}, otherPm)).statusCode).toBe(404);
    expect((await importParts(UC1_US, ['rules'], {}, otherPm)).statusCode).toBe(404);
    expect((await preview(UC1_US, {}, reviewer)).statusCode).toBe(403);
    expect((await importParts(UC1_US, [])).json()).toMatchObject({ error: 'BAD_REQUEST', message: 'Tick at least one part to import.' });
    expect((await importParts(UC1_US, ['rules'], {}, admin)).statusCode).toBe(201);
    // The same request with the same idempotency key replays the stored answer.
    const headers = { cookie: pm, 'idempotency-key': 'e030-replay-key' };
    const payload = { file: UC1_US, parts: ['tables'] };
    const first = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/setup/design-import`, headers, payload });
    const second = await app.inject({ method: 'POST', url: `/api/v1/projects/${projectId}/setup/design-import`, headers, payload });
    expect(first.statusCode, first.body).toBe(201);
    expect(second.json()).toEqual(first.json());
    expect(await db.projectDesignImport.count({ where: { projectId } })).toBe(2);
  });
});
