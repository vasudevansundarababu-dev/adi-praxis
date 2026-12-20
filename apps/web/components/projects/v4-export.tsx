'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, Message, RecordView } from '@praxis/screen-parts';
import { mutate } from '@/lib/client-api';

/** I8: a Studio V4 project's export for the RL Gym: what is ready, what is missing, and each export made. */
export type V4ExportState = {
  canExport: boolean;
  reasons: string[];
  /** 20 Dec 2026: what the export goes without (not blocking), e.g. no fact map serves the template's case kinds. */
  notices?: string[];
  factMap?: { version: number; sha256: string; caseKinds: string[] } | null;
  template: { key: string; version: number };
  setup: { revision: number; confirmed: { by: string; at: string; templateVersion: number } | null; library?: { libraryId: string; revision: number } | null; brief?: boolean; answersSendBacks?: number };
  workspace: string;
  fitWarning?: string | null;
  gymReadiness?: {
    environments: { id: string; ready: boolean }[];
    eval_work: { name: string | null; step: string | null; reference: string | null; status: string | null; gap: string | null }[] | null;
  } | null;
  linkError: string | null;
  tasks: { taskId: string; status: string; approved: boolean; version: number | null }[];
  exports: { number: number; sha256: string; at: string; by: string | null; tasks: number; received: string | null; receiptId: string | null; refusal: string | null }[];
};

const refusedSentence = (message: string) => `The RL Gym refused this export: ${message.replace(/\.?\s*$/, '')}.`;

export function V4Export({ projectId, state }: { projectId: string; state: V4ExportState }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  // 20 Dec 2026: the latest export's latest receipt refuses it: say so, with the RL Gym's reason.
  const latestRefusal = state.exports[0]?.received === 'refused' ? state.exports[0].refusal ?? 'No reason was given.' : null;
  const shownRefusal = refused ?? latestRefusal;
  const approved = state.tasks.filter((t) => t.approved).length;
  const watching = state.exports.some((e) => !e.received || e.received === 'refused');
  useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => router.refresh(), 5_000);
    return () => window.clearInterval(timer);
  }, [watching, router]);
  async function exportNow() {
    setPending(true);
    setError(null);
    setRefused(null);
    const res = await mutate<{ export_sha256: string; tasks: number; unchanged: boolean; delivery_error: string | null; refusal?: string | null }>('POST', `/projects/${projectId}/v4-exports`, {});
    setPending(false);
    if (!res.ok || !res.data) return setError(res.error);
    setDone(res.data.unchanged ? 'Nothing changed since the last export: it is the same export.' : `Exported ${res.data.tasks} task${res.data.tasks === 1 ? '' : 's'}.`);
    if (res.data.delivery_error) setError(res.data.delivery_error);
    if (res.data.refusal) setRefused(res.data.refusal);
    router.refresh();
  }
  return (
    <section className="flex min-w-0 flex-col gap-4" data-v4-export>
      <RecordView title="Export to the RL Gym" sections={[{
        heading: 'What the export carries',
        items: [
          { label: 'Template version', value: String(state.template.version) },
          { label: 'Project Setup', value: state.setup.confirmed
            ? `${state.setup.brief ? `Revision ${state.setup.revision}, c` : 'C'}onfirmed for version ${state.setup.confirmed.templateVersion} by ${state.setup.confirmed.by}${state.setup.answersSendBacks ? ` · answers ${state.setup.answersSendBacks} send-back${state.setup.answersSendBacks === 1 ? '' : 's'} from the RL Gym` : ''}`
            : 'Not confirmed' },
          ...(state.setup.library ? [{ label: 'Rule library', value: `${state.setup.library.libraryId} · revision ${state.setup.library.revision}` }] : []),
          ...(state.setup.library ? [{ label: 'Fact map', value: state.factMap ? `Version ${state.factMap.version}, for the case kinds ${state.factMap.caseKinds.join(', ')}` : 'None' }] : []),
          { label: 'Approved tasks', value: `${approved} of ${state.tasks.length}` },
          { label: 'RL Gym workspace', value: state.workspace || 'Not set' },
        ],
      }]} />
      {state.reasons.length > 0 && <Message kind="warning" title="Not ready to export">{state.reasons.join(' ')}</Message>}
      {(state.notices ?? []).map((n) => <div key={n} data-export-notice><Message kind="warning" title={n} /></div>)}
      {state.fitWarning && <Message kind="warning" title={state.fitWarning} />}
      {state.gymReadiness ? <RecordView title="RL Gym readiness" sections={[
        { heading: 'Fitted environments', items: state.gymReadiness.environments.length
          ? state.gymReadiness.environments.map((item) => ({ label: item.id, value: item.ready ? 'Ready' : 'Needs work' }))
          : [{ label: 'Environment', value: 'No fitted environment available' }] },
        { heading: 'Eval items', items: state.gymReadiness.eval_work?.length
          ? state.gymReadiness.eval_work.map((item) => ({
            label: [item.name, item.step, item.reference].filter(Boolean).join(' · '),
            value: [item.status, item.gap].filter(Boolean).join(' · '),
          }))
          : [{ label: 'Eval work list', value: state.gymReadiness.eval_work ? 'No open items' : 'No readiness check yet' }] },
      ]} /> : <Message kind="information" title="RL Gym readiness is unavailable." />}
      {state.linkError && <Message kind="warning" title={state.linkError} />}
      {error && <Message kind="error" title={error} />}
      {done && <Message kind="information" title={done} />}
      {shownRefusal && <Message kind="error" title={refusedSentence(shownRefusal)} />}
      <div><Button look="main" disabled={pending || !state.canExport} onClick={() => void exportNow()}>Export</Button></div>
      {state.exports.length > 0 && <RecordView title="Exports" sections={state.exports.map((e) => ({
        heading: `Export ${e.number}`,
        items: [
          { label: 'When', value: new Date(e.at).toLocaleString() },
          { label: 'By', value: e.by ?? '' },
          { label: 'Tasks', value: String(e.tasks) },
          { label: 'SHA-256', value: <span className="font-mono text-xs [overflow-wrap:anywhere]">{e.sha256}</span> },
          { label: 'RL Gym', value: e.received === 'refused' ? refusedSentence(e.refusal ?? 'No reason was given.') : e.received ? `Received: ${e.received}` : 'Not received yet' },
          ...(e.receiptId ? [{ label: 'Receipt ID', value: e.receiptId }] : []),
        ],
      }))} />}
    </section>
  );
}
