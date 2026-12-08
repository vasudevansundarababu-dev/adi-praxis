import { z } from 'zod';
import { DelegatedApprovalProvenance } from '@praxis/shared';
import { jcsSha256 } from '../anvil/jcs';
import { PolicyFactCatalogLineage } from '../benchmark-v3/policy-fact-catalog';
import { K1_PILOT_WORKBOOK } from '../policy/k1-pilot-workbook';
import { AppError } from '../lib/errors';
import { PilotPolicyPublication, PilotPolicySourceIntake, pilotPublicSourceAllowsFamily } from '../policy/pilot-publication-manifest';
import type { InternalActor } from './actor';
import { A211Families, TaskReservationRequest } from '../benchmark-v3/task-reservation-contract';

const ACCOUNT = 'Automation (delegated by Vasudevan, 2026-12-08 02:14 UTC, pilot)';
const GRANT_ID = 'A-116';
const EXPIRES_AT = new Date('2027-01-01T00:00:00.000Z');
const Family = z.enum(['aml-uc1', 'aml-uc2', 'aml-uc3', 'aml-uc4', 'kyc-k1', 'kyc-k2', 'kyc-k3', 'kyc-k4']);
const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Operation = z.enum([
  'GET /auth/me',
  'GET /projects/:id',
  'GET /projects/:projectId/setup/values',
  'GET /projects/:projectId/policy/fact-catalog',
  'GET /projects/:projectId/policy/library-exports/:revision',
  'GET /projects/:projectId/policy/pilot-source-intakes/:sha256',
  'POST /projects',
  'POST /projects/:projectId/setup/imports',
  'POST /projects/:projectId/setup/values/:revision/approve',
  'POST /projects/:projectId/policy/library-exports/source-link',
  'POST /projects/:projectId/policy/library-exports/pilot-source-publications',
  'POST /projects/:projectId/policy/pilot-source-intakes',
  'POST /projects/:projectId/policy/pilot-workbook-intakes',
  'PUT /projects/:projectId/policy/fact-catalog',
  'GET /projects/:id/automation-task-drafts',
  'POST /projects/:id/automation-task-drafts',
  'POST /projects/:id/automation-task-drafts/:taskId/signoffs',
  'POST /projects/:id/delegated-review-reference',
  'POST /projects/:id/activate-benchmark',
  'POST /projects/:id/rlgym-exports',
  'GET /projects/:id/rlgym-export',
]);
export type DelegatedPilotOperation = z.infer<typeof Operation>;

const Target = z.object({
  project_id: z.string().uuid(),
  family: Family,
  bundle_sha256: Hash,
  stage: z.enum(['review_only', 'ordinary']).optional(),
  sme_user_ids: z.array(z.string().uuid()).min(1).max(50).optional(),
  administrative_actor_id: z.string().uuid().optional(),
  values_import_sha256: Hash.optional(),
  task_draft_sha256: Hash.optional(),
  task_reservation_sha256: Hash.optional(),
  policy_publication: PilotPolicyPublication.optional(),
  policy_source_intakes: z.array(PilotPolicySourceIntake).min(1).max(20).optional(),
  policy_workbook_sha256: z.literal(K1_PILOT_WORKBOOK.raw_sha256).optional(),
  policy_fact_catalog: z.object({ projection_sha256: Hash, derived_from: PolicyFactCatalogLineage.optional() }).strict().optional(),
  source_policy: z.object({
    source_project_id: z.string().uuid(),
    revision: z.number().int().positive(),
    export_sha256: Hash,
  }).strict().optional(),
}).strict().refine(({ stage, sme_user_ids, administrative_actor_id, family, task_reservation_sha256, policy_workbook_sha256, policy_source_intakes: sources }) => {
  if (administrative_actor_id && (stage !== 'review_only' || sme_user_ids || !task_reservation_sha256 || !A211Families.safeParse(family).success)) return false;
  if ((stage === 'review_only') !== Boolean(sme_user_ids || administrative_actor_id)) return false;
  if (task_reservation_sha256 && (stage !== 'review_only' || (!administrative_actor_id && sme_user_ids?.length !== 1))) return false;
  if (policy_workbook_sha256 && (stage !== 'review_only' || family !== 'kyc-k1')) return false;
  if (!sources) return true;
  return stage === 'review_only' && new Set(sources.map((source) => source.raw_sha256)).size === sources.length &&
    sources.every((source) => {
      if (source.source_class === 'owner_a121_sop') return true;
      if (source.source_class === 'public_a141') {
        return !!source.public_authority && pilotPublicSourceAllowsFamily(source.public_authority.section, family);
      }
      return source.source_class === 'owner_aml_v4' ? family.startsWith('aml-') : family.startsWith('kyc-');
    });
});

const Grant = z.object({
  actor_id: z.string().uuid(),
  owner_id: z.string().uuid(),
  tenant_id: z.string().uuid(),
  grant_id: z.literal(GRANT_ID),
  operations: z.array(Operation).min(1).max(Operation.options.length),
  targets: z.array(Target).max(16),
  task_reservations: z.array(TaskReservationRequest).min(1).max(6).optional(),
}).strict().refine((grant) => {
  const reservations = grant.task_reservations ?? [];
  if (!grant.targets.length && !reservations.length) return false;
  if (reservations.length && (!grant.operations.includes('POST /projects') ||
      new Set(reservations.map((pin) => pin.family)).size !== reservations.length ||
      new Set(reservations.map((pin) => pin.studio_template_version_id)).size !== reservations.length)) return false;
  if (new Set(grant.operations).size !== grant.operations.length || grant.actor_id === grant.owner_id || new Set(grant.targets.map((target) => target.project_id)).size !== grant.targets.length) return false;
  if (reservations.some((pin) => 'administrative_actor_id' in pin && pin.administrative_actor_id !== grant.actor_id) ||
      grant.targets.some((pin) => pin.administrative_actor_id && pin.administrative_actor_id !== grant.actor_id)) return false;
  for (const family of Family.options) {
    const targets = grant.targets.filter((target) => target.family === family);
    const reserved = targets.filter((target) => target.stage);
    if (targets.length > 2 || new Set(targets.map((target) => target.bundle_sha256)).size > 1 ||
        new Set(reserved.map((target) => target.stage)).size !== reserved.length) return false;
  }
  return true;
});

export type PilotGrantConfig = z.infer<typeof Grant>;
export type DelegatedPilotContext = {
  config: PilotGrantConfig;
  proof: ReturnType<typeof delegatedPilotGrant>;
};
export type DelegatedPilotAccess = { config: PilotGrantConfig | null; enabled: boolean; local: boolean };

export function pilotGrantConfig(declaration: string): PilotGrantConfig | null {
  try {
    return Grant.safeParse(JSON.parse(declaration)).data ?? null;
  } catch {
    return null;
  }
}

export function isDelegatedPilotAccount(
  actor: Pick<InternalActor, 'userId' | 'name'>,
  grant: PilotGrantConfig | null,
): boolean {
  return actor.name === ACCOUNT || actor.userId === grant?.actor_id;
}

export function delegatedPilotGrant(input: {
  config: PilotGrantConfig | null;
  enabled: boolean;
  local: boolean;
  ip: string;
  actor: InternalActor;
  owner: { id: string; clientId: string; roles: readonly string[]; status: string } | null;
  now?: Date;
}) {
  const { config, actor, owner } = input;
  const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(input.ip);
  if (!input.enabled || !input.local || !loopback || !config || (input.now ?? new Date()) >= EXPIRES_AT ||
      actor.userId !== config.actor_id || actor.name !== ACCOUNT || actor.clientId !== config.tenant_id ||
      !actor.roles.includes('ADMIN') || !owner || owner.id !== config.owner_id || owner.clientId !== config.tenant_id ||
      owner.status !== 'ACTIVE' || !owner.roles.includes('ADMIN')) {
    throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The delegated pilot grant does not cover this request.');
  }
  return {
    actor_kind: 'delegated_automation',
    delegated_by: owner.id,
    grant_id: config.grant_id,
    reason: 'Delegated approval (automation on behalf of Vasudevan, owner grant A-116)',
  } as const;
}

export function delegatedPilotProjectPin(
  config: PilotGrantConfig | null,
  target: { projectId: string; family: string; bundleSha256: string },
) {
  return config?.targets.find((pin) => pin.project_id === target.projectId &&
    pin.family === target.family && pin.bundle_sha256 === target.bundleSha256);
}

export function delegatedPilotTarget(
  config: PilotGrantConfig | null,
  target: { projectId: string; family: string; bundleSha256: string },
): boolean {
  return Boolean(delegatedPilotProjectPin(config, target));
}

export function delegatedPilotProjectReservation(
  config: PilotGrantConfig,
  input: { family: string; bundleSha256: string; stage: 'review_only' | 'ordinary'; smeUserIds?: string[]; administrativeActorId?: string },
) {
  const target = config.targets.find((pin) => pin.family === input.family && pin.bundle_sha256 === input.bundleSha256 && pin.stage === input.stage);
  const requested = input.smeUserIds ? [...new Set(input.smeUserIds)].sort() : [];
  const permitted = target?.sme_user_ids ? [...new Set(target.sme_user_ids)].sort() : [];
  if (!target || target.administrative_actor_id !== input.administrativeActorId ||
      jcsSha256(requested) !== jcsSha256(permitted) || (input.smeUserIds && input.smeUserIds.length !== requested.length)) {
    throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The delegated pilot grant does not cover this reserved project.');
  }
  return target.project_id;
}


export function delegatedApprovalProof(proof: DelegatedPilotContext['proof'], scope: string) {
  const body = { ...proof, scope };
  return { ...body, receipt_sha256: jcsSha256(body) };
}

export function readDelegatedApprovalProof(value: unknown, scope: string) {
  if (value == null) return undefined;
  const decoded = DelegatedApprovalProvenance.safeParse(value);
  if (decoded.success) {
    const { receipt_sha256, ...body } = decoded.data;
    if (body.scope === scope && jcsSha256(body) === receipt_sha256) return decoded.data;
  }
  throw new AppError(409, 'DELEGATED_APPROVAL_HASH_MISMATCH', 'Delegated approval provenance did not match its receipt.');
}
