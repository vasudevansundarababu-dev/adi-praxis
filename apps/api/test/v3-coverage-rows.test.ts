import { expect, it } from 'vitest';
import { jcs } from '../src/anvil/jcs';
import { verifiedCoverageProjection } from '../src/benchmark-v3/coverage-rows';

const fixtures = [
  {
    family: 'AML UC2',
    bundle: '7a11e8bb71bfd211bfb67682516b907f0b43c5e1d2807d656011e0b0f0930a7a',
    sha256: '4d86002953b33c54d62105053b6c9920c33ef84e2dacb9bc18040b2bd36742a6',
    rows: [
      { coverage_row_id: 'fixture-base', label: 'Investigation review fixture', type_section_key: 'escalated-investigation', check_ids: ['cohort-escalation', 'scope'], approval_status: 'approved', approval_revision: 2 },
    ],
  },
  {
    family: 'KYC K1',
    bundle: 'c8b224f0aef7aa970ad5be0d7d83c376a5066982f69dc8c6e229e0dae59e3622',
    sha256: 'ee9dedecc4412637f9cd2233f9262909d9003e2e55492065dd7115b9189cdd15',
    rows: [
      { coverage_row_id: 'e04-positive', label: 'Approved document coverage fixture', type_section_key: 'custodial-teen', check_ids: ['cohort-gap'], approval_status: 'approved', approval_revision: 2 },
      { coverage_row_id: 'fixture-base', label: 'Custodial onboarding review fixture', type_section_key: 'custodial-teen', check_ids: ['cohort-escalation', 'required'], approval_status: 'approved', approval_revision: 4 },
    ],
  },
];

it.each(fixtures)('REQ-I5 REQ-R5 verifies the Studio A-57 $family coverage fixture byte for byte', ({ bundle, rows, sha256 }) => {
  const projection = { bundle_sha256: bundle, rows };
  expect(verifiedCoverageProjection(bundle, { bytes: jcs(projection), sha256 })).toEqual({ ...projection, sha256 });
  expect(verifiedCoverageProjection(bundle, { bytes: JSON.stringify(projection, null, 2), sha256 })).toBeNull();
  expect(verifiedCoverageProjection(bundle, { bytes: jcs(projection), sha256: null })).toBeNull();
  expect(verifiedCoverageProjection(bundle, { bytes: jcs({ ...projection, seeds: ['private'] }), sha256 })).toBeNull();
});
