import { expect, it } from 'vitest';
import { jcs } from '../src/anvil/jcs';
import { verifiedCoverageProjection } from '../src/benchmark-v3/coverage-rows';

const fixtures = [
  {
    family: 'AML UC2',
    bundle: '2a113eb71e52baa9661e6586243367bd1d9c3e4360fe7942d862ef0c31d439cd',
    sha256: 'a5e6c2f3171af55f7141a4b373099f7a1266634352b9e583ee29e202570aa457',
    rows: [
      { coverage_row_id: 'fixture-base', label: 'Investigation review fixture', type_section_key: 'escalated-investigation', check_ids: ['cohort-escalation', 'scope'], approval_status: 'approved', approval_revision: 2 },
    ],
  },
  {
    family: 'KYC K1',
    bundle: '27d31698349f628a36badc5478259dbb575c1566846df9101e4236dcd76f4fa9',
    sha256: '5272356db3a98b5e7f3e36fa8c6b0bd4d84e2652c40d7ab33ff9260bb09e4704',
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
