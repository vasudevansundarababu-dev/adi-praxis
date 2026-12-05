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
import { apiGet, newFlowOn } from '@/lib/api';
import { taskCodes } from '@/lib/forge-console';
import { TaskChecks, type TaskChecksDto } from '@praxis/shared/ui/task-checks';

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
  const [v, list, people, exp, rubric, checks, keys, scripts, coverage] = await Promise.all([
    apiGet<ForgeTaskView>(`/projects/${id}/forge-tasks/${taskId}`),
    apiGet<{ items: ForgeTaskRow[] }>(`/projects/${id}/forge-tasks`),
    apiGet<{ items: ProjectPersonDto[] }>(`/projects/${id}/people`),
    apiGet<ExportState>(`/projects/${id}/export`),
    // The rubric's internal details (RUBRIC_RECOMMENDATIONS_ENABLED); a 404 when the flag is off shows nothing extra.
    apiGet<RubricView>(`/projects/${id}/forge-tasks/${taskId}/rubric`),
    apiGet<TaskChecksDto>(`/tasks/${taskId}/benchmark-checks`),
    // D-194: a job task's case keys (grader-only; the summary, and the Admin's upload).
    apiGet<CaseKeysState>(`/projects/${id}/tasks/${taskId}/case-keys`),
    // D-198: the case scripts of a task whose dataset has the time layer (the clock and scripted outcomes; a PM may override one case).
    apiGet<CaseScriptsState>(`/projects/${id}/tasks/${taskId}/case-scripts`),
    apiGet<BenchmarkCoverageState>(`/projects/${id}/tasks/${taskId}/benchmark-coverage`),
  ]);
  if (v.status === 403) return <NoAccess need="PMs and Admins" />;
  if (!v.data) notFound();
  const code = taskCodes(list.data?.items ?? []).get(taskId) ?? 'Task';
  return (
    <>
      {checks.data && <TaskChecks data={checks.data} />}
      {keys.data?.applies && <CaseKeysPanel projectId={id} taskId={taskId} initial={keys.data} />}
      {scripts.data?.applies && <CaseScriptsPanel projectId={id} taskId={taskId} initial={scripts.data} />}
      {coverage.data && <BenchmarkCoveragePanel projectId={id} taskId={taskId} initial={coverage.data} />}
      <ForgeTaskPage code={code} view={v.data} people={people.data?.items ?? []} exportState={exp.data} rubric={rubric.data} />
    </>
  );
}
