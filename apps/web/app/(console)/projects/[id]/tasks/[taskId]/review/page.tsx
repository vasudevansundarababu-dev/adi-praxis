import type { ForgeTaskRow, ProjectPersonDto, RubricView } from '@praxis/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ForgeTaskPage, type ForgeTaskView } from '@/components/forge/task-page';
import { CaseKeysPanel, type CaseKeysState } from '@/components/forge/case-keys-panel';
import { CaseScriptsPanel, type CaseScriptsState } from '@/components/forge/case-scripts-panel';
import { BenchmarkCoveragePanel, type BenchmarkCoverageState } from '@/components/forge/benchmark-coverage-panel';
import type { ExportState } from '@/components/projects/export-panel';
import { NoAccess } from '@/components/no-access';
import { ShortHash } from '@/components/hash';
import { apiGet, newFlowOn } from '@/lib/api';
import { taskCodes, type AssignmentReadiness } from '@/lib/forge-console';
import { TaskChecks, type TaskChecksDto } from '@praxis/shared/ui/task-checks';

type StudioCoverage = { approved: { sha256: string; content: { submitted_version?: number; coverage_rows?: string[]; dataset?: { alias: string; version: number; sha256: string } } } | null };

export const metadata: Metadata = { title: 'Task' };

/** MVP1 task page (owner, 15 Nov): every task name on the Tasks tab opens it. */
export default async function ForgeTaskReviewPage({ params }: { params: Promise<{ id: string; taskId: string }> }) {
  const { id, taskId } = await params;
  if (!(await newFlowOn()))
    return (
      <div className="card max-w-xl p-6">
        <p className="text-sm">The task page is part of the new flow, which is switched off. Review tasks from Task reviews.</p>
        <Link href={`/projects/${id}`} className="btn btn-secondary mt-4">
          Back to the project
        </Link>
      </div>
    );
  const v = await apiGet<ForgeTaskView>(`/projects/${id}/forge-tasks/${taskId}`);
  if (v.status === 403) return <NoAccess need="PMs and Admins" />;
  if (!v.data) notFound();
  const studio = v.data.studioV3;
  // I8: a Studio V4 task reads only what V4 has; the older panels do not apply.
  const legacyOff = studio || Boolean(v.data.v4);
  const [list, people, exp, rubric, checks, keys, scripts, coverage, studioCoverage] = await Promise.all([
    apiGet<{ items: ForgeTaskRow[] }>(`/projects/${id}/forge-tasks`),
    apiGet<{ items: ProjectPersonDto[]; readiness?: AssignmentReadiness }>(`/projects/${id}/people`),
    legacyOff ? null : apiGet<ExportState>(`/projects/${id}/export`),
    // The rubric's internal details (RUBRIC_RECOMMENDATIONS_ENABLED); a 404 when the flag is off shows nothing extra.
    legacyOff ? null : apiGet<RubricView>(`/projects/${id}/forge-tasks/${taskId}/rubric`),
    legacyOff ? null : apiGet<TaskChecksDto>(`/tasks/${taskId}/benchmark-checks`),
    // D-194: a job task's case keys (grader-only; the summary, and the Admin's upload).
    legacyOff ? null : apiGet<CaseKeysState>(`/projects/${id}/tasks/${taskId}/case-keys`),
    // D-198: the case scripts of a task whose dataset has the time layer (the clock and scripted outcomes; a PM may override one case).
    legacyOff ? null : apiGet<CaseScriptsState>(`/projects/${id}/tasks/${taskId}/case-scripts`),
    legacyOff ? null : apiGet<BenchmarkCoverageState>(`/projects/${id}/tasks/${taskId}/benchmark-coverage`),
    studio ? apiGet<StudioCoverage>(`/projects/${id}/tasks/${taskId}/benchmark-coverage`) : null,
  ]);
  const code = taskCodes(list.data?.items ?? []).get(taskId) ?? 'Task';
  return (
    <>
      {checks?.data && <TaskChecks data={checks.data} />}
      {keys?.data?.applies && <CaseKeysPanel projectId={id} taskId={taskId} initial={keys.data} />}
      {scripts?.data?.applies && <CaseScriptsPanel projectId={id} taskId={taskId} initial={scripts.data} />}
      {coverage?.data && <BenchmarkCoveragePanel projectId={id} taskId={taskId} initial={coverage.data} />}
      {studio && (
        <section className="card mb-4 space-y-2 p-4" aria-labelledby="task-benchmark">
          <h2 id="task-benchmark" className="text-lg font-semibold">Benchmark</h2>
          {studioCoverage?.data?.approved?.content.coverage_rows ? (
            <>
              <p className="text-sm">Approved coverage · <ShortHash value={studioCoverage.data.approved.sha256} label="coverage SHA-256" /></p>
              <ul className="list-disc pl-5 text-sm">{studioCoverage.data.approved.content.coverage_rows.map((row) => <li key={row}>{row}</li>)}</ul>
              {studioCoverage.data.approved.content.dataset && <p className="text-sm">Dataset {studioCoverage.data.approved.content.dataset.alias} · version {studioCoverage.data.approved.content.dataset.version}</p>}
            </>
          ) : <p className="text-sm">Waiting for approved coverage and a verified Studio dataset.</p>}
          <Link className="text-sm text-link hover:underline" href={`/projects/${id}?tab=benchmark`}>Spot reviews and RL Gym export receipt</Link>
        </section>
      )}
      <ForgeTaskPage code={code} view={v.data} people={people.data?.items ?? []} exportState={exp?.data ?? null} rubric={rubric?.data} assignmentReadiness={people.data?.readiness} />
    </>
  );
}
