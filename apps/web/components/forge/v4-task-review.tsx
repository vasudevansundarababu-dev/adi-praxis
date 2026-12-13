'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, LongTextBox, Message, RecordView, StatusPill } from '@praxis/screen-parts';
import { mutate } from '@/lib/client-api';

/** I8: a submitted Studio V4 task as the Admin or PM reads it, and their decision: Approve, or Return with a reason. */
export type V4ReviewView = {
  template: { key: string; version: number };
  version: number | null;
  submittedAt: string | null;
  sha256: string | null;
  screen: { tabs: { id: string; label: string }[]; fields: { field: string; tab: string; label: string; value: unknown }[] } | null;
  procedure: { id: string; label: string; value: string }[];
  check: { problems: string[] } | null;
  signOff: { name?: string; email?: string; at?: string; onBehalf?: boolean } | null;
  signedSheet: { fileName?: string; sizeBytes?: number; sha256?: string; verification?: { by?: string; note?: string; at?: string } } | null;
  submittedOnBehalf: boolean;
  approved: boolean;
};

const when = (iso?: string | null) => (iso ? new Date(iso).toLocaleString() : '');

/** A value as plain words: text as it is, a list or a record read out line by line. */
export function plainValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'Not entered';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value === true ? 'Yes' : value === false ? 'No' : value);
  if (Array.isArray(value)) return value.map((item) => plainValue(item)).join('\n');
  if (typeof value === 'object') return Object.entries(value as Record<string, unknown>).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${plainValue(v)}`).join('; ');
  return String(value);
}

export function V4TaskReview({ projectId, taskId, view }: { projectId: string; taskId: string; view: V4ReviewView }) {
  if (view.version === null) return <Message kind="information" title="Nothing has been submitted on this task yet." />;
  const groups = view.screen?.tabs.map((tab) => ({
    heading: tab.label,
    items: view.screen!.fields.filter((f) => f.tab === tab.id).map((f) => ({ label: f.label, value: <span className="whitespace-pre-wrap">{plainValue(f.value)}</span> })),
  })).filter((g) => g.items.length) ?? [];
  const sheet = view.signedSheet;
  return (
    <div className="mb-4 flex min-w-0 flex-col gap-4" data-v4-review>
      <Message kind="information" title={`Version ${view.version} as submitted${view.submittedOnBehalf ? ', entered on the SME’s behalf (Offline mode)' : ''}.`}>
        Template version {view.template.version} · submitted {when(view.submittedAt)}
      </Message>
      {groups.length > 0 && <RecordView title="What the SME entered" sections={groups} />}
      <RecordView title="The procedure the SME confirms" sections={[{
        heading: 'Rule, recognition and review at the bank',
        items: view.procedure.map((p) => ({ label: p.label, value: <span className="whitespace-pre-wrap">{p.value || 'Not entered'}</span> })),
      }]} />
      <RecordView title="Check and sign-off" sections={[
        { heading: 'Check', items: [{ label: 'Result at submission', value: view.check ? (view.check.problems.length ? view.check.problems.join('; ') : <StatusPill look="good">Nothing to fix</StatusPill>) : 'Not recorded' }] },
        { heading: 'Procedure sign-off', items: view.signOff ? [
          { label: 'Signed off by', value: `${view.signOff.name ?? ''}${view.signOff.email ? ` (${view.signOff.email})` : ''}` },
          { label: 'When', value: when(view.signOff.at) },
          { label: 'How', value: view.signOff.onBehalf ? 'Entered on the SME’s behalf' : 'By the SME' },
        ] : [{ label: 'Signed off', value: 'No' }] },
        { heading: 'Signed judgement sheet', items: sheet ? [
          { label: 'Sheet', value: <a className="text-action underline" href={`/api/v1/projects/${projectId}/tasks/${taskId}/v4/signed-sheet`} target="_blank" rel="noreferrer">{sheet.fileName ?? 'Open the sheet'}</a> },
          { label: 'Verified by', value: sheet.verification?.by ?? '' },
          { label: 'Verification', value: sheet.verification?.note || 'No note' },
        ] : [{ label: 'Sheet', value: 'None attached' }] },
      ]} />
    </div>
  );
}

/** The decision: Approve, or Return to the SME with the reason. Recorded under the person who presses it. */
export function V4DecisionBox({ projectId, taskId, expectedVersion, expectedRevision }: { projectId: string; taskId: string; expectedVersion: number; expectedRevision: number }) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function decide(decision: 'APPROVE' | 'REWORK') {
    if (decision === 'REWORK' && !reason.trim()) return setError('Say why the task is returned.');
    setPending(true);
    setError(null);
    const res = await mutate('POST', `/projects/${projectId}/tasks/${taskId}/decision`, {
      decision, expectedVersion, expectedRevision,
      comments: decision === 'REWORK' ? [{ section: 'S1', text: reason.trim() }] : [],
    });
    setPending(false);
    if (!res.ok) return setError(res.error);
    setReason('');
    router.refresh();
  }
  return (
    <section aria-labelledby="v4-decide" className="card mb-4 flex flex-col gap-3 p-5" data-v4-decision>
      <h3 id="v4-decide" className="font-semibold">Your decision</h3>
      <LongTextBox id="v4-return-reason" label="Reason for returning" help="Needed to return the task. The SME sees it." value={reason} onChange={setReason} limit={4000} />
      {error && <Message kind="error" title={error} />}
      <div className="flex flex-wrap gap-2.5">
        <Button look="main" disabled={pending} onClick={() => void decide('APPROVE')}>Approve</Button>
        <Button disabled={pending} onClick={() => void decide('REWORK')}>Return to the SME</Button>
      </div>
    </section>
  );
}
