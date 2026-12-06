import { describe, expect, it } from 'vitest';
import { GRADER_KIND_HELP, GRADER_KINDS, graderKindHelp } from '../src';

/**
 * D-197 (E-032, the coordinator for the owner, 3 Dec 2026): C2's help text. A criterion graded by evidence now also checks
 * that the agent found the data: the decisive records came back from a query or screen before the answer, and a gap is
 * declared only after a search where the missing record would be. The help is the kind's, so it follows the evidence
 * criterion whatever its id (C2 in UC1, UC2 and UC4; UC3 has none). Pure.
 */
describe('D-197: what a grader kind checks, in the expert’s words', () => {
  it('evidence says "found the data" in E-032’s terms; no other kind has a help yet', () => {
    const help = GRADER_KIND_HELP.evidence!;
    expect(help).toMatch(/^Found the data: /);
    expect(help).toContain('the decisive records were returned by a query or screen before the answer');
    expect(help).toContain('before declaring a gap the agent searched where the missing record would be');
    expect(Object.keys(GRADER_KIND_HELP)).toEqual(['evidence']);
    for (const k of Object.keys(GRADER_KIND_HELP)) expect(GRADER_KINDS as readonly string[]).toContain(k);
    // Plain words: no term the screen never uses.
    expect(help).not.toMatch(/skill|Praxis|Anvil|ADI-Labs/i);
  });

  it('graderKindHelp: the kind’s help, or null for a kind with none, an unchosen kind or anything else', () => {
    expect(graderKindHelp('evidence')).toBe(GRADER_KIND_HELP.evidence);
    for (const k of ['field_match', 'state', 'trace', 'judge', '', 'Evidence', 'toString', '__proto__', 'constructor', undefined, null, 3, {}]) expect(graderKindHelp(k)).toBeNull();
  });
});
