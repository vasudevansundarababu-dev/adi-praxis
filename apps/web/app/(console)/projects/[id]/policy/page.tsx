import { POLICY_TAB_HELP, policyHelpSections, type PolicyTabKey, type ProjectDto } from '@praxis/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { Documents, Extraction, PolicyWorkspace, Publish, type DocumentsData, type ExtractionData, type PreviewData, type RuleRow } from '@/components/policy/policy-workspace';
import { AddRuleByHand } from '@/components/policy/add-rule';
import { latestVersions } from '@/components/policy/add-rule-logic';
import { DocumentDetailsList, ExportLibraryButton, ExportList, LibrarySetupPanel, LoadCatalogButton, type LibraryDocument, type LibraryExportRow } from '@/components/policy/library-setup';
import { AiPreparation, ReviewQueuePanel, type QueueData } from '@/components/policy/review-queue';
import { RuleCheckPanel } from '@/components/policy/rule-check-panel';
import { PolicyTabs } from '@/components/policy/policy-tabs';
import { SetupChecklist, checklistSteps } from '@/components/policy/setup-checklist';
import { FactsTable } from '@/components/policy/facts-table';
import type { FactsData } from '@/components/policy/facts-logic';
import { apiGet, getCurrentUser } from '@/lib/api';

export const metadata: Metadata = { title: 'Policy rules' };

/**
 * The project's Policy page. A policy-library project (KYC Judgment; D-090–D-092, owner 26 Nov 2026) opens with the
 * setup checklist (Documents → Facts → AI suggestions → Review → Export) and approves rules in the review queue only;
 * the annotation table (Mandatory marking / Applies when / Why / Apply to project) is not shown there. Every other
 * project keeps the page as it was.
 */
export default async function ProjectPolicyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const sp = (await searchParams) ?? {};
  const initialFact = typeof sp.fact === 'string' ? sp.fact : '';
  const { data: project } = await apiGet<ProjectDto>(`/projects/${id}`);
  if (!project) notFound();
  if (project.studioV4) redirect(`/projects/${id}?tab=setup`);
  const [docs, extraction, rules, preview, user, queue, catalog, exportsList, enrichment, factList] = await Promise.all([
    apiGet<DocumentsData>(`/projects/${id}/policy/documents`),
    apiGet<ExtractionData>(`/projects/${id}/policy/extraction`),
    apiGet<{ items: RuleRow[] }>(`/projects/${id}/policy/rules`),
    apiGet<PreviewData>(`/projects/${id}/policy/rule-set/preview`),
    getCurrentUser(),
    apiGet<QueueData>(`/projects/${id}/policy/review-queue`),
    apiGet<{ catalog: { catalog_id?: string; facts?: unknown[] } | null; version: number | null }>(`/projects/${id}/policy/fact-catalog`),
    apiGet<{ items: LibraryExportRow[] }>(`/projects/${id}/policy/library-exports`),
    apiGet<{ status: string; message?: string; result?: Record<string, unknown> }>(`/projects/${id}/policy/enrichment`),
    apiGet<FactsData>(`/projects/${id}/policy/facts`),
  ]);
  const isAdmin = user?.roles.includes('ADMIN') ?? false;
  const documents = docs.data ?? { maxPages: 20, items: [] };
  const libraryDocs = documents.items as unknown as LibraryDocument[];
  const cat = { version: catalog.data?.version ?? null, catalogId: catalog.data?.catalog?.catalog_id ?? null, facts: catalog.data?.catalog?.facts?.length ?? 0 };
  const exportsRows = exportsList.data?.items ?? [];
  const header = (
    <>
      <Link href={`/projects/${id}`} className="text-sm text-link hover:underline">
        ← {project.name}
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">Policy rules</h1>
    </>
  );

  if (queue.data?.approvalRoute !== 'review_queue') {
    return (
      <div>
        {header}
        <p className="mt-1 max-w-3xl text-sm text-fg-muted">
          Add the project’s policy documents, extract candidate rules, review each rule against its source, then publish one rule set. Every task in this project inherits the published set. Extraction suggests; only a person marks a rule Reviewed.
        </p>
        <p className="mt-2 text-sm">
          <Link href="/review/policy-proposals" className="text-link hover:underline">Documents proposed by SMEs</Link> appear here once an Expert or you accept them.
        </p>
        <PolicyWorkspace projectId={id} isAdmin={isAdmin} documents={documents} extraction={extraction.data} rules={rules.data?.items ?? []} preview={preview.data} />
        <ReviewQueuePanel projectId={id} initial={queue.data} enrichment={enrichment.data as never} />
        <LibrarySetupPanel projectId={id} documents={libraryDocs} catalog={cat} exports={exportsRows} />
      </div>
    );
  }

  const q = queue.data;
  const drafts = q.items.length;
  const steps = checklistSteps({
    documents: libraryDocs,
    catalog: cat,
    drafts,
    draftsWithLibrary: q.items.filter((r) => !r.flags.some((f) => f.code === 'library_incomplete')).length,
    enrichment: enrichment.data ?? null,
    counts: q.counts ?? { rules: drafts, approved: 0, excluded: 0 },
    ready: q.items.filter((r) => r.flags.length === 0).length,
    exports: exportsRows,
  });
  // D-199 (owner's tab design, 29 Nov 2026): five tabs; the selected one is in the URL (?tab=). Without one, a link into
  // the review queue opens Review rules, and otherwise the page opens on the checklist's next step.
  const TAB_KEYS: PolicyTabKey[] = ['documents', 'extract', 'facts', 'review', 'export'];
  const asked = typeof sp.tab === 'string' && (TAB_KEYS as string[]).includes(sp.tab) ? (sp.tab as PolicyTabKey) : null;
  const toReview = !!(initialFact || sp.qf || sp.queuePage || sp.hl);
  const next = steps.find((s) => !s.done)?.key;
  const STEP_TAB: Record<string, PolicyTabKey> = { documents: 'documents', facts: 'facts', ai: 'extract', review: 'review', export: 'export' };
  const initialTab: PolicyTabKey = asked ?? (toReview ? 'review' : next ? STEP_TAB[next]! : 'export');
  const receipts = (extraction.data?.batches ?? []).reduce((n, b) => n + b.jobs.length, 0);
  const latest = exportsRows[0] ?? null;
  const help = (k: PolicyTabKey) => (
    <p className="mt-6 max-w-3xl border-t border-line pt-3 text-sm text-fg-muted" data-tab-help={k}>
      <strong>Help:</strong> {POLICY_TAB_HELP[k]}
    </p>
  );
  const tabs = [
    {
      key: 'documents',
      label: 'Documents',
      badge: String(libraryDocs.length),
      content: (
        <section id="documents" aria-labelledby="docs-step-h" className="space-y-4">
          <h2 id="docs-step-h" className="sr-only">
            Documents
          </h2>
          <p className="max-w-3xl text-sm text-fg-muted">The regulations and bank rules the library is built from. Each rule links back to its document.</p>
          <Documents projectId={id} data={documents} />
          <div className="card p-4">
            <h3 className="font-semibold">Document details</h3>
            <p className="text-sm text-fg-muted">Kind, jurisdiction (ISO, for example US or US-CA), where an official text came from, and the date each document is in force from. Rules without their own date take their document’s date. You can change these at any time.</p>
            <DocumentDetailsList projectId={id} documents={libraryDocs} />
          </div>
          {help('documents')}
        </section>
      ),
    },
    {
      key: 'extract',
      label: 'Extract candidates',
      badge: receipts ? `${receipts} run${receipts === 1 ? '' : 's'}` : undefined,
      content: (
        <section id="extraction" aria-labelledby="extract-step-h" className="space-y-4">
          <h2 id="extract-step-h" className="sr-only">
            Extract candidates
          </h2>
          <p className="max-w-3xl text-sm text-fg-muted">The AI reads each document and drafts rule candidates. Every candidate keeps the exact words it came from. Nothing is approved here.</p>
          <Extraction projectId={id} isAdmin={isAdmin} data={extraction.data} documents={documents} />
          <AddRuleByHand projectId={id} documents={latestVersions(documents.items)} />
          <div className="card p-4 text-sm">
            <h3 className="font-semibold">AI preparation</h3>
            <p className="text-fg-muted">Before you review, the AI fills in what it can for the drafts. You still decide every rule in Review rules.</p>
            <AiPreparation projectId={id} documents={libraryDocs.map((d) => ({ id: d.id, title: d.title }))} initialRun={enrichment.data as never} />
          </div>
          {help('extract')}
        </section>
      ),
    },
    {
      key: 'facts',
      label: 'Facts',
      badge: cat.version ? String(factList.data?.items.length ?? cat.facts) : undefined,
      content: (
        <section id="facts" aria-labelledby="facts-step-h" className="card p-4 text-sm">
          <h2 id="facts-step-h" className="text-lg font-semibold">
            Facts
          </h2>
          {cat.version ? (
            <>
              <p>
                Fact catalog <span className="font-mono">{cat.catalogId ?? 'project'}</span>, version {cat.version}: {cat.facts} facts. Conditions are written over these facts.
              </p>
              <details className="mt-2" open>
                <summary className="cursor-pointer text-link">See the fact list ({factList.data?.items.length ?? cat.facts})</summary>
                <p className="mt-2 text-fg-muted">A fact is something known about a case, such as the customer’s product or citizenship. A rule’s condition (when it applies) is written over these variables. Read-only: the facts come from the environment’s catalog.</p>
                <div className="mt-2">
                  <FactsTable projectId={id} rows={factList.data?.items ?? []} />
                </div>
              </details>
            </>
          ) : (
            <>
              <p>No fact catalog yet, so conditions can’t be checked. Load the facts the environment knows about cases.</p>
              <div className="mt-2">
                <LoadCatalogButton projectId={id} primary />
              </div>
            </>
          )}
          {help('facts')}
        </section>
      ),
    },
    {
      key: 'review',
      label: 'Review rules',
      badge: `${drafts} left`,
      content: (
        <div>
          {/* Owner, 27 Nov 2026: the simple one-rule review screen. */}
          <p>
            <Link href={`/projects/${id}/policy/review`} className="btn btn-primary" data-simple-review-link>
              Review rules one at a time
            </Link>{' '}
            <span className="text-sm text-fg-muted">The simple way: one rule, the document beside it, and three buttons.</span>
          </p>
          {/* E-012 §3.4: the rule check (the system fixes, the PM's list, the batched questions). */}
          <RuleCheckPanel projectId={id} />
          <ReviewQueuePanel projectId={id} initial={q} enrichment={enrichment.data as never} initialFact={initialFact} showAiSuggestions={false} />
          {help('review')}
        </div>
      ),
    },
    {
      key: 'export',
      label: 'Export & publish',
      badge: latest ? `revision ${latest.revision}` : 'no revision yet',
      content: (
        <div className="space-y-6">
          <section id="export" aria-labelledby="export-step-h" className="card p-4 text-sm">
            <h2 id="export-step-h" className="text-lg font-semibold">
              Publish library revision
            </h2>
            <p className="text-fg-muted">
              Freezes the approved rules as the next library revision (the C1 file the benchmark serves: every approved rule, with its versions), so Studio can pull it. Nothing changes for runs until the
              revision is approved for runs in Studio. If something is missing, it is listed and nothing is published. PM or Admin.
            </p>
            <div className="mt-2">
              <ExportLibraryButton projectId={id} />
            </div>
            <ExportList projectId={id} exports={exportsRows} />
          </section>
          <div id="publish">
            <Publish projectId={id} preview={preview.data} />
          </div>
          {help('export')}
        </div>
      ),
    },
  ];
  return (
    <div>
      {header}
      <p className="mt-1 max-w-3xl text-sm text-fg-muted">
        Build this project’s policy library: describe each document, load the facts, let the AI suggest the details, review and confirm each rule against its source, then export. AI suggests; only you approve a rule, in the review queue.
      </p>
      <SetupChecklist steps={steps} />
      <PolicyTabs tabs={tabs} initial={initialTab} />
      <details id="policy-help" className="card mt-6 p-4 text-sm">
        <summary className="cursor-pointer text-lg font-semibold">How this page works</summary>
        <p className="mt-1 text-fg-muted">The same help the Support Bot answers from.</p>
        <dl className="mt-2 space-y-2">
          {policyHelpSections().map((h) => (
            <div key={h.heading}>
              <dt className="text-xs font-semibold uppercase tracking-wide">{h.heading}</dt>
              <dd className="text-fg-muted">{h.body}</dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
