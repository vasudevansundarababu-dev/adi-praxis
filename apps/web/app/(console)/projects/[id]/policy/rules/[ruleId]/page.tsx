import type { ProjectDto } from '@praxis/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { FocusOnLoad } from '@/components/policy/focus-on-load';
import { LibraryDetailsEditor } from '@/components/policy/library-details';
import { RuleDetail, type RuleDetailData } from '@/components/policy/rule-detail';
import { backHref } from '@/components/policy/back-link';
import { apiGet } from '@/lib/api';

export const metadata: Metadata = { title: 'Policy rule' };

/** Rule page (PRD PR-M07): opened from the rule name in the Policy rules table. */
export default async function PolicyRulePage({ params, searchParams }: { params: Promise<{ id: string; ruleId: string }>; searchParams?: Promise<{ from?: string }> }) {
  const { id, ruleId } = await params;
  // Owner, 27 Nov 2026: back to exactly where the reviewer came from (filter, search, page and this rule).
  const back = backHref(id, (await searchParams)?.from);
  // D-173: the project's confirmed regulations, for the rule's "Implements regulation".
  const [{ data: project }, { data: rule }, { data: regs }] = await Promise.all([apiGet<ProjectDto>(`/projects/${id}`), apiGet<RuleDetailData>(`/projects/${id}/policy/rules/${ruleId}`), apiGet<{ regulations: { regulationId: string; title: string }[] }>(`/projects/${id}/setup/regulations`)]);
  if (!project || !rule) notFound();
  return (
    <div>
      {back && (
        <Link href={back} className="btn btn-secondary mb-2 inline-block" data-back>
          ← Back to review
        </Link>
      )}
      <Link href={`/projects/${id}/policy`} className={`text-sm text-link hover:underline ${back ? 'ml-3' : ''}`}>
        ← Policy rules — {project.name}
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">{rule.body.title}</h1>
      <p className="font-mono text-sm text-fg-muted">{rule.ruleKey}</p>
      <RuleDetail projectId={id} d={rule} />
      {/* D-094: the KYC Judgment layout places Library details itself. */}
      {rule.approvalRoute !== 'review_queue' && <LibraryDetailsEditor projectId={id} ruleId={rule.ruleId} contentHash={rule.contentHash} body={rule.body} approved={rule.state === 'REVIEWED'} regulations={regs?.regulations ?? []} />}
      <FocusOnLoad />
    </div>
  );
}
