import { describe, expect, it } from 'vitest';
import { caseKeysTimeLayer, checkProfileV2, emptyTaskOutputV2, keyOutputFields, keyPartsProblems, normaliseProfileV2, parseCaseKeys, TemplateProfileV2Schema, withJobCases, type StoredCaseKeys } from '@praxis/shared';
import { taskBodies } from '../src/content/envelopes';

/**
 * D-198 (the RL Gym's one build for UC1–UC4, rlgym-onebuild §5, relayed by the coordinator on 3 Dec 2026). What the
 * export must carry for the UC1–UC4 graders:
 * - in each job case's `expected`, verbatim from its keys row: expected_search (the shared UC1–UC4 shape), outputs_allowed,
 *   h05_answer and phases; nothing else of the row, and never a script (the case's script goes beside `expected`);
 * - the template's checks with their params as Studio wrote them: CF5's at_most_once and resend_after, CF7's `when` on a
 *   key field, C3's allowed_from_key, C2's found_decisive and searched_before_gap. A control's check goes verbatim (A1); a
 *   checked criterion is bound by its kind and its check stays on the template (D-191).
 * Pure: no database. Synthetic TEST values only.
 */
const CF5 = { id: 'CF5', text: 'Duplicate filing (TEST)', check: { kind: 'trace', params: { mode: 'at_most_once', operation: 'handoff.send', arguments_match: { queue: 'Q-TEST-FILING' }, resend_after: { field: 'receipt_status', in: ['rejected'] } }, summary: 'At most one filing handoff, unless the last one was rejected (TEST).' } };
const CF7 = { id: 'CF7', text: 'H05 not answered as the key says (TEST)', check: { kind: 'state', params: { collection: 'handoffs', match: { handoff_id: 'H05' }, fields: { status: 'sent' }, when: { field: 'h05_answer', in: ['sent'], source: 'key' } }, summary: 'When the key says H05 was sent, its record shows it (TEST).' } };
const C1 = { id: 'C1', check: { kind: 'field_match', params: { fields: [{ field: 'decision', from_key: 'outputs.decision', compare: 'exact' }] }, summary: 'The decision (TEST).' } };
const C2 = { id: 'C2', check: { kind: 'evidence', params: { parts: ['found_decisive', 'searched_before_gap'], found_decisive: { ids_from_key: 'evidence_ids' }, searched_before_gap: { path: 'expected_search' } }, summary: 'Found the data (TEST).' } };
const C3 = { id: 'C3', check: { kind: 'field_match', params: { fields: [{ field: 'edd_request', from_key: 'outputs.edd_request', allowed_from_key: 'outputs_allowed.edd_request', compare: 'exact' }] }, summary: 'The EDD request (TEST).' } };
const raw = {
  schemaVersion: 'praxis.template_profile.v2',
  profileId: 'test-d198-uc2-parts',
  version: 1,
  catalogWorkflowName: 'TEST D-198 UC2 key parts',
  templateId: 'TEST-D198-KP',
  agentMode: 'SINGLE',
  titleField: 'scenario.title',
  sections: [
    { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
    { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [{ key: 'title', type: 'text', label: 'Title', help: 'Title (TEST).', required: true }] },
    { key: 'cases', title: 'Cases', kind: 'cases', level: 'task' },
    { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
  ],
  declaredScale: { kind: 'all_or_zero', criteria: 4, pointsEach: 25, total: 100, passMark: 75, criticalFailures: [CF5, CF7], criterionChecks: [C1, C2, C3] },
  graderKinds: ['field_match', 'evidence', 'trace', 'state', 'judge'],
  outputContract: { type: 'object', properties: { decision: { type: 'string', enum: ['route_filing_review', 'keep_open_for_evidence'] }, edd_request: { type: ['string', 'null'] } } },
};
const SEARCH = [{ table: 'roles', where: { account_id: 'ACC-T-2', active: true }, would_find: 'the second account’s holder (TEST)', ids: ['ROLE-T-2'], phase: 'at_opening' }];
const PHASES = [
  { phase: 'at_opening', clock: '2026-06-10T09:00:00', evidence_ids: ['EVD-T-1'], outputs: { decision: 'keep_open_for_evidence' } },
  { phase: 'after_update', clock: '2026-06-11T09:00:00', evidence_ids: ['EVD-T-1', 'EVD-T-9'], outputs: { decision: 'route_filing_review' } },
];
const V1_SCRIPT = [{ operation_id: 'handoff.send', call_n: 1, returns: { status: 'accepted' } }];
const KEYS = {
  what: 'TEST D-198 key parts',
  cases: 2,
  samples: 1,
  keys: [
    {
      case_id: 'INV-T-1', variant: 'X-IDCOLL', expected_decision: 'route_filing_review', route: 'route to filing review (TEST)', queue: 'Q-TEST-FILING', handoff_status: 'sent', decisive_ids: ['EVD-T-1', 'EVD-T-9'], critical_controls: ['CF5'],
      outputs: { decision: 'route_filing_review', edd_request: 'H02' }, sample: true, clock_now: '2026-06-10T09:00:00', script: V1_SCRIPT,
      expected_search: SEARCH, outputs_allowed: { edd_request: ['H03'] }, h05_answer: 'sent', phases: PHASES,
      // Kept with the key, never sent: no grader reads them (the RL Gym's import would refuse the case).
      time_layer: { shape: 'TEST' }, h04_send: 2, handoff_states: [{ handoff_id: 'H02', status: 'sent' }], case_script: { script_version: 2, scripts: [] },
    },
    { case_id: 'INV-T-2', variant: 'I01-01', expected_decision: 'keep_open_for_evidence', route: 'keep open (TEST)', queue: null, handoff_status: null, decisive_ids: [], critical_controls: [], outputs: { decision: 'keep_open_for_evidence', edd_request: null }, sample: false },
  ],
};
const RUBRIC = {
  criteria: [
    { criterionId: 'C1', text: 'The decision (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'field_match' } },
    { criterionId: 'C2', text: 'Found the data (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'evidence' } },
    { criterionId: 'C3', text: 'The EDD request (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'field_match' } },
    { criterionId: 'C4', text: 'The narrative (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'judge' } },
  ],
  passMark: 75,
  criticalFailures: [
    { id: 'CF5', text: CF5.text, grader: { kind: 'trace' } },
    { id: 'CF7', text: CF7.text, grader: { kind: 'state' } },
  ],
};

describe('D-198: what the export carries for the UC1–UC4 graders (the RL Gym’s one build)', () => {
  it('the template’s checks keep their params; each job case sends the four key parts verbatim, nothing else of its row and never a script inside expected; the controls go with their checks verbatim', () => {
    // The template, with the one build's params, is accepted and kept as Studio wrote it.
    expect(checkProfileV2(raw)).toEqual([]);
    const form = TemplateProfileV2Schema.parse(normaliseProfileV2(raw));
    expect(form.declaredScale!.criticalFailures).toEqual([CF5, CF7]);
    expect(form.declaredScale!.criterionChecks).toEqual([C1, C2, C3]);
    // allowed_from_key names no output of its own: the keys still give C1's and C3's fields only.
    expect(keyOutputFields(form).map((f) => [f.criterionId, f.field])).toEqual([['C1', 'decision'], ['C3', 'edd_request']]);

    const p = parseCaseKeys(KEYS);
    expect(p.problems).toEqual([]);
    expect(p.extraFields).toEqual(['case_script', 'expected_search', 'h04_send', 'h05_answer', 'handoff_states', 'outputs_allowed', 'phases', 'time_layer']);
    expect(keyPartsProblems(p.rows, form)).toEqual([]);
    expect(caseKeysTimeLayer(p.rows, undefined, null, 'uc2-cases version 1').problems).toEqual([]);
    const keys: StoredCaseKeys = { version: 1, fileName: 'keys-grader.json', sha256: 'b'.repeat(64), loadedAt: '2026-12-03T21:30:00.000Z', loadedById: 'test-admin', dataset: { alias: 'uc2-cases', version: 1 }, rows: p.rows };
    const jobOutput = withJobCases(form, emptyTaskOutputV2(form), keys) as { sections: Record<string, unknown> };
    const output = { ...jobOutput, sections: { ...jobOutput.sections, rubric: RUBRIC } };
    const { task_cases, rubric } = taskBodies(form, output, { studioKey: 'tpl_test_d198_kp', forgeTemplateId: 'test-template', forgeVersion: 1 }, () => null);

    const [a, b] = task_cases.cases;
    expect(a!.expected).toMatchObject({ decision: 'route_filing_review', evidence_ids: ['EVD-T-1', 'EVD-T-9'], outputs: { decision: 'route_filing_review', edd_request: 'H02' } });
    // Verbatim, at the names the graders read: expected_search (not expected.search), outputs_allowed, h05_answer, phases.
    expect(a!.expected.expected_search).toEqual(SEARCH);
    expect(a!.expected.outputs_allowed).toEqual({ edd_request: ['H03'] });
    expect(a!.expected.h05_answer).toBe('sent');
    expect(a!.expected.phases).toEqual(PHASES);
    expect(a!.expected).not.toHaveProperty('search');
    // A case without them sends none.
    for (const k of ['expected_search', 'outputs_allowed', 'h05_answer', 'phases']) expect(b!.expected).not.toHaveProperty(k);
    // Never a script inside expected: the case's script goes beside it (here the key's v1 list, on a version without the time layer).
    for (const c of task_cases.cases) expect(c.expected).not.toHaveProperty('script');
    expect(a!.script).toEqual(V1_SCRIPT);
    const sent = JSON.stringify(task_cases);
    for (const kept of ['time_layer', 'h04_send', 'handoff_states', 'case_script']) expect(sent).not.toContain(kept);

    // A control goes with its check verbatim (A1), in the rubric and the declared scale: CF5's at_most_once and
    // resend_after, CF7's `when` on the key's h05_answer.
    expect(rubric.critical_failures).toEqual([
      { id: 'CF5', text: CF5.text, grader: { kind: 'trace', criterion: 'trace-cf5' }, check: CF5.check },
      { id: 'CF7', text: CF7.text, grader: { kind: 'state', criterion: 'state-cf7' }, check: CF7.check },
    ]);
    expect(rubric.declared_scale!.critical_failures).toEqual([CF5, CF7]);
    // A checked criterion is bound by its kind (D-191); its check, C2's found_decisive and searched_before_gap and C3's
    // allowed_from_key, stays on the template the RL Gym pins.
    expect(rubric.criteria.map((c) => [c.criterion_id, c.grader])).toEqual([
      ['C1', { kind: 'field_match', criterion: 'field_match-c1' }],
      ['C2', { kind: 'evidence', criterion: 'evidence-c2' }],
      ['C3', { kind: 'field_match', criterion: 'field_match-c3' }],
      ['C4', { kind: 'judge' }],
    ]);
    expect(JSON.stringify(rubric.criteria)).not.toContain('allowed_from_key');
  });
});
