'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate, upload } from '@/lib/client-api';
import { SopFileReview } from './sop-file';
import { addedMessage, choicesOf, initialRows, singleSopProblem, type SopAdded, type SopFilePlan, type SopRow } from './sop-file-logic';

/**
 * E-021 SOP kind (project level): the bank's procedures as versioned documents. Approved like rules and published in the
 * same library revision. Primary or conditional is chosen per task, when the task links the SOP.
 */
export interface SopItem {
  documentId: string;
  sopId: string;
  title: string;
  jurisdiction: string | null;
  effectiveFrom: string | null;
  versions: { id: string; version: number; fileName: string; sha256: string; createdAt: string; approved: { role: string; at: string } | null; inRevision: number | null }[];
}
/** E-030: an SOP an import from design listed by id and title, whose text the library doesn't hold yet. */
export interface SopTextNeeded {
  sopId: string;
  title: string;
  kind: string;
  version: string;
  steps: number | null;
  designRun: string;
}

export function SopLibrary({ projectId, items, latestRevision, textNeeded = [] }: { projectId: string; items: SopItem[]; latestRevision: number | null; textNeeded?: SopTextNeeded[] }) {
  const router = useRouter();
  const [mode, setMode] = useState<'file' | 'text' | 'several'>('file');
  const [sopId, setSopId] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; problems?: string[]; ok?: string } | null>(null);
  // D-186: one file holding several SOPs: the file, the headings the API found, and the PM's ticks, ids and titles.
  const [several, setSeveral] = useState<{ file: File; plan: SopFilePlan; rows: SopRow[] } | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const why = mode === 'several' ? null : singleSopProblem({ mode, sopId, title, hasFile: !!file, text });

  const add = async () => {
    setBusy(true);
    let r;
    if (mode === 'file') {
      if (!file) {
        setBusy(false);
        return setMsg({ error: 'Choose the SOP file.' });
      }
      const fd = new FormData();
      fd.append('sopId', sopId.trim());
      fd.append('title', title.trim());
      fd.append('file', file);
      r = await upload<{ sopId: string; version: number; created: boolean }>(`/projects/${projectId}/setup/sops`, fd);
    } else {
      r = await mutate<{ sopId: string; version: number; created: boolean }>('POST', `/projects/${projectId}/setup/sops/text`, { sopId: sopId.trim(), title: title.trim(), text, format: 'md' });
    }
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'Not uploaded' });
    setMsg({ ok: r.data!.created ? `${r.data!.sopId} version ${r.data!.version} added. Review and approve it.` : `${r.data!.sopId}: the same text is already version ${r.data!.version}.` });
    setFile(null);
    setText('');
    router.refresh();
  };
  const chooseSeveral = async (f: File | null) => {
    setMsg(null);
    setSeveral(null);
    if (!f) return;
    const fd = new FormData();
    fd.append('file', f);
    setBusy(true);
    const r = await upload<SopFilePlan>(`/projects/${projectId}/setup/sops/file?dryRun=1`, fd);
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'The file could not be read.', problems: r.problems });
    setSeveral({ file: f, plan: r.data!, rows: initialRows(r.data!) });
  };
  const addSeveral = async () => {
    if (!several) return;
    // The fields go before the file: the API reads them with it.
    const fd = new FormData();
    fd.append('sha256', several.plan.sha256);
    fd.append('sections', JSON.stringify(choicesOf(several.rows)));
    fd.append('file', several.file);
    setBusy(true);
    const r = await upload<{ added: SopAdded[] }>(`/projects/${projectId}/setup/sops/file`, fd);
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'Not added', problems: r.problems });
    setMsg({ ok: addedMessage(r.data!.added) });
    setSeveral(null);
    setInputKey((k) => k + 1);
    router.refresh();
  };
  const approve = async (it: SopItem, v: SopItem['versions'][number]) => {
    setBusy(true);
    const r = await mutate('POST', `/projects/${projectId}/setup/sops/${it.documentId}/versions/${v.id}/approve`);
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'Not approved' });
    setMsg({ ok: `${it.sopId} version ${v.version} approved. It goes out with the next Publish library revision.` });
    router.refresh();
  };

  return (
    <div className="space-y-4" data-sop-library>
      <div className="card p-4 text-sm">
        <h3 id="sop-upload-h" className="font-semibold">
          Upload an SOP
        </h3>
        <p className="text-fg-muted">PDF, Word (.docx), plain text or Markdown. A new upload with an existing SOP id is that SOP’s next version; earlier versions never change.</p>
        <fieldset className="mt-3">
          <legend className="sr-only">Upload as</legend>
          <label className="mr-4">
            <input type="radio" name="sop-mode" checked={mode === 'file'} onChange={() => setMode('file')} /> A file
          </label>
          <label className="mr-4">
            <input type="radio" name="sop-mode" checked={mode === 'text'} onChange={() => setMode('text')} /> Pasted text
          </label>
          <label>
            <input type="radio" name="sop-mode" checked={mode === 'several'} onChange={() => setMode('several')} /> One file with several SOPs
          </label>
        </fieldset>
        {mode === 'several' ? (
          <div data-sop-several>
            <p className="mt-2 text-xs text-fg-muted">Each SOP starts with a line that begins with its id, such as “SOP-L1-TRIAGE — Level 1 alert triage” or “## ESC-02: Level 2 escalation”. You see the SOPs found, with their ids and titles, before anything is added.</p>
            <label className="mt-2 block">
              <span className="sr-only">File with several SOPs</span>
              <input key={inputKey} type="file" accept=".pdf,.docx,.txt,.md,.markdown" disabled={busy} onChange={(e) => void chooseSeveral(e.target.files?.[0] ?? null)} />
            </label>
            {several && (
              <SopFileReview
                plan={several.plan}
                rows={several.rows}
                busy={busy}
                onChange={(i, patch) => setSeveral((x) => (x ? { ...x, rows: x.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) } : x))}
                onAdd={addSeveral}
                onCancel={() => {
                  setSeveral(null);
                  setInputKey((k) => k + 1);
                }}
              />
            )}
          </div>
        ) : (
          <>
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              <label className="block">
                <span className="font-medium">SOP id *</span>
                <span className="block text-xs text-fg-muted">For example INV-01 or EDD-REQ</span>
                <input className="input mt-1 w-full font-mono" value={sopId} onChange={(e) => setSopId(e.target.value.toUpperCase())} />
              </label>
              <label className="block md:col-span-2">
                <span className="font-medium">Title *</span>
                <span className="block text-xs text-fg-muted">What the procedure is for</span>
                <input className="input mt-1 w-full" value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>
            </div>
            {mode === 'file' ? (
              <label className="mt-2 block">
                <span className="sr-only">SOP file</span>
                <input type="file" accept=".pdf,.docx,.txt,.md,.markdown" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              </label>
            ) : (
              <label className="mt-2 block">
                <span className="sr-only">SOP text</span>
                <textarea className="input min-h-32 w-full font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} placeholder="The procedure, step by step" />
              </label>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-primary" disabled={busy || !!why} onClick={add} aria-describedby={why ? 'sop-upload-why' : undefined} data-sop-upload>
                Upload SOP
              </button>
              {why && (
                <span id="sop-upload-why" className="text-sm text-fg-muted">
                  {why}
                </span>
              )}
            </div>
          </>
        )}
      </div>

      {msg?.error && (
        <div role="alert" className="text-sm text-error">
          <p>{msg.error}</p>
          {msg.problems && msg.problems.length > 0 && (
            <ul className="list-disc pl-5">
              {msg.problems.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {msg?.ok && (
        <p role="status" className="text-sm text-success">
          {msg.ok}
        </p>
      )}

      <div className="card p-4">
        <div className="flex flex-wrap items-baseline gap-2">
          <h3 className="font-semibold">SOP library</h3>
          <span className="text-sm text-fg-muted">
            {items.length} SOP{items.length === 1 ? '' : 's'} · {items.filter((i) => i.versions[0]?.approved).length} approved{textNeeded.length ? ` · ${textNeeded.length} text needed` : ''}
            {latestRevision ? ` · newest library revision ${latestRevision}` : ''}
          </span>
        </div>
        {items.length === 0 && textNeeded.length === 0 ? (
          <p className="mt-2 text-sm text-fg-muted">No SOP yet. Upload the primary procedure and each conditional one.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="mt-2 w-full text-left text-sm">
              <thead>
                <tr className="text-xs text-fg-muted">
                  <th className="py-1 pr-3">SOP</th>
                  <th className="py-1 pr-3">Version</th>
                  <th className="py-1 pr-3">Status</th>
                  <th className="py-1 pr-3">In revision</th>
                  <th className="py-1">
                    <span className="sr-only">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => {
                  const v = it.versions[0]!;
                  const older = it.versions.slice(1);
                  return (
                    <tr key={it.documentId} className="border-t border-line align-top" data-sop={it.sopId}>
                      <td className="py-2 pr-3">
                        <span className="font-mono text-xs font-semibold">{it.sopId}</span>
                        <span className="block">{it.title}</span>
                        <span className="block text-xs text-fg-muted">{v.fileName}</span>
                        {older.length > 0 && (
                          <details className="mt-1 text-xs">
                            <summary className="cursor-pointer text-link">Earlier versions</summary>
                            {older.map((o) => (
                              <p key={o.id}>
                                v{o.version} · {o.approved ? 'approved' : 'never approved'}
                                {o.inRevision ? ` · in revision ${o.inRevision}` : ''}
                              </p>
                            ))}
                          </details>
                        )}
                      </td>
                      <td className="py-2 pr-3">v{v.version}</td>
                      <td className="py-2 pr-3">
                        {v.approved ? <span className="pill pill-success">Approved</span> : <span className="pill pill-warning">Draft</span>}
                        {v.approved && <span className="block text-xs text-fg-muted">{v.approved.at.slice(0, 16).replace('T', ' ')}</span>}
                      </td>
                      <td className="py-2 pr-3">{v.inRevision ? `Revision ${v.inRevision}` : <span className="text-fg-muted">Not yet</span>}</td>
                      <td className="py-2">
                        {!v.approved && (
                          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => approve(it, v)}>
                            Approve v{v.version}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {textNeeded.map((s) => (
                  <tr key={`text-needed-${s.sopId}`} className="border-t border-line align-top" data-sop-text-needed={s.sopId}>
                    <td className="py-2 pr-3">
                      <span className="font-mono text-xs font-semibold">{s.sopId}</span>
                      <span className="block">{s.title}</span>
                      <span className="block text-xs text-fg-muted">
                        From design run {s.designRun}
                        {s.kind ? ` · ${s.kind}` : ''}
                        {s.steps ? ` · ${s.steps} steps` : ''}
                      </span>
                    </td>
                    <td className="py-2 pr-3 text-fg-muted">—</td>
                    <td className="py-2 pr-3">
                      <span className="pill pill-warning">Text needed</span>
                    </td>
                    <td className="py-2 pr-3">
                      <span className="text-fg-muted">Not yet</span>
                    </td>
                    <td className="py-2">
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={busy}
                        aria-label={`Add its text: ${s.sopId}`}
                        onClick={() => {
                          setSopId(s.sopId);
                          setTitle(s.title);
                          if (mode === 'several') setMode('file');
                          setMsg(null);
                          document.getElementById('sop-upload-h')?.scrollIntoView({ behavior: 'smooth' });
                        }}
                      >
                        Add its text
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-sm text-fg-muted">Approved SOPs go out with the next Publish library revision (Policy page, Export &amp; publish), together with the rules.</p>
      </div>
    </div>
  );
}
