'use client';

import { jurisdictionProblem } from '@praxis/shared';
import { usePagedRows } from '@praxis/shared/ui/use-page';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FullHash } from '@/components/hash';
import { ClientPager } from '@/components/pager';
import { EmptyState } from '@/components/table/record-table';
import { mutate } from '@/lib/client-api';
import { documentLibraryProblem, documentReady, type LibraryDocument, type LibraryExportRow } from './library-logic';

export type { LibraryDocument, LibraryExportRow } from './library-logic';

/**
 * KYC Judgment v1 console gaps (b)–(d) (coordinator, 25 Nov 2026: the PM never needs API calls): each document's kind,
 * ISO jurisdiction and capture provenance; loading the environment's fact catalog (from the template's fact bindings);
 * exporting the policy library (C1), with each export's exact bytes to download.
 * D-090 (owner, 26 Nov 2026): every detail stays editable after upload, including the date the document is in force
 * from (rules without their own date take it); jurisdictions must be real ISO 3166 codes.
 */

const day = (s: string | null | undefined) => (s ? s.slice(0, 10) : '');

function DocumentRow({ projectId, d }: { projectId: string; d: LibraryDocument }) {
  const router = useRouter();
  const [kind, setKind] = useState(d.libraryKind ?? '');
  const [jur, setJur] = useState(d.jurisdiction ?? '');
  const [url, setUrl] = useState(d.captureSourceUrl ?? '');
  const [on, setOn] = useState(day(d.captureDownloadedOn));
  const [from, setFrom] = useState(day(d.effectiveFrom));
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const problem = documentLibraryProblem(d);
  const typed = jur.trim() ? jurisdictionProblem(jur.trim().toUpperCase()) : null;
  async function save() {
    setMsg(null);
    const body = { kind, ...(jur.trim() ? { jurisdiction: jur.trim() } : {}), ...(kind === 'official_text' ? { captureSourceUrl: url, captureDownloadedOn: on } : {}), effectiveFrom: from || null };
    const r = await mutate('PUT', `/projects/${projectId}/policy/documents/${d.id}/library`, body);
    if (!r.ok) return setMsg({ kind: 'error', text: r.error ?? 'Not saved.' });
    setMsg({ kind: 'ok', text: 'Saved.' });
    router.refresh();
  }
  const id = (k: string) => `doc-${d.id}-${k}`;
  return (
    <li className="rounded border border-line p-3" data-document-ready={documentReady(d) ? 'yes' : 'no'}>
      <p className="font-medium">
        {d.title} {documentReady(d) ? <span className="ml-1 text-xs text-success">✓ Ready</span> : <span className="ml-1 text-xs text-warning">Not ready</span>}
      </p>
      {problem && <p className="text-sm text-warning">{problem}</p>}
      {!problem && !d.effectiveFrom && <p className="text-sm text-warning">No in-force date: rules from this document without their own date have none.</p>}
      <div className="mt-2 grid gap-2 md:grid-cols-5">
        <label htmlFor={id('kind')} className="flex flex-col text-sm">
          <span>Kind</span>
          <select id={id('kind')} className="input mt-1" value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Not set</option>
            <option value="official_text">Official text (statute or regulation)</option>
            <option value="bank_policy">Bank policy</option>
          </select>
        </label>
        <label htmlFor={id('jur')} className="flex flex-col text-sm">
          <span>Jurisdiction (US, US-CA)</span>
          <input id={id('jur')} className="input mt-1" value={jur} aria-describedby={typed ? id('jur-err') : undefined} onChange={(e) => setJur(e.target.value)} />
          {typed && (
            <span id={id('jur-err')} className="mt-1 text-xs text-warning">
              {typed}
            </span>
          )}
        </label>
        <label htmlFor={id('from')} className="flex flex-col text-sm">
          <span>In force from</span>
          <input id={id('from')} type="date" className="input mt-1" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        {kind === 'official_text' && (
          <>
            <label htmlFor={id('url')} className="flex flex-col text-sm">
              <span>Downloaded from (URL)</span>
              <input id={id('url')} className="input mt-1" value={url} onChange={(e) => setUrl(e.target.value)} />
            </label>
            <label htmlFor={id('on')} className="flex flex-col text-sm">
              <span>Downloaded on</span>
              <input id={id('on')} type="date" className="input mt-1" value={on} onChange={(e) => setOn(e.target.value)} />
            </label>
          </>
        )}
      </div>
      <button type="button" className="btn btn-secondary mt-2" disabled={!kind} onClick={() => void save()}>
        Save document details
      </button>
      {msg && (
        <p role={msg.kind === 'error' ? 'alert' : 'status'} className={`mt-1 text-sm ${msg.kind === 'error' ? 'text-error' : ''}`}>
          {msg.text}
        </p>
      )}
    </li>
  );
}

/** Each document's library details, editable at any time. */
export function DocumentDetailsList({ projectId, documents }: { projectId: string; documents: LibraryDocument[] }) {
  // §3a.1 (D-199): every list is paged, 10 a page, the page in the URL.
  const paged = usePagedRows(documents, { param: 'detailsPage' });
  if (!documents.length) return <div className="mt-2"><EmptyState>No document yet. Upload one under Documents on this tab; its details are set here.</EmptyState></div>;
  return (
    <>
      <ul className="mt-2 space-y-2">
        {paged.items.map((d) => (
          <DocumentRow key={d.id} projectId={projectId} d={d} />
        ))}
      </ul>
      <ClientPager paged={paged} noun="documents" singular="document" />
    </>
  );
}

type Msg = { kind: 'ok' | 'error'; text: string; problems?: string[] } | null;
function useRun() {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<Msg>(null);
  async function run(kind: string, path: string, ok: (d: Record<string, unknown>) => string) {
    setBusy(kind);
    setMsg(null);
    const r = await mutate<Record<string, unknown>>('POST', path, {});
    setBusy(null);
    if (!r.ok) return setMsg({ kind: 'error', text: r.error ?? 'Something went wrong.', problems: r.problems });
    setMsg({ kind: 'ok', text: ok(r.data ?? {}) });
    router.refresh();
  }
  return { busy, msg, run };
}
function RunMessage({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <div role={msg.kind === 'error' ? 'alert' : 'status'} className={`mt-2 text-sm ${msg.kind === 'error' ? 'text-error' : ''}`}>
      <p>{msg.text}</p>
      {msg.problems?.length ? (
        <ul className="ml-4 list-disc">
          {msg.problems.slice(0, 20).map((p, i) => (
            <li key={i}>{p}</li>
          ))}
          {msg.problems.length > 20 && <li>…and {msg.problems.length - 20} more.</li>}
        </ul>
      ) : null}
    </div>
  );
}

/** Load the environment's fact catalog (the facts conditions are written over). */
export function LoadCatalogButton({ projectId, primary = false }: { projectId: string; primary?: boolean }) {
  const { busy, msg, run } = useRun();
  return (
    <>
      <button type="button" className={`btn ${primary ? 'btn-primary' : 'btn-secondary'}`} disabled={!!busy} onClick={() => void run('catalog', `/projects/${projectId}/policy/fact-catalog/from-template`, () => 'Loaded the environment’s fact catalog.')}>
        {busy === 'catalog' ? 'Loading…' : 'Load the environment’s fact catalog'}
      </button>
      <RunMessage msg={msg} />
    </>
  );
}

/**
 * E-012 §3.1 (owner, 28 Nov 2026): "Publish library revision" (PM or Admin) freezes the approved rules as the next numbered,
 * hashed revision in the C1 format; Studio pulls it by number. The same action as the C1 export before it: the server
 * refuses with the whole list of what is missing, and an unchanged library returns the revision it already has.
 */
export function ExportLibraryButton({ projectId, primary = true }: { projectId: string; primary?: boolean }) {
  const { busy, msg, run } = useRun();
  return (
    <>
      <button type="button" className={`btn ${primary ? 'btn-primary' : 'btn-secondary'}`} disabled={!!busy} onClick={() => void run('export', `/projects/${projectId}/policy/library-exports`, (d) => (d.unchanged ? `Nothing changed since revision ${String(d.revision)}, so no new revision.` : `Published library revision ${String(d.revision)}.`))}>
        {busy === 'export' ? 'Publishing…' : 'Publish library revision'}
      </button>
      <RunMessage msg={msg} />
    </>
  );
}

/**
 * The library revisions (E-012 §3.1; D-199 "Sha is truncated"): number, date, by whom, the file's full SHA-256 with Copy
 * (bytes_sha256, the value Studio checks on arrival), rule count, and the change from the revision before it.
 */
export function ExportList({ projectId, exports }: { projectId: string; exports: LibraryExportRow[] }) {
  const paged = usePagedRows(exports, { param: 'exportsPage' });
  if (!exports.length) return <div className="mt-3"><EmptyState>No library revision yet. Press “Publish library revision” above to make revision 1.</EmptyState></div>;
  return (
    <div className="mt-3" data-export-list>
      <h3 className="font-medium">Library revisions</h3>
      <p className="text-xs text-fg-muted">
        A revision is never edited; a change makes the next one. <strong>File SHA-256</strong> is the SHA-256 of the file’s exact bytes (bytes_sha256): Studio checks it when it pulls the revision
        (<code className="font-mono">{`GET /integrations/studio/policy-libraries/${projectId}/revisions/{n}`}</code>), and you can paste it into Studio’s Rule imports with the downloaded file.
      </p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="text-xs text-fg-muted">
              <th className="py-1 pr-3">Revision</th>
              <th className="py-1 pr-3">Published</th>
              <th className="py-1 pr-3">Rules</th>
              <th className="py-1 pr-3">Change from the revision before</th>
              <th className="py-1 pr-3">File SHA-256 (for Studio)</th>
              <th className="py-1"><span className="sr-only">Download</span></th>
            </tr>
          </thead>
          <tbody>
            {paged.items.map((e) => (
              <tr key={e.revision} className="border-t border-line align-top" data-export-revision={e.revision}>
                <td className="py-2 pr-3">
                  <span className="font-medium">Revision {e.revision}</span>
                  <span className="block font-mono text-[11px] text-fg-muted">{e.exportId}</span>
                </td>
                <td className="py-2 pr-3 text-xs">
                  {e.at ? e.at.slice(0, 16).replace('T', ' ') : ''}
                  {e.byName && <span className="block text-fg-muted">by {e.byName}</span>}
                </td>
                <td className="py-2 pr-3">
                  {e.rules} rules, {e.versions} versions
                </td>
                <td className="py-2 pr-3 text-xs" data-revision-diff>
                  {e.diffWords ?? ''}
                  {e.diff && e.diff.added.length + e.diff.changed.length + e.diff.removed.length > 0 && (
                    <details className="mt-1">
                      <summary className="cursor-pointer text-link">Which rules</summary>
                      {e.diff.added.length > 0 && <p>Added: <span className="font-mono">{e.diff.added.join(', ')}</span></p>}
                      {e.diff.changed.length > 0 && <p>Changed: <span className="font-mono">{e.diff.changed.map((c) => `${c.ruleId} (v${c.versions.join(', v')})`).join(', ')}</span></p>}
                      {e.diff.removed.length > 0 && <p>Removed: <span className="font-mono">{e.diff.removed.join(', ')}</span></p>}
                    </details>
                  )}
                </td>
                <td className="max-w-[28rem] py-2 pr-3">
                  <FullHash value={e.sha256} label={`revision ${e.revision} file SHA-256`} />
                </td>
                <td className="py-2">
                  <a className="text-link hover:underline" href={`/api/v1/projects/${projectId}/policy/library-exports/${e.revision}`} download>
                    Download revision {e.revision}
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ClientPager paged={paged} noun="revisions" singular="revision" />
    </div>
  );
}

/** D-162: `catalog.facts` is the number of facts in the loaded catalog; an environment's catalog may have none (AML TEST). */
export function LibrarySetupPanel({ projectId, documents, catalog, exports }: { projectId: string; documents: LibraryDocument[]; catalog: { version: number | null; catalogId: string | null; facts?: number }; exports: LibraryExportRow[] }) {
  return (
    <section aria-labelledby="libsetup-h" className="mt-8 rounded-md border border-line p-4" data-library-setup>
      <h2 id="libsetup-h" className="text-lg font-semibold">
        Library setup
      </h2>
      <p className="text-sm text-fg-muted">The policy library the benchmark serves (C1): every approved rule, with its versions. Set each document’s details, load the environment’s facts, then export.</p>
      <h3 className="mt-3 font-medium">Documents</h3>
      <DocumentDetailsList projectId={projectId} documents={documents} />
      <h3 className="mt-4 font-medium">Facts</h3>
      <p className="text-sm" data-catalog-summary>
        {catalog.version ? `Fact catalog: ${catalog.catalogId ?? 'project'} (version ${catalog.version}).${catalog.facts === 0 ? ' It has no facts, so the rules here have no conditions.' : ''}` : 'No fact catalog yet: conditions can’t be checked.'}
      </p>
      {!catalog.version && (
        <div className="mt-2">
          <LoadCatalogButton projectId={projectId} />
        </div>
      )}
      <h3 className="mt-4 font-medium">Export</h3>
      <div className="mt-2">
        <ExportLibraryButton projectId={projectId} />
      </div>
      <ExportList projectId={projectId} exports={exports} />
    </section>
  );
}
