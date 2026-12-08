import { FACT_ID, FactDef, FactCatalog } from '@praxis/shared';
import type { ProjectValuesApproval, ProjectValuesRevision } from '@prisma/client';
import { z } from 'zod';
import { readDelegatedApprovalProof } from '../auth/delegated-pilot';
import { jcsSha256 } from '../anvil/jcs';
import { AppError } from '../lib/errors';

const Id = z.string().trim().min(1).max(200);
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const ClauseValue = z.union([
  Id,
  z.object({ status: z.literal('not_applicable'), reason: z.string().trim().min(1).max(2000) }).strict(),
]);
const ThresholdValue = z.union([z.number().finite(), z.string().trim().min(1), z.boolean()]);

export const ProjectValueImport = z.object({
  values: z.object({
    clause_map: z.record(Id, ClauseValue).default({}),
    thresholds: z.record(Id, ThresholdValue).default({}),
    escalation_roles: z.record(Id, Id).default({}),
    extra_bank_gates: z.array(z.record(z.string(), z.unknown())).default([]),
  }).passthrough(),
  sources: z.array(z.object({ name: Id, sha256: Hash }).strict()).max(100).default([]),
  proposed_by: z.enum(['skill', 'admin']).default('admin'),
  task_run_id: Id.optional(),
}).strict().refine((input) => input.proposed_by !== 'skill' || !!input.task_run_id, { message: 'Skill proposals need their task run ID.', path: ['task_run_id'] });
type ProjectValues = z.infer<typeof ProjectValueImport>['values'];

const ValueRequirementsRecord = z.object({
  bundle_sha256: Hash,
  requirements_sha256: Hash,
  requirements: z.object({
    clause_ids: z.array(Id),
    threshold_keys: z.array(Id),
    reviewer_roles: z.array(Id),
    facts: z.array(FactDef.pick({ label: true, type: true, allowed_values: true }).extend({
      id: Id, availability: z.enum(['case_data', 'derived']).optional(),
    })).max(500).optional(),
    unsupported_fact_ids: z.array(Id).max(500).optional(),
  }).strict(),
}).strict();

export type ProjectValuesRequirementsSource = (bundleSha256: string) => Promise<unknown>;

export async function projectValuesRequirements(source: ProjectValuesRequirementsSource | undefined, bundleSha256: string) {
  const contents = await source?.(bundleSha256);
  if (!contents) throw new AppError(503, 'VALUES_REQUIREMENTS_UNAVAILABLE', 'The pinned Studio project value requirements are unavailable.');
  const record = ValueRequirementsRecord.safeParse(contents);
  if (!record.success || record.data.bundle_sha256 !== bundleSha256 || jcsSha256(record.data.requirements) !== record.data.requirements_sha256) {
    throw new AppError(502, 'VALUES_REQUIREMENTS_MISMATCH', 'Studio project value requirements failed bundle or SHA-256 verification.');
  }
  return record.data;
}

export function fixtureFactCatalog(record: z.infer<typeof ValueRequirementsRecord>) {
  const facts = record.requirements.facts?.map((fact) => ({
    ...fact, id: fact.id.replaceAll('.', '_'), availability: fact.availability ?? 'case_data', source: { studio_fact_id: fact.id },
  }));
  if (!facts || facts.some((fact) => !FACT_ID.test(fact.id)) || new Set(facts.map((fact) => fact.id)).size !== facts.length) {
    throw new AppError(409, 'FIXTURE_CATALOG_UNAVAILABLE', 'Studio did not pin a unique typed fact list to this bundle.');
  }
  const catalogId = `bundle.${record.bundle_sha256}.${record.requirements_sha256}`;
  return FactCatalog.parse({
    schema_version: 'adi.utility.fact-catalog.v1', catalog_id: catalogId, version: 1,
    owner: { kind: 'environment_version', id: `${catalogId}@1` },
    facts,
  });
}

export function unmappedValues(values: ProjectValues, required: z.infer<typeof ValueRequirementsRecord>['requirements']) {
  const missing = (keys: string[], valuesById: Record<string, unknown>, kind: string) =>
    keys.filter((key) => !Object.hasOwn(valuesById, key)).map((key) => `${kind}:${key}`);
  return [...new Set([
    ...missing(required.clause_ids, values.clause_map, 'clause'),
    ...missing(required.threshold_keys, values.thresholds, 'threshold'),
    ...missing(required.reviewer_roles, values.escalation_roles, 'reviewer_role'),
  ])].sort();
}

export const PROJECT_VALUES_APPROVAL_SCOPE = 'authoring.project_values.approve';

export type ProjectValuesVersion = ProjectValuesRevision & { approval: ProjectValuesApproval | null };

export function projectValuesStatus(row: ProjectValuesVersion | null | undefined) {
  const provenance = readDelegatedApprovalProof(row?.approval?.approvalProvenance, PROJECT_VALUES_APPROVAL_SCOPE);
  return {
    revision: row?.revision ?? null,
    sha256: row?.sha256 ?? null,
    state: row?.approval ? 'approved' as const : row?.unmapped.length ? 'blocked' as const : row ? 'draft' as const : 'missing' as const,
    approved_by: row?.approval?.approvedById ?? null,
    ...(provenance ? { approval_provenance: provenance } : {}),
    unmapped: row?.unmapped ?? [],
  };
}
