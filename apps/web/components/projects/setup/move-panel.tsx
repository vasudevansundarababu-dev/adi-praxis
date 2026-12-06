'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';

/**
 * E-021 §3.5 "Move to the newer version" (PM or Admin): content moves by section key and kind; a new section starts
 * empty, a removed one is kept read-only. An approved task goes back for approval on the new version, or back to its
 * author when the new version needs more from it (D-149). Approved records and earlier exports never change.
 */
export interface MoveState {
  current: { templateId: string; version: number; profileId: string; name: string };
  successor: { templateId: string; version: number; profileId: string; publishedAt: string | null } | null;
  changes: { key: string; title: string; kind: string; level: string; change: 'unchanged' | 'changed' | 'new' | 'removed'; effect: string }[];
  drafts: number;
  /** What happens to each approved task, before the move (the PM sees it first). */
  approved: { taskId: string; title: string; outcome: 'resubmitted' | 'sent_back' | 'kept'; problems: string[] }[];
  blocking: string[];
}

const TONE = { unchanged: 'pill-success', changed: 'pill-info', new: 'pill-warning', removed: 'pill-brand' } as const;
const OUTCOME: Record<MoveState['approved'][number]['outcome'], (v: number) => string> = {
  resubmitted: (v) => `back for approval on version ${v}`,
  sent_back: (v) => `back to its author, because version ${v} needs more`,
  kept: () => 'stays as it is (written in an earlier form)',
};
const tasks = (n: number, kind: 'draft' | 'approved') => `${n} ${kind} task${n === 1 ? '' : 's'}`;

export function MovePanel({ projectId, state }: { projectId: string; state: MoveState }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; error?: string } | null>(null);
  if (!state.successor) return null;
  const move = async () => {
    setBusy(true);
    const r = await mutate<{ carried: number; resubmitted: number; sentBack: number }>('POST', `/projects/${projectId}/setup/move`, { toTemplateId: state.successor!.templateId });
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'Not moved' });
    setMsg({ ok: `Moved to version ${state.successor!.version}. ${tasks(r.data!.carried, 'draft')} carried over; ${tasks(r.data!.resubmitted, 'approved')} back for approval; ${tasks(r.data!.sentBack, 'approved')} back to ${r.data!.sentBack === 1 ? 'its author' : 'their authors'}.` });
    router.refresh();
  };
  return (
    <section aria-labelledby="move-h" className="card p-4" data-move-panel>
      <h2 id="move-h" className="text-lg font-semibold">
        Version {state.successor.version} of this template is released
      </h2>
      <p className="text-sm text-fg-muted">
        This project is on {state.current.name}, version {state.current.version}. Content moves by section; nothing is deleted. Approved records and earlier exports stay as they are.
      </p>
      <div className="overflow-x-auto">
        <table className="mt-3 w-full text-left text-sm">
          <thead>
            <tr className="text-xs text-fg-muted">
              <th className="py-1 pr-3">Section</th>
              <th className="py-1 pr-3">Level</th>
              <th className="py-1 pr-3">
                Version {state.current.version} → {state.successor.version}
              </th>
              <th className="py-1">What happens</th>
            </tr>
          </thead>
          <tbody>
            {state.changes.map((c) => (
              <tr key={`${c.level}-${c.key}-${c.change}`} className="border-t border-line">
                <td className="py-2 pr-3">
                  {c.title} <span className="text-xs text-fg-muted">({c.kind})</span>
                </td>
                <td className="py-2 pr-3 capitalize">{c.level}</td>
                <td className="py-2 pr-3">
                  <span className={`pill ${TONE[c.change]}`}>{c.change[0]!.toUpperCase() + c.change.slice(1)}</span>
                </td>
                <td className="py-2">{c.effect}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-sm">{tasks(state.drafts, 'draft')} will be carried over.</p>
      {state.approved.length > 0 && (
        <div className="mt-2" data-move-approved>
          <h3 className="text-sm font-semibold">Approved tasks ({state.approved.length})</h3>
          <p className="text-xs text-fg-muted">The earlier approval doesn’t carry over: a person approves each task again on version {state.successor.version}, or its author adds what the new version needs first.</p>
          <ul className="mt-1 space-y-1 text-sm">
            {state.approved.map((a) => (
              <li key={a.taskId}>
                <span className="font-medium">{a.title}</span>: {OUTCOME[a.outcome](state.successor!.version)}
                {a.problems.length > 0 && a.outcome === 'sent_back' && <span className="text-fg-muted"> ({a.problems.join(' · ')})</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {state.blocking.length > 0 && (
        <p role="status" className="mt-2 text-sm text-warning">
          {state.blocking.join(' ')}
        </p>
      )}
      {msg?.error && (
        <p role="alert" className="mt-2 text-sm text-error">
          {msg.error}
        </p>
      )}
      {msg?.ok && (
        <p role="status" className="mt-2 text-sm text-success">
          {msg.ok}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn btn-primary" disabled={busy || state.blocking.length > 0} onClick={move}>
          Move to version {state.successor.version}
        </button>
      </div>
    </section>
  );
}
