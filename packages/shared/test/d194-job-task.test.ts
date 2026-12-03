import { describe, expect, it } from 'vitest';
import {
  checkProfileV2,
  docCaseChoices,
  JOB_CASE_CHANGE,
  jobCaseProblems,
  jobCasesOf,
  normaliseProfileV2,
  parseCaseKeys,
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
const row = (caseId: string, over: Record<string, unknown> = {}) => ({
  case_id: caseId,
  expected_decision: 'route_for_filing_review',
  closure_reason: null,
  route: 'H02',
  queue: 'Q-US-FILING-REVIEW',
  handoff_status: 'accepted',
  decisive_ids: ['TX-1', 'TX-2'],
  critical_controls: ['CF1'],
  outputs: { trigger_verification: 'met' },
  sample: false,
  ...over,
});
const stored = (rows: ReturnType<typeof parseCaseKeys>['rows']): StoredCaseKeys => ({ version: 1, fileName: 'keys-grader.json', sha256: H(9), loadedAt: '2026-12-02T23:00:00.000Z', loadedById: 'admin-test', dataset: { alias: 'uc1-us-v3', version: 1 }, rows });
const output = (cases?: unknown[]) => ({ profile: { id: 'test-d194-job', version: 1, model: 'v2' }, header: {}, sections: { scenario: { title: 'Investigate the case assigned to you (TEST)' }, cases: cases ? { cases } : {}, rubric: {} } });

describe('D-194: no 120-case limit', () => {
  it('the card offers every case of the bank: all 240', () => {
    const choices = docCaseChoices(CTX);
    expect(choices).toHaveLength(240);
    expect(choices.map((c) => c.caseId)).toContain('TRG-US-1240');
  });
});

describe('D-194: reading the keys file', () => {
  it('reads a bare list of rows, every field, in the file’s order', () => {
    const r = parseCaseKeys([row('TRG-US-1001', { sample: true, rules: ['R-1'], variant: 'I01-01' }), row('TRG-US-1002', { expected_decision: 'recommend_closure', closure_reason: 'explained_by_verified_evidence', route: null, queue: null, handoff_status: 'not_sent' })]);
    expect(r.problems).toEqual([]);
    expect(r.rows).toEqual([
      { caseId: 'TRG-US-1001', decision: 'route_for_filing_review', closureReason: null, route: 'H02', queue: 'Q-US-FILING-REVIEW', handoffStatus: 'accepted', decisiveIds: ['TX-1', 'TX-2'], criticalControls: ['CF1'], outputs: { trigger_verification: 'met' }, rules: ['R-1'], variant: 'I01-01', sample: true },
      { caseId: 'TRG-US-1002', decision: 'recommend_closure', closureReason: 'explained_by_verified_evidence', route: null, queue: null, handoffStatus: 'not_sent', decisiveIds: ['TX-1', 'TX-2'], criticalControls: ['CF1'], outputs: { trigger_verification: 'met' }, sample: false },
    ]);
  });

  it('reads the rows under "cases", "rows" or "keys"; a control may be {id, …}; "decision" reads as expected_decision', () => {
    for (const k of ['cases', 'rows', 'keys']) expect(parseCaseKeys({ use_case: 'UC1', [k]: [row('A-1')] }).rows).toHaveLength(1);
    const r = parseCaseKeys([{ case_id: 'A-1', decision: 'recommend_closure', critical_controls: [{ id: 'CF1', text: 'x' }] }]);
    expect(r.problems).toEqual([]);
    expect(r.rows[0]).toMatchObject({ decision: 'recommend_closure', criticalControls: ['CF1'], decisiveIds: [], sample: false });
  });

  it('names the fields it doesn’t read, and loads the rest', () => {
    const r = parseCaseKeys([row('A-1', { expected_route_text: 'x', notes: 'y' })]);
    expect(r.problems).toEqual([]);
    expect(r.ignored.sort()).toEqual(['expected_route_text', 'notes']);
  });

  it('refuses the whole file on any problem, naming each row', () => {
    const r = parseCaseKeys([row('A-1'), row('a-1'), { case_id: 'B 2', expected_decision: '' }, row('C-3', { decisive_ids: 'TX-1', sample: 'yes', outputs: [1], route: 7 }), 'x']);
    expect(r.rows).toEqual([]);
    expect(r.problems).toEqual([
      'Row 2 (a-1): case a-1 is also row 1.',
      'Row 3: case_id is required (letters, digits, - _ .; at most 128).',
      'Row 3 (B 2): expected_decision is required.',
      'Row 4 (C-3): route must be text (at most 300 characters) or null.',
      'Row 4 (C-3): decisive_ids must be a list of ids.',
      'Row 4 (C-3): outputs must be an object of output fields.',
      'Row 4 (C-3): sample must be true or false.',
      'Row 5: not a case row (an object with case_id and expected_decision).',
    ]);
    expect(parseCaseKeys({ nothing: [] }).problems).toEqual(['The file must be a list of case rows, or an object with its rows under "cases".']);
    expect(parseCaseKeys([]).problems).toEqual(['The file has no case rows.']);
    expect(parseCaseKeys([row('A-1', { expected_decision: 'x', decision: 'y' })]).problems).toEqual(['Row 1 (A-1): expected_decision and decision differ.']);
  });
});

describe('D-194: the job’s cases', () => {
  const keys = stored(parseCaseKeys(IDS.map((id, i) => row(id, { sample: i % 24 === 0 }))).rows);

  it('one case per key row: the dataset’s own case, its key as the expected outcome, grader-only extras kept', () => {
    const cases = jobCasesOf(keys);
    expect(cases).toHaveLength(240);
    expect(cases[0]).toEqual({
      caseId: 'TRG-US-1001',
      baseFixture: { datasetAlias: 'uc1-us-v3', datasetVersion: 1, caseId: 'TRG-US-1001' },
      change: JOB_CASE_CHANGE,
      expected: { decision: 'route_for_filing_review', evidenceIds: ['TX-1', 'TX-2'], state: [], events: [], criticalControls: ['CF1'], outputs: { trigger_verification: 'met' }, job: { closureReason: null, route: 'H02', queue: 'Q-US-FILING-REVIEW', handoffStatus: 'accepted', sample: true } },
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
    const bad = stored(parseCaseKeys(IDS.slice(0, 15).map((id) => row(id, { expected_decision: 'not_a_decision' }))).rows);
    const problems = taskProblemsV2(FORM, withJobCases(FORM, output(), bad), CTX, { stage: 'approval', job: { count: 15 } }).filter((p) => p.section === 'cases');
    expect(problems).toHaveLength(11);
    expect(problems[0]).toEqual({ section: 'cases', path: 'cases.cases[0].expected.decision', owner: 'pm', message: 'Case keys: TRG-US-1001: "not_a_decision" is not an allowed decision (recommend_closure, route_for_filing_review, keep_open_for_evidence)' });
    expect(problems[10]).toEqual({ section: 'cases', path: 'cases.cases', owner: 'pm', message: 'Case keys: 5 more problems; the Admin loads a corrected keys file' });
    // A case outside the dataset, and a key missing C1's output, are refused by the same checks approval runs.
    const outside = stored(parseCaseKeys([row('TRG-US-9999'), row('TRG-US-1001', { outputs: {} })]).rows);
    const msgs = taskProblemsV2(FORM, withJobCases(FORM, output(), outside), CTX, { stage: 'approval' }).filter((p) => p.section === 'cases').map((p) => p.message);
    expect(msgs).toEqual(['TRG-US-9999: fixture TRG-US-9999 is not in uc1-us-v3 version 1', 'TRG-US-1001: Trigger verification is needed (C1 checks it)']);
  });

  it('jobCaseProblems leaves other sections’ problems as they are', () => {
    const p = [{ section: 'scenario', path: 'scenario.title', owner: 'author' as const, message: 'Title: required' }];
    expect(jobCaseProblems(p, 'cases')).toEqual(p);
  });
});
