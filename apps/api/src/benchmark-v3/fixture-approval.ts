import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { ProjectValueImport } from './project-values';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
export const FixturePolicyRef = z.object({ revision: z.number().int().positive(), sha256: Hash }).strict();
export const FixtureSimulation = z.object({
  epoch: z.string().date(), policy_date_source: z.literal('fixture'),
}).strict();
export const FixtureSourceGaps = z.array(z.object({
  clause_id: z.string().trim().min(1).max(200),
  reason: z.literal('source_gap'),
  dependency_ref: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,149}$/),
}).strict()).max(100).refine((entries) => new Set(entries.map((entry) => entry.clause_id)).size === entries.length);
export const fixtureApprover = { approver_kind: 'fixture', role: 'fixture_admin', fixture_approver_id: 'g3-r-fixture-admin' } as const;
export const FixtureApproval = z.object({
  schema_version: z.literal('adi.forge.g3-r-fixture-approval.v1'),
  project_id: z.string().uuid(),
  bundle_sha256: Hash,
  policy_library: FixturePolicyRef,
  project_values: FixturePolicyRef.optional(),
  supplemental_policy_library: FixturePolicyRef.optional(),
  simulation: FixtureSimulation.optional(),
  source_gaps: FixtureSourceGaps.optional(),
  coverage_rows_sha256: Hash,
  approvals: z.array(z.object({
    scope: z.enum(['coverage_approval', 'procedure', 'coverage_attestation']),
    approver_kind: z.literal(fixtureApprover.approver_kind),
    role: z.literal(fixtureApprover.role),
    fixture_approver_id: z.literal(fixtureApprover.fixture_approver_id),
  }).strict()).length(3),
}).strict().refine((value) => new Set(value.approvals.map((item) => item.scope)).size === 3 &&
  (!value.source_gaps?.length || !!value.project_values));

export const FixturePolicyIdentity = z.object({
  export: z.object({ project_id: z.string().uuid(), library_revision: z.number().int().positive() }),
  rules: z.array(z.object({ rule_id: z.string().min(1) })).min(1),
});

const ClauseSource = z.object({ sha256: Hash, locator: z.string().trim().min(1).max(600) }).strict();
export const FixtureValues = ProjectValueImport.innerType().shape.values.extend({
  clause_sources: z.record(z.string().min(1), ClauseSource),
});

export function fixtureValuesMatchGaps(unmapped: string[], sourceGaps: z.infer<typeof FixtureSourceGaps> = []) {
  return jcsSha256([...unmapped].sort()) === jcsSha256(sourceGaps.map((gap) => `clause:${gap.clause_id}`).sort());
}

export function fixtureValuesProjection(
  approval: z.infer<typeof FixtureApproval>,
  row: { revision: number; sha256: string; values: unknown; unmapped: string[]; release: { bundleSha256: string } },
) {
  const ref = approval.project_values;
  const parsed = FixtureValues.safeParse(row.values);
  if (!ref || row.revision !== ref.revision || row.sha256 !== ref.sha256 || !fixtureValuesMatchGaps(row.unmapped, approval.source_gaps) ||
    row.release.bundleSha256 !== approval.bundle_sha256 || !parsed.success || jcsSha256(parsed.data) !== ref.sha256) return null;
  if (Object.entries(parsed.data.clause_map).some(([clause, value]) => typeof value === 'string' && !parsed.data.clause_sources[clause])) return null;
  return {
    schema_version: 'adi.forge.project-values.v1', project_id: approval.project_id, bundle_sha256: approval.bundle_sha256,
    revision: ref.revision, sha256: ref.sha256, values: parsed.data,
  };
}

const PolicyRuleSources = z.object({
  documents: z.array(z.object({ document_id: z.string(), document_version: z.number(), sha256: Hash })),
  rules: z.array(z.object({
    rule_id: z.string(),
    versions: z.array(z.object({ source: z.object({ document_id: z.string(), document_version: z.number() }) })),
  })),
});

export function missingFixtureClauseSources(
  libraries: unknown[], values: z.infer<typeof FixtureValues>,
  originals: ReadonlyMap<string, { original: string; captured: string }> = new Map(),
) {
  const ruleHashes = new Map<string, Set<string>>();
  for (const library of libraries) {
    const parsed = PolicyRuleSources.safeParse(library);
    if (!parsed.success) continue;
    const docs = new Map(parsed.data.documents.map((doc) => [`${doc.document_id}@${doc.document_version}`, doc.sha256]));
    for (const rule of parsed.data.rules) {
      const hashes = new Set(rule.versions.map(({ source }) => docs.get(`${source.document_id}@${source.document_version}`)));
      const derived = originals.get(rule.rule_id);
      if (derived && hashes.has(derived.captured)) hashes.add(derived.original);
      ruleHashes.set(rule.rule_id, new Set([...hashes].filter((hash): hash is string => !!hash)));
    }
  }
  return Object.entries(values.clause_map).flatMap(([clause, rule]) => {
    if (typeof rule !== 'string') return [];
    const sha = values.clause_sources[clause]?.sha256;
    const matched = sha && ruleHashes.get(rule)?.has(sha);
    return matched ? [] : [clause];
  });
}
