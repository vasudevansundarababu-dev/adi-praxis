import { describe, expect, it } from 'vitest';
import { findingMappingProblems, parseBrief, type BriefShape } from '../src/benchmark-v3/v4-setup-brief';

const decisionStep = { name: 'Decision', goal: 'Record the decision', goalKey: 'decision', labels: [], outcome: true };
const shape: BriefShape = {
  template: { key: 'example', version: 1 },
  steps: [decisionStep],
  caseKinds: [],
  documentLabels: [],
  routingLabels: [],
  needsQueues: false,
  needsRoles: false,
  decisions: [],
  reviews: [],
};

const condition = { status: 'satisfied', scope: 'step', value: 'Approve' };
const findingMapping = {
  rules: [condition],
  otherwise: 'Refer',
};

function brief(mapping = findingMapping) {
  return parseBrief({
    steps: { Decision: { findingValues: ['Approve', 'Refer', 'Request evidence'], findingMapping: mapping } },
  });
}

describe('Setup finding mapping', () => {
  it('accepts a finding with no condition and preserves it in the brief', () => {
    const content = brief();
    expect(content.steps.Decision?.findingValues).toContain('Request evidence');
    expect(findingMappingProblems(shape, content)).toEqual([]);
  });

  it.each<[string, typeof findingMapping]>([
    ['a condition', { ...findingMapping, rules: [{ ...condition, value: 'Unknown' }] }],
    ['the fallback', { ...findingMapping, otherwise: 'Unknown' }],
  ])('rejects an undeclared value in %s', (_, mapping) => {
    expect(findingMappingProblems(shape, brief(mapping))).toEqual([
      "Decision: a condition or the fallback uses a value that is not one of this step's finding values.",
    ]);
  });

  it('rejects duplicate rule results in the same scope', () => {
    const mapping = { ...findingMapping, rules: [...findingMapping.rules, ...findingMapping.rules] };
    expect(findingMappingProblems(shape, brief(mapping))).toEqual([
      'Decision: each rule result and scope can be used only once.',
    ]);
  });

  it('still requires an outcome step and a fallback', () => {
    expect(findingMappingProblems(
      { ...shape, steps: [{ ...decisionStep, outcome: false }] },
      brief({ ...findingMapping, otherwise: '' }),
    )).toEqual([
      'The published template needs exactly one outcome step.',
      'Decision: select a fallback finding.',
    ]);
  });
});
