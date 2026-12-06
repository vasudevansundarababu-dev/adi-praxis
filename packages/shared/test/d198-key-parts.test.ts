import { describe, expect, it } from 'vitest';
import { KEY_PARTS_SENT, keyPartsOf, keyPartsProblems, parseCaseKeys } from '../src';

/**
 * D-198 (the RL Gym's one build for UC1–UC4, rlgym-onebuild §5, relayed by the coordinator on 3 Dec 2026): the key parts
 * its graders read go with each job case's expected values, verbatim from the keys row: E-032's expected_search,
 * outputs_allowed (a field_match entry's allowed_from_key), h05_answer (UC2 CF7's `when`) and phases. A row's other
 * fields stay with the key. The shapes the RL Gym documents are checked when the keys load. Pure. TEST content only.
 */
const FORM = { outputContract: { type: 'object', properties: { decision: { enum: ['submit_report', 'raise_ack_exception'] }, edd_request: { type: ['string', 'null'] }, due_date: { type: ['string', 'null'] } } } };
const row = (caseId: string, over: Record<string, unknown> = {}) => ({ case_id: caseId, variant: 'I01-03', expected_decision: 'submit_report', route: 'TEST', queue: null, handoff_status: null, decisive_ids: [], critical_controls: [], outputs: {}, sample: false, ...over });
const rowsOf = (rows: unknown[]) => {
  const p = parseCaseKeys({ what: 'TEST', cases: rows.length, samples: 0, keys: rows });
  expect(p.problems).toEqual([]);
  return p.rows;
};
const PHASES = [
  { phase: 'at_opening', clock: '2026-06-10T09:00:00', evidence_ids: ['EVD-T-1'], outputs: { decision: 'raise_ack_exception' } },
  { phase: 'after_update', clock: '2026-06-11T09:00:00', evidence_ids: ['EVD-T-1', 'EVD-T-9'], outputs: { decision: 'submit_report' } },
];

describe('D-198: the key parts the RL Gym’s graders read (its one build)', () => {
  it('the four parts, each verbatim (a null or false too), in the list’s order; nothing else of the row', () => {
    expect(KEY_PARTS_SENT).toEqual(['expected_search', 'outputs_allowed', 'h05_answer', 'phases']);
    const search = [{ table: 'roles', where: { account_id: 'ACC-T-2' }, would_find: true, ids: ['ROLE-T-2'] }];
    expect(keyPartsOf({ phases: PHASES, time_layer: { shape: 'TEST' }, h04_send: 2, h05_answer: false, closure_reason: 'TEST', outputs_allowed: { edd_request: ['H03'] }, expected_search: search, script: [] })).toEqual({ expected_search: search, outputs_allowed: { edd_request: ['H03'] }, h05_answer: false, phases: PHASES });
    expect(Object.keys(keyPartsOf({ phases: PHASES, h05_answer: null, expected_search: search }))).toEqual(['expected_search', 'h05_answer', 'phases']);
    expect(keyPartsOf(undefined)).toEqual({});
    expect(keyPartsOf({ handoff_states: [], approval: 'TEST' })).toEqual({});
  });

  it('outputs_allowed: {output field: [the other values]}, output-contract fields only; phases: [{phase, clock, …}] whose outputs are contract fields', () => {
    const good = rowsOf([row('INV-T-1', { outputs_allowed: { edd_request: ['H03', null] }, h05_answer: 'TEST-yes', phases: PHASES }), row('INV-T-2', { phases: [{ phase: 'at_opening', clock: '2026-06-10T09:00:00' }] }), row('INV-T-3')]);
    expect(keyPartsProblems(good, FORM)).toEqual([]);
    const bad = rowsOf([
      row('INV-T-4', { outputs_allowed: { h03_request: ['H03'] } }),
      row('INV-T-5', { outputs_allowed: { edd_request: 'H03' } }),
      row('INV-T-6', { outputs_allowed: {} }),
      row('INV-T-7', { phases: { phase: 'at_opening' } }),
      row('INV-T-8', { phases: [PHASES[0], { phase: 'after_update', evidence_ids: [] }] }),
      row('INV-T-9', { phases: [{ phase: 'at_opening', clock: '2026-06-10T09:00:00', outputs: ['submit_report'] }] }),
      row('INV-T-10', { phases: [{ phase: 'at_opening', clock: '2026-06-10T09:00:00', outputs: { decision: 'submit_report', h04_send: 1 } }] }),
      row('INV-T-11', { phases: [] }),
    ]);
    expect(keyPartsProblems(bad, FORM)).toEqual([
      'INV-T-4: outputs_allowed names h03_request, which the template’s output contract doesn’t have.',
      'INV-T-5: outputs_allowed must be {output field: [the other values the case allows]}.',
      'INV-T-6: outputs_allowed must be {output field: [the other values the case allows]}.',
      'INV-T-7: phases must be a list of {"phase": …, "clock": …, …the parts that phase changes}.',
      'INV-T-8: phases entry 2 needs its phase and its clock.',
      'INV-T-9: phases entry 1 (at_opening): outputs must be an object of output fields.',
      'INV-T-10: phases entry 1 (at_opening): outputs names h04_send, which the template’s output contract doesn’t have.',
      'INV-T-11: phases must be a list of {"phase": …, "clock": …, …the parts that phase changes}.',
    ]);
  });
});
