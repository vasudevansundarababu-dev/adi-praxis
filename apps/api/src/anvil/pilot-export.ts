import { BenchmarkCoverageDraft, buildBenchmarkProtocol, CoverageDigest } from '@praxis/shared';
import { z } from 'zod';
import { hasProtectedDiagnosticReferences } from './rlgym-export';
import { jcsSha256 } from './jcs';
import type { Db, Tx } from '../db';

const CaseId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:@/-]{0,159}$/);
export const TrustedPilotEvidence = z.object({
  project_id: z.string().uuid(),
  task_id: z.string().uuid(),
  environment_version: CaseId,
  environment_spec_sha256: CoverageDigest,
  image_digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  dataset: z.object({ alias: CaseId, version: z.number().int().positive(), manifest_sha256: CoverageDigest }).strict(),
  studio_evidence_sha256: CoverageDigest,
  cases: z.array(z.object({ case_id: CaseId, fixture_case_id: CaseId, sha256: CoverageDigest, script_sha256: CoverageDigest.optional() }).strict()).length(8),
}).strict().refine((ref) => new Set(ref.cases.map((item) => item.case_id)).size === 8, 'Pilot cases must be unique.');
export type TrustedPilotEvidence = z.infer<typeof TrustedPilotEvidence>;

export const PilotEvidenceHandoff = z.object({
  sha256: CoverageDigest,
  source_evidence_id: CaseId,
}).strict();

export async function readPilotEvidence(db: Db | Tx, clientId: string, projectId: string) {
  const row = await db.benchmarkPilotEvidence.findFirst({
    where: { clientId, projectId, sourceEvidenceId: { not: null } },
    orderBy: { sequence: 'desc' },
    select: { evidence: true, sha256: true },
  });
  if (!row) return undefined;
  const parsed = TrustedPilotEvidence.safeParse(row.evidence);
  if (!parsed.success || jcsSha256(parsed.data) !== row.sha256 || parsed.data.project_id !== projectId) {
    throw new Error('Stored Studio pilot evidence does not match its project or hash.');
  }
  return parsed.data;
}

const Approved = z.object({
  schema_id: z.literal('praxis.reporting-coverage.v1'),
  project_id: z.string(), task_id: z.string(), approved_record_id: z.string(), task_revision: z.number().int(),
  environment_version: CaseId, diagnostics_supported: z.literal(true), bindings: BenchmarkCoverageDraft,
});
const ExportCase = z.object({ case_id: CaseId, script: z.unknown().optional(), case_ref: z.object({ dataset_alias: CaseId, dataset_version: z.number(), case_id: CaseId, sha256: CoverageDigest }) });

export const PilotPreparation = z.object({
  status: z.enum(['prepared', 'blocked']), suite_version_id: z.string().min(1).max(200).optional(), message: z.string().min(1).max(500).optional(),
});
export type PilotPreparation = z.infer<typeof PilotPreparation>;

export function blockedPilot(message: string): PilotPreparation {
  return { status: 'blocked', message };
}

/** Only the immutable record about to be exported can form an attached protocol. */
export function preparePilot(ref: TrustedPilotEvidence, task: {
  recordId: string; taskId: string; revision: number; environmentVersion: string | null;
  dataset: { alias: string; version: number } | null; datasetManifestSha256: string | null; cases: unknown;
}, saved: { content: unknown; sha256: string } | null) {
  if (!saved) return blockedPilot('Approve benchmark coverage on the exported task revision.');
  const approved = Approved.safeParse(saved.content);
  if (!approved.success || jcsSha256(saved.content) !== saved.sha256) return blockedPilot('The approved coverage could not be verified.');
  const coverage = approved.data;
  if (coverage.project_id !== ref.project_id || coverage.approved_record_id !== task.recordId
    || coverage.task_id !== task.taskId || task.taskId !== ref.task_id || coverage.task_revision !== task.revision
    || coverage.environment_version !== ref.environment_version || task.environmentVersion !== ref.environment_version
    || task.dataset?.alias !== ref.dataset.alias || task.dataset.version !== ref.dataset.version
    || task.datasetManifestSha256 !== ref.dataset.manifest_sha256) {
    return blockedPilot('The approved revision and environment or dataset pins do not match the verified Studio pilot evidence.');
  }
  if (coverage.bindings.cases.length !== ref.cases.length
    || ref.cases.some((entry, index) => entry.case_id !== coverage.bindings.cases[index]?.case_id)) {
    return blockedPilot('The approved case order differs from the verified Studio pilot panel.');
  }
  const cases = new Map<string, z.infer<typeof ExportCase>>();
  for (const row of Array.isArray(task.cases) ? task.cases : []) {
    const parsed = ExportCase.safeParse(row);
    if (!parsed.success) continue;
    if (cases.has(parsed.data.case_id)) return blockedPilot('The exported case references contain duplicate case IDs.');
    cases.set(parsed.data.case_id, parsed.data);
  }
  if (ref.cases.some((entry) => {
    const row = cases.get(entry.case_id);
    const fixture = row?.case_ref;
    const scriptSha256 = row?.script == null || (Array.isArray(row.script) && row.script.length === 0) ? undefined : jcsSha256(row.script);
    return scriptSha256 !== entry.script_sha256 || fixture?.case_id !== entry.fixture_case_id || fixture.dataset_alias !== ref.dataset.alias
      || fixture.dataset_version !== ref.dataset.version || fixture.sha256 !== entry.sha256;
  })) return blockedPilot('The exported case references do not match the verified Studio panel.');
  return buildBenchmarkProtocol(coverage.bindings, {
    scope: 'pilot', environment_version: ref.environment_version, studio_evidence_sha256: ref.studio_evidence_sha256,
  }, { taskId: task.taskId, revision: task.revision, coverageSha256: saved.sha256 });
}

/** RL Gym replays an exact transport id. Advance that id only after a recorded, matching blocked preparation. */
export function retryPilotExport(built: import('./rlgym-export').BuiltExport, history: {
  exportId: string; body: unknown; outcome: string; receipt: unknown;
}[]) {
  if (!built.body.pilot_protocol) return built;
  const unsigned = (body: Record<string, unknown>) => Object.fromEntries(
    Object.entries(body).filter(([key]) => key !== 'export_id' && key !== 'export_sha256'),
  );
  const payload = unsigned(built.body);
  const fingerprint = jcsSha256(payload);
  const previous = history.find((row) => row.outcome === 'received' && row.body && typeof row.body === 'object'
    && 'pilot_protocol' in row.body && jcsSha256(unsigned(row.body as Record<string, unknown>)) === fingerprint);
  if (!previous) return built;
  const receipt = z.object({ pilotPreparation: PilotPreparation }).safeParse(previous.receipt);
  if (!receipt.success) return built;
  const exportId = receipt.data.pilotPreparation.status === 'prepared' ? previous.exportId
    : `exp-${jcsSha256({ ...(hasProtectedDiagnosticReferences(payload) ? { export_id: built.exportId } : { fingerprint }), retry_after: previous.exportId }).slice(0, 16)}`;
  const body: Record<string, unknown> = { ...payload, export_id: exportId };
  const exportSha256 = jcsSha256(body);
  body.export_sha256 = exportSha256;
  return { ...built, body, exportId, exportSha256 };
}
