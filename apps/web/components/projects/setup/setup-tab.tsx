import { SECTION_KIND_HELP, type SectionKind } from '@praxis/shared';
import Link from 'next/link';
import { PolicyTabs } from '@/components/policy/policy-tabs';
import { apiGet } from '@/lib/api';
import { DesignImport } from './design-import';
import type { DesignImportRecord } from './design-import-logic';
import { MovePanel, type MoveState } from './move-panel';
import { ProfilesPanel, type ProfileItem } from './profiles-panel';
import { SectionContentPanel, type SectionData } from './section-content';
import { SopLibrary, type SopItem, type SopTextNeeded } from './sop-library';

/**
 * E-021 §3.5 (owner approved 30 Nov 2026): a project built from a template whose form declares sections by kind. The
 * Setup tab shows one tab per project-level section, in the template's order, with a readiness check across them: task
 * authoring opens when every section passes. Each kind has its own screen; any other kind is filled through its fields.
 */
export interface SetupSection {
  key: string;
  title: string;
  kind: SectionKind;
  help: string | null;
  builtIn: boolean;
  done: boolean;
  summary: string;
  waitingFor: string | null;
  /** A newer version waiting for you while the section is done (tasks use the confirmed one meanwhile). */
  pending?: string | null;
}
export interface SetupData {
  model: 'v2';
  template: { id: string; name: string; version: number; profileId: string; studioKey: string };
  sections: SetupSection[];
  taskSections: { key: string; title: string; kind: string }[];
  templateSections: { key: string; title: string; kind: string }[];
  ready: boolean;
  waitingFor: string[];
}

export function Readiness({ setup }: { setup: SetupData }) {
  const done = setup.sections.filter((s) => s.done).length;
  const next = setup.sections.find((s) => !s.done) ?? null;
  return (
    <section aria-labelledby="readiness-h" className="card p-4" data-readiness={setup.ready ? 'ready' : 'waiting'}>
      <h2 id="readiness-h" className="text-lg font-semibold">
        Project readiness
      </h2>
      <p className="text-sm text-fg-muted">
        {done} of {setup.sections.length} section{setup.sections.length === 1 ? '' : 's'} pass. {setup.ready ? 'Task authoring is open.' : `Task authoring opens when all pass.${next ? ` Next: ${next.title}.` : ''}`}
      </p>
      <ol className="mt-3 grid gap-2 md:grid-cols-3 lg:grid-cols-6">
        {setup.sections.map((s, i) => (
          <li key={s.key} className={`rounded border p-3 text-sm ${s.key === next?.key ? 'border-2 border-primary' : 'border-line'}`} data-step={s.key} data-done={s.done ? 'yes' : 'no'}>
            <p className="font-medium">
              <span aria-hidden="true">{s.done ? '✓' : `${i + 1}.`}</span> {s.title}
              <span className="sr-only">{s.done ? ' (done)' : ' (not done)'}</span>
              {s.key === next?.key && <span className="ml-2 rounded bg-primary px-1.5 text-xs text-white">Next</span>}
            </p>
            <p className="mt-1 text-fg-muted">{s.summary}</p>
            <a href={`?tab=setup&section=${s.key}`} className={`btn mt-2 inline-block ${s.key === next?.key ? 'btn-primary' : 'btn-secondary'}`}>
              Open
            </a>
          </li>
        ))}
      </ol>
      {!setup.ready && (
        <ul className="mt-3 list-disc pl-5 text-sm text-fg-muted" data-waiting-for>
          {setup.waitingFor.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

const help = (kind: SectionKind, own: string | null) => (
  <p className="mt-6 max-w-3xl border-t border-line pt-3 text-sm text-fg-muted" data-tab-help={kind}>
    <strong>Help:</strong> {own ?? SECTION_KIND_HELP[kind]}
  </p>
);

export async function ProjectSetupTab({ projectId, setup, section }: { projectId: string; setup: SetupData; section?: string }) {
  const kinds = new Set(setup.sections.map((s) => s.kind));
  const [profiles, sops, contents, move, imports] = await Promise.all([
    kinds.has('profile') ? apiGet<{ items: ProfileItem[] }>(`/projects/${projectId}/setup/profiles`) : Promise.resolve(null),
    kinds.has('sop') ? apiGet<{ items: SopItem[]; latestRevision: number | null; textNeeded?: SopTextNeeded[] }>(`/projects/${projectId}/setup/sops`) : Promise.resolve(null),
    Promise.all(setup.sections.filter((s) => !['rules', 'sop', 'profile'].includes(s.kind)).map(async (s) => [s.key, (await apiGet<SectionData>(`/projects/${projectId}/setup/sections/${s.key}`)).data] as const)),
    apiGet<MoveState>(`/projects/${projectId}/setup/move`),
    apiGet<{ items: DesignImportRecord[] }>(`/projects/${projectId}/setup/design-imports`),
  ]);
  const content = new Map(contents);

  const tabs = setup.sections.map((s) => {
    let body: React.ReactNode;
    if (s.kind === 'rules') {
      body = (
        <div className="card p-4 text-sm">
          <p>
            {s.done ? <span className="pill pill-success">Published</span> : <span className="pill pill-warning">Not published</span>} {s.summary}
          </p>
          <p className="mt-2 text-fg-muted">Rules work as on the Policy page: documents, extraction, facts, review, the rule check, and Publish library revision. Approved SOPs are published in the same revision.</p>
          <Link href={`/projects/${projectId}/policy`} className="btn btn-secondary mt-3 inline-block">
            Open the Policy page
          </Link>
        </div>
      );
    } else if (s.kind === 'profile') {
      body = <ProfilesPanel projectId={projectId} items={profiles?.data?.items ?? []} />;
    } else if (s.kind === 'sop') {
      body = <SopLibrary projectId={projectId} items={sops?.data?.items ?? []} latestRevision={sops?.data?.latestRevision ?? null} textNeeded={sops?.data?.textNeeded ?? []} />;
    } else {
      const d = content.get(s.key);
      body = d ? (
        // Keyed by the newest version, so a version saved elsewhere (an import from design) opens fresh, not over the old one.
        <SectionContentPanel key={`${s.key}@${d.versions[0]?.version ?? 0}`} projectId={projectId} data={d} />
      ) : (
        <p role="alert" className="card p-4 text-sm text-error">
          This section could not be loaded. Reload the page to try again.
        </p>
      );
    }
    return {
      key: s.key,
      label: s.title,
      badge: s.done ? '✓' : undefined,
      content: (
        <section aria-label={s.title} className="space-y-4">
          <p className="max-w-3xl text-sm text-fg-muted">
            {s.summary}
            {s.waitingFor ? ` · ${s.waitingFor}` : ''}
          </p>
          {s.pending && (
            <p className="max-w-3xl text-sm text-warning" data-pending>
              Waiting for you: {s.pending} Task authoring stays open meanwhile.
            </p>
          )}
          {body}
          {help(s.kind, s.help)}
        </section>
      ),
    };
  });
  const initial = section && tabs.some((t) => t.key === section) ? section : (setup.sections.find((s) => !s.done)?.key ?? setup.sections[0]?.key ?? '');

  return (
    <div className="space-y-6" data-project-setup>
      <p className="max-w-3xl text-sm text-fg-muted">
        This project is built from <span className="font-medium text-fg">{setup.template.name}</span>, version {setup.template.version}. The template decides these setup sections and the sections of every task ({setup.taskSections.map((t) => t.title).join(' · ')}).
      </p>
      {move.data?.successor && <MovePanel projectId={projectId} state={move.data} />}
      <Readiness setup={setup} />
      <DesignImport projectId={projectId} history={imports?.data?.items ?? []} />
      {tabs.length > 0 && <PolicyTabs tabs={tabs} initial={initial} param="section" label="Project setup sections" idPrefix="setup" />}
    </div>
  );
}
