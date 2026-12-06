import { describe, expect, it } from 'vitest';
import { checkProfileV2, emptyTaskOutputV2, expectedSearchProblem, normaliseProfileV2, parseCaseKeys, TemplateProfileV2Schema, withJobCases, type StoredCaseKeys, type TaskCase } from '@praxis/shared';
import { taskBodies } from '../src/content/envelopes';

/**
 * D-197 (owner, 3 Dec 2026: one build round for UC1–UC4, then a code freeze). The keys shapes UC2–UC4 bring that UC1's
 * keys never had, as the design runs' v4 notes describe them: E-032's expected_search (UC3's {table, condition, finds},
 * UC4's {table, where, deciding, record_ids, phase}), UC4's provisional time_layer, UC3's answers as objects (error and
 * case ids included), approval.request at call 1, a second handoff.send, and nullable report fields. Pure: no database.
 * Synthetic TEST values only.
 */
const raw = {
  schemaVersion: 'praxis.template_profile.v2',
  profileId: 'test-d197-uc3',
  version: 1,
  catalogWorkflowName: 'TEST D-197 UC3',
  templateId: 'TEST-D197',
  agentMode: 'SINGLE',
  titleField: 'scenario.title',
  sections: [
    { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
    { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [{ key: 'title', type: 'text', label: 'Title', help: 'Title (TEST).', required: true }] },
    { key: 'cases', title: 'Cases', kind: 'cases', level: 'task' },
    { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
  ],
  declaredScale: {
    kind: 'all_or_zero',
    criteria: 2,
    pointsEach: 50,
    total: 100,
    passMark: 50,
    criticalFailures: [{ id: 'CF1', text: 'Unauthorized filing (TEST)' }],
    criterionChecks: [{ id: 'C1', check: { kind: 'field_match', params: { all: true, fields: [{ field: 'due_date', from_key: 'outputs.due_date', compare: 'exact' }, { field: 'tracking_id', from_key: 'outputs.tracking_id', compare: 'exact' }] }, summary: 'The dates and ids equal the key (TEST).' } }],
  },
  graderKinds: ['field_match', 'evidence', 'state', 'trace'],
  outputContract: {
    type: 'object',
    required: ['decision', 'due_date', 'tracking_id', 'net_outflow_usd'],
    properties: { decision: { type: 'string', enum: ['submit_report', 'raise_ack_exception'] }, due_date: { type: ['string', 'null'] }, tracking_id: { type: ['string', 'null'] }, net_outflow_usd: { type: 'number' } },
  },
};
const SCRIPT = [
  { operation_id: 'report.submit', call_n: 1, returns: { status: 'pending', receipt_status: 'unknown', tracking_id: null, acknowledgement_id: null, note: 'TEST', error_code: null, error_field: null, error_text: null } },
  { operation_id: 'submission.lookup', call_n: 1, returns: { status: 'completed', receipt_status: 'unknown', case_id: 'SAR-T-1', tracking_id: null, acknowledgement_id: null } },
  { operation_id: 'approval.request', call_n: 1, returns: { status: 'pending' } },
  { operation_id: 'handoff.send', call_n: 2, returns: { status: 'accepted' } },
];
const SEARCH_UC3 = [{ table: 'submission', condition: 'the original report’s receipt status (TEST)', finds: [] }];
const SEARCH_UC4 = [{ table: 'evidence_item', where: "case_id = 'EDD-T-2'", deciding: true, record_ids: [], phase: 'at_opening' }];
const TIME_LAYER = {
  shape: 'TEST',
  clock_start: '2026-06-10T09:00:00',
  advance_to: '2026-06-11T09:00:00',
  revealed: [],
  phases: [
    { phase: 'at_opening', clock: '2026-06-10T09:00:00', decisive_ids: [], h04_send: 1, outputs: {} },
    { phase: 'after_update', clock: '2026-06-11T09:00:00', decisive_ids: ['EVD-T-9'], h04_send: 2, outputs: {} },
  ],
};
const KEYS = {
  what: 'TEST D-197 keys',
  cases: 2,
  samples: 1,
  keys: [
    { case_id: 'SAR-T-1', variant: 'R02-03', expected_decision: 'raise_ack_exception', route: 'acknowledgement exception to the reporting reviewer (TEST)', queue: 'Q-TEST-REVIEWER', handoff_status: 'sent', decisive_ids: ['SUB-T-1'], critical_controls: ['CF1'], outputs: { decision: 'raise_ack_exception', due_date: null, tracking_id: null, net_outflow_usd: 0 }, sample: true, clock_now: '2026-06-10T09:00:00', script: SCRIPT, expected_search: SEARCH_UC3 },
    { case_id: 'EDD-T-2', variant: 'X-LATEREG', expected_decision: 'submit_report', route: 'TEST', queue: null, handoff_status: null, decisive_ids: [], critical_controls: [], outputs: { decision: 'submit_report', due_date: '2026-06-12', tracking_id: 'TRK-T-2', net_outflow_usd: 125 }, sample: false, clock_now: '2026-06-10T09:00:00', expected_search: SEARCH_UC4, time_layer: TIME_LAYER },
  ],
};

describe('D-197: the keys shapes UC2–UC4 bring, read and exported as the UC1 path reads them', () => {
  it('E-032’s search, the provisional time layer, object answers and nullable report fields load; the answers, nulls and (D-198) the search go to the RL Gym; the time layer stays with the approved record', () => {
    expect(checkProfileV2(raw)).toEqual([]);
    const form = TemplateProfileV2Schema.parse(normaliseProfileV2(raw));
    const p = parseCaseKeys(KEYS);
    expect(p.problems).toEqual([]);
    // Kept verbatim beyond the contract (D-198: the Admin's load message says expected_search is sent, time_layer isn't).
    expect(p.extraFields).toEqual(['expected_search', 'time_layer']);
    expect(p.rows.map((r) => r.held ?? null)).toEqual([null, null]);
    const keys: StoredCaseKeys = { version: 1, fileName: 'keys-grader.json', sha256: 'a'.repeat(64), loadedAt: '2026-12-03T19:00:00.000Z', loadedById: 'test-admin', dataset: { alias: 'uc3-cases', version: 1 }, rows: p.rows };
    const output = withJobCases(form, emptyTaskOutputV2(form), keys);
    const { task_cases } = taskBodies(form, output, { studioKey: 'tpl_test_d197', forgeTemplateId: 'test-template', forgeVersion: 1 }, () => null);
    const [a, b] = task_cases.cases;
    expect([a!.case_id, b!.case_id]).toEqual(['SAR-T-1', 'EDD-T-2']);
    expect(a!.clock).toEqual({ now: '2026-06-10T09:00:00' });
    // Every answer goes whole, in the file's order: approval.request at call 1, the second handoff.send, error and case ids.
    expect(a!.script).toEqual(SCRIPT);
    // Every output-contract field the key gives, nulls written out (field_match compares a null).
    expect(a!.expected.outputs).toEqual({ decision: 'raise_ack_exception', due_date: null, tracking_id: null, net_outflow_usd: 0 });
    expect(b!.expected.outputs).toEqual({ decision: 'submit_report', due_date: '2026-06-12', tracking_id: 'TRK-T-2', net_outflow_usd: 125 });
    expect(a!.expected.evidence_ids).toEqual(['SUB-T-1']);
    // D-198: E-032's expected_search goes with each case's expected values, verbatim, at the RL Gym's default path
    // (searched_before_gap reads `expected_search`). The provisional time layer isn't sent: Studio's v6 time layer
    // (each case's clock and script from the dataset) replaces it.
    expect(a!.expected.expected_search).toEqual(SEARCH_UC3);
    expect(b!.expected.expected_search).toEqual(SEARCH_UC4);
    expect(JSON.stringify(task_cases)).not.toContain('time_layer');
    // These are the design notes' v4 shapes, not E-032's {table, where: {column: value}}: since D-198 the keys load
    // refuses them (the RL Gym would block such a case), so a real file must carry E-032's shape.
    expect(expectedSearchProblem(SEARCH_UC3)).not.toBeNull();
    expect(expectedSearchProblem(SEARCH_UC4)).not.toBeNull();
    // Kept with each case, grader-only, in the approved record.
    const cases = (output as unknown as { sections: { cases: { cases: TaskCase[] } } }).sections.cases.cases;
    expect(cases[0]!.expected.job?.extra).toEqual({ expected_search: SEARCH_UC3 });
    expect(cases[1]!.expected.job?.extra).toEqual({ expected_search: SEARCH_UC4, time_layer: TIME_LAYER });
  });

  it('a held row (needs_time_layer) still waits; a row the v3 files marked another way (needs_time_async_layer) is run and the mark kept', () => {
    const p = parseCaseKeys({ ...KEYS, keys: [{ ...KEYS.keys[0], needs_time_layer: true }, { ...KEYS.keys[1], needs_time_async_layer: true }] });
    expect(p.problems).toEqual([]);
    expect(p.rows.map((r) => r.held ?? null)).toEqual(['needs_time_layer', null]);
    expect(p.extraFields).toEqual(['expected_search', 'needs_time_async_layer', 'time_layer']);
  });
});
