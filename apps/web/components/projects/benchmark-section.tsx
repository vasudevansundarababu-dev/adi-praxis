import { apiGet } from '@/lib/api';
import { CoveragePanel, HeldTasksPanel } from './clause-panels';
import { EdgeOutcomesPanel, OutcomeTimeReport, type EdgeOutcomesState, type TimeRow } from './edge-outcomes-panel';
import { BenchmarkReviewPanel, RlGymExportPanel, SmeNeedsPanel, type NeedRow, type ReviewBatch, type RlGymExportState } from './rlgym-panel';
import { SpotReviewPanel, type SpotReviewState } from './spot-review-panel';
import { ExportTargetPanel, type ExportTargetState } from './export-target-panel';
import { EdgeCaseRequestsPanel, type EdgeCaseRequestRow } from './edge-case-requests-panel';

type ArchivedReview = { id: string; runId: string; taskId: string; status: string; verdict: string | null; receivedAt: string };

/** Project → Benchmark: RL Gym export, SME needs and Benchmark review, each loaded from its own route. */
export async function BenchmarkSection({ projectId, studioV3 = false }: { projectId: string; studioV3?: boolean }) {
  const [exp, needs, reviews, outcomes, time, target, ecr, archive] = await Promise.all([
    apiGet<RlGymExportState>(`/projects/${projectId}/rlgym-export`),
    studioV3 ? null : apiGet<{ items: NeedRow[]; studioConnected: boolean }>(`/projects/${projectId}/needs`),
    apiGet<{ items: ReviewBatch[]; connected: boolean; canDecide?: boolean }>(`/projects/${projectId}/run-reviews`),
    apiGet<EdgeOutcomesState | SpotReviewState>(`/projects/${projectId}/edge-outcomes`),
    studioV3 ? null : apiGet<{ rows: TimeRow[] }>(`/projects/${projectId}/edge-outcomes/time`),
    apiGet<ExportTargetState>(`/projects/${projectId}/export-target`),
    studioV3 ? null : apiGet<{ items: EdgeCaseRequestRow[]; connected: boolean }>(`/projects/${projectId}/edge-case-requests`),
    apiGet<{ items: ArchivedReview[] }>(`/projects/${projectId}/benchmark-reviews/archived`),
  ]);
  return (
    <div className="space-y-6" aria-label="Benchmark">
      {target.data && <ExportTargetPanel projectId={projectId} state={target.data} />}
      {exp.data && <RlGymExportPanel projectId={projectId} initial={exp.data} />}
      {exp.data && <HeldTasksPanel projectId={projectId} held={exp.data.tasks.filter((t) => t.waitingFor).map((t) => ({ taskId: t.taskId, title: t.title, waitingFor: t.waitingFor! }))} />}
      {!studioV3 && <CoveragePanel projectId={projectId} />}
      {outcomes.data && ('mode' in outcomes.data
        ? <SpotReviewPanel state={outcomes.data} />
        : <EdgeOutcomesPanel projectId={projectId} state={outcomes.data} />)}
      {time?.data && <OutcomeTimeReport rows={time.data.rows} />}
      {ecr?.data && <EdgeCaseRequestsPanel projectId={projectId} items={ecr.data.items} connected={ecr.data.connected} />}
      {needs?.data && <SmeNeedsPanel projectId={projectId} needs={needs.data.items} studioConnected={needs.data.studioConnected} />}
      {reviews.data && <BenchmarkReviewPanel projectId={projectId} batches={reviews.data.items} connected={reviews.data.connected} canDecide={reviews.data.canDecide ?? true} />}
      {!!archive.data?.items.length && (
        <section aria-labelledby="archived-benchmark-reviews" className="rounded-md border border-line p-4">
          <h2 id="archived-benchmark-reviews" className="text-lg font-semibold">Archived RL Gym reviews</h2>
          <table className="mt-2 w-full text-left text-sm">
            <thead><tr><th scope="col">Run</th><th scope="col">Task</th><th scope="col">Status</th><th scope="col">Verdict</th></tr></thead>
            <tbody>{archive.data.items.map((item) => (
              <tr key={item.id} className="border-t border-line">
                <td className="py-2">{item.runId}</td><td>{item.taskId}</td><td>{item.status.replaceAll('_', ' ').toLowerCase()}</td>
                <td>{item.verdict ? item.verdict.replaceAll('_', ' ').toLowerCase() : 'No archived verdict'}</td>
              </tr>
            ))}</tbody>
          </table>
        </section>
      )}
    </div>
  );
}
