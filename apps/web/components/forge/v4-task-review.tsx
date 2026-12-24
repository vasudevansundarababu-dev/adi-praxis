'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, LongTextBox, Message, RecordView, StatusPill } from '@praxis/screen-parts';
import { mutate } from '@/lib/client-api';
import { plainWords } from '@praxis/shared';

/** I8: a submitted Studio V4 task as the Admin or PM reads it, and their decision: Approve, or Return with a reason. */
export type V4ReviewView = {
  scopeRecordKinds?: string[] | null;
  setupFlags?: { step: string; parts: string[] }[];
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
  /** 20 Dec 2026: the new authoring tabs as submitted (present when the project names a rule library). */
  authoring?: Authoring | null;
  authoringLabels?: Labels | null;
};

type Labels = { failure: Record<string, string>; output: Record<string, string>; who: Record<string, string>; environments: Record<string, string>; facts: Record<string, string>; caseKinds: Record<string, string> };

type Authoring = {
  assignment?: { title?: string; trigger?: string; businessContext?: string; deliverable?: string; caseKinds?: string[]; scope?: string; language?: string };
  inputs?: { inputContract?: string; environment?: string; failure?: string };
  steps?: Record<string, { rules?: { ruleKey: string; version: number; appliesTo?: string; rationale?: string; exception?: string }[]; duties?: { action?: string; tool?: string; failure?: string }[] }>;
  rights?: { action?: string; who?: string; approval?: string; irreversible?: boolean; escalateWhen?: string; escalateTo?: string }[];
  reviews?: { name?: string; who?: string; where?: string }[];
  situations?: { facts?: { fact: string; value: unknown }[]; cases?: number; note?: string }[];
  output?: Record<string, boolean>;
  provenance?: { sources?: string; reviewerNotes?: string };
};

/** The new authoring as the reviewer reads it: every tab, plain words, nothing editable. */
export function authoringSections(a: Authoring, l: Labels | null = null) {
  const say = (map: keyof Labels, v: string) => l?.[map]?.[v] ?? plainWords(v);
  const pre = (t: string) => <span className="whitespace-pre-wrap">{t || 'Not entered'}</span>;
  return [
    { heading: 'Assignment', items: [
      { label: 'Title', value: pre(a.assignment?.title ?? '') }, { label: 'Trigger', value: pre(a.assignment?.trigger ?? '') },
      { label: 'Case kinds', value: pre((a.assignment?.caseKinds ?? []).map((k) => say('caseKinds', k)).join(', ')) }, { label: 'Scope note', value: pre(a.assignment?.scope ?? '') },
    ] },
    { heading: 'Inputs and tools', items: [
      { label: 'Input contract', value: pre(a.inputs?.inputContract ?? '') }, { label: 'Environment version', value: pre(a.inputs?.environment ? say('environments', a.inputs.environment) : '') },
      { label: 'When a tool fails', value: pre(a.inputs?.failure ? say('failure', a.inputs.failure) : '') },
    ] },
    { heading: 'Library rules per step', items: Object.entries(a.steps ?? {}).map(([step, s]) => ({
      label: step, value: pre((s.rules ?? []).map((r) => `${r.ruleKey} v${r.version}${r.rationale ? ` · ${r.rationale}` : ''}`).join('\n')),
    })) },
    { heading: 'Decision rights and reviews', items: [
      ...(a.rights ?? []).map((r, i) => ({ label: `Right ${i + 1}`, value: pre(`${r.action ?? ''} · ${r.who ? say('who', r.who) : ''}${r.approval ? ` · approval: ${r.approval}` : ''}${r.irreversible ? ' · irreversible' : ''}`) })),
      ...(a.reviews ?? []).map((r, i) => ({ label: `Review ${i + 1}`, value: pre(`${r.name ?? ''} · ${r.who ?? ''} · ${r.where ?? ''}`) })),
    ] },
    { heading: 'Coverage (data requests for the RL Gym)', items: (a.situations ?? []).map((s, i) => ({
      label: `Situation ${i + 1} · ${s.cases ?? 0} cases`, value: pre((s.facts ?? []).map((f) => `${say('facts', f.fact)} = ${typeof f.value === 'string' ? plainWords(f.value) : f.value === true ? 'yes' : f.value === false ? 'no' : f.value && typeof f.value === 'object' && 'from' in f.value ? `${String((f.value as { from: unknown }).from)} to ${String((f.value as { to?: unknown }).to ?? '')}` : String(f.value)}`).join('\n')),
    })) },
    { heading: 'Output parts', items: [{ label: 'Chosen', value: pre(Object.entries(a.output ?? {}).filter(([, on]) => on).map(([k]) => say('output', k)).join(', ')) }] },
    { heading: 'Provenance', items: [{ label: 'Sources', value: pre(a.provenance?.sources ?? '') }, { label: 'Notes for the reviewer', value: pre(a.provenance?.reviewerNotes ?? '') }] },
  ].filter((sec) => sec.items.length);
}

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
      {view.scopeRecordKinds != null && <RecordView title="Scope" sections={[{
        heading: 'Record access', items: [{ label: 'Record kinds the agent may read', value: view.scopeRecordKinds.join(', ') || 'None selected' }],
      }]} />}
      {groups.length > 0 && <RecordView title="What the SME entered" sections={groups} />}
      {(view.setupFlags ?? []).length > 0 && <Message kind="warning" title="Project Setup was corrected after this task was saved. These steps have associated rules and changed:">
        <ul className="list-disc pl-5">{view.setupFlags!.map((f) => <li key={f.step}>{f.step}: {f.parts.map((p) => p.replace(/_/g, ' ')).join(', ')}</li>)}</ul>
        <p>Export waits until the SME has looked at them: send the task back for rework, and approve it again after the SME saves and resubmits.</p></Message>}
      {view.authoring && <RecordView title="The task as the SME authored it" sections={authoringSections(view.authoring, view.authoringLabels ?? null)} />}
      {view.procedure.length > 0 && <RecordView title="The procedure the SME confirms" sections={[{
        heading: 'Rule, recognition and review at the bank',
        items: view.procedure.map((p) => ({ label: p.label, value: <span className="whitespace-pre-wrap">{p.value || 'Not entered'}</span> })),
      }]} />}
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
