import { describe, expect, it } from 'vitest';
import { SME_GUIDE } from '../src/support/sme-help';

/** Jose, 27 Nov 2026: "what is tool_calls". The Support Bot explains each of the agent's limits in plain words, with an example. */
describe('the SME help explains the agent’s limits', () => {
  it('names each limit, says what it means and gives an example', () => {
    for (const k of ['tool_calls', 'transitions', 'output_bytes', 'wall_seconds']) expect(SME_GUIDE, k).toContain(`${k}:`);
    expect(SME_GUIDE).toContain('A KYC case usually needs 20 to 40, so leave 100 unless you want to test efficiency.');
    expect(SME_GUIDE).toMatch(/900 is 15 minutes/);
  });
});
