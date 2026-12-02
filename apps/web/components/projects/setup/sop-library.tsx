'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate, upload } from '@/lib/client-api';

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
  const [mode, setMode] = useState<'file' | 'text'>('file');
  const [sopId, setSopId] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; ok?: string } | null>(null);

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
        <fieldset className="mt-3">
          <legend className="sr-only">Upload as</legend>
          <label className="mr-4">
            <input type="radio" name="sop-mode" checked={mode === 'file'} onChange={() => setMode('file')} /> A file
          </label>
          <label>
            <input type="radio" name="sop-mode" checked={mode === 'text'} onChange={() => setMode('text')} /> Pasted text
          </label>
        </fieldset>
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
        <button type="button" className="btn btn-primary mt-3" disabled={busy || !sopId || !title} onClick={add}>
          Upload SOP
        </button>
      </div>

      {msg?.error && (
        <p role="alert" className="text-sm text-error">
          {msg.error}
        </p>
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
