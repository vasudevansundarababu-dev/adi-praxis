import type { ProjectDto } from '@praxis/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { RuleDetailData } from '@/components/policy/rule-detail';
import { SimpleReview } from '@/components/policy/simple-review';
import type { SimpleGroup, SimpleItem } from '@/components/policy/simple-review-logic';
import { apiGet } from '@/lib/api';

export const metadata: Metadata = { title: 'Review rules one at a time' };

/**
 * Owner, 27 Nov 2026 ("Yes, build it"): review rules one at a time. The list and the chosen rule are read on the server,
 * so every save refreshes both. Behind RULE_SIMPLE_REVIEW_ENABLED (the list endpoint answers 404 when it is off).
 */
export default async function SimpleReviewPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ rule?: string; show?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const [{ data: project }, list] = await Promise.all([apiGet<ProjectDto>(`/projects/${id}`), apiGet<{ items: SimpleItem[] }>(`/projects/${id}/policy/simple-review`)]);
  if (!project) notFound();
  const items = list.data?.items ?? [];
  const show = (['decide', 'exclude', 'approved', 'excluded'].includes(sp.show ?? '') ? sp.show : 'decide') as SimpleGroup;
  const ruleId = sp.rule === 'none' ? null : sp.rule && items.some((i) => i.ruleId === sp.rule) ? sp.rule : (items.find((i) => i.group === show)?.ruleId ?? null);
  const rule = ruleId ? (await apiGet<RuleDetailData>(`/projects/${id}/policy/rules/${ruleId}`)).data : null;
  return (
    <div>
      <Link href={`/projects/${id}/policy`} className="text-sm text-link hover:underline">
        ← Policy rules — {project.name}
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">Review rules: one at a time</h1>
      {!list.data ? (
        <p className="mt-3 text-sm text-fg-muted">This screen is turned off for this deployment. Use the review queue on the Policy page.</p>
      ) : (
        <SimpleReview projectId={id} items={items} rule={rule} />
      )}
    </div>
  );
}
