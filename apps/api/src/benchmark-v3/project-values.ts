import { FACT_ID, FactDef, FactCatalog } from '@praxis/shared';
import type { ProjectValuesApproval, ProjectValuesRevision } from '@prisma/client';
import { z } from 'zod';
import { readDelegatedApprovalProof } from '../auth/delegated-pilot';
import { jcsSha256 } from '../anvil/jcs';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';
import { PERIODIC_REVIEW_SECTION, PERIODIC_REVIEW_URL } from '../policy/pilot-publication-manifest';

const Id = z.string().trim().min(1).max(200);
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const ClauseValue = z.union([
  Id,
  z.object({ status: z.literal('not_applicable'), reason: z.string().trim().min(1).max(2000) }).strict(),
]);
const ThresholdValue = z.union([z.number().finite(), z.string().trim().min(1), z.boolean()]);
export const PilotProjectScope = z.object({
  label: z.literal('pilot values'),
  institution_kind: z.literal('bank'),
  jurisdiction: z.literal('US'),
}).strict();
const PilotValueLabel = z.literal('pilot value, pending SME confirmation');
const PilotPeriodicReview = z.object({
  refresh_interval_months_by_risk_tier: z.object({
    high: z.object({ value: z.literal(12), label: PilotValueLabel }).strict(),
    medium: z.object({ value: z.literal(24), label: PilotValueLabel }).strict(),
    low: z.object({ value: z.literal(36), label: PilotValueLabel }).strict(),
  }).strict(),
  cure_period_calendar_days: z.object({ value: z.literal(30), label: PilotValueLabel }).strict(),
  risk_basis: z.object({
    section: z.literal(PERIODIC_REVIEW_SECTION),
    url: z.literal(PERIODIC_REVIEW_URL),
    purpose: z.literal('risk_tiering_only'),
  }).strict(),
}).strict();

export const ProjectValueImport = z.object({
  values: z.object({
    clause_map: z.record(Id, ClauseValue).default({}),
    thresholds: z.record(Id, ThresholdValue).default({}),
    escalation_roles: z.record(Id, Id).default({}),
    extra_bank_gates: z.array(z.record(z.string(), z.unknown())).default([]),
    pilot_scope: PilotProjectScope.optional(),
    pilot_periodic_review: PilotPeriodicReview.optional(),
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
export const PROJECT_VALUES_IMPORT_SCOPE = 'authoring.project_values.import';

/** The A120 native import pins the project scope before publication. Formal Values approval remains separate. */
export async function verifyPilotProjectScope(tx: Tx, input: {
  clientId: string;
  projectId: string;
  templateId: string;
  bundleSha: string;
  requirementsSha: string;
  actorId: string;
  ownerId: string;
  grantImportSha: string | undefined;
  revision: number;
  sha256: string;
}) {
  const mismatch = () => new AppError(409, 'PILOT_PROJECT_SCOPE_MISMATCH', 'Import and verify the exact same-bundle pilot project scope values.');
  if (!input.grantImportSha) throw mismatch();
  const row = await tx.projectValuesRevision.findFirst({
    where: { clientId: input.clientId, projectId: input.projectId },
    orderBy: { revision: 'desc' },
  });
  const values = z.object({ pilot_scope: PilotProjectScope }).safeParse(row?.values);
  if (!row || !values.success || row.revision !== input.revision || row.templateId !== input.templateId ||
      row.requirementsSha256 !== input.requirementsSha || row.proposerId !== input.actorId ||
      row.sha256 !== input.sha256 || jcsSha256(row.values) !== row.sha256) throw mismatch();
  const audit = await tx.auditEvent.findFirst({ where: {
    clientId: input.clientId, actorId: input.actorId, entityId: row.id, entityType: 'ProjectValuesRevision',
    action: 'project_values.proposed', AND: [
      { after: { path: ['projectId'], equals: input.projectId } },
      { after: { path: ['bundle_sha256'], equals: input.bundleSha } },
      { after: { path: ['import_sha256'], equals: input.grantImportSha } },
      { after: { path: ['sha256'], equals: input.sha256 } },
    ],
  }, select: { after: true } });
  const after = audit?.after as { approval_provenance?: unknown } | null;
  const provenance = readDelegatedApprovalProof(after?.approval_provenance, PROJECT_VALUES_IMPORT_SCOPE);
  if (!provenance || provenance.delegated_by !== input.ownerId) throw mismatch();
}

/** A release must carry the same Values revision that supplied scope to the published default. */
export async function requirePublishedScopeValues(db: Db | Tx, row: {
  clientId: string;
  projectId: string;
  revision: number;
  sha256: string;
}) {
  const publication = await db.auditEvent.findFirst({ where: {
    clientId: row.clientId, action: 'policy.pilot_source_published',
    after: { path: ['project_id'], equals: row.projectId },
  }, select: { after: true } });
  const recorded = z.object({
    public_defaults: z.array(z.object({
      owner_gap_ref: Id,
      project_values: z.object({ revision: z.number().int().positive(), sha256: Hash }).optional(),
    })).optional(),
  }).safeParse(publication?.after).data;
  const scoped = recorded?.public_defaults?.filter((source) => source.project_values || source.owner_gap_ref === 'PIL-FR-01');
  if ((publication && !recorded) || scoped?.some(({ project_values }) =>
    project_values?.revision !== row.revision || project_values.sha256 !== row.sha256)) {
    throw new AppError(409, 'PILOT_PROJECT_SCOPE_MISMATCH', 'The approved Values must match the exact scope used to issue the policy.');
  }
}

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
