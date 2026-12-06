import { describe, expect, it } from 'vitest';
import { coverageEnvironments, HttpCoverageClient, templateEnvironmentKey } from '../src/anvil/coverage-client';

/**
 * Owner, 27 Nov 2026: "Export to RL Gym" validated KYC Judgment's clauses against golden-kyc-openenv@12 (one data family
 * served every template). Each template is now checked against its own environment; Golden KYC is unchanged.
 */
const KJ = { execution: { environments: [{ alias: 'kyc', environment_key: 'kyc-judgment-openenv' }] } };
const GOLDEN = { execution: { environments: [{ alias: 'kyc', environment_key: 'golden-kyc-openenv' }] } };

describe('the coverage check runs against the template’s own environment', () => {
  it('KYC Judgment → its environment version; Golden KYC (not in the map) → the data family, as before', async () => {
    const sent: Record<string, unknown>[] = [];
    const studio = { coverageCheck: async (b: Record<string, unknown>) => { sent.push(b); return { ok: false as const, kind: 'refused' as const, httpStatus: 422, message: 'x' }; } };
    const c = new HttpCoverageClient(studio as never, 'synthetic-kyc-cases@1.1.0:20261119', coverageEnvironments(''));
    await c.check({ template: { id: 't', version: 4 }, environment_key: templateEnvironmentKey(KJ), edge_case_tags: [], clauses: [] });
    await c.check({ template: { id: 'g', version: 12 }, environment_key: templateEnvironmentKey(GOLDEN), edge_case_tags: [], clauses: [] });
    expect(sent[0]).toEqual({ environment_version_id: 'kyc-judgment-openenv-test@4', clauses: [] });
    expect(sent[1]).toEqual({ seed_family: 'synthetic-kyc-cases@1.1.0:20261119', clauses: [] });
  });
  it('the map is configurable (the released key later), and a malformed value is refused at start', () => {
    expect(coverageEnvironments('{"kyc-judgment-openenv":"kyc-judgment-openenv@1"}')).toEqual({ 'kyc-judgment-openenv': 'kyc-judgment-openenv@1' });
    expect(() => coverageEnvironments('{"kyc-judgment-openenv":"latest"}')).toThrow(/STUDIO_COVERAGE_ENVIRONMENTS/);
    expect(templateEnvironmentKey(null)).toBeNull();
  });
});
