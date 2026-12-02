import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BankProfileBody,
  bankProfileProblems,
  PolicyRuleBody,
  designRuleCandidate,
  designRuleFill,
  designRuleGiven,
  designRuleQuote,
  designRulesDocument,
  designSetupBanks,
  designTableRows,
  libraryExportGaps,
  mergeBankProfile,
  mergeRegulations,
  mergeTableRows,
  parseWeekendDays,
  parseWorkDuration,
  parseWorkingHours,
  readDesignSetup,
  type RegulationEntry,
} from '../src';

/** E-030: "Import from design" reads the design agent's setup values (UC1 US: the coordinator's uc1-us-setup-values.json). */
const UC1_US = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'design-setup-uc1-us.json'), 'utf8')) as Record<string, unknown>;
const read = (file: unknown, bank?: string) => {
  const r = readDesignSetup(file, bank);
  if (!r.ok) throw new Error(r.problem);
  return r.setup;
};

describe('E-030: reading the design agent’s setup values', () => {
  it('reads UC1 US’s bank profile into a valid profile body, with what the file doesn’t give said in notes', () => {
    const s = read(UC1_US);
    expect(s.designRun).toBe('uc1-design-20261201-1743');
    expect(s.family).toEqual({ id: 'banking-aml', version: 1 });
    expect(s.profile!.profileKey).toBe('nb-us');
    const body = BankProfileBody.parse(s.profile!.body);
    expect(bankProfileProblems(body)).toEqual([]);
    expect(s.problems.profile).toEqual([]);
    expect(body).toMatchObject({ name: 'NB US, N.A. (TEST)', entity: 'NB-US', jurisdiction: 'US', currency: 'USD', time_zone: 'America/New_York' });
    expect(body.calendar).toEqual({ name: 'NB-US calendar', weekend_days: [0, 6], working_hours: { start: '09:00', end: '17:00' }, holidays: [] });
    expect(body.queues).toHaveLength(7);
    // "—" is no backup; "24 hours" is the duration input's 24 hours.
    expect(body.queues[0]).toEqual({ queue_id: 'Q-US-L1-REVIEW', purpose: 'Level 1 alert review', backup_queue_id: 'Q-US-L2-INVESTIGATION', ack_target: { amount: 24, unit: 'hours' } });
    expect(body.queues[1]).toEqual({ queue_id: 'Q-US-L2-INVESTIGATION', purpose: 'Level 2 investigation (ESC-02)', ack_target: { amount: 48, unit: 'hours' } });
    expect(body.queues.find((q) => q.queue_id === 'Q-US-DUTY-OFFICER')).toMatchObject({ backup_queue_id: 'Q-US-DUTY-BACKUP', ack_target: { amount: 2, unit: 'hours' } });
    expect(body.delegated_authority[0]).toEqual({
      role: 'Level 1 analyst',
      may: ['Record findings', 'recommend closure', 'request evidence', 'send permitted handoffs'],
      may_not: ['Final closure', 'filing', 'external contact', 'account restrictions'],
    });
    expect(body.delegated_authority[1]).toEqual({ role: 'Authorized closure reviewer', may: ['Approve closure'], may_not: [] });
    expect(body.source_hierarchy).toEqual(['law', 'regulation', 'bank_policy', 'procedure']);
    // The file gives a holiday count and due times without durations: left out, and said.
    expect(body.internal_due_times).toEqual([]);
    expect(s.notes.profile).toEqual([
      'Holidays: the design says “11 in 2026” but lists no dates; add them on the bank profile.',
      'Internal due time “Internal review target”: the design gives no duration (“stored separately from the regulatory clock (§6)”); add it on the bank profile.',
      'Internal due time “Evidence request”: the design gives no duration (“owner and due time recorded (ESC-04)”); add it on the bank profile.',
    ]);
  });

  it('reads regulations with ids made from the jurisdiction and issuer when the file gives none', () => {
    const s = read(UC1_US);
    expect(s.regulations).toEqual([
      { regulationId: 'US-FINCEN', idGiven: false, title: '31 CFR 1020.320 · U.S. bank SAR rule', jurisdiction: 'US', version: 'current', effective: 'case-date specific', issuer: 'FinCEN', status: 'Published', source: '31 CFR 1020.320' },
      {
        regulationId: 'US-FFIEC',
        idGiven: false,
        title: 'FFIEC BSA/AML Examination Manual · suspicious activity reporting and alert management',
        jurisdiction: 'US',
        version: 'current',
        effective: 'case-date specific',
        issuer: 'FFIEC',
        status: 'Published',
        source: 'FFIEC BSA/AML Examination Manual',
      },
    ]);
    expect(s.problems.regulations).toEqual([]);
  });

  it('keeps each rule’s own id exactly (PIL-TRG-US-01, no R- and never shortened), with its text, scope and source', () => {
    const s = read(UC1_US);
    expect(s.rules.map((r) => r.ruleKey)).toEqual(['PIL-TRG-US-01', 'PIL-CLS-01', 'PIL-EVD-01']);
    expect(s.rules[0]).toEqual({
      ruleKey: 'PIL-TRG-US-01',
      text: 'US-SCN-06-P2P: ≥8 qualifying incoming P2P in the 24-hour window, ≥3× the 30-day daily average, ≥5 verified senders',
      applies: 'Every US-SCN-06 alert',
      source: 'App. A2 (pilot rule, illustrative)',
      status: 'Draft',
      kind: null,
      library: {},
      condition: null,
      inForceFrom: null,
    });
  });

  it('reads SOPs with id and title, the escalation matrix rows as they are, and environment and data without guessing versions', () => {
    const s = read(UC1_US);
    expect(s.sops).toEqual([
      { sopId: 'SOP-L1-TRIAGE', title: 'Level 1 alert triage (steps 1–7)', kind: 'Primary', version: 'pilot v0.1', steps: 7 },
      { sopId: 'ESC-02', title: 'Level 2 escalation', kind: 'Conditional', version: 'pilot v0.1', steps: null },
      { sopId: 'ESC-03', title: 'Urgent routing with approved backup', kind: 'Conditional', version: 'pilot v0.1', steps: null },
      { sopId: 'ESC-04', title: 'Designated reviewer / evidence request', kind: 'Conditional', version: 'pilot v0.1', steps: null },
    ]);
    expect(s.tables).toHaveLength(1);
    const t = s.tables[0]!;
    expect([t.tabKey, t.title]).toEqual(['escalation', 'Escalation matrix']);
    expect(t.columns.map((c) => c.key)).toEqual(['code', 'trigger', 'condition', 'route_to', 'urgency', 'due', 'authority', 'sop']);
    expect(t.rows).toHaveLength(4);
    expect(t.rows[3]).toEqual(['Closure', 'Closure criteria satisfied', 'Last', 'Q-US-CLOSURE-REVIEW', 'Standard', '72 hours', 'Authorized closure reviewer', '—']);
    expect(s.data).toEqual({
      environmentId: 'uc1-us-env',
      environmentVersion: null,
      datasetAlias: 'uc1_us_cases',
      datasetVersion: null,
      text: {
        environment: 'uc1-us-env (to build in Studio)',
        environmentVersion: '(released after Environment Studio)',
        datasetAlias: 'uc1_us_cases',
        datasetVersion: 'UC1 US fixtures · 60 cases (TD-01…TD-06 × 10), banking-canonical@3',
      },
    });
    // The review says once why an unreleased environment isn't bound (the API's data part); the file's notes explain the rest.
    expect(s.notes.data).toEqual(['Dataset version: “UC1 US fixtures · 60 cases (TD-01…TD-06 × 10), banking-canonical@3” is not a version number; the newest version Studio has sent for the dataset is used, if there is one.']);
  });

  it('reads a bundle’s setup_values per bank, and asks which bank when there are several', () => {
    const values = UC1_US.values;
    const bundle = { design_run: 'run-7', setup_values: { 'NB-US': { values }, 'NB-IN': values } };
    expect(designSetupBanks(bundle)).toEqual(['NB-US', 'NB-IN']);
    const r = readDesignSetup(bundle);
    expect(r).toMatchObject({ ok: false, banks: ['NB-US', 'NB-IN'] });
    expect(!r.ok && r.problem).toBe('The bundle has setup values for 2 banks (NB-US, NB-IN): choose one.');
    // An entry may be the values themselves; the run id may be the bundle's.
    const s = read(bundle, 'NB-IN');
    expect([s.bank, s.designRun, s.rules.length]).toEqual(['NB-IN', 'run-7', 3]);
    expect(read({ design_run: 'run-8', setup_values: { 'NB-US': { values } } }).bank).toBe('NB-US');
  });

  it('refuses a file that is not setup values or doesn’t name its design run', () => {
    expect(readDesignSetup([1, 2])).toMatchObject({ ok: false, problem: 'The file is not design setup values: expected a JSON object.' });
    expect(readDesignSetup({ rules: [] })).toMatchObject({ ok: false, problem: 'The file has no setup values: expected "values", or "setup_values" in a bundle.' });
    expect(readDesignSetup({ values: {} })).toMatchObject({ ok: false, problem: 'The file does not say which design run it comes from ("design_run").' });
  });

  it('leaves out wrong ids with a problem, keeps a given regulation id, and makes made-up ids unique', () => {
    const s = read({
      design_run: 'r1',
      values: {
        rules: [['PIL 01', 'text'], ['PIL-02', ''], ['PIL-03', 'Rule three'], ['PIL-03', 'again']],
        regulations: [
          ['US-BSA-SAR', '31 CFR 1020.320 · SAR rule', 'US', 'current', '2026-01-01', 'FinCEN', 'Published'],
          ['Rule A', 'US', 'current', 'now', 'FinCEN', 'Published'],
          ['Rule B', 'US', 'current', 'now', 'FinCEN', 'Published'],
          ['Rule C', 'USA', 'current', 'now', 'FinCEN', 'Published'],
        ],
        sops: [['sop one', 'Bad id'], ['ESC-02', '']],
      },
    });
    expect(s.rules.map((r) => r.ruleKey)).toEqual(['PIL-03']);
    expect(s.problems.rules).toEqual([
      'Rule “PIL 01”: “PIL 01” is not a rule id (letters, digits, dots, hyphens and underscores, up to 80); it is left out.',
      'Rule PIL-02: it has no text; it is left out.',
      'Rule PIL-03: it is in the file twice; the second is left out.',
    ]);
    expect(s.regulations.map((g) => [g.regulationId, g.idGiven, g.effective])).toEqual([
      ['US-BSA-SAR', true, '2026-01-01'],
      ['US-FINCEN', false, 'now'],
      ['US-FINCEN-2', false, 'now'],
    ]);
    expect(s.problems.regulations).toEqual(['Regulation “Rule C”: “USA” is not an ISO jurisdiction (US, IN, US-CA); it is left out.']);
    expect(s.sops).toEqual([{ sopId: 'ESC-02', title: 'ESC-02', kind: '', version: '', steps: null }]);
    expect(s.problems.sops).toEqual(['SOP “sop one”: “sop one” is not an SOP id (capitals, digits and hyphens); it is left out.']);
    expect(s.profile).toBeNull();
    expect(s.tables).toEqual([]);
  });

  it('reads rows given as objects by their names, and holiday dates when the file lists them', () => {
    const s = read({
      design_run: 'r2',
      values: {
        bank: {
          identity: { profile_key: 'nb-in', name: 'NB India (TEST)', entity: 'NB-IN', jurisdiction: 'IN', currency: 'INR', time_zone: 'Asia/Kolkata' },
          calendar: { weekend_days: 'Sat, Sun', working_hours: '9:30 to 18:00', holidays: ['2026-01-26 Republic Day', { date: '2026-08-15', name: 'Independence Day' }] },
          queues: [{ queue_id: 'IN-L1', purpose: 'Level 1', backup: '—', ack_target: '2 business days' }],
          due: [['Evidence request', '3 business days']],
          authority: [{ role: 'Analyst', may: 'Review; escalate', may_not: '—' }],
          hierarchy: ['law', 'bank_policy'],
        },
        rules: [{ id: 'IN-KYC-01', text: 'Verify the customer.', applies: 'Every alert' }],
      },
    });
    const body = BankProfileBody.parse(s.profile!.body);
    expect(body.calendar).toEqual({
      name: 'NB-IN calendar',
      weekend_days: [0, 6],
      working_hours: { start: '09:30', end: '18:00' },
      holidays: [
        { date: '2026-01-26', name: 'Republic Day' },
        { date: '2026-08-15', name: 'Independence Day' },
      ],
    });
    expect(body.queues).toEqual([{ queue_id: 'IN-L1', purpose: 'Level 1', ack_target: { amount: 2, unit: 'business_days' } }]);
    expect(body.internal_due_times).toEqual([{ item: 'Evidence request', due: { amount: 3, unit: 'business_days' } }]);
    expect(body.delegated_authority).toEqual([{ role: 'Analyst', may: ['Review', 'escalate'], may_not: [] }]);
    expect(s.rules).toEqual([{ ruleKey: 'IN-KYC-01', text: 'Verify the customer.', applies: 'Every alert', source: '', status: '', kind: null, library: {}, condition: null, inForceFrom: null }]);
    expect(s.notes.profile).toEqual([]);
  });

  it('parses durations, weekend days and working hours the way the profile holds them', () => {
    expect(parseWorkDuration('24 hours')).toEqual({ amount: 24, unit: 'hours' });
    expect(parseWorkDuration('2 hours')).toEqual({ amount: 2, unit: 'hours' });
    expect(parseWorkDuration('1 hour')).toEqual({ amount: 1, unit: 'hours' });
    expect(parseWorkDuration('30 minutes')).toEqual({ amount: 30, unit: 'minutes' });
    expect(parseWorkDuration('4 business hours')).toEqual({ amount: 4, unit: 'business_hours' });
    expect(parseWorkDuration('2 business days')).toEqual({ amount: 2, unit: 'business_days' });
    expect(parseWorkDuration('1 day')).toEqual({ amount: 24, unit: 'hours' });
    for (const t of ['', '—', 'soon', 'owner and due time recorded (ESC-04)', '0 hours']) expect(parseWorkDuration(t)).toBeNull();
    expect(parseWeekendDays('saturday, sunday')).toEqual({ days: [0, 6], unknown: [] });
    expect(parseWeekendDays('Fri and Sat; holiday')).toEqual({ days: [5, 6], unknown: ['holiday'] });
    expect(parseWorkingHours('09:00–17:00')).toEqual({ start: '09:00', end: '17:00' });
    expect(parseWorkingHours('9:00 - 17:30')).toEqual({ start: '09:00', end: '17:30' });
    expect(parseWorkingHours('all day')).toBeNull();
  });
});

describe('E-030: what the design adds to what the project already holds (existing entries win)', () => {
  const s = read(UC1_US);
  const incoming = BankProfileBody.parse(s.profile!.body);

  it('a saved bank profile keeps its values; the design adds only what it lacks', () => {
    const saved = BankProfileBody.parse({ ...incoming, name: 'NB US (saved by the PM)', calendar: { name: 'US holidays', weekend_days: [0, 6], holidays: [{ date: '2026-12-25', name: 'Christmas Day' }] }, queues: [incoming.queues[1]!, { queue_id: 'Q-US-OTHER', purpose: 'Saved by the PM', ack_target: { amount: 1, unit: 'business_days' } }], delegated_authority: [incoming.delegated_authority[0]!], source_hierarchy: ['law', 'bank_policy'] });
    const m = mergeBankProfile(saved, incoming);
    expect(m.body.name).toBe('NB US (saved by the PM)');
    expect(m.body.calendar).toEqual({ name: 'US holidays', weekend_days: [0, 6], working_hours: { start: '09:00', end: '17:00' }, holidays: [{ date: '2026-12-25', name: 'Christmas Day' }] });
    expect(m.body.queues.map((q) => q.queue_id)).toEqual(['Q-US-L2-INVESTIGATION', 'Q-US-OTHER', 'Q-US-L1-REVIEW', 'Q-US-DUTY-OFFICER', 'Q-US-DUTY-BACKUP', 'Q-US-DESIGNATED-REVIEWER', 'Q-US-CLOSURE-REVIEW', 'Q-US-FIU-FILING']);
    expect(m.body.delegated_authority.map((a) => a.role)).toEqual(['Level 1 analyst', 'Authorized closure reviewer', 'Duty officer']);
    expect(m.body.source_hierarchy).toEqual(['law', 'bank_policy', 'regulation', 'procedure']);
    expect(bankProfileProblems(m.body)).toEqual([]);
    expect(m.added).toEqual(['working hours', 'queues Q-US-L1-REVIEW, Q-US-DUTY-OFFICER, Q-US-DUTY-BACKUP, Q-US-DESIGNATED-REVIEWER, Q-US-CLOSURE-REVIEW, Q-US-FIU-FILING', 'authority for Authorized closure reviewer, Duty officer', '2 sources in the hierarchy']);
    // The same profile again adds nothing.
    expect(mergeBankProfile(m.body, incoming).added).toEqual([]);
  });

  it('regulations already held (by id, or by citation) stay; the rest are added by reference', () => {
    const held: RegulationEntry = { regulationId: 'US-BSA-SAR', title: '31 CFR 1020.320, Reports by banks of suspicious transactions', jurisdiction: 'US', version: 'current', effective: 'case-date specific', issuer: 'FinCEN', status: 'Published', source: 'https://www.ecfr.gov/', byReference: true };
    const m = mergeRegulations([held], s.regulations);
    expect(m.kept).toEqual([{ regulation: s.regulations[0], as: 'US-BSA-SAR' }]);
    expect(m.added.map((g) => g.regulationId)).toEqual(['US-FFIEC']);
    expect(m.regulations).toEqual([held, { regulationId: 'US-FFIEC', title: s.regulations[1]!.title, jurisdiction: 'US', version: 'current', effective: 'case-date specific', issuer: 'FFIEC', status: 'Published', source: 'FFIEC BSA/AML Examination Manual', byReference: true }]);
    // A made-up id another regulation already uses (with another citation) gets the next number.
    const other: RegulationEntry = { ...held, regulationId: 'US-FFIEC', title: 'FFIEC IT handbook', source: 'FFIEC IT handbook' };
    expect(mergeRegulations([other], [s.regulations[1]!]).added.map((g) => g.regulationId)).toEqual(['US-FFIEC-2']);
    expect(mergeRegulations([], s.regulations).added.map((g) => g.regulationId)).toEqual(['US-FINCEN', 'US-FFIEC']);
  });

  it('table rows go under the template’s columns by key; "—" is an empty cell; rows already there stay', () => {
    const fields = ['code', 'trigger', 'condition', 'route_to', 'urgency', 'due', 'authority', 'sop'].map((key) => ({ key, label: key }));
    const t = designTableRows(s.tables[0]!, fields);
    expect(t.unmatched).toEqual([]);
    expect(t.rows[0]).toEqual({ code: 'ESC-03', trigger: 'Authenticated referral supports immediate attention', condition: 'Evaluated first', route_to: 'Q-US-DUTY-OFFICER', urgency: 'Urgent', due: '2 hours', authority: 'Duty officer or approved backup', sop: 'ESC-03' });
    expect(t.rows[3]).toEqual({ code: 'Closure', trigger: 'Closure criteria satisfied', condition: 'Last', route_to: 'Q-US-CLOSURE-REVIEW', urgency: 'Standard', due: '72 hours', authority: 'Authorized closure reviewer' });
    const m = mergeTableRows([{ code: 'esc-02', trigger: 'Saved by the PM' }], t.rows, 'code');
    expect(m.kept).toEqual(['ESC-02']);
    expect(m.added).toEqual(['ESC-03', 'ESC-04', 'Closure']);
    expect(m.rows[0]).toEqual({ code: 'esc-02', trigger: 'Saved by the PM' });
    // Columns the template doesn't have are named, and left out.
    expect(designTableRows(s.tables[0]!, fields.filter((f) => f.key !== 'sop')).unmatched).toEqual(['Conditional SOP']);
  });

  it('the rules document holds each rule as a numbered paragraph its rule quotes; the rule keeps its id and needs its kind', () => {
    const doc = designRulesDocument(s, 'NB-US');
    expect(doc.title).toBe('Design import: NB-US rules');
    for (const r of s.rules) expect(doc.text).toContain(`\n${designRuleQuote(r)}\n`);
    expect(doc.text).toContain('Applies when: Every US-SCN-06 alert');
    const c = designRuleCandidate(s.rules[0]!);
    expect(c).toMatchObject({ ruleKey: 'PIL-TRG-US-01', requirement: s.rules[0]!.text, requirementType: 'unknown', applicability: { universal: false, conditionText: 'Every US-SCN-06 alert' } });
    expect(c.title).toBe(s.rules[0]!.text);
    expect(c.citations.map((x) => [x.fieldPath, x.quote])).toEqual([
      ['requirement', `PIL-TRG-US-01. ${s.rules[0]!.text}`],
      ['applicability.conditionText', 'Applies when: Every US-SCN-06 alert'],
    ]);
    // A kind the design gives is used; a long text makes a title cut between words.
    const long = designRuleCandidate({ ...s.rules[1]!, kind: 'obligation', text: `${'Closure criteria satisfied under the approved SOP and '.repeat(4)}end` });
    expect(long.requirementType).toBe('obligation');
    expect(long.title.length).toBeLessThanOrEqual(121);
    expect(long.title.endsWith('…')).toBe(true);
  });

  it('reads a kind of rule the design gives, and says when it is not one', () => {
    const file = { design_run: 'TEST-1', values: { rules: [{ id: 'R1-A', text: 'Do the thing.', kind: 'must' }, { id: 'R1-B', text: 'Never do it.', kind: 'Prohibition' }, { id: 'R1-C', text: 'Maybe.', kind: 'perhaps' }] } };
    const r = read(file);
    expect(r.rules.map((x) => x.kind)).toEqual(['obligation', 'prohibition', null]);
    expect(r.problems.rules).toEqual(['Rule R1-C: “perhaps” is not a kind of rule (business rule, policy or regulation) or a requirement type (obligation, prohibition, permission or definition); it is left out.']);
  });
});

describe('D-215: a design rule may give what the policy library export needs', () => {
  const FULL = {
    id: 'PIL-TRG-US-01',
    text: 'Escalate when the P2P pattern holds (TEST).',
    applies: 'Every US-SCN-06 alert',
    requirement_type: 'must',
    kind: 'business rule',
    issuer: 'Bank',
    jurisdiction: 'us-ny',
    subject: 'case',
    scope: { process: 'transaction_monitoring', customer_types: ['individual'], channels: ['remote'] },
    implements_regulation: 'US-FFIEC-SAR',
    condition: { fact: 'alert_scenario', op: 'eq', value: 'US-SCN-06' },
    in_force_from: '2026-01-01',
  };
  const file = (rules: unknown[]) => ({ design_run: 'TEST-215', values: { rules } });

  it('reads each field, with the C1 names and values; "kind" is the library kind, the requirement type has its own field', () => {
    const r = read(file([FULL, { id: 'PIL-CLS-01', text: 'Close when nothing remains (TEST).', kind: 'policy', scope: 'Transaction monitoring', condition: null, in_force_from: '2026-02-01' }, { id: 'PIL-EVD-01', text: 'Unable to verify (TEST).', kind: 'Definition', condition: 'always within its process' }]));
    expect(r.problems.rules).toEqual([]);
    expect(r.rules.map((x) => [x.ruleKey, x.kind, x.library, x.condition, x.inForceFrom])).toEqual([
      ['PIL-TRG-US-01', 'obligation', { kind: 'business_rule', issuer: 'bank', jurisdiction: 'US-NY', subject: 'case', scope: { process: 'transaction_monitoring', customer_types: ['individual'], channels: ['remote'] }, implementsRegulation: 'US-FFIEC-SAR' }, { value: { fact: 'alert_scenario', op: 'eq', value: 'US-SCN-06' } }, '2026-01-01'],
      ['PIL-CLS-01', null, { kind: 'policy', scope: { process: 'transaction_monitoring' } }, { value: null }, '2026-02-01'],
      // A requirement type's words in "kind" are still read as the requirement type (the D-181 files).
      ['PIL-EVD-01', 'definition', {}, { value: null }, null],
    ]);
  });

  it('a value that isn’t valid is left out with the reason; the rest of the rule is read', () => {
    const r = read(file([{ ...FULL, issuer: 'regulator', jurisdiction: 'USA', subject: 'customer', scope: { process: 'onboarding' }, implements_regulation: 'bad id!', condition: 'sometimes', in_force_from: '2026-02-30', requirement_type: 'should', kind: 'guideline' }, { id: 'PIL-X-01', text: 'TEST.', condition: { fact: 'a', op: 'approx' } }]));
    expect(r.rules.map((x) => [x.ruleKey, x.kind, x.library, x.condition, x.inForceFrom])).toEqual([
      ['PIL-TRG-US-01', null, {}, null, null],
      ['PIL-X-01', null, {}, null, null],
    ]);
    expect(r.problems.rules).toEqual([
      'Rule PIL-TRG-US-01: “should” is not a requirement type (obligation, prohibition, permission or definition); the PM chooses it.',
      'Rule PIL-TRG-US-01: “guideline” is not a kind of rule (business rule, policy or regulation) or a requirement type (obligation, prohibition, permission or definition); it is left out.',
      'Rule PIL-TRG-US-01: issuer “regulator” is not federal, state or bank; it is left out.',
      'Rule PIL-TRG-US-01: jurisdiction “USA” is not an ISO 3166 code (US, or US-NY for a state); it is left out.',
      'Rule PIL-TRG-US-01: subject “customer” is not case or party; it is left out.',
      expect.stringMatching(/^Rule PIL-TRG-US-01: scope \{"process":"onboarding"\} is not a library scope/),
      'Rule PIL-TRG-US-01: “bad id!” is not a regulation id; the regulation it implements is left out.',
      'Rule PIL-TRG-US-01: the condition “sometimes” is not null (always within its process) or a clause-condition.v1 predicate; it is left out.',
      'Rule PIL-TRG-US-01: in_force_from “2026-02-30” is not a date (YYYY-MM-DD); it is left out.',
      expect.stringMatching(/^Rule PIL-X-01: the condition is not a clause-condition.v1 predicate \(.+\); it is left out\.$/),
    ]);
  });

  it('the candidate carries the given values, and the bank profile’s jurisdiction only where the rule gives none', () => {
    const [full, bare] = read(file([FULL, { id: 'PIL-CLS-01', text: 'Close (TEST).', subject: 'party' }])).rules;
    const c = designRuleCandidate(full!, { jurisdiction: 'US' });
    expect(c).toMatchObject({ requirementType: 'obligation', library: { kind: 'business_rule', issuer: 'bank', jurisdiction: 'US-NY', subject: 'case', implementsRegulation: 'US-FFIEC-SAR' }, condition: FULL.condition, effective: { from: '2026-01-01', to: null, conditionText: null } });
    expect(designRuleCandidate(bare!, { jurisdiction: 'US' })).toMatchObject({ requirementType: 'unknown', library: { subject: 'party', jurisdiction: 'US' } });
    // Nothing given: no library, no condition (the body is as before D-215, with the same content hash).
    const none = designRuleCandidate(read(UC1_US).rules[0]!);
    expect('library' in none || 'condition' in none).toBe(false);
    expect(designRuleGiven(full!)).toEqual(['requirement type', 'kind', 'issuer', 'jurisdiction', 'subject', 'scope', 'regulation it implements', 'condition', 'in-force date']);
    expect(libraryExportGaps(PolicyRuleBody.parse(designRuleCandidate(bare!)))).toEqual(['kind', 'issuer', 'jurisdiction', 'scope', 'condition', 'in-force date']);
  });

  it('fills only the empty fields of a rule; what it holds is never overwritten (null is a condition)', () => {
    const [full] = read(file([FULL])).rules;
    const owner = PolicyRuleBody.parse({ ...designRuleCandidate(read(UC1_US).rules[0]!), requirementType: 'prohibition', library: { issuer: 'federal', scope: { process: 'other' } }, condition: null, effective: { from: '2025-07-01' } });
    const out = designRuleFill(owner, full!);
    expect(out.filled).toEqual(['kind', 'jurisdiction', 'subject', 'regulation it implements']);
    expect(out.body).toMatchObject({ requirementType: 'prohibition', library: { issuer: 'federal', scope: { process: 'other' }, kind: 'business_rule', jurisdiction: 'US-NY', subject: 'case', implementsRegulation: 'US-FFIEC-SAR' }, condition: null, effective: { from: '2025-07-01' } });
    // Filling again changes nothing.
    expect(designRuleFill(out.body, full!)).toEqual({ body: out.body, filled: [] });
  });
});
