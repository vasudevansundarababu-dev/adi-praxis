import { ProjectDemographicsEditor } from '@/components/projects/project-demographics';
import Link from 'next/link';
import { V4ProjectSetup, type V4SetupView } from '@/components/projects/setup/v4-project-setup';
import { V4SetupBrief, type SetupBriefView } from '@/components/projects/setup/v4-setup-brief';
import { ToolRequestsPanel, type ToolRequestsState } from '@/components/projects/tool-requests';
import type { SendBack } from '@/components/projects/setup/v4-setup-brief';
import { V4ScreenWording, type WordingView } from '@/components/projects/setup/v4-screen-wording';
import { Message } from '@praxis/screen-parts';
import type { BatchSummaryDto, NeedDto, DemographicAttributeDto, ForgeTaskRow, JobDescriptionDto, ProjectDto, ProjectDemographicsView, ProjectPersonDto, StudioProjectPin } from '@praxis/shared';
import { ForgeDashboardTab, type DashboardNumbers } from '@/components/forge/dashboard-tab';
import { V4People } from '@/components/forge/v4-assignment';
import { ForgePeopleTab, type WithoutTask } from '@/components/forge/people-tab';
import { ForgeProjectShell } from '@/components/forge/project-shell';
import { ForgeTasksTab } from '@/components/forge/tasks-tab';
import { BenchmarkBatchList } from '@/components/forge/benchmark-review';
import { SmeNeedsTab } from '@/components/forge/sme-needs';
import { ExportPanel as LegacyExportPanel, type ExportState as LegacyExportState } from '@/components/projects/legacy-export-panel';
import { BenchmarkSection } from '@/components/projects/benchmark-section';
import { BenchmarkReviewPanel, type ReviewBatch } from '@/components/projects/rlgym-panel';
import { V4Export, type V4ExportState } from '@/components/projects/v4-export';
import { ApprovedClausesPanel, DispositionsPanel, QualityPanel, type ClauseRow, type QualityRun } from '@/components/projects/clause-panels';
import { PolicyWorkspace, type DocumentsData, type ExtractionData, type PreviewData, type RuleRow } from '@/components/policy/policy-workspace';
import type { ExportState } from '@/components/projects/export-panel';
import { TemplateMovePanel, type TemplateMoveState } from '@/components/projects/template-move-panel';
import { StudioProjectSetup, type LibraryRevision, type ReviewedRequirements, type SavedValues } from '@/components/projects/setup/studio-values';
import { ProjectSetupTab, type SetupData } from '@/components/projects/setup/setup-tab';
import type { SearchParams } from '@/components/pager';
import { apiGet, getCurrentUser } from '@/lib/api';
import { benchmarkTabCount, type WaitingBatch } from '@/lib/benchmark-waiting';
import { policiesTabRedirect, smesOf, type AssignmentReadiness, type ProjectTab, type ReviewRoute } from '@/lib/forge-console';
import { redirect } from 'next/navigation';

type People = { reviewRoute: ReviewRoute; requiredWorkers: number | null; items: ProjectPersonDto[]; withoutTask?: WithoutTask; readiness?: AssignmentReadiness };

/** The MVP1 project page: header and tabs Dashboard, Resource assignments, Tasks, Policies, Benchmark review, SME needs (`?tab=`). */
export async function ForgeProjectPage({ project, tab, searchParams = {}, canDelete = false }: { project: ProjectDto; tab: ProjectTab; searchParams?: SearchParams; canDelete?: boolean }) {
  const id = project.id;
  const [peopleRes, tasksRes, setsRes, waitingRes, setupRes] = await Promise.all([
    apiGet<People>(`/projects/${id}/people`),
    apiGet<{ reviewRoute: ReviewRoute; items: ForgeTaskRow[] }>(`/projects/${id}/forge-tasks`),
    apiGet<{ items: { version: number; ruleCount: number }[] }>(`/projects/${id}/policy/rule-sets`),
    apiGet<{ items: WaitingBatch[] }>('/run-reviews/waiting'),
    apiGet<SetupData | { model: 'v1' } | V4SetupView>(`/projects/${id}/setup`),
  ]);
  // E-021: a template whose form declares sections by kind gives the project a Setup tab (sections and readiness).
  const setup = setupRes.data?.model === 'v2' ? (setupRes.data as SetupData) : null;
  const people = peopleRes.data?.items ?? [];
  const tasks = tasksRes.data?.items ?? [];
  const reviewRoute: ReviewRoute = peopleRes.data?.reviewRoute ?? tasksRes.data?.reviewRoute ?? project.reviewRoute ?? 'SME_PM';
  const requiredWorkers = peopleRes.data?.requiredWorkers ?? project.requiredWorkers ?? null;
  const ruleSet = setsRes.data?.items[0] ?? null;
  const counts = { people: `${smesOf(people).length} / ${requiredWorkers ?? '—'}`, tasks: String(tasks.length), policies: ruleSet ? `${ruleSet.ruleCount} rules` : undefined, benchmark: benchmarkTabCount(waitingRes.data?.items ?? [], id), ...(project.studioV4 ? { setup: '' } : project.template ? { setup: project.values?.state ?? 'missing' } : setup ? { setup: `${setup.sections.filter((s) => s.done).length}/${setup.sections.length}` } : {}) };
  const failed = !peopleRes.data || !tasksRes.data;

  // 20 Dec 2026: the RL Gym sent Setup back; shown on every tab of the project until a confirmed Setup answers it.
  const openBacks = project.studioV4 ? ((await apiGet<{ sendBacks: SendBack[] }>(`/projects/${id}/setup/send-backs`)).data?.sendBacks ?? []).filter((b) => b.status === 'OPEN') : [];
  const sendBackBanner = openBacks.length > 0 && tab !== 'setup'
    ? <div className="mb-4"><Message kind="warning" title={`The RL Gym sent Setup back (${openBacks.length}).`}>{openBacks[0]!.requestedBy}: {openBacks[0]!.reason} <Link className="underline" href={`/projects/${id}?tab=setup`}>Open Setup</Link></Message></div>
    : null;
  let body: React.ReactNode;
  if (project.studioV4 && tab === 'policies') redirect(`/projects/${id}?tab=setup`);
  if (tab === 'wording' && project.studioV4) {
    const screen = searchParams.screen === 'project_setup' ? 'project_setup' : 'sme_task';
    const wording = await apiGet<WordingView>(`/projects/${id}/screen-wording/${screen}`);
    body = <section className="grid gap-4">
      <h2 className="text-lg font-semibold">Screen wording</h2>
      <nav aria-label="Screens" className="flex gap-3">
        <Link className="btn btn-secondary" aria-current={screen === 'sme_task' ? 'page' : undefined} href={`/projects/${id}?tab=wording`}>SME task</Link>
        <Link className="btn btn-secondary" aria-current={screen === 'project_setup' ? 'page' : undefined} href={`/projects/${id}?tab=wording&screen=project_setup`}>Project Setup</Link>
      </nav>
      {wording.data ? <V4ScreenWording key={screen} id={id} view={wording.data} /> : <Message kind="error" title="Screen wording could not be loaded." />}
    </section>;
  } else if (tab === 'setup' && project.studioV4 && searchParams.entries === '1') {
    // The earlier per-need entries, kept readable for projects set up before 20 Dec 2026.
    body = setupRes.data?.model === 'v4'
      ? <V4ProjectSetup key={setupRes.data.templateId} id={id} view={setupRes.data} />
      : <Message kind="error" title="Project Setup could not be loaded. Reload this page to try again." />;
  } else if (tab === 'setup' && project.studioV4) {
    // 20 Dec 2026: the new Project Setup (documents, library, steps, routing, accepted documents, confirm).
    const [brief, me] = await Promise.all([apiGet<SetupBriefView>(`/projects/${id}/setup/brief`), getCurrentUser()]);
    body = brief.data
      ? <>
        <V4SetupBrief key={`${brief.data.revision}`} id={id} view={brief.data} isAdmin={me?.roles.includes('ADMIN') ?? false} />
        {setupRes.data?.model === 'v4' && setupRes.data.confirmed && <p className="mt-4 text-sm"><Link className="underline" href={`/projects/${id}?tab=setup&entries=1`}>Earlier setup entries</Link></p>}
      </>
      : <Message kind="error" title="Project Setup could not be loaded. Reload this page to try again." />;
  } else if (tab === 'setup' && project.template) {
    const [values, requirements, policy, moves, me] = await Promise.all([
      apiGet<SavedValues>(`/projects/${id}/setup/values`),
      apiGet<{ bundle_sha256: string; requirements: ReviewedRequirements }>(`/projects/${id}/setup/value-requirements`),
      apiGet<{ items: LibraryRevision[] }>(`/projects/${id}/policy/library-exports`),
      apiGet<{ targets: StudioProjectPin[] }>(`/projects/${id}/setup/move`),
      getCurrentUser(),
    ]);
    body = <StudioProjectSetup
      key={`${project.template.bundle_sha256}:${values.data?.revision ?? 0}`}
      project={{ ...project, template: project.template }} saved={values.data}
      requirements={requirements.data?.bundle_sha256 === project.template.bundle_sha256 ? requirements.data.requirements : null}
      library={policy.data?.items[0] ?? null} targets={moves.data?.targets ?? []} isAdmin={me?.roles.includes('ADMIN') ?? false}
    />;
  } else if (tab === 'setup') {
    const section = typeof searchParams.section === 'string' ? searchParams.section : undefined;
    body = setup ? <ProjectSetupTab projectId={id} setup={setup} section={section} /> : <p className="card p-4 text-sm text-fg-muted">This project’s template has the fixed S1–S8 form, so it has no setup sections. Its policies are on the Policies tab.</p>;
  } else if (tab === 'people') {
    body = project.studioV4
      ? peopleRes.data?.readiness
        ? <V4People projectId={id} readiness={peopleRes.data.readiness} people={people} tasks={tasks} withoutTask={peopleRes.data.withoutTask} />
        : <Message kind="error" title="Resource assignments could not be loaded. Reload this page to try again." />
      : <ForgePeopleTab projectId={id} reviewRoute={reviewRoute} requiredWorkers={requiredWorkers} people={people} tasks={tasks} withoutTask={peopleRes.data?.withoutTask} searchParams={searchParams} />;
  } else if (tab === 'tasks') {
    const [legacy, v4, toolRequests] = await Promise.all([
      project.studioV4 || project.template ? null : apiGet<ExportState>(`/projects/${id}/export`),
      project.studioV4 ? apiGet<V4ExportState>(`/projects/${id}/v4-export`) : null,
      project.studioV4 ? apiGet<ToolRequestsState>(`/projects/${id}/tool-requests`) : null,
    ]);
    body = <>
      {toolRequests?.data && <ToolRequestsPanel projectId={id} state={toolRequests.data} />}
      <ForgeTasksTab projectId={id} tasks={tasks} people={people} exportState={legacy?.data ?? null} assignmentReadiness={peopleRes.data?.readiness} />
      {v4 && <div className="mt-6">{v4.data ? <V4Export projectId={id} state={v4.data} /> : <Message kind="error" title="The export could not be loaded." />}</div>}
    </>;
  } else if (tab === 'benchmark') {
    if (project.studioV4) {
      // 20 Dec 2026: the RL Gym's SME review batches (judge disagreements included) are reviewed here too, by the SME the
      // PM or Admin assigns, as on every other project. The existing panel; nothing new.
      const [v4, reviews] = await Promise.all([
        apiGet<V4ExportState>(`/projects/${id}/v4-export`),
        apiGet<{ items: ReviewBatch[]; connected: boolean; canDecide?: boolean }>(`/projects/${id}/run-reviews`),
      ]);
      body = <>
        {v4.data ? <V4Export projectId={id} state={v4.data} /> : <Message kind="error" title="The export could not be loaded." />}
        {reviews.data && reviews.data.items.length > 0 && <div className="mt-6"><BenchmarkReviewPanel projectId={id} batches={reviews.data.items} connected={reviews.data.connected} canDecide={reviews.data.canDecide ?? true} /></div>}
      </>;
    } else body = <BenchmarkSection projectId={id} studioV3={!!project.template} />;
  } else if (tab === 'legacy-benchmark') {
    const [reviews, legacyExport] = await Promise.all([
      apiGet<{ items: BatchSummaryDto[]; connected: boolean }>(`/projects/${id}/benchmark-reviews`),
      apiGet<LegacyExportState>(`/legacy/projects/${id}/export`),
    ]);
    body = <>
      {legacyExport.data && <LegacyExportPanel projectId={id} initial={legacyExport.data} newFlow />}
      <BenchmarkBatchList projectId={id} items={reviews.data?.items ?? []} connected={reviews.data?.connected ?? false} />
    </>;
  } else if (tab === 'needs') {
    const { data } = await apiGet<{ items: NeedDto[]; connected: boolean }>(`/legacy/projects/${id}/needs`);
    body = <SmeNeedsTab projectId={id} initial={data?.items ?? []} connected={data?.connected ?? false} />;
  } else if (tab === 'policies') {
    // A KYC Judgment project's policies live on the Policy page (checklist and review queue; D-090), not in this tab.
    const route = await apiGet<{ approvalRoute?: string }>(`/projects/${id}/policy/review-queue`);
    const to = policiesTabRedirect(id, route.data?.approvalRoute);
    if (to) redirect(to);
    const [docs, extraction, rules, preview, user, clauses, factCatalog, quality] = await Promise.all([
      apiGet<DocumentsData>(`/projects/${id}/policy/documents`),
      apiGet<ExtractionData>(`/projects/${id}/policy/extraction`),
      apiGet<{ items: RuleRow[] }>(`/projects/${id}/policy/rules`),
      apiGet<PreviewData>(`/projects/${id}/policy/rule-set/preview`),
      getCurrentUser(),
      apiGet<{ items: ClauseRow[] }>(`/projects/${id}/policy/clauses`),
      apiGet<{ catalog: unknown; version: number | null }>(`/projects/${id}/policy/fact-catalog`),
      apiGet<{ referenceSets: { id: string; documentVersionId: string; version: number; labels: number }[]; runs: QualityRun[] }>(`/projects/${id}/policy/quality`),
    ]);
    body = (
      <section aria-label="Policies">
        <p className="mb-4 max-w-3xl text-sm text-fg-muted">
          Add the project’s policy documents, extract candidate rules, review each rule against its source, then publish one rule set. Every task in this project inherits the published set. Extraction suggests; only a person marks a rule Reviewed.
        </p>
        <PolicyWorkspace
          projectId={id}
          isAdmin={user?.roles.includes('ADMIN') ?? false}
          documents={docs.data ?? { maxPages: 20, items: [] }}
          extraction={extraction.data}
          rules={rules.data?.items ?? []}
          preview={preview.data}
        />
        <DispositionsPanel projectId={id} />
        {clauses.data && <ApprovedClausesPanel projectId={id} clauses={clauses.data.items} catalog={factCatalog.data ?? { version: null, catalog: null }} />}
        {quality.data && <QualityPanel projectId={id} documents={(docs.data?.items ?? []).flatMap((d) => d.versions.map((v) => ({ versionId: v.id, label: `${d.title} v${v.version}` })))} runs={quality.data.runs} sets={quality.data.referenceSets} />}
      </section>
    );
  } else {
    const [dash, exp, a, j, me, demographics] = await Promise.all([
      apiGet<DashboardNumbers>(`/projects/${id}/dashboard`),
      project.template ? null : apiGet<ExportState>(`/projects/${id}/export`),
      apiGet<{ items: DemographicAttributeDto[] }>('/demographic-attributes'),
      apiGet<{ items: JobDescriptionDto[] }>('/job-descriptions'),
      getCurrentUser(),
      apiGet<ProjectDemographicsView>(`/projects/${id}/demographics`),
    ]);
    // D-131: an Admin may move a submitted project to a newer version of the same use case.
    const move = !project.template && me?.roles.includes('ADMIN') && project.status !== 'DRAFT' ? (await apiGet<TemplateMoveState>(`/projects/${id}/template-move`)).data : null;
    body = (
      <>
        {move && (move.successor || move.waiting?.length) ? <TemplateMovePanel projectId={id} state={move} /> : null}
        {demographics.data && <div className="mb-4"><ProjectDemographicsEditor id={id} initial={demographics.data} /></div>}
        <ForgeDashboardTab
          project={project}
          reviewRoute={reviewRoute}
          requiredWorkers={requiredWorkers}
          tasks={tasks}
          people={people}
          dashboard={dash.data}
          ruleSet={ruleSet}
          exportState={exp?.data ?? null}
          attributes={a.data?.items ?? []}
          jobDescriptions={j.data?.items ?? []}
          searchParams={searchParams}
        />
      </>
    );
  }
  return (
    <ForgeProjectShell project={project} tab={tab} counts={counts} canDelete={canDelete}>
      {failed && (
        <p role="alert" className="card mb-4 p-4 text-sm text-error">
          Some of this project could not be loaded. Reload the page to try again.
        </p>
      )}
      {sendBackBanner}{body}
    </ForgeProjectShell>
  );
}
