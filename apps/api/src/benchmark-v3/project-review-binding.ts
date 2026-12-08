import type { Project, ProjectStudioBindingEvent, StudioTemplateRelease } from '@prisma/client';
import type { Actor } from '../auth/actor';
import type { Db, Tx } from '../db';
import { AppError, forbidden } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import type { AdministrativeAssignment } from './task-reservation-contract';

export async function projectBindingOf(db: Db | Tx, projectId: string, clientId: string) {
  return db.projectStudioBindingEvent.findFirst({ where: { projectId, clientId }, orderBy: { sequence: 'desc' } });
}

export function bindingView(row: ProjectStudioBindingEvent) {
  return {
    state: row.state === 'review_only' ? 'review_only' as const : 'qualified' as const,
    bundle_sha256: row.bundleSha256,
    reason: row.reason,
    recorded_at: row.createdAt.toISOString(),
  };
}

export async function recordReviewOnlyBinding(
  tx: Tx,
  actor: Actor,
  project: Pick<Project, 'id' | 'clientId' | 'templateId'>,
  pin: StudioTemplateRelease,
  scope: { sme_user_ids: string[]; reason: string; reserved_task?: {
    id: string; reservation_sha256: string; administrative_assignment?: AdministrativeAssignment;
  } },
  audit: (input: AuditInput) => Promise<void>,
) {
  if (!actor.roles.includes('ADMIN')) throw forbidden('Only an Admin can approve SME scope for review-only setup.');
  const ids = [...new Set(scope.sme_user_ids)];
  const administrative = scope.reserved_task?.administrative_assignment;
  if (administrative && (ids.length || administrative.actor_id !== actor.userId)) {
    throw forbidden('The administrative review slot must match the scoped delegated actor.');
  }
  const candidates = await tx.candidate.findMany({
    where: { clientId: actor.clientId, smeUserId: { in: ids }, deletedAt: null, smeUser: { accountStatus: 'ACTIVE' } },
    select: { id: true, smeUserId: true },
  });
  if (candidates.length !== ids.length) throw new AppError(422, 'REVIEW_ONLY_SME_SCOPE_INVALID', 'Select active SME accounts in this client.');
  const event = await tx.projectStudioBindingEvent.create({
    data: {
      clientId: project.clientId, projectId: project.id, templateId: pin.templateId, bundleSha256: pin.bundleSha256,
      state: 'review_only',
      reason: administrative ? 'Delegated administrative assignment (A-211). Independent SME review pending.' : scope.reason,
      smeUserIds: ids,
    },
  });
  const existing = await tx.taskInstance.findMany({
    where: { clientId: project.clientId, projectId: project.id, input: { path: ['studio_review_bundle_sha256'], equals: pin.bundleSha256 } },
    select: { assignedToId: true },
  });
  const assigned = new Set(existing.map((task) => task.assignedToId));
  const now = new Date();
  if (administrative && scope.reserved_task) {
    await tx.taskInstance.create({ data: {
      id: scope.reserved_task.id, clientId: actor.clientId, projectId: project.id, taskType: 'AUTHORING',
      assignedAt: now, status: 'ASSIGNED', input: {
        studio_review_bundle_sha256: pin.bundleSha256, studio_review_binding_id: event.id,
        studio_task_reservation_sha256: scope.reserved_task.reservation_sha256,
        studio_administrative_assignment: administrative,
      },
    } });
  }
  await tx.taskInstance.createMany({
    data: candidates.filter((candidate) => !assigned.has(candidate.id)).map((candidate) => ({
      ...(scope.reserved_task ? { id: scope.reserved_task.id } : {}),
      clientId: project.clientId, projectId: project.id, taskType: 'AUTHORING', assignedToId: candidate.id,
      assignedAt: now, status: 'ASSIGNED', input: {
        studio_review_bundle_sha256: pin.bundleSha256, studio_review_binding_id: event.id,
        ...(scope.reserved_task ? { studio_task_reservation_sha256: scope.reserved_task.reservation_sha256 } : {}),
      },
    })),
  });
  await audit({
    entityType: 'Project', entityId: project.id, action: 'project.studio_review_only',
    after: { ...bindingView(event), smeUserIds: ids, templateId: pin.templateId,
      ...(administrative ? { administrative_assignment: administrative } : {}) },
  });
  return event;
}

export async function promoteSignedReviewBindings(
  tx: Tx,
  release: StudioTemplateRelease,
  audit: (input: AuditInput) => Promise<void>,
) {
  const candidates = await tx.project.findMany({
    where: { clientId: release.clientId, templateId: release.templateId, studioBindingEvents: { some: { state: 'review_only' } } },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  for (const project of candidates) {
    await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${project.id}::uuid AND template_id = ${release.templateId}::uuid FOR UPDATE`;
    const active = await projectBindingOf(tx, project.id, release.clientId);
    if (!active || active.state !== 'review_only' || active.bundleSha256 !== release.bundleSha256 || active.templateId !== release.templateId) continue;
    const delegated = await tx.benchmarkDelegatedTaskEvidence.findFirst({
      where: { clientId: release.clientId, projectId: project.id }, select: { id: true },
    });
    if (delegated) continue;
    const signed = await tx.benchmarkSmeSignoff.findFirst({
      where: {
        clientId: release.clientId, projectId: project.id, bundleSha256: release.bundleSha256, scope: 'procedure',
        signerSmeUserId: { in: active.smeUserIds },
      },
      select: { id: true, sha256: true },
    });
    if (!signed) continue;
    const event = await tx.projectStudioBindingEvent.create({
      data: {
        clientId: release.clientId, projectId: project.id, templateId: release.templateId, bundleSha256: release.bundleSha256,
        state: 'qualified', reason: 'Studio qualified the signed bundle.', smeUserIds: active.smeUserIds,
      },
    });
    await audit({
      entityType: 'Project', entityId: project.id, action: 'project.studio_binding_qualified',
      before: bindingView(active), after: { ...bindingView(event), signoffId: signed.id, signoffSha256: signed.sha256 },
    });
  }
}
