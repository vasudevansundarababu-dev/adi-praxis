import { isUntouchedDefault } from '@praxis/shared';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { authoringDefaultsFor, expectedWeightTotal } from '../src/tasks/rubric/authoring-defaults';

/**
 * Owner, 27 Nov 2026 ("SME only judges"): the KYC Judgment rubric starts filled from the template, so an SME checks
 * and adjusts instead of writing 30 anchors. Weights equal the pass points (RL Gym admits only that): 5 each, 50 in total.
 */
const execution = JSON.parse(readFileSync(new URL('./fixtures/kyc-judgment/kyc-judgment-v1.proposal.json', import.meta.url), 'utf8')).execution;

describe('KYC Judgment rubric defaults', () => {
  const d = authoringDefaultsFor(execution);
  it('fills every criterion the template maps, with the three anchors, weight 5 and the critical ones', () => {
    expect(d.map((c) => c.id).sort()).toEqual(['consistency', 'decision_next_action', 'evidence_faithfulness', 'evidence_judgment', 'missing_facts', 'procedure_output', 'process_adherence', 'rationale', 'rules_applied', 'tool_calls']);
    for (const c of d) {
      expect(c.weight, c.id).toBe(5);
      for (const k of ['passCondition', 'partialCredit', 'failCondition'] as const) expect((c[k] ?? '').length, `${c.id}.${k}`).toBeGreaterThan(10);
    }
    expect(d.filter((c) => c.critical).map((c) => c.id).sort()).toEqual(['decision_next_action', 'evidence_faithfulness', 'rules_applied']);
  });
  it('the weight total is the defaults’ total (50), so 5 each passes the S7 check', () => {
    expect(expectedWeightTotal(execution, null)).toEqual({ total: 50, source: 'template_criteria' });
  });
  it('a criterion still as the template filled it reads "Draft from template"; accepting or editing it clears that', () => {
    const c = d.find((x) => x.id === 'rules_applied')!;
    const item = { id: c.id, name: c.name, weight: c.weight, passCondition: c.passCondition, partialCredit: c.partialCredit, failCondition: c.failCondition, critical: c.critical };
    expect(isUntouchedDefault(c, item)).toBe(true);
    expect(isUntouchedDefault(c, { ...item, defaultAccepted: true })).toBe(false);
    expect(isUntouchedDefault(c, { ...item, partialCredit: 'One rule missing.' })).toBe(false);
  });
});

describe('the SME help explains each KYC Judgment criterion', () => {
  it('names all ten, the critical ones and the draft marking', async () => {
    const { SME_GUIDE } = await import('../src/support/sme-help');
    for (const n of ['Right tool calls', 'Procedure and output contract', 'Rules applied (critical)', 'Evidence judgment', 'Decision and next action (critical)', 'Rationale', 'Process adherence', 'Evidence faithfulness (critical)', 'Missing facts stated', 'Consistency']) expect(SME_GUIDE, n).toContain(n);
    expect(SME_GUIDE).toContain('Draft from template: check and adjust');
  });
});
