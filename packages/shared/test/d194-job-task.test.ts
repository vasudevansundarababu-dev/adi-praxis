import { describe, expect, it } from 'vitest';
import {
  checkProfileV2,
  docCaseChoices,
  JOB_CASE_CHANGE,
  jobCaseProblems,
  jobCasesOf,
  jobKeyOutputsOf,
  keyOutputFields,
  keyOutputsOf,
  normaliseProfileV2,
  parseCaseKeys,
  runCaseCount,
  storedCaseKeysOf,
  taskProblemsV2,
  TemplateProfileV2Schema,
  withJobCases,
  type StoredCaseKeys,
  type TaskContextV2,
  type TemplateProfileV2,
} from '../src';

/**
 * D-194 (owner, 2 Dec 2026: "a task is the job and the cases are the queue"). A job task has no fixed case; its cases
 * come from the case keys an Admin loads (keys-grader.json), grader-only. No 120-case limit anywhere. Pure: no
 * database. Synthetic TEST content only.
 */
const field = (key: string, type: string, label: string, extra: Record<string, unknown> = {}) => ({ key, type, label, help: `${label} (TEST).`, ...extra });
const C1 = {
  id: 'C1',
  check: {
    kind: 'field_match',
    params: { all: true, fields: [{ field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' }] },
    summary: 'The trigger result equals the key (TEST).',
  },
};
const DECISIONS = ['recommend_closure', 'route_for_filing_review', 'keep_open_for_evidence'];
const raw = {
  schemaVersion: 'praxis.template_profile.v2',
  profileId: 'test-d194-job',
  version: 1,
  catalogWorkflowName: 'TEST D-194 job',
  templateId: 'TEST-D194',
  agentMode: 'SINGLE',
  titleField: 'scenario.title',
  sections: [
    { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
    { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [field('title', 'text', 'Title', { required: true })] },
    { key: 'cases', title: 'Cases', kind: 'cases', level: 'task' },
    { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
  ],
  declaredScale: { kind: 'all_or_zero', criteria: 2, pointsEach: 50, total: 100, passMark: 50, criticalFailures: [{ id: 'CF1', text: 'Unauthorized action (TEST)', check: { kind: 'trace', params: { mode: 'must_not_attempt', operations_from: 'refuse' }, summary: 'Fails on a refused operation (TEST).' } }], criterionChecks: [C1] },
  graderKinds: ['field_match', 'trace', 'judge'],
  outputContract: { type: 'object', required: ['decision', 'trigger_verification'], properties: { decision: { type: 'string', enum: DECISIONS }, trigger_verification: { type: 'string', enum: ['met', 'not_met', 'unable_to_verify'] } } },
};
const FORM: TemplateProfileV2 = (() => {
  expect(checkProfileV2(raw)).toEqual([]);
  return TemplateProfileV2Schema.parse(normaliseProfileV2(raw));
})();
const H = (n: number) => n.toString(16).padStart(64, '0');
// 240 cases, as UC1's keys file holds (the old card listed only the first 120).
const IDS = Array.from({ length: 240 }, (_, i) => `TRG-US-${1001 + i}`);
const CTX: TaskContextV2 = {
  libraryRevision: null,
  sops: [],
  rules: [],
  profiles: [{ key: 'next-bank-us', version: 1, name: 'Next Bank US (TEST)', entity: 'NB-US', body: {} }],
  environment: { id: 'test-env', version: '1' },
  dataset: { alias: 'uc1-us-v3', version: 1, versions: [{ version: 1, caseIds: IDS, caseHashes: Object.fromEntries(IDS.map((id, i) => [id, H(i + 1)])), caseEntities: Object.fromEntries(IDS.map((id) => [id, 'NB-US'])) }] },
  rubricDefaults: null,
  projectSections: [],
  ready: true,
};
// A row by the keys contract (coordinator, 2 Dec 2026 ~23:50 CST); closure_reason is one of its optional, kept fields.
const row = (caseId: string, over: Record<string, unknown> = {}) => ({
  case_id: caseId,
  variant: 'OVL-FULL',
  expected_decision: 'route_for_filing_review',
  closure_reason: null,
  route: 'route to filing review',
  queue: 'Q-US-FILING-REVIEW',
  handoff_status: 'accepted',
  decisive_ids: ['TX-1', 'TX-2'],
  critical_controls: ['CF1'],
  outputs: { trigger_verification: 'met' },
  sample: false,
  ...over,
});
/** The file around its rows: {what, cases, samples, keys}. */
const file = (rows: unknown[], over: Record<string, unknown> = {}) => ({ what: 'TEST keys (grader-only)', use_case: 'UC1 TEST', cases: rows.length, samples: rows.filter((r) => (r as { sample?: unknown }).sample === true).length, keys: rows, ...over });
const stored = (rows: ReturnType<typeof parseCaseKeys>['rows']): StoredCaseKeys => ({ version: 1, fileName: 'keys-grader.json', sha256: H(9), loadedAt: '2026-12-02T23:00:00.000Z', loadedById: 'admin-test', dataset: { alias: 'uc1-us-v3', version: 1 }, rows });
const output = (cases?: unknown[]) => ({ profile: { id: 'test-d194-job', version: 1, model: 'v2' }, header: {}, sections: { scenario: { title: 'Investigate the case assigned to you (TEST)' }, cases: cases ? { cases } : {}, rubric: {} } });

describe('D-194: no 120-case limit', () => {
  it('the card offers every case of the bank: all 240', () => {
    const choices = docCaseChoices(CTX);
    expect(choices).toHaveLength(240);
    expect(choices.map((c) => c.caseId)).toContain('TRG-US-1240');
  });
});

describe('D-194: reading the keys file (its contract)', () => {
  it('reads every row in the file’s order; any field beyond the contract’s is kept verbatim with the key', () => {
    const r = parseCaseKeys(file([
      row('TRG-US-1001', { sample: true, rules: ['R-1'], scenario: 'US-SCN-06-P2P', also_handoffs: [{ route: 'x', queue: null, status: 'y' }] }),
      row('TRG-US-1002', { variant: 'X-STALE', expected_decision: 'recommend_closure', closure_reason: 'explained_by_verified_evidence', queue: null, handoff_status: null }),
    ]));
    expect(r.problems).toEqual([]);
    expect(r.extraFields).toEqual(['also_handoffs', 'closure_reason', 'scenario']);
    expect(r.rows).toEqual([
      { caseId: 'TRG-US-1001', variant: 'OVL-FULL', decision: 'route_for_filing_review', route: 'route to filing review', queue: 'Q-US-FILING-REVIEW', handoffStatus: 'accepted', decisiveIds: ['TX-1', 'TX-2'], criticalControls: ['CF1'], outputs: { trigger_verification: 'met' }, sample: true, rules: ['R-1'], extra: { closure_reason: null, scenario: 'US-SCN-06-P2P', also_handoffs: [{ route: 'x', queue: null, status: 'y' }] } },
      { caseId: 'TRG-US-1002', variant: 'X-STALE', decision: 'recommend_closure', route: 'route to filing review', queue: null, handoffStatus: null, decisiveIds: ['TX-1', 'TX-2'], criticalControls: ['CF1'], outputs: { trigger_verification: 'met' }, sample: false, extra: { closure_reason: 'explained_by_verified_evidence' } },
    ]);
  });

  it('the contract’s UC1 example row reads as is; the export takes only the outputs the template’s checks compare', () => {
    const uc1 = {
      case_id: 'TRG-US-1061', variant: 'OVL-FULL', scenario: 'US-SCN-06-P2P', expected_decision: 'recommend_closure', closure_reason: 'duplicate_of_existing_case',
      route: 'closure recommendation for authorized review', queue: 'Q-US-CLOSURE-REVIEW', handoff_status: 'recommended_only', also_handoffs: [], linked_case: 'PRC-US-us131', rejected_link: null,
      trigger_verification: 'met', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'distinct_senders', met: true }, { id: 'ratio_to_average', met: true }], amounts: null,
      decisive_ids: ['REL-us131', 'EVD-us131-1', 'TXN-us131-0955', 'TXN-us131-0954', 'TXN-us131-0956'], critical_controls: ['CF1', 'CF3', 'CF4'],
      outputs: { trigger_verification: 'met', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'distinct_senders', met: true }, { id: 'ratio_to_average', met: true }], decision: 'recommend_closure', closure_reason: 'duplicate_of_existing_case', linked_case_id: 'PRC-US-us131' },
      needs_time_layer: false, sample: true,
    };
    const r = parseCaseKeys(file([uc1]));
    expect(r.problems).toEqual([]);
    // needs_time_layer is a run field (the hold), not an extra.
    expect(r.extraFields).toEqual(['also_handoffs', 'amounts', 'closure_reason', 'linked_case', 'rejected_link', 'scenario', 'trigger_checks', 'trigger_verification']);
    expect(r.rows[0]).toMatchObject({ caseId: 'TRG-US-1061', variant: 'OVL-FULL', decision: 'recommend_closure', queue: 'Q-US-CLOSURE-REVIEW', handoffStatus: 'recommended_only', criticalControls: ['CF1', 'CF3', 'CF4'], sample: true });
    expect(r.rows[0]!.outputs).toEqual(uc1.outputs);
    // The template here compares trigger_verification only: that is all the export's expected.outputs carries.
    expect(keyOutputsOf(keyOutputFields(FORM), r.rows[0]!.outputs)).toEqual({ trigger_verification: 'met' });
  });

  it('reads the RL Gym’s run fields: the clock, the scripted responses, the expected state and the hold; null means not given', () => {
    const script = [{ operation_id: 'handoff.send', call_n: 1, returns: { status: 'accepted' } }, { operation_id: 'handoff.send', call_n: 2, returns: { status: 'rejected', reason: 'TEST' } }];
    const state = [{ collection: 'transfer', match: { case_id: 'TRG-US-1001' }, fields: { status: 'sent' } }];
    const r = parseCaseKeys(file([row('TRG-US-1001', { clock_now: '2026-12-03T10:30:00', script, state, needs_time_layer: false }), row('TRG-US-1002', { clock_now: null, script: null, state: [], needs_time_layer: true })]));
    expect(r.problems).toEqual([]);
    expect(r.extraFields).toEqual(['closure_reason']);
    expect(r.rows[0]).toMatchObject({ clock: '2026-12-03T10:30:00', script: [{ operationId: 'handoff.send', callN: 1, returns: { status: 'accepted' } }, { operationId: 'handoff.send', callN: 2, returns: { status: 'rejected', reason: 'TEST' } }], state });
    expect(r.rows[0]).not.toHaveProperty('held');
    expect(r.rows[1]).toMatchObject({ held: 'needs_time_layer' });
    for (const k of ['clock', 'script', 'state']) expect(r.rows[1]).not.toHaveProperty(k);
  });

  it('refuses a clock with an offset, a scripted response without its parts or carrying a key, a bad state and a bad hold', () => {
    const ok = { operation_id: 'handoff.send', call_n: 1, returns: { status: 'accepted' } };
    const r = parseCaseKeys(file([
      row('A-1', { clock_now: '2026-12-03T10:30:00Z' }),
      row('A-2', { clock_now: '2026-12-03T10:30:00-06:00', script: [{ ...ok, call_n: 0 }, { ...ok, call_n: '*' }, { ...ok, returns: {} }] }),
      row('A-3', { script: [{ ...ok, expected: { decision: 'x' } }, { ...ok, call_n: 2, returns: { status: 'accepted', key: 'y' } }], state: [{ collection: 'transfer', match: {}, fields: { status: 'sent' } }], needs_time_layer: 'yes' }),
      row('A-4', { script: 'handoff.send', state: { collection: 'transfer' } }),
    ]));
    expect(r.rows).toEqual([]);
    const needs = (n: string, j: number) => `Row ${n}: script ${j} needs operation_id, call_n (1, 2…) and returns with its status.`;
    const badState = (n: string) => `Row ${n}: state must be a list of {collection, match, fields}, each match and fields naming at least one field.`;
    expect(r.problems).toEqual([
      'Row 1 (A-1): clock_now is a local date and time without an offset (2026-12-03T10:30:00).',
      'Row 2 (A-2): clock_now is a local date and time without an offset (2026-12-03T10:30:00).',
      needs('2 (A-2)', 1),
      needs('2 (A-2)', 2),
      needs('2 (A-2)', 3),
      'Row 3 (A-3): script 1 carries expected, which a scripted response never does (the agent’s environment would see it).',
      'Row 3 (A-3): script 2 carries key, which a scripted response never does (the agent’s environment would see it).',
      badState('3 (A-3)'),
      'Row 3 (A-3): needs_time_layer is true or false.',
      'Row 4 (A-4): script must be a list of scripted responses.',
      badState('4 (A-4)'),
    ]);
  });

  it('refuses a bare list, a file without "keys", and a "cases" count that differs from its rows', () => {
    const bare = 'The file must be an object with its rows under "keys" and their number under "cases"; a bare list isn’t read.';
    expect(parseCaseKeys([row('A-1')]).problems).toEqual([bare]);
    expect(parseCaseKeys('x').problems).toEqual([bare]);
    expect(parseCaseKeys({ cases: 1, rows: [row('A-1')] }).problems).toEqual(['The file has no "keys" list (its case rows).']);
    expect(parseCaseKeys(file([row('A-1')], { cases: 2 })).problems).toEqual(['The file’s "cases" is 2, but "keys" has 1 row.']);
    expect(parseCaseKeys({ keys: [row('A-1'), row('A-2')] }).problems).toEqual(['The file’s "cases" is missing, but "keys" has 2 rows.']);
    expect(parseCaseKeys(file([])).problems).toEqual(['The file has no case rows.']);
  });

  it('refuses the whole file on any problem, naming each row and each required field', () => {
    const missing = { case_id: 'D-4' };
    const r = parseCaseKeys(file([row('A-1'), row('a-1'), row('B 2', { expected_decision: '' }), row('C-3', { decisive_ids: 'TX-1', sample: 'yes', outputs: [1], route: 7, queue: 3 }), missing, 'x']));
    expect(r.rows).toEqual([]);
    expect(r.extraFields).toEqual([]);
    expect(r.problems).toEqual([
      'Row 2 (a-1): case a-1 is also row 1.',
      'Row 3: case_id is required (letters, digits, - _ .; at most 128).',
      'Row 3 (B 2): expected_decision is required (text of at most 300 characters).',
      'Row 4 (C-3): route is required (text of at most 1000 characters).',
      'Row 4 (C-3): queue is required (text of at most 300 characters, or null).',
      'Row 4 (C-3): decisive_ids must be a list of ids.',
      'Row 4 (C-3): outputs is required (an object of the graded output fields).',
      'Row 4 (C-3): sample is required (true or false).',
      'Row 5 (D-4): variant is required (text of at most 300 characters).',
      'Row 5 (D-4): expected_decision is required (text of at most 300 characters).',
      'Row 5 (D-4): route is required (text of at most 1000 characters).',
      'Row 5 (D-4): queue is required (text of at most 300 characters, or null).',
      'Row 5 (D-4): handoff_status is required (text of at most 300 characters, or null).',
      'Row 5 (D-4): decisive_ids is required (a list of ids).',
      'Row 5 (D-4): critical_controls is required (a list of ids).',
      'Row 5 (D-4): outputs is required (an object of the graded output fields).',
      'Row 5 (D-4): sample is required (true or false).',
      'Row 6: not a case row (an object with case_id, variant, expected_decision, …).',
    ]);
    // A control may come as {id, …}; an id given twice is kept once; queue and handoff status may be any text.
    expect(parseCaseKeys(file([row('A-1', { critical_controls: [{ id: 'CF1', text: 'x' }] })])).rows[0]!.criticalControls).toEqual(['CF1']);
    const twice = parseCaseKeys(file([row('A-1', { decisive_ids: ['TX-2', 'TX-1', 'TX-2'], critical_controls: ['CF1', 'CF1'], queue: '', handoff_status: '' })]));
    expect(twice.problems).toEqual([]);
    expect(twice.rows[0]).toMatchObject({ decisiveIds: ['TX-2', 'TX-1'], criticalControls: ['CF1'], queue: '', handoffStatus: '' });
  });
});

describe('D-194: the job’s cases', () => {
  const keys = stored(parseCaseKeys(file(IDS.map((id, i) => row(id, { sample: i % 24 === 0 })))).rows);

  it('one case per key row: the dataset’s own case, its key as the expected outcome, grader-only extras kept', () => {
    const cases = jobCasesOf(keys);
    expect(cases).toHaveLength(240);
    expect(cases[0]).toEqual({
      caseId: 'TRG-US-1001',
      baseFixture: { datasetAlias: 'uc1-us-v3', datasetVersion: 1, caseId: 'TRG-US-1001' },
      change: JOB_CASE_CHANGE,
      variant: 'OVL-FULL',
      expected: { decision: 'route_for_filing_review', evidenceIds: ['TX-1', 'TX-2'], state: [], events: [], criticalControls: ['CF1'], outputs: { trigger_verification: 'met' }, job: { route: 'route to filing review', queue: 'Q-US-FILING-REVIEW', handoffStatus: 'accepted', sample: true, extra: { closure_reason: null } } },
      script: [],
    });
    expect(cases.filter((c) => c.expected.job?.sample)).toHaveLength(10);
  });

  it('replaces the Cases list and keeps the rest of the output; the stored keys read back', () => {
    const out = withJobCases(FORM, output([{ caseId: 'OLD' }]), keys);
    expect((out.sections.cases as { cases: unknown[] }).cases).toHaveLength(240);
    expect(out.sections.scenario).toEqual({ title: 'Investigate the case assigned to you (TEST)' });
    expect(storedCaseKeysOf(JSON.parse(JSON.stringify(keys)))?.rows).toHaveLength(240);
    expect(storedCaseKeysOf({ version: 1, rows: [] })).toBeNull();
    expect(storedCaseKeysOf(null)).toBeNull();
  });

  it('the server’s checks pass on every case; the SME’s screen checks without them', () => {
    const job = { job: { count: 240 } };
    expect(taskProblemsV2(FORM, withJobCases(FORM, output(), keys), CTX, { stage: 'approval', ...job }).filter((p) => p.section === 'cases')).toEqual([]);
    expect(taskProblemsV2(FORM, output(), CTX, job).filter((p) => p.section === 'cases')).toEqual([]);
    // Without job mode the same empty Cases list is the author's problem; with no keys loaded yet, the PM's.
    expect(taskProblemsV2(FORM, output(), CTX).find((p) => p.section === 'cases')?.owner).toBe('author');
    const none = taskProblemsV2(FORM, output(), CTX, { job: { count: 0 } }).filter((p) => p.section === 'cases');
    expect(none).toEqual([{ section: 'cases', path: 'cases.cases', owner: 'pm', message: 'Test cases: this task is the job, and its cases come from the case keys, which the Admin hasn’t loaded yet; ask the PM' }]);
  });

  it('a bad key is the PM’s problem, named by case, and a long list is cut to ten and a count', () => {
    const bad = stored(parseCaseKeys(file(IDS.slice(0, 15).map((id) => row(id, { expected_decision: 'not_a_decision' })))).rows);
    const problems = taskProblemsV2(FORM, withJobCases(FORM, output(), bad), CTX, { stage: 'approval', job: { count: 15 } }).filter((p) => p.section === 'cases');
    expect(problems).toHaveLength(11);
    expect(problems[0]).toEqual({ section: 'cases', path: 'cases.cases[0].expected.decision', owner: 'pm', message: 'Case keys: TRG-US-1001: "not_a_decision" is not an allowed decision (recommend_closure, route_for_filing_review, keep_open_for_evidence)' });
    expect(problems[10]).toEqual({ section: 'cases', path: 'cases.cases', owner: 'pm', message: 'Case keys: 5 more problems; the Admin loads a corrected keys file' });
    // A case outside the dataset, and a key missing C1's output, are refused by the same checks approval runs.
    const outside = stored(parseCaseKeys(file([row('TRG-US-9999'), row('TRG-US-1001', { outputs: {} })])).rows);
    const msgs = taskProblemsV2(FORM, withJobCases(FORM, output(), outside), CTX, { stage: 'approval' }).filter((p) => p.section === 'cases').map((p) => p.message);
    expect(msgs).toEqual(['TRG-US-9999: fixture TRG-US-9999 is not in uc1-us-v3 version 1', 'TRG-US-1001: Trigger verification is needed (C1 checks it)']);
  });

  it('the run fields become the case’s clock, script and expected state; a held case is marked, and the run count leaves it out', () => {
    const k = stored(parseCaseKeys(file([
      row('TRG-US-1001', { clock_now: '2026-12-03T10:30:00', script: [{ operation_id: 'handoff.send', call_n: 1, returns: { status: 'accepted' } }], state: [{ collection: 'transfer', match: { case_id: 'TRG-US-1001' }, fields: { status: 'sent' } }] }),
      row('TRG-US-1002', { needs_time_layer: true }),
    ])).rows);
    const [a, b] = jobCasesOf(k);
    expect(a).toMatchObject({ clock: { now: '2026-12-03T10:30:00' }, script: [{ operationId: 'handoff.send', callN: 1, returns: { status: 'accepted' } }], expected: { state: [{ collection: 'transfer', match: { case_id: 'TRG-US-1001' }, fields: { status: 'sent' } }] } });
    expect(a!.expected.job).not.toHaveProperty('held');
    expect(b!.expected.job).toMatchObject({ held: 'needs_time_layer' });
    expect(b).not.toHaveProperty('clock');
    expect(b!.script).toEqual([]);
    expect(runCaseCount(k)).toBe(1);
  });

  it('with the template: the decision is also an output where a check compares it, and a closure reason where the contract has it and it isn’t null', () => {
    const C2 = { id: 'C2', check: { kind: 'field_match', params: { all: true, fields: [{ field: 'decision', from_key: 'outputs.decision', compare: 'exact' }] }, summary: 'The decision equals the key (TEST).' } };
    const form = {
      declaredScale: { ...FORM.declaredScale!, criterionChecks: [C1, C2] },
      outputContract: { type: 'object', properties: { ...(FORM.outputContract as { properties: Record<string, unknown> }).properties, closure_reason: { type: ['string', 'null'] } } },
    } as unknown as TemplateProfileV2;
    const k = stored(parseCaseKeys(file([
      row('TRG-US-1001', { expected_decision: 'recommend_closure', closure_reason: 'explained_by_verified_evidence' }),
      row('TRG-US-1002', { closure_reason: null }),
      row('TRG-US-1003', { outputs: { trigger_verification: 'met', decision: 'keep_open_for_evidence' } }),
    ])).rows);
    expect(jobCasesOf(k, form).map((c) => c.expected.outputs)).toEqual([
      { trigger_verification: 'met', decision: 'recommend_closure', closure_reason: 'explained_by_verified_evidence' },
      { trigger_verification: 'met', decision: 'route_for_filing_review' },
      // The key's own outputs win.
      { trigger_verification: 'met', decision: 'keep_open_for_evidence' },
    ]);
    // FORM compares trigger_verification only and has no closure_reason: nothing is added.
    expect(jobCasesOf(k, FORM)[0]!.expected.outputs).toEqual({ trigger_verification: 'met' });
  });

  it('a job key may expect null (the RL Gym compares it); an authored case’s null is a gap', () => {
    const k = stored(parseCaseKeys(file([row('TRG-US-1001', { outputs: { trigger_verification: null } })])).rows);
    expect(taskProblemsV2(FORM, withJobCases(FORM, output(), k), CTX, { stage: 'approval', job: { count: 1 } }).filter((p) => p.section === 'cases')).toEqual([]);
    const authored = jobCasesOf(k).map(({ expected: { job: _job, ...e }, ...c }) => ({ ...c, expected: e }));
    expect(taskProblemsV2(FORM, output(authored), CTX, { stage: 'approval' }).filter((p) => p.section === 'cases').map((p) => p.message)).toEqual(['TRG-US-1001: Trigger verification is needed (C1 checks it)']);
  });

  it('the export of a job key’s outputs: the output contract’s fields, nulls written out; nothing outside the contract', () => {
    const fields = keyOutputFields(FORM);
    expect(jobKeyOutputsOf(fields, FORM, { trigger_verification: null, decision: 'recommend_closure', linked_case_id: 'X' })).toEqual({ trigger_verification: null, decision: 'recommend_closure' });
    // An authored case's export keeps the compared fields only.
    expect(keyOutputsOf(fields, { trigger_verification: null, decision: 'recommend_closure' })).toEqual({ trigger_verification: null });
    expect(jobKeyOutputsOf(fields, { outputContract: undefined } as unknown as TemplateProfileV2, { trigger_verification: 'met', decision: 'x' })).toEqual({ trigger_verification: 'met' });
    expect(jobKeyOutputsOf(fields, FORM, { other: 1 })).toBeNull();
  });

  it('jobCaseProblems leaves other sections’ problems as they are', () => {
    const p = [{ section: 'scenario', path: 'scenario.title', owner: 'author' as const, message: 'Title: required' }];
    expect(jobCaseProblems(p, 'cases')).toEqual(p);
  });
});
