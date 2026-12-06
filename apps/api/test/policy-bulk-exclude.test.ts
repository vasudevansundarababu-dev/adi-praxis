import { describe, expect, it } from 'vitest';
import { BULK_EXCLUDE_LIMIT, planBulkExclude } from '../src/policy/bulk-exclude';

/** Owner, 27 Nov 2026: bulk exclude in the review queue never excludes an approved (Reviewed) rule. Database-free. */
const c = (ruleKey: string, state: string) => ({ ruleId: ruleKey, ruleKey, versionId: `v-${ruleKey}`, state, contentHash: 'h' });

describe('bulk exclude plan', () => {
  it('excludes drafts, refuses Reviewed rules and names them, and skips rules already excluded', () => {
    const plan = planBulkExclude([c('R-SAR', 'DRAFT'), c('R-CTR', 'NEEDS_DEFINITION'), c('R-APPROVED', 'REVIEWED'), c('R-GONE', 'EXCLUDED')]);
    expect(plan.exclude.map((x) => x.ruleKey)).toEqual(['R-SAR', 'R-CTR']);
    expect(plan.skipped).toEqual([
      { ruleKey: 'R-APPROVED', why: 'already approved: not excluded' },
      { ruleKey: 'R-GONE', why: 'already excluded' },
    ]);
  });

  it('a batch of only Reviewed rules excludes nothing', () => {
    expect(planBulkExclude([c('R-A', 'REVIEWED'), c('R-B', 'REVIEWED')]).exclude).toEqual([]);
  });

  it('the batch limit is 500', () => {
    expect(BULK_EXCLUDE_LIMIT).toBe(500);
  });
});
