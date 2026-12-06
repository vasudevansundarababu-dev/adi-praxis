import { readFileSync } from 'node:fs';
import { PolicyRuleBody } from '@praxis/shared';
import { describe, expect, it } from 'vitest';
import { checkedUnderstanding, plannedEdit, type Understanding } from '../src/policy/understanding';

/**
 * Owner, 27 Nov 2026 (one-rule review screen): "What the AI understood". Every span is checked word for word; only found
 * words are ever added, and only where a line has none; "always applies" only on a rule with no condition; nothing is
 * removed, approved or excluded. Database-free.
 */
const DOC = 'A non-US citizen must present either a permanent resident card, or a valid visa together with a foreign passport.';
const resolve = (_f: string, q: string) => ({ quote: q, found: DOC.includes(q) });

describe('understanding pass', () => {
  it('checks every span word for word; unknown rules and fields are dropped; at most 3 questions', () => {
    const out = checkedUnderstanding(
      {
        items: [
          {
            ruleKey: 'R-NON-US',
            lines: { appliesTo: 'Non-US citizens', requires: 'A permanent resident card, or a visa with a foreign passport', exceptions: '', where: 'US · bank rule' },
            spans: [
              { field: 'applicability', quote: 'non-US citizen' },
              { field: 'requirement', quote: 'a permanent resident card, or a valid visa together with a foreign passport' },
              { field: 'requirement', quote: 'a green card' },
              { field: 'quotes', quote: 'x' },
            ],
            always: false,
            questions: ['a?', 'b?', 'c?', 'd?'],
          },
          { ruleKey: 'R-NOT-ASKED', lines: {}, spans: [] },
        ],
      },
      ['R-NON-US'],
      resolve,
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.spans).toEqual([
      { field: 'applicability', quote: 'non-US citizen', found: true },
      { field: 'requirement', quote: 'a permanent resident card, or a valid visa together with a foreign passport', found: true },
      { field: 'requirement', quote: 'a green card', found: false },
    ]);
    expect(out[0]!.lines.exceptions).toBe('None stated');
    expect(out[0]!.questions).toEqual(['a?', 'b?', 'c?']);
  });

  const body = (o: object = {}) => PolicyRuleBody.parse({ title: 't', requirement: 'r', ...o });
  const u = (o: Partial<Understanding> = {}): Understanding => ({ ruleKey: 'R', lines: { appliesTo: '', requires: '', exceptions: '', where: '' }, spans: [], always: false, questions: [], ...o });
  const goodReq = { fieldPath: 'requirement', resolution: 'RESOLVED', quote: 'old words', documentVersionId: 'dv', role: 'supports' };

  it('adds only found words, only for a line with no found quote yet; never removes a quote', () => {
    const plan = plannedEdit(body({ applicability: { conditionText: 'non-US' } }), [goodReq], u({ spans: [{ field: 'requirement', quote: 'new words', found: true }, { field: 'applicability', quote: 'non-US citizen', found: true }, { field: 'exceptions', quote: 'invented', found: false }] }), 'dv');
    expect(plan!.added).toEqual(['applicability']);
    expect(plan!.citations.map((c) => [c.fieldPath, c.quote])).toEqual([
      ['requirement', 'old words'],
      ['applicability.conditionText', 'non-US citizen'],
    ]);
    expect(plan!.always).toBe(false);
  });

  it('"always applies" only on a rule with no condition: it also clears the when-it-applies sentence', () => {
    const plan = plannedEdit(body({ applicability: { conditionText: 'The final decision in the case' } }), [goodReq], u({ always: true }), 'dv');
    expect(plan!.always).toBe(true);
    expect(plan!.body).toMatchObject({ condition: null, applicability: { universal: true, conditionText: null } });
    // A rule that already has a condition keeps it.
    expect(plannedEdit(body({ condition: { fact: 'process', op: 'eq', value: 'account_opening' } }), [goodReq], u({ always: true }), 'dv')).toBeNull();
  });

  it('nothing to add: no edit', () => {
    expect(plannedEdit(body(), [goodReq], u({ spans: [{ field: 'requirement', quote: 'x', found: true }] }), 'dv')).toBeNull();
  });

  it('the pass never approves or excludes', () => {
    const src = readFileSync(new URL('../src/policy/understanding.ts', import.meta.url), 'utf8');
    for (const f of ['markExcluded', 'markReviewed', 'setApplied', "state: 'EXCLUDED'", "state: 'REVIEWED'"]) expect(src, f).not.toContain(f);
  });
});
