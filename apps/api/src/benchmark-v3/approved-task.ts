import type { ApprovedTaskRecord, TaskSubmission } from '@prisma/client';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import type { Tx } from '../db';
import { AppError } from '../lib/errors';
import { DatasetRef, taskDatasetBinding } from './project-dataset-binding';
import { projectBindingOf } from './project-review-binding';
import { StudioTaskSubmission, StudioValidationReceipt } from './task-draft';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
export const StudioCoverageApproval = z.object({
  schema_id: z.literal('adi.forge.benchmark-coverage.v3'),
  project_id: z.string().uuid(),
  task_id: z.string().uuid(),
  bundle_sha256: Hash,
  submission_version: z.number().int().positive(),
  coverage_rows_sha256: Hash,
  coverage_rows: z.array(z.string().min(1)).min(1),
  dataset: DatasetRef,
}).strict();

type ApprovalTask = { id: string; clientId: string; projectId: string; output: unknown; project: { templateId: string } };

export async function studioApprovalSubmission(tx: Tx, task: ApprovalTask) {
  const release = await tx.studioTemplateRelease.findUnique({ where: { templateId: task.project.templateId } });
  const binding = await projectBindingOf(tx, task.projectId, task.clientId);
  if (binding?.state === 'review_only') throw new AppError(409, 'STUDIO_REVIEW_ONLY', 'Review-only work can be signed but cannot be accepted for export.');
  const latest = await tx.taskSubmission.findFirst({
    where: { clientId: task.clientId, taskInstanceId: task.id }, orderBy: { version: 'desc' },
  });
  const frozen = StudioTaskSubmission.safeParse(latest?.output).data;
  const verified = StudioValidationReceipt.safeParse(latest?.checks).data;
  if (!latest || !release || !frozen || !verified || verified.bundle_sha256 !== frozen.bundle_sha256 || release.bundleSha256 !== frozen.bundle_sha256 ||
    verified.rows_sha256 !== jcsSha256(frozen.authored.procedure_rows) || jcsSha256(task.output) !== jcsSha256(frozen.authored)) {
    throw new AppError(409, 'STUDIO_SUBMISSION_UNVERIFIED', 'Accept only an unchanged submission with a Studio validation receipt for this bundle.');
  }
  return { latest, frozen };
}

export async function freezeStudioCoverage(tx: Tx, record: ApprovedTaskRecord, submission: TaskSubmission) {
  const exported = StudioTaskSubmission.safeParse(submission.output).data;
  if (!exported?.coverage_rows_sha256 || !exported.authored.coverage.length) {
    throw new AppError(409, 'STUDIO_COVERAGE_UNVERIFIED', 'Freeze coverage only for a submitted task with verified Studio coverage rows.');
  }
  const dataset = await taskDatasetBinding(tx, record, exported.bundle_sha256);
  const content = StudioCoverageApproval.parse({
    schema_id: 'adi.forge.benchmark-coverage.v3',
    project_id: record.projectId,
    task_id: record.taskInstanceId,
    bundle_sha256: exported.bundle_sha256,
    submission_version: submission.version,
    coverage_rows_sha256: exported.coverage_rows_sha256,
    coverage_rows: [...new Set(exported.authored.coverage)].sort(),
    dataset,
  });
  await tx.benchmarkCoverageApproval.create({ data: { recordId: record.id, clientId: record.clientId, content, sha256: jcsSha256(content) } });
}
