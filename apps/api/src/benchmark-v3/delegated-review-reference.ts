import { createHash } from 'node:crypto';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import type { StudioClient } from '../anvil/studio-client';
import { readDelegatedApprovalProof } from '../auth/delegated-pilot';
import type { Db, Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import { publishedLibrary } from '../policy/library-publication';
import { anvilReadiness } from '../routes/anvil-templates';
import { requireUnarchived } from './archive';
import { readDelegatedTaskEvidence } from './delegated-task-signoff';
import { verifyDeliveredDataset, verifyReleaseDataset } from './project-dataset-binding';
import { projectBindingOf } from './project-review-binding';
import { PROJECT_VALUES_APPROVAL_SCOPE } from './project-values';
import { verifiedConsumedTaskReservation } from './task-reservation';
import { AdministrativeAssignment } from './task-reservation-contract';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
export const AttachDelegatedReview = z.object({
  review_project_id: z.string().uuid(),
  evidence_id: z.string().uuid(),
  release_sha256: Hash,
  bundle_sha256: Hash,
}).strict();
export type DelegatedReviewPins = z.infer<typeof AttachDelegatedReview>;

const PolicyEnvelope = z.object({
  export: z.object({ project_id: z.string().uuid(), library_revision: z.number().int().positive() }),
}).passthrough();

function verifiedPolicyContent(row: { bytes: string; bytesSha256: string; projectId: string; revision: number }) {
  if (createHash('sha256').update(row.bytes, 'utf8').digest('hex') !== row.bytesSha256) return null;
  try {
    const policy = PolicyEnvelope.safeParse(JSON.parse(row.bytes)).data;
    if (!policy || policy.export.project_id !== row.projectId || policy.export.library_revision !== row.revision) return null;
    const { export: _export, ...content } = policy;
    return content;
  } catch {
    return null;
  }
}
export const DELEGATED_POLICY_SCOPE = 'authoring.policy.source_publish';

export async function delegatedReviewScope(db: Db | Tx, clientId: string, projectId: string, pin: DelegatedReviewPins) {
  const projects = await db.project.findMany({
    where: { clientId, id: { in: [projectId, pin.review_project_id] } }, include: { template: true },
  });
  const target = projects.find((row) => row.id === projectId);
  const source = projects.find((row) => row.id === pin.review_project_id);
  if (!source || !target) throw notFound('Project not found');
  requireUnarchived(source);
  requireUnarchived(target);
  const [targetBinding, sourceBinding, release] = await Promise.all([
    projectBindingOf(db, target.id, clientId), projectBindingOf(db, source.id, clientId),
    db.studioTemplateRelease.findFirst({ where: { clientId, templateId: target.templateId, bundleSha256: pin.bundle_sha256 } }),
  ]);
  if (source.id === target.id || source.templateId !== target.templateId || !release ||
      sourceBinding?.state !== 'review_only' || sourceBinding.bundleSha256 !== release.bundleSha256 ||
      sourceBinding.templateId !== release.templateId ||
      (targetBinding && (targetBinding.state !== 'qualified' || targetBinding.bundleSha256 !== release.bundleSha256 ||
        targetBinding.templateId !== release.templateId))) {
    throw new AppError(409, 'DELEGATED_REVIEW_PROJECT_MISMATCH', 'Use a distinct qualified project and its exact same-bundle review-only source.');
  }
  const readiness = await anvilReadiness(db, target.template);
  if (!readiness.anvilReady || readiness.versionHash !== release.templateSha256) {
    throw new AppError(409, 'DELEGATED_REVIEW_QUALIFICATION_REQUIRED', 'Qualify the exact ordinary project template before attaching delegated review.');
  }
  return { source, target, release, sourceBinding };
}

export async function qualifiedDelegatedReview(studio: StudioClient | null, pin: DelegatedReviewPins, scope: Awaited<ReturnType<typeof delegatedReviewScope>>) {
  const verified = await verifyReleaseDataset(studio, { ...pin, project_id: scope.target.id, template_version_id: scope.release.templateId }, scope.release);
  if (!verified.review_reference || verified.review_reference.review_project_id !== pin.review_project_id ||
      verified.review_reference.evidence_id !== pin.evidence_id) {
    throw new AppError(409, 'DELEGATED_REVIEW_RELEASE_PROOF_REQUIRED', 'The qualified Studio release has no exact delegated review proof.');
  }
  return { ...verified, review_reference: verified.review_reference };
}

export async function buildDelegatedReviewReference(
  db: Db | Tx, scope: Awaited<ReturnType<typeof delegatedReviewScope>>,
  proof: Awaited<ReturnType<typeof qualifiedDelegatedReview>>,
) {
  const { source, target, release, sourceBinding } = scope;
  const review = proof.review_reference;
  const [evidence, values, policy, task] = await Promise.all([
    db.benchmarkDelegatedTaskEvidence.findFirst({
      where: { id: review.evidence_id, clientId: source.clientId, projectId: source.id, bundleSha256: release.bundleSha256 },
    }),
    db.projectValuesRevision.findFirst({
      where: { clientId: source.clientId, projectId: source.id, templateId: release.templateId, revision: review.values.revision },
      include: { approval: true },
    }),
    db.policyLibraryExport.findFirst({
      where: { ...publishedLibrary, clientId: source.clientId, projectId: source.id, revision: review.policy_library.revision },
    }),
    db.taskInstance.findFirst({
      where: { id: review.task_id, projectId: source.id, clientId: source.clientId, taskType: 'AUTHORING' },
      select: { revision: true, output: true, input: true },
    }),
  ]);
  const mismatch = () => new AppError(409, 'DELEGATED_REVIEW_PIN_MISMATCH', 'The release evidence did not match the immutable Authoring review.');
  if (!evidence || !task || !values?.approval || !policy || evidence.taskId !== review.task_id ||
      evidence.draftRevision !== review.task_revision || task.revision !== evidence.draftRevision ||
      (task.input as { studio_review_binding_id?: unknown } | null)?.studio_review_binding_id !== sourceBinding.id) throw mismatch();
  const { procedure, coverage, authored } = readDelegatedTaskEvidence(evidence);
  if (procedure.sha256 !== review.procedure_sha256 || coverage.sha256 !== review.coverage_attestation_sha256 ||
      procedure.authored_sha256 !== review.authored_sha256 || procedure.coverage_rows_sha256 !== review.coverage_rows_sha256 ||
      jcsSha256(task.output) !== review.authored_sha256) throw mismatch();

  const approval = values.approval;
  const valuesProvenance = readDelegatedApprovalProof(approval.approvalProvenance, PROJECT_VALUES_APPROVAL_SCOPE);
  if (!valuesProvenance || approval.clientId !== source.clientId || approval.approvedById !== procedure.actor_id ||
      valuesProvenance.delegated_by !== procedure.approval_provenance.delegated_by ||
      values.unmapped.length || values.sha256 !== review.values.sha256 || jcsSha256(values.values) !== values.sha256) throw mismatch();

  if (policy.bytesSha256 !== review.policy_library.sha256 || !verifiedPolicyContent(policy)) throw mismatch();

  await verifyDeliveredDataset(db, source.clientId, proof.dataset);
  const taskInput = task.input as { studio_task_reservation_sha256?: unknown; studio_administrative_assignment?: unknown } | null;
  const assignment = AdministrativeAssignment.safeParse(taskInput?.studio_administrative_assignment).data;
  if ((sourceBinding.smeUserIds.length === 0) !== Boolean(assignment) ||
      (assignment && assignment.actor_id !== procedure.actor_id)) throw mismatch();
  const reservationDigest = await verifiedConsumedTaskReservation(
    db, source.clientId, source.id, release, evidence.taskId, evidence.draftRevision,
    taskInput?.studio_task_reservation_sha256, assignment,
  );
  const actorTask = { title: authored.title, assignment: authored.scenario };
  const body = {
    schema_version: 'adi.forge.delegated-review-reference.v1' as const,
    project_id: target.id,
    review_project_id: source.id,
    release_sha256: proof.release_sha256,
    release_evidence_sha256: proof.canonical_digest,
    template: { key: release.templateKey, version: release.templateVersion, bundle_sha256: release.bundleSha256 },
    evidence: {
      id: evidence.id, task_id: evidence.taskId, revision: evidence.draftRevision,
      authored_sha256: review.authored_sha256, coverage_rows_sha256: review.coverage_rows_sha256,
      coverage_rows: authored.coverage, procedure_sha256: procedure.sha256, coverage_attestation_sha256: coverage.sha256,
      approval_provenance: procedure.approval_provenance,
      ...(reservationDigest ? { task_reservation_sha256: reservationDigest } : {}),
    },
    values: { ...review.values, approval_provenance: valuesProvenance },
    policy_library: review.policy_library,
    dataset: proof.dataset,
    actor_task: actorTask,
    actor_task_sha256: jcsSha256(actorTask),
    case_selector: { coverage_rows: authored.coverage, dataset: proof.dataset },
  };
  return { body, sha256: jcsSha256(body) };
}

export async function delegatedReviewForProject(db: Db, studio: StudioClient | null, clientId: string, projectId: string) {
  const row = await db.benchmarkDelegatedReviewReference.findFirst({ where: { clientId, projectId } });
  if (!row) throw new AppError(409, 'DELEGATED_REVIEW_REFERENCE_REQUIRED', 'Attach the exact qualified delegated review before export.');
  const pin = {
    review_project_id: row.reviewProjectId, evidence_id: row.evidenceId, bundle_sha256: row.bundleSha256, release_sha256: row.releaseSha256,
  };
  const scope = await delegatedReviewScope(db, clientId, projectId, pin);
  const proof = await qualifiedDelegatedReview(studio, pin, scope);
  return { row, pin, scope, proof };
}

export async function verifiedDelegatedReview(
  db: Db | Tx,
  row: { sha256: string; body: unknown },
  scope: Awaited<ReturnType<typeof delegatedReviewScope>>,
  proof: Awaited<ReturnType<typeof qualifiedDelegatedReview>>,
) {
  const rebuilt = await buildDelegatedReviewReference(db, scope, proof);
  if (rebuilt.sha256 !== row.sha256 || jcsSha256(row.body) !== row.sha256) {
    throw new AppError(409, 'DELEGATED_REVIEW_PIN_MISMATCH', 'The reference did not match the verified delegated review.');
  }
  return rebuilt;
}

export function requireDelegatedExportActive(project: { status: string; testOnly: boolean }) {
  if (project.status !== 'ACTIVE' || project.testOnly) {
    throw new AppError(409, 'NOT_EXPORTABLE', 'Activate the ordinary benchmark project before export.');
  }
}

export async function verifiedTargetPolicy(
  db: Db | Tx,
  scope: Awaited<ReturnType<typeof delegatedReviewScope>>,
  review: Awaited<ReturnType<typeof verifiedDelegatedReview>>,
) {
  const { target, source } = scope;
  const { policy_library, evidence } = review.body;
  const [published, sourceRow] = await Promise.all([
    db.policyLibraryExport.findFirst({
      where: { ...publishedLibrary, clientId: target.clientId, projectId: target.id },
      orderBy: { revision: 'desc' },
    }),
    db.policyLibraryExport.findFirst({
      where: { ...publishedLibrary, clientId: source.clientId, projectId: source.id, revision: policy_library.revision, bytesSha256: policy_library.sha256 },
    }),
  ]);
  const contents = published && verifiedPolicyContent(published);
  const sourceContents = sourceRow && verifiedPolicyContent(sourceRow);
  const provenance = readDelegatedApprovalProof(published?.approvalProvenance, DELEGATED_POLICY_SCOPE);
  if (!published || !provenance || provenance.delegated_by !== evidence.approval_provenance.delegated_by ||
      !contents || !sourceContents || jcsSha256({ ...sourceContents, library_id: `project-${target.id}.library` }) !== jcsSha256(contents)) {
    throw new AppError(409, 'DELEGATED_TARGET_POLICY_REQUIRED', 'Publish the exact reviewed policy on the ordinary target project.');
  }
  return { revision: published.revision, sha256: published.bytesSha256 };
}
