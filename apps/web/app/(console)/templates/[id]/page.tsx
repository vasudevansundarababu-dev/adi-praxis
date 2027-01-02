import type { JobDescriptionDto, TemplateDto, TutorialRunsResponse } from '@praxis/shared';
import type { Metadata } from 'next';
import { Table } from '@praxis/screen-parts';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BlueprintSummary } from '@/components/templates/compiler/blueprint-summary';
import { AnvilReadinessBadge, type AnvilReadiness } from '@/components/templates/anvil-readiness';
import { TemplateBenchmarkPanel, type TemplateBenchmarkDto } from '@/components/templates/benchmark-panel';
import { McHeader } from '@/components/templates/mc-header';
import { StatusBadge } from '@/components/templates/status-badge';
import { TemplateActions, type FormOption } from '@/components/templates/template-actions';
import { TutorialSettings } from '@/components/templates/tutorial-settings';
import { TutorialVideoPanel } from '@/components/templates/tutorial-video-panel';
import { apiGet, getCurrentUser } from '@/lib/api';
import { archivedSmeResources, knownTemplateId } from '@/lib/archived-sme-resources';
import { mcServer } from '@/lib/mc/server';

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  if (!knownTemplateId.test(id)) notFound();
  const { data } = await mcServer.template(id);
  return { title: data ? `${data.workflowName} v${data.version}` : 'Template' };
}

/** Earlier version of the same workflow, or the variant source: what "Reset to factory" restores. */
function factoryOf(t: TemplateDto, versions: TemplateDto[], variantOfId: string | null): string | null {
  if (variantOfId) return variantOfId;
  const earlier = versions.filter((v) => v.version < t.version).sort((a, b) => b.version - a.version)[0];
  return earlier?.id ?? null;
}

/**
 * D-179: the version's details could not be read (for example a value they may not hold). Says so in their place, with
 * Create project as the details have it; for Admins, the actions above (Publish on a draft) still work.
 */
function DetailsUnavailable({ status, templateId, isAdmin }: { status: number; templateId: string; isAdmin: boolean }) {
  return (
    <div className="mt-6 max-w-3xl">
      <p role="alert" data-details-error={status} className="text-error">
        Could not load this version’s details ({status}). Try again in a moment.{isAdmin ? ' The actions above still work.' : ''}
      </p>
      <Link href={`/projects/new?templateId=${templateId}`} className="btn btn-primary mt-4">
        Create project
      </Link>
    </div>
  );
}

/** Screen 2 for Admins (PRD §5.2); read-only blueprint summary for PMs (S1-15). */
export default async function TemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!knownTemplateId.test(id)) notFound();
  const user = (await getCurrentUser())!;
  const isAdmin = user.roles.includes('ADMIN');
  const [{ data: t, status: templateStatus }, { data: bp, status: detailsStatus }, { data: anvil }, { data: benchmark }] = await Promise.all([mcServer.template(id), mcServer.blueprint(id), apiGet<AnvilReadiness>(`/templates/${id}/anvil`), apiGet<TemplateBenchmarkDto>(`/templates/${id}/benchmark`)]);
  // D-179: "not found" only when the template is not there for this user (404). Any other failure says what failed, and
  // details that cannot be read leave the rest of the page, Publish included, working.
  if (!t) {
    if (templateStatus === 404) notFound();
    return (
      <div>
        <McHeader />
        <p role="alert" data-template-error={templateStatus} className="mt-6 text-error">
          Could not load this template ({templateStatus}). Try again in a moment.
        </p>
      </div>
    );
  }
  if (anvil?.studioRelease) {
    const { key, version, bundleSha256, receiptId } = anvil.studioRelease;
    return (
      <div>
        <Link href="/templates" className="text-sm text-link hover:underline">Templates</Link>
        <h1 className="mt-3 text-2xl font-semibold">{key}</h1>
        <dl className="card mt-4 grid grid-cols-[auto_1fr] gap-3 p-4 text-sm">
          <dt>Studio version</dt><dd>{version}</dd>
          <dt>Bundle SHA-256</dt><dd className="break-all font-mono">{bundleSha256}</dd>
          <dt>Qualification receipt</dt><dd>{receiptId ?? 'Pending qualification'}</dd>
        </dl>
      </div>
    );
  }

  const details = (
    <>
      {bp ? <BlueprintSummary bp={bp.blueprint} templateId={t.id} /> : <DetailsUnavailable status={detailsStatus} templateId={t.id} isAdmin={isAdmin} />}
      {t.conditionalSteps?.length ? (
        <Table title="Conditional steps" emptyText="No conditional steps."
          columns={[{ id: 'step', label: 'Step' }, { id: 'skipWhen', label: 'Skip when the final decision is' }]}
          rows={t.conditionalSteps.map(({ name, skipWhen }) => ({ id: name, values: { step: name, skipWhen: skipWhen.join(', ') } }))}
        />
      ) : null}
    </>
  );

  const heading = (
    <div className="mt-4 flex flex-wrap items-center gap-3">
      <h1 className="text-2xl font-semibold">{t.workflowName}</h1>
      <span className="text-fg-muted">v{t.version}</span>
      <StatusBadge status={t.status} />
      <span className="text-sm text-fg-muted">{t.domainName}</span>
      {anvil && <AnvilReadinessBadge r={anvil} />}
    </div>
  );

  if (t.status === 'ARCHIVED') {
    return (
      <div>
        <Link href="/templates?archived=true" className="text-sm text-link hover:underline">Archived templates</Link>
        {heading}
        {anvil && (
          <section className="card mt-4 p-4" aria-label="Archived (v1)">
            <h2 className="font-semibold">Archived (v1)</h2>
            <ul className="mt-2 space-y-1">
              {archivedSmeResources(t.workflowName).map(({ file, label }) => (
                <li key={file}><a href={`/templates/${t.id}/archived/${encodeURIComponent(file)}`} className="text-link hover:underline">{label}</a></li>
              ))}
            </ul>
          </section>
        )}
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div>
        <McHeader active={{ workflowName: t.workflowName, version: t.version }} />
        {heading}
        <TutorialSettings template={t} canEdit={false} />
        {details}
        {benchmark && <TemplateBenchmarkPanel b={benchmark} />}
      </div>
    );
  }

  const [versions, presets, directory, jds, forms, tutorialRuns] = await Promise.all([
    mcServer.versions(id).then((r) => r.data?.items ?? []),
    mcServer.presets(t.domainId).then((r) => r.data?.items ?? []),
    mcServer.directory().then((r) => r.data),
    apiGet<{ items: JobDescriptionDto[] }>('/job-descriptions').then((r) => r.data?.items ?? []),
    apiGet<{ items: FormOption[] }>(`/template-profiles?workflow=${encodeURIComponent(t.workflowName)}`).then((r) => r.data?.items),
    apiGet<TutorialRunsResponse>(`/templates/${id}/tutorial/runs`).then((r) => r.data),
  ]);
  const switcher = (directory?.domains ?? []).flatMap((d) => d.rows.map((r) => ({ id: r.templateId, label: `${d.domainName} // ${r.workflowName} (v${r.version})` })));
  if (!switcher.some((o) => o.id === t.id)) switcher.unshift({ id: t.id, label: `${t.domainName} // ${t.workflowName} (v${t.version})` });
  const draft = versions.find((v) => v.status === 'DRAFT' && v.id !== t.id);

  return (
    <div>
      <McHeader active={{ workflowName: t.workflowName, version: t.version }} />
      {heading}
      {/* keyed on updatedAt so stale action errors clear after a save */}
      <TemplateActions key={t.updatedAt} template={t} hasDraft={versions.some((v) => v.status === 'DRAFT')} forms={forms} />
      {t.publishedBy && t.status === 'PUBLISHED' && <Link href={`/templates/${id}/screens`} className="btn btn-secondary mt-3">Screens</Link>}
      {t.publishedBy && t.publishedAt && (
        <p className="mt-3 text-sm">
          Published by {t.publishedBy} on <time dateTime={t.publishedAt}>{new Date(t.publishedAt).toUTCString()}</time>
        </p>
      )}
      {versions.length > 1 && (
        <nav aria-label="Version history" className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-fg-muted">Versions:</span>
          {versions.map((v) =>
            v.id === t.id ? (
              <span key={v.id} aria-current="page" className="font-semibold">
                v{v.version}{v.status === "DRAFT" ? " · Draft" : ""}
              </span>
            ) : (
              <Link key={v.id} href={`/templates/${v.id}`} className="text-link hover:underline">
                v{v.version}{v.status === "DRAFT" ? " · Draft" : ""}
              </Link>
            ),
          )}
        </nav>
      )}
      <TutorialSettings key={`tutorial:${t.updatedAt}`} template={t} canEdit />
      {tutorialRuns && <TutorialVideoPanel templateId={t.id} initial={tutorialRuns} />}
      {benchmark && <TemplateBenchmarkPanel b={benchmark} />}
      {/* D-024: templates are read-only in Authoring (Studio releases only); the builder is not shown. */}
      {details}
    </div>
  );
}
