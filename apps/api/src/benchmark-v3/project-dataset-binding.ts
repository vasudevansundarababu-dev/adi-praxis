import type { ProjectStudioDatasetBinding, StudioTemplateRelease } from '@prisma/client';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import type { StudioClient } from '../anvil/studio-client';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
export const DatasetRef = z.object({
  alias: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/),
  version: z.number().int().positive().max(999_999),
  sha256: Hash,
}).strict();
const RevisionPin = z.object({ revision: z.number().int().positive(), sha256: Hash }).strict();
export const ReleaseReviewReference = z.object({
  review_project_id: z.string().uuid(),
  evidence_id: z.string().uuid(),
  task_id: z.string().uuid(),
  task_revision: z.number().int().positive(),
  authored_sha256: Hash,
  coverage_rows_sha256: Hash,
  procedure_sha256: Hash,
  coverage_attestation_sha256: Hash,
  values: RevisionPin,
  policy_library: RevisionPin,
}).strict();

const ReleaseDataset = z.object({
  release_sha256: Hash,
  bundle_sha256: Hash,
  template_revision: z.object({ revision_id: z.string().uuid(), template_key: z.string().min(1), spec_sha256: Hash }).strict(),
  dataset: DatasetRef,
  review_reference: ReleaseReviewReference.optional(),
  canonical_digest: Hash,
}).strict();

export const DatasetBindingRequest = z.object({
  project_id: z.string().uuid(),
  template_version_id: z.string().uuid(),
  bundle_sha256: Hash,
  release_sha256: Hash,
}).strict();

export async function verifyReleaseDataset(
  studio: StudioClient | null,
  request: z.infer<typeof DatasetBindingRequest>,
  release: Pick<StudioTemplateRelease, 'bundleSha256' | 'templateKey' | 'templateSha256'>,
) {
  const response = await studio?.readQualifiedDatasetRef(request.release_sha256);
  if (!response) throw new AppError(409, 'STUDIO_DATASET_REF_MISSING', 'The qualified Studio release has no verified dataset reference.');
  const parsed = ReleaseDataset.safeParse(response);
  if (!parsed.success) throw new AppError(409, 'STUDIO_DATASET_REF_INVALID', 'Studio did not return the exact dataset-reference contract.');
  const { canonical_digest, ...body } = parsed.data;
  if (body.release_sha256 !== request.release_sha256 || body.bundle_sha256 !== request.bundle_sha256 ||
    body.bundle_sha256 !== release.bundleSha256 || body.template_revision.template_key !== release.templateKey ||
    body.template_revision.spec_sha256 !== release.templateSha256 || jcsSha256(body) !== canonical_digest) {
    throw new AppError(409, 'STUDIO_DATASET_REF_MISMATCH', 'The Studio dataset reference failed its bundle, revision or digest check.');
  }
  return parsed.data;
}

export async function verifyDeliveredDataset(db: Db | Tx, clientId: string, dataset: z.infer<typeof DatasetRef>) {
  const held = await db.studioDatasetVersion.findUnique({
    where: { clientId_alias_version: { clientId, alias: dataset.alias, version: dataset.version } },
  });
  if (!held) throw new AppError(409, 'STUDIO_DATASET_NOT_RECEIVED', 'The exact Studio dataset version has not been received.');
  const envelope = z.object({
    id: z.literal(dataset.alias), version: z.literal(String(dataset.version)), sha256: z.literal(dataset.sha256), body: z.record(z.string(), z.unknown()),
  }).safeParse(held.envelope);
  if (held.sha256 !== dataset.sha256 || !envelope.success || jcsSha256(envelope.data.body) !== dataset.sha256) {
    throw new AppError(409, 'STUDIO_DATASET_HASH_MISMATCH', 'The received dataset did not match the release alias, version and SHA-256.');
  }
}

export function datasetBindingDigest(verified: z.infer<typeof ReleaseDataset>) {
  const { canonical_digest: _digest, review_reference: _review, ...dataset } = verified;
  return jcsSha256(dataset);
}

export function datasetBindingDto(row: ProjectStudioDatasetBinding) {
  return {
    binding_id: row.id,
    project_id: row.projectId,
    template_version_id: row.templateId,
    release_sha256: row.releaseSha256,
    bundle_sha256: row.bundleSha256,
    template_revision: { revision_id: row.templateRevisionId, template_key: row.templateKey, spec_sha256: row.templateSpecSha256 },
    dataset: { alias: row.datasetAlias, version: row.datasetVersion, sha256: row.datasetSha256 },
    canonical_digest: row.canonicalDigest,
  };
}

export async function taskDatasetBinding(db: Db | Tx, task: { clientId: string; projectId: string; templateId: string }, bundleSha256: string) {
  const row = await db.projectStudioDatasetBinding.findFirst({
    where: { clientId: task.clientId, projectId: task.projectId, templateId: task.templateId, bundleSha256 },
  });
  if (!row) throw new AppError(409, 'STUDIO_DATASET_BINDING_REQUIRED', 'The project needs its qualified Studio dataset binding before coverage can freeze.');
  const { binding_id: _id, project_id: _project, template_version_id: _template, canonical_digest, ...projection } = datasetBindingDto(row);
  if (jcsSha256(projection) !== canonical_digest) throw new AppError(409, 'STUDIO_DATASET_BINDING_MISMATCH', 'The saved Studio dataset binding failed its digest check.');
  await verifyDeliveredDataset(db, task.clientId, projection.dataset);
  return projection.dataset;
}
