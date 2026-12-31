import { describe, expect, it } from 'vitest';
import { parseBrief } from '../src/benchmark-v3/v4-setup-brief';

describe('Setup step findings', () => {
  const step = {
    meaning: 'Record the review result.',
    findingValues: ['Approve', 'Refer', 'Request evidence'],
    values: [{ name: 'Review window', value: '30', unit: 'days', source: 'Bank SOP' }],
    sop: [{ document: 'procedure', section: 'Step 1' }],
    notInSop: false,
  };

  it('loads a saved revision and drops the retired finding table from the parsed export content', () => {
    const saved = { ...step, findingMapping: { rules: [], otherwise: 'Approve' } };
    expect(parseBrief({ steps: { Review: saved } }).steps.Review).toEqual(step);
  });

  it('accepts a step with finding values and no conditions or fallback', () => {
    expect(parseBrief({ steps: { Review: step } }).steps.Review).toEqual(step);
  });
});
