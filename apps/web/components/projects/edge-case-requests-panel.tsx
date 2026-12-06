'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';

/**
 * E-022 §3: the edge-case requests the project's SMEs sent to Studio, with Studio's answer. A request that didn't reach
 * Studio can be sent again; every attempt is kept.
 */
export interface EdgeCaseRequestRow {
  id: string;
  requestId: string;
  taskId: string | null;
  task: { title?: string; version?: number } | null;
  wanted: string;
  outcome: 'sent' | 'failed' | 'not_configured';
  studioItemId: string | null;
  error: { message?: string } | null;
  at: string;
  canResend: boolean;
}

const LABEL = { sent: ['Sent to Studio', 'pill-success'], failed: ['Studio did not take it', 'pill-error'], not_configured: ['Not sent (Studio not connected)', 'pill-warning'] } as const;

export function EdgeCaseRequestsPanel({ projectId, items, connected }: { projectId: string; items: EdgeCaseRequestRow[]; connected: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; error?: string } | null>(null);
  if (!items.length) return null;
  const resend = async (row: EdgeCaseRequestRow) => {
    setBusy(row.id);
    const r = await mutate<{ outcome: string }>('POST', `/projects/${projectId}/edge-case-requests/${row.id}/resend`, {});
    setBusy(null);
    setMsg(r.ok ? { ok: 'Sent to Studio.' } : { error: r.error ?? 'Not sent' });
    router.refresh();
  };
  return (
    <section aria-labelledby="ecr-h" className="card p-4" data-edge-case-requests>
      <h2 id="ecr-h" className="text-lg font-semibold">
        Edge-case requests to Studio
      </h2>
      <p className="text-sm text-fg-muted">Cases the SMEs need that the dataset doesn’t have yet. Studio adds each as a recipe variant and publishes a new dataset version; bind it on the Setup tab (Environment and data).</p>
      <div className="overflow-x-auto">
        <table className="mt-3 w-full text-left text-sm">
          <thead>
            <tr className="text-xs text-fg-muted">
              <th className="py-1 pr-3">Task</th>
              <th className="py-1 pr-3">What is needed</th>
              <th className="py-1 pr-3">Status</th>
              <th className="py-1">
                <span className="sr-only">Action</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((r) => (
              <tr key={r.id} className="border-t border-line align-top">
                <td className="py-2 pr-3">
                  {r.task?.title ?? r.taskId}
                  <span className="block font-mono text-[11px] text-fg-muted">{r.requestId}</span>
                </td>
                <td className="py-2 pr-3">{r.wanted}</td>
                <td className="py-2 pr-3">
                  <span className={`pill ${LABEL[r.outcome][1]}`}>{LABEL[r.outcome][0]}</span>
                  <span className="block text-xs text-fg-muted">{r.at.slice(0, 16).replace('T', ' ')}</span>
                  {r.studioItemId && <span className="block font-mono text-[11px]">Studio item {r.studioItemId}</span>}
                  {r.error?.message && <span className="block text-xs text-error">{r.error.message}</span>}
                </td>
                <td className="py-2">
                  {r.canResend && (
                    <button type="button" className="btn btn-secondary" disabled={!connected || busy === r.id} onClick={() => resend(r)}>
                      Send again
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!connected && <p className="mt-2 text-xs text-fg-muted">Studio isn’t connected here, so requests are kept until it is.</p>}
      {msg?.ok && (
        <p role="status" className="mt-2 text-sm text-success">
          {msg.ok}
        </p>
      )}
      {msg?.error && (
        <p role="alert" className="mt-2 text-sm text-error">
          {msg.error}
        </p>
      )}
    </section>
  );
}
