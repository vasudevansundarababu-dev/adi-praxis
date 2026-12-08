import { jcsSha256 } from '../anvil/jcs';
import { AppError } from '../lib/errors';
import { verifiedCoverageProjection } from './coverage-rows';
import { StudioTaskDraft, studioCompileResult, studioDraftProblems, type StudioTaskAuthoring } from './task-draft';

export async function readStudioCoverage(authoring: StudioTaskAuthoring | undefined, bundleSha256: string) {
  return verifiedCoverageProjection(bundleSha256, await authoring?.coverageRows?.(bundleSha256) ?? null);
}

export async function checkStudioDraft(studioAuthoring: StudioTaskAuthoring | undefined, output: unknown, bundleSha256: string) {
  const authored = StudioTaskDraft.safeParse(output);
  if (!authored.success) {
    return { authored: null, receipt: null, issues: authored.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message, blocking: true })) };
  }
  const issues = studioDraftProblems(authored.data);
  if (issues.length) return { authored: authored.data, receipt: null, issues, coverageSha256: null };
  const request = { rows_sha256: jcsSha256(authored.data.procedure_rows), rows: authored.data.procedure_rows };
  const [validation, coverage] = await Promise.all([
    studioAuthoring?.compile(bundleSha256, request) ?? null,
    authored.data.coverage.length ? readStudioCoverage(studioAuthoring, bundleSha256) : null,
  ]);
  if (validation === null) {
    return {
      authored: authored.data, receipt: null, coverageSha256: null,
      issues: [{
        path: 'procedure_rows',
        message: 'Local procedure checks passed. Studio validation for this bundle is unavailable.',
        blocking: true,
      }],
    };
  }
  const verified = studioCompileResult(validation);
  if (!verified || verified.receipt.bundle_sha256 !== bundleSha256 || verified.receipt.rows_sha256 !== request.rows_sha256 ||
    jcsSha256({ bundle_sha256: bundleSha256, rows_sha256: request.rows_sha256, issues: verified.issues }) !== verified.receipt.receipt_sha256) {
    throw new AppError(502, 'STUDIO_COMPILE_MISMATCH', 'Studio did not validate the exact procedure rows and bundle.');
  }
  const selections = new Set(authored.data.coverage);
  const eligible = new Set(coverage?.rows.map((row) => row.coverage_row_id));
  const coverageIssues = !selections.size ? [] : !coverage ? [
    { path: 'coverage', message: 'Approved coverage is unavailable. The procedure can be submitted for review. Coverage cannot be attested.', blocking: false },
  ] : [
    ...[...selections].filter((id) => !eligible.has(id)).map((id) => ({
      path: 'coverage', message: `Coverage row ${id} is not approved for this bundle.`, blocking: true,
    })),
    ...(selections.size !== authored.data.coverage.length ? [{ path: 'coverage', message: 'Choose each approved coverage row once.', blocking: true }] : []),
  ];
  return {
    authored: authored.data, receipt: verified.receipt, issues: [...verified.issues, ...coverageIssues],
    coverageSha256: selections.size && !coverageIssues.length ? coverage?.sha256 ?? null : null,
  };
}
