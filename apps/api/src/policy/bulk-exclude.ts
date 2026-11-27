/**
 * Owner, 27 Nov 2026: "Yes, build bulk exclude" — exclude many draft rules at once from the review queue (for example the
 * AML and post-opening rules a KYC account-opening library does not use). The same exclusion as the rule page's, for each
 * rule, in one transaction (all or nothing), one audit row per rule with the reason. An approved (Reviewed) rule is never
 * excluded here: it is skipped and named. Nothing about the checks or approval changes.
 */
export const BULK_EXCLUDE_LIMIT = 500;

export interface BulkExcludeCandidate {
  ruleId: string;
  ruleKey: string;
  versionId: string;
  state: string;
  contentHash: string;
}

export interface BulkExcludePlan {
  exclude: BulkExcludeCandidate[];
  skipped: { ruleKey: string; why: string }[];
}

/** Which rules are excluded and which are skipped (approved or already excluded), in the order given. */
export function planBulkExclude(candidates: readonly BulkExcludeCandidate[]): BulkExcludePlan {
  const plan: BulkExcludePlan = { exclude: [], skipped: [] };
  for (const c of candidates) {
    if (c.state === 'REVIEWED') plan.skipped.push({ ruleKey: c.ruleKey, why: 'already approved: not excluded' });
    else if (c.state === 'EXCLUDED') plan.skipped.push({ ruleKey: c.ruleKey, why: 'already excluded' });
    else plan.exclude.push(c);
  }
  return plan;
}
