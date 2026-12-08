import { randomUUID } from 'node:crypto';
import type { StudioTemplateRelease } from '@prisma/client';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { delegatedApprovalProof, readDelegatedApprovalProof, type DelegatedPilotContext } from '../auth/delegated-pilot';
import type { Db, Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import type { CommandContext } from '../platform/command';
import { AdministrativeAssignment, TaskReservationRequest, TaskReservationResult, type TaskReservationReceipt } from './task-reservation-contract';

const ENTITY = 'TaskReservation';
const RESERVED = 'benchmark.task_reserved';
const CONSUMED = 'benchmark.task_reservation_consumed';
const RESERVE_SCOPE = 'authoring.task.reserve';
const CONSUME_SCOPE = 'authoring.task.reserve.consume';
const refused = () => new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The pilot grant does not cover this exact task reservation.');
const mismatch = () => new AppError(409, 'TASK_RESERVATION_MISMATCH', 'The task reservation does not match the verified project, bundle or task.');

function administrativeAssignment(request: TaskReservationRequest) {
  return 'administrative_actor_id' in request ? {
    actor_id: request.administrative_actor_id, kind: 'delegated_administrative', independent_sme_review: 'pending',
  } as const : undefined;
}

async function requireAdministrativeActor(db: Db | Tx, clientId: string, actorId: string, pilot: DelegatedPilotContext, assignment: AdministrativeAssignment) {
  if (assignment.actor_id !== actorId || actorId !== pilot.config.actor_id || clientId !== pilot.config.tenant_id ||
      !await db.user.findFirst({ where: { id: actorId, clientId, status: 'ACTIVE', roles: { has: 'ADMIN' } }, select: { id: true } })) throw refused();
}

const ReservationAudit = TaskReservationResult.extend({
  request: TaskReservationRequest,
  request_sha256: z.string(),
  idempotency_key: z.string().min(1),
  approval_provenance: z.unknown(),
}).strict();

function checkedReservation(value: unknown) {
  const record = ReservationAudit.safeParse(value);
  if (!record.success) throw mismatch();
  const data = record.data;
  const { family, studio_template_version_id, template_sha256 } = data.reservation;
  if (
    jcsSha256(data.reservation) !== data.sha256 || jcsSha256({ task_reservation: data.request }) !== data.request_sha256 ||
    data.request.family !== family || data.request.studio_template_version_id !== studio_template_version_id ||
    data.request.template_sha256 !== template_sha256 ||
    jcsSha256(data.administrative_assignment ?? null) !== jcsSha256(administrativeAssignment(data.request) ?? null) ||
    !readDelegatedApprovalProof(data.approval_provenance, RESERVE_SCOPE)
  ) throw mismatch();
  return data;
}

export function requirePilotTaskReservation(pilot: DelegatedPilotContext, request: TaskReservationRequest) {
  const requestSha = jcsSha256(request);
  if (!pilot.config.task_reservations?.some((pin) => jcsSha256(pin) === requestSha)) throw refused();
}

export async function reservePilotTask(ctx: CommandContext, pilot: DelegatedPilotContext, request: TaskReservationRequest, key: string) {
  const { tx, actor, audit } = ctx;
  const requestSha = jcsSha256({ task_reservation: request });
  const assignment = administrativeAssignment(request);
  if (assignment) {
    await requireAdministrativeActor(tx, actor.clientId, actor.userId, pilot, assignment);
  } else if (!('sme_user_id' in request) || !await tx.candidate.findFirst({
    where: { clientId: actor.clientId, smeUserId: request.sme_user_id, deletedAt: null, smeUser: { accountStatus: 'ACTIVE' } },
    select: { id: true },
  })) throw refused();
  const metadata = assignment ? { administrative_assignment: assignment } : {};
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pilot-task:${actor.clientId}:${request.studio_template_version_id}`}))`;
  const identity = { clientId: actor.clientId, entityType: ENTITY, entityId: request.studio_template_version_id };
  const previous = await tx.auditEvent.findFirst({ where: { ...identity, action: RESERVED } });
  const approval_provenance = delegatedApprovalProof(pilot.proof, RESERVE_SCOPE);
  if (previous) {
    const { sha256, reservation, request_sha256 } = checkedReservation(previous.after);
    if (previous.actorId !== actor.userId || request_sha256 !== requestSha) throw mismatch();
    await audit({ ...identity, action: 'benchmark.task_reservation_replayed',
      after: { sha256, request_sha256, idempotency_key: key, approval_provenance, ...metadata } });
    return { status: 200, body: { sha256, reservation, ...metadata } };
  }
  const reservation: TaskReservationReceipt = {
    schema_version: 'adi.forge.task-reservation.v1',
    family: request.family, studio_template_version_id: request.studio_template_version_id,
    template_sha256: request.template_sha256, task_id: randomUUID(), revision: 1,
    logical_alias: `ordinary-${request.family}`,
  };
  const sha256 = jcsSha256(reservation);
  await audit({
    ...identity, action: RESERVED,
    after: { sha256, reservation, request, request_sha256: requestSha, idempotency_key: key, approval_provenance, ...metadata },
  });
  return { status: 201, body: { sha256, reservation, ...metadata } };
}

async function exactReservation(db: Db | Tx, clientId: string, sha256: string) {
  const rows = await db.auditEvent.findMany({ where: {
    clientId, entityType: ENTITY, action: RESERVED, after: { path: ['sha256'], equals: sha256 },
  }, take: 2 });
  const [row] = rows;
  if (!row || rows.length !== 1) throw notFound('Task reservation not found');
  const record = checkedReservation(row.after);
  if (record.sha256 !== sha256 || row.entityId !== record.reservation.studio_template_version_id ||
      (record.administrative_assignment && record.administrative_assignment.actor_id !== row.actorId)) throw mismatch();
  return { ...record, actorId: row.actorId };
}

export async function readTaskReservation(db: Db | Tx, clientId: string, sha256: string) {
  return (await exactReservation(db, clientId, sha256)).reservation;
}

export async function prepareTaskReservation(
  db: Db | Tx, clientId: string, actorId: string, pilot: DelegatedPilotContext, digest: string,
  smeIds: string[], administrativeActorId?: string,
) {
  const stored = await exactReservation(db, clientId, digest);
  const approval = readDelegatedApprovalProof(stored.approval_provenance, RESERVE_SCOPE);
  if (stored.actorId !== actorId || approval?.delegated_by !== pilot.proof.delegated_by) throw refused();
  const assignment = stored.administrative_assignment;
  if (assignment) {
    if (smeIds.length || administrativeActorId !== assignment.actor_id) throw refused();
    await requireAdministrativeActor(db, clientId, actorId, pilot, assignment);
  } else if (administrativeActorId || !('sme_user_id' in stored.request) ||
      smeIds.length !== 1 || smeIds[0] !== stored.request.sme_user_id) throw refused();
  return { receipt: stored.reservation, assignment };
}

type ReleaseIdentity = Pick<StudioTemplateRelease, 'templateKey' | 'studioTemplateVersionId' | 'templateSha256' | 'bundleSha256'>;

export async function consumeTaskReservation(
  ctx: CommandContext, proof: DelegatedPilotContext['proof'], digest: string,
  receipt: TaskReservationReceipt, projectId: string, release: ReleaseIdentity,
  assignment?: AdministrativeAssignment,
) {
  const { tx, actor, audit } = ctx;
  if (digest !== jcsSha256(receipt) || receipt.studio_template_version_id !== release.studioTemplateVersionId ||
      receipt.family !== release.templateKey || receipt.template_sha256 !== release.templateSha256) throw mismatch();
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pilot-task:${actor.clientId}:${receipt.studio_template_version_id}`}))`;
  const identity = { clientId: actor.clientId, entityType: ENTITY, entityId: receipt.task_id, action: CONSUMED };
  const previous = await tx.auditEvent.findFirst({ where: identity, select: { id: true } });
  if (previous || await tx.taskInstance.findUnique({ where: { id: receipt.task_id }, select: { id: true } })) throw mismatch();
  await audit({
    ...identity,
    after: { sha256: digest, project_id: projectId, bundle_sha256: release.bundleSha256, revision: receipt.revision,
      approval_provenance: delegatedApprovalProof(proof, CONSUME_SCOPE),
      ...(assignment ? { administrative_assignment: assignment } : {}) },
  });
}

export async function verifiedConsumedTaskReservation(
  db: Db | Tx, clientId: string, projectId: string, release: ReleaseIdentity, taskId: string, revision: number, claimedDigest: unknown,
  expectedAssignment?: AdministrativeAssignment,
) {
  const events = await db.auditEvent.findMany({ where: {
    clientId, entityType: ENTITY, entityId: taskId, action: CONSUMED,
  }, take: 2 });
  if (!events.length && claimedDigest === undefined) return undefined;
  const proof = z.object({
    sha256: z.string().regex(/^[0-9a-f]{64}$/), project_id: z.string().uuid(),
    bundle_sha256: z.string().regex(/^[0-9a-f]{64}$/), revision: z.literal(1), approval_provenance: z.unknown(),
    administrative_assignment: AdministrativeAssignment.optional(),
  }).strict().safeParse(events[0]?.after);
  if (events.length !== 1 || !proof.success || claimedDigest !== proof.data.sha256 ||
      proof.data.project_id !== projectId || proof.data.bundle_sha256 !== release.bundleSha256 || proof.data.revision !== revision ||
      !readDelegatedApprovalProof(proof.data.approval_provenance, CONSUME_SCOPE)) throw mismatch();
  const issued = await exactReservation(db, clientId, proof.data.sha256);
  const receipt = issued.reservation;
  if (jcsSha256(issued.administrative_assignment ?? null) !== jcsSha256(proof.data.administrative_assignment ?? null) ||
      (expectedAssignment && jcsSha256(expectedAssignment) !== jcsSha256(issued.administrative_assignment ?? null))) throw mismatch();
  if (receipt.task_id !== taskId || receipt.revision !== revision || receipt.family !== release.templateKey ||
      receipt.template_sha256 !== release.templateSha256 || receipt.studio_template_version_id !== release.studioTemplateVersionId) throw mismatch();
  return proof.data.sha256;
}
