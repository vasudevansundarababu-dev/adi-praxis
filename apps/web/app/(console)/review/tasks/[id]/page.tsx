import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ReviewGraph } from '@/components/tasks/review-graph';
import { ReviewPolicySources, type ReviewPolicySourcesData } from '@/components/tasks/review-policy-sources';
import { TaskReview, type TaskReviewData } from '@/components/tasks/task-review';
import { BenchmarkCoveragePanel, type BenchmarkCoverageState } from '@/components/forge/benchmark-coverage-panel';
import { JudgeResultView } from '@/components/templates/tasks/judge-panel';
import { apiGet, getCurrentUser } from '@/lib/api';
import type { JudgeView } from '@/lib/mc/browser';

export const metadata: Metadata = { title: 'Review task' };

type TruthPage = {
  items: { case_id: string; truth: { decision: string; expected?: { check_id: string; value: unknown; applies: boolean }[] } }[];
  next_offset: number | null;
};

export default async function TaskReviewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ truthOffset?: string }> }) {
  const { id } = await params;
  const { status, data } = await apiGet<TaskReviewData>(`/review/tasks/${id}`);
  if (status === 403) {
    return (
      <div className="max-w-2xl">
        <Link href="/review/tasks" className="text-sm text-link hover:underline">← Task reviews</Link>
        <p role="alert" className="mt-4 rounded-md border border-warning p-3 text-sm">You cannot review this task: you wrote it, or you declared a conflict with its author.</p>
      </div>
    );
  }
  if (!data) notFound();
  if (data.studioV3) {
    const user = await getCurrentUser();
    const isAdmin = user?.roles.includes('ADMIN') ?? false;
    const offsetParam = Number((await searchParams).truthOffset ?? 0);
    const offset = Number.isSafeInteger(offsetParam) && offsetParam >= 0 ? offsetParam : 0;
    const result = isAdmin ? await apiGet<TruthPage>(`/tasks/${id}/truth?offset=${offset}`) : null;
    return (
      <>
        <TaskReview data={data} />
        {isAdmin && (
          <section className="mt-6 space-y-3">
            <h2 className="text-lg font-semibold">Computed case truth</h2>
            {result?.data ? (
              <>
                <ul className="card divide-y divide-line">
                  {result.data.items.map((item) => (
                    <li key={item.case_id} className="space-y-2 p-3">
                      <p className="text-sm"><strong>{item.case_id}</strong> · {item.truth.decision}</p>
                      {item.truth.expected?.some((check) => check.applies) && (
                        <dl className="grid grid-cols-[auto_1fr] gap-x-4 text-sm">
                          {item.truth.expected.filter((check) => check.applies).map((check) => (
                            <div key={check.check_id} className="contents">
                              <dt className="font-medium">{check.check_id}</dt>
                              <dd className="break-all font-mono">{JSON.stringify(check.value)}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </li>
                  ))}
                </ul>
                {result.data.next_offset !== null && <Link href={`/review/tasks/${id}?truthOffset=${result.data.next_offset}`} className="text-sm text-link hover:underline">Next cases</Link>}
              </>
            ) : <p className="text-sm text-fg-muted">Verified truth is unavailable for this task.</p>}
          </section>
        )}
      </>
    );
  }
  // Studio tasks only: the post-commit LLM judge result (Admin only; the API refuses everyone else).
  const [judge, sources, coverage] = await Promise.all([
    apiGet<{ judge: JudgeView | null }>(`/review/tasks/${id}/judge`),
    apiGet<ReviewPolicySourcesData>(`/review/tasks/${id}/policy-sources`),
    data.taskType === 'AUTHORING' ? apiGet<BenchmarkCoverageState>(`/projects/${data.project.id}/tasks/${id}/benchmark-coverage`) : null,
  ]);
  return (
    <>
      {coverage?.data && <BenchmarkCoveragePanel projectId={data.project.id} taskId={id} initial={coverage.data} />}
      <TaskReview data={data} />
      {!!data.output?.workflowGraph && <ReviewGraph graph={data.output.workflowGraph} />}
      {sources.data && <ReviewPolicySources d={sources.data} />}
      {judge.data?.judge && (
        <section className="mt-6">
          <h2 className="mb-2 text-lg font-semibold">LLM judge</h2>
          <JudgeResultView judge={judge.data.judge} />
        </section>
      )}
    </>
  );
}
