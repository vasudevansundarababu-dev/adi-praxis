import { z } from 'zod';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
export const FixturePolicyRef = z.object({ revision: z.number().int().positive(), sha256: Hash }).strict();
export const fixtureApprover = { approver_kind: 'fixture', role: 'fixture_admin', fixture_approver_id: 'g3-r-fixture-admin' } as const;
export const FixtureApproval = z.object({
  schema_version: z.literal('adi.forge.g3-r-fixture-approval.v1'),
  project_id: z.string().uuid(),
  bundle_sha256: Hash,
  policy_library: FixturePolicyRef,
  coverage_rows_sha256: Hash,
  approvals: z.array(z.object({
    scope: z.enum(['coverage_approval', 'procedure', 'coverage_attestation']),
    approver_kind: z.literal(fixtureApprover.approver_kind),
    role: z.literal(fixtureApprover.role),
    fixture_approver_id: z.literal(fixtureApprover.fixture_approver_id),
  }).strict()).length(3),
}).strict().refine((value) => new Set(value.approvals.map((item) => item.scope)).size === 3);

export const FixturePolicyIdentity = z.object({
  export: z.object({ project_id: z.string().uuid(), library_revision: z.number().int().positive() }),
  rules: z.array(z.object({ rule_id: z.string().min(1) })).min(1),
});
