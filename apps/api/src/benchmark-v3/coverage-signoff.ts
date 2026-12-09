import type { BenchmarkSmeSignoff } from '@prisma/client';
import { jcsSha256 } from '../anvil/jcs';
import { StudioTaskSubmission } from './task-draft';

export function submittedCoverageSubject(output: unknown) {
  const submission = StudioTaskSubmission.safeParse(output).data;
  if (!submission?.coverage_rows_sha256 || !submission.authored.coverage.length) return null;
  return { coverage: submission.authored.coverage, coverage_rows_sha256: submission.coverage_rows_sha256 };
}

export function hasVerifiedCoverageSignoff(
  signoff: { subjectSha256: string; bundleSha256: string },
  output: unknown,
) {
  const submission = StudioTaskSubmission.safeParse(output).data;
  if (submission?.bundle_sha256 !== signoff.bundleSha256) return false;
  const subject = submittedCoverageSubject(submission);
  return !!subject && jcsSha256(subject) === signoff.subjectSha256;
}

export function signoffIdentity(row: Pick<BenchmarkSmeSignoff, 'id' | 'bundleSha256' | 'scope' | 'signedAt'>) {
  return {
    signoff_id: row.id,
    bundle_sha256: row.bundleSha256,
    scope: row.scope,
    signer_role: 'SME' as const,
    signed_at: row.signedAt.toISOString(),
  };
}
