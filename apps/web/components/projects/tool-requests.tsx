'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, LongTextBox, Message, SidePanel, StatusPill } from '@praxis/screen-parts';
import { refuseMessageText } from '@praxis/screen-parts';
import { mutate } from '@/lib/client-api';

/**
 * 20 Dec 2026: an SME's "Request a new tool" comes to the project's PM or Admin here. On their OK Authoring sends it
 * to Studio over the trusted link (the sender pushes); Studio makes a new environment version (principle 6). A decline
 * needs a reason. The request's words never change.
 */
type Request = { id: string; taskId: string; need: string; environment: string | null; status: string; requestedBy: string | null; decidedBy: string | null; decidedAt: string | null; declineReason: string | null; push: { sentAt?: string; itemId?: string; lastError?: string } | null; at: string };
/** A server error in words the Message widget accepts: never a bare code or "Something went wrong". */
const plain = (e: string) => (refuseMessageText(e) ? `The server could not finish this (${e.trim() || 'no detail'}). Nothing was changed; try again.` : e);

export type ToolRequestsState = { requests: Request[]; studioConnected: boolean };

export function ToolRequestsPanel({ projectId, state }: { projectId: string; state: ToolRequestsState }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declining, setDeclining] = useState<Request | null>(null);
  const [reason, setReason] = useState('');
  if (!state.requests.length) return null;
  const act = async (path: string, body: unknown) => {
    setPending(true); setError(null);
    const r = await mutate('POST', `/projects/${projectId}/tool-requests/${path}`, body);
    // An approval is committed first; only then is it sent to Studio (the same "send" step as "Send again").
    const sent = r.ok && (body as { decision?: string }).decision === 'approve' ? await mutate('POST', `/projects/${projectId}/tool-requests/${path.replace(/\/decision$/, '/send')}`, {}) : null;
    setPending(false);
    if (!r.ok) { setError(r.error); return; }
    if (sent && !sent.ok) setError(sent.error);
    setDeclining(null); setReason(''); router.refresh();
  };
  return <section className="mb-4 grid gap-3 rounded-lg border border-line p-3" aria-label="Tool requests">
    <h2 className="font-semibold">Tool requests from SMEs</h2>
    {!state.studioConnected && <Message kind="warning" title="Studio is not connected here: an approved request waits to be sent." />}
    {error && <Message kind="error" title={plain(error)} />}
    {state.requests.map((r) => <div key={r.id} className="grid gap-2 border-b border-line pb-2 text-sm last:border-b-0" data-tool-request={r.status}>
      <p>{r.need}</p>
      <p className="text-fg-muted">{r.requestedBy ?? 'SME'} · {new Date(r.at).toLocaleString()}{r.environment ? ` · environment ${r.environment}` : ''}</p>
      <div className="flex flex-wrap items-center gap-2">
        {r.status === 'PENDING' && <StatusPill look="attention">Waiting for you</StatusPill>}
        {r.status === 'APPROVED' && (r.push?.sentAt ? <StatusPill look="good">Sent to Studio{r.push.itemId ? ` (${r.push.itemId})` : ''}</StatusPill> : <StatusPill look="attention">Approved, not sent: {r.push?.lastError}</StatusPill>)}
        {r.status === 'DECLINED' && <StatusPill look="neutral">Declined: {r.declineReason}</StatusPill>}
        {r.status === 'PENDING' && <><Button look="main" disabled={pending} onClick={() => act(`${r.id}/decision`, { decision: 'approve' })}>Approve and send to Studio</Button>
          <Button disabled={pending} onClick={() => setDeclining(r)}>Decline</Button></>}
        {r.status === 'APPROVED' && !r.push?.sentAt && <Button disabled={pending} onClick={() => act(`${r.id}/send`, {})}>Send again</Button>}
      </div>
    </div>)}
    {declining && <SidePanel title="Decline the tool request" onClose={() => setDeclining(null)}>
      <LongTextBox id="decline-reason" label="Why" required value={reason} onChange={setReason} limit={1000} />
      <Button look="main" disabled={!reason.trim() || pending} onClick={() => act(`${declining.id}/decision`, { decision: 'decline', reason })}>Decline</Button>
    </SidePanel>}
  </section>;
}
