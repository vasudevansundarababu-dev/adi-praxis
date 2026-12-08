import { DelegatedApprovalProvenance } from '@praxis/shared';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { readDelegatedApprovalProof } from '../auth/delegated-pilot';
import { AppError } from '../lib/errors';
import type { BenchmarkDelegatedTaskEvidence } from '@prisma/client';
import { submittedCoverageSubject } from './coverage-signoff';
import { StudioTaskSubmission, StudioValidationReceipt } from './task-draft';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
export const DELEGATED_SME_SIGNOFF_SCOPE = 'authoring.sme.signoff';

const Identity = z.object({
  signoff_id: z.string().uuid(),
  project_id: z.string().uuid(),
  task_id: z.string().uuid(),
  submission_id: z.string().uuid(),
  submission_version: z.number().int().positive(),
  bundle_sha256: Hash,
  subject_sha256: Hash,
  authored_sha256: Hash,
  coverage_rows_sha256: Hash,
  scope: z.enum(['procedure', 'coverage_attestation']),
  signer_role: z.literal('delegated_automation'),
  actor_id: z.string().uuid(),
  signed_at: z.string().datetime(),
  approval_provenance: DelegatedApprovalProvenance,
}).strict();
const Receipt = Identity.extend({ sha256: Hash }).strict();
type IdentityInput = Omit<z.infer<typeof Identity>, 'signer_role'>;

export function delegatedTaskSignoff(identity: IdentityInput) {
  const body = Identity.parse({ ...identity, signer_role: 'delegated_automation' });
  return { ...body, sha256: jcsSha256(body) };
}

export function checkedDelegatedTaskSignoff(value: unknown) {
  const decoded = Receipt.safeParse(value);
  if (decoded.success) {
    const { sha256, ...body } = decoded.data;
    const proof = readDelegatedApprovalProof(body.approval_provenance, DELEGATED_SME_SIGNOFF_SCOPE);
    if (proof && proof.delegated_by !== body.actor_id && jcsSha256(body) === sha256) return decoded.data;
  }
  throw new AppError(409, 'DELEGATED_SIGNOFF_HASH_MISMATCH', 'The delegated sign-off did not match its receipt and actor provenance.');
}

export function readDelegatedTaskEvidence(row: BenchmarkDelegatedTaskEvidence) {
  const procedure = checkedDelegatedTaskSignoff(row.procedureSignoff);
  const coverage = checkedDelegatedTaskSignoff(row.coverageSignoff);
  const invalid = () => new AppError(409, 'DELEGATED_SIGNOFF_SUBJECT_CHANGED', 'Delegated sign-off evidence did not match its exact stored subject.');
  const submission = StudioTaskSubmission.safeParse(row.output).data;
  const validation = StudioValidationReceipt.safeParse(row.validation).data;
  if (!submission || !validation || submission.bundle_sha256 !== row.bundleSha256 || validation.bundle_sha256 !== row.bundleSha256 ||
      validation.rows_sha256 !== jcsSha256(submission.authored.procedure_rows)) throw invalid();
  const subject = submittedCoverageSubject(row.output);
  const { type_sections, procedure_rows, human_reviews } = submission.authored;
  if (!subject || procedure.scope !== 'procedure' || coverage.scope !== 'coverage_attestation' ||
      procedure.sha256 !== row.procedureSha256 || coverage.sha256 !== row.coverageSha256 ||
      procedure.subject_sha256 !== jcsSha256({ type_sections, procedure_rows, human_reviews }) ||
      coverage.subject_sha256 !== jcsSha256(subject) ||
      [procedure, coverage].some((receipt) => receipt.authored_sha256 !== jcsSha256(submission.authored) ||
        receipt.coverage_rows_sha256 !== subject.coverage_rows_sha256) ||
      coverage.actor_id !== procedure.actor_id || coverage.approval_provenance.receipt_sha256 !== procedure.approval_provenance.receipt_sha256 ||
      [procedure, coverage].some((receipt) => receipt.project_id !== row.projectId || receipt.task_id !== row.taskId ||
        receipt.submission_id !== row.id || receipt.submission_version !== row.draftRevision || receipt.bundle_sha256 !== row.bundleSha256)) {
    throw invalid();
  }
  return { procedure, coverage, authored: submission.authored };
}
