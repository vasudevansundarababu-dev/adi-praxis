'use client';

import { useState } from 'react';
import {
  Button, FileUpload, JudgementControl, isJudged, LongTextBox, Message, StatusPill, Table, TextBox, YesNo,
  type ChosenFile, type Judgement,
} from '@praxis/screen-parts';
import { call, upload } from '@/lib/client';

/** I7: the parts of the V4 task screen that are the same for every template. Standard widgets only. */

export interface ScoringView {
  steps: { name: string; establishes: string; mandatory: boolean; finishing: boolean; needsFirst: string[]; parts: string[]; skipWhen?: string[] }[];
  reviews: { name: string; before: string }[];
  gates: { name: string; forbids: string; when: string }[];
  parts: readonly { id: string; name: string; words: string }[];
  criticalFailures: readonly string[];
}
export interface ProcedureItem { id: string; kind: string; subject: string; label: string; help: string }
export interface SignOff { name: string | null; email: string | null; at: string; onBehalf: boolean }
export interface SignedSheet { fileName: string; sizeBytes: number; uploadedAt: string; verification: { by: string; note: string; at: string } }
export interface ProposalItem { itemId: string; target: 'field' | 'procedure' | 'authoring'; label: string; value: unknown; source: { ref: string; quote: string }; proposed: true }
export interface DraftRun { id: string; status: string; reasons: string[]; items: ProposalItem[]; notes: string | null; error: string | null }

const asText = (v: unknown) => (Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v ?? ''));

/** "How it is scored", read-only: the steps, the five parts and the critical failures. No points, weights or pass rule. */
export function ScoringPanel({ scoring }: { scoring: ScoringView }) {
  const partName = (id: string) => scoring.parts.find((p) => p.id === id)?.name ?? id;
  return (
    <div data-scoring className="flex min-w-0 flex-col gap-4">
      <Message kind="information" title="You do not score here.">
        <p>The steps come from the template and cannot be changed. How step results become numbers is set by the suite, not on this screen.</p>
      </Message>
      <Table
        title="The steps and what each must establish" emptyText="The template names no steps."
        columns={[{ id: 'step', label: 'Step' }, { id: 'establishes', label: 'What it must establish' }, { id: 'first', label: 'Needs first' }, { id: 'parts', label: 'Tested on' }, { id: 'mandatory', label: 'Mandatory' }]}
        rows={scoring.steps.map((s, i) => ({ id: `step-${i}`, values: { step: s.name, establishes: s.establishes, first: s.needsFirst.join(', ') || 'Nothing', parts: s.parts.map(partName).join(', '), mandatory: [s.mandatory ? 'Yes' : 'No', s.skipWhen?.length ? `Skip when the final decision is ${s.skipWhen.join(', ')}` : ''].filter(Boolean).join(' · ') } }))}
      />
      <Table
        title="The five things a step is tested on" emptyText="None."
        columns={[{ id: 'part', label: 'Part' }, { id: 'words', label: 'In plain words' }]}
        rows={scoring.parts.map((p) => ({ id: p.id, values: { part: p.name, words: p.words } }))}
      />
      <Table
        title="The critical failures" emptyText="None." note="Any one of these fails the case."
        columns={[{ id: 'n', label: 'Number', number: true }, { id: 'failure', label: 'Critical failure' }]}
        rows={scoring.criticalFailures.map((f, i) => ({ id: `cf-${i}`, values: { n: i + 1, failure: f } }))}
      />
      {scoring.reviews.length > 0 && (
        <Table
          title="Where a person must review" emptyText="None."
          columns={[{ id: 'review', label: 'Review' }, { id: 'before', label: 'Before' }]}
          rows={scoring.reviews.map((r, i) => ({ id: `rv-${i}`, values: { review: r.name, before: r.before } }))}
        />
      )}
    </div>
  );
}

/** What the SME confirms: the rule each step relies on, how each kind of case is recognised, where a person reviews. */
export function ProcedurePanel(p: { items: ProcedureItem[]; values: Record<string, string>; proposed: string[]; errors?: Record<string, string>; readOnly: boolean; offReason?: string; onEnter: (id: string, value: string) => void }) {
  if (!p.items.length) return null;
  return (
    <div data-procedure className="flex min-w-0 flex-col gap-4">
      <h2 className="font-display text-lg font-semibold">Your bank&apos;s procedure</h2>
      <p className="font-sans text-base text-muted sm:text-sm">You confirm these in the one sign-off. Each note says which step it feeds.</p>
      {p.items.map((item) => (
        <LongTextBox
          key={item.id} id={`procedure.${item.id}`} label={item.label} help={`${item.help} Feeds: ${item.subject}.`}
          value={p.values[item.id] ?? ''} onChange={(v) => p.onEnter(item.id, v)} limit={2000}
          readOnly={p.readOnly} offReason={p.offReason} proposed={p.proposed.includes(item.id)} error={p.errors?.[item.id]}
        />
      ))}
    </div>
  );
}

const WORD_OR_PDF = [{ name: 'Word', endings: ['.docx'] }, { name: 'PDF', endings: ['.pdf'] }];
const SHEET_KINDS = [...WORD_OR_PDF, { name: 'PNG or JPEG picture', endings: ['.png', '.jpg', '.jpeg'] }];
const MAX = 20 * 1024 * 1024;

/**
 * Author from a document: upload, the AI proposes with sources, the person judges each value (Correct, Change or
 * Exclude, nothing by default). The kept values go into the person's own draft, unsaved: the AI never saves, submits or
 * signs. The person can ignore it and fill the form by hand.
 */
export function AuthorFromDocument(p: { taskId: string; readOnly: boolean; initial: DraftRun | null; labels?: Record<string, string>; onKeep: (kept: { fields: Record<string, unknown>; procedure: Record<string, string>; authoring?: Record<string, string> }) => void }) {
  const [file, setFile] = useState<ChosenFile | null>(null);
  const [declared, setDeclared] = useState(false);
  const [run, setRun] = useState<DraftRun | null>(p.initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<File | null>(null);
  const [judgements, setJudgements] = useState<Record<string, Judgement & { value?: string }>>({});

  async function poll(id: string) {
    for (let i = 0; i < 120; i++) {
      const r = await call<{ run: DraftRun | null }>('GET', `/me/tasks/${p.taskId}/v4/drafts/latest`);
      if (r.data?.run && r.data.run.id === id && r.data.run.status !== 'RUNNING') { setRun(r.data.run); return; }
      await new Promise((res) => setTimeout(res, 2500));
    }
    setError('The AI is taking longer than usual. Come back to this tab in a minute.');
  }

  async function start() {
    if (!chosen || !declared) return;
    setBusy(true); setError(null); setJudgements({});
    const form = new FormData();
    form.append('declaration', 'true');
    form.append('file', chosen);
    const up = await upload<{ id: string }>(`/me/tasks/${p.taskId}/v4/documents`, form);
    if (!up.data) { setBusy(false); setError(up.error ?? 'The document could not be uploaded.'); return; }
    const r = await call<DraftRun>('POST', `/me/tasks/${p.taskId}/v4/drafts`, { sourceId: up.data.id });
    if (!r.data) { setBusy(false); setError(r.error ?? 'The AI could not start.'); return; }
    setRun(r.data);
    await poll(r.data.id);
    setBusy(false);
  }

  const ready = run?.status === 'READY' ? run : null;
  const judgedAll = ready ? ready.items.every((i) => { const j = judgements[i.itemId]; return j && isJudged(j, { replacementGiven: Boolean(j.value?.trim()) }); }) : false;

  async function keep() {
    if (!ready || !judgedAll) return;
    setBusy(true); setError(null);
    const body = { judgements: ready.items.map((i) => { const j = judgements[i.itemId]!; return { itemId: i.itemId, decision: j.choice, ...(j.choice === 'change' ? { value: j.value } : {}), ...(j.choice === 'exclude' ? { reason: j.reason } : {}) }; }) };
    const r = await call<{ fields: Record<string, unknown>; procedure: Record<string, string>; authoring?: Record<string, string> }>('POST', `/me/tasks/${p.taskId}/v4/drafts/${ready.id}/judgements`, body);
    setBusy(false);
    if (!r.data) { setError(r.error ?? 'Your judgements could not be recorded.'); return; }
    p.onKeep(r.data);
    setRun({ ...ready, status: 'JUDGED' });
  }

  return (
    <section data-author-from-document className="flex min-w-0 flex-col gap-4 rounded-xl border border-line p-4">
      <h2 className="font-display text-lg font-semibold">Author from a document</h2>
      <p className="font-sans text-base text-muted sm:text-sm">Upload your own procedure document. The AI proposes a value for each part, with where it found it. You judge each one. Nothing goes into your draft until you judge it, and you save it yourself. You can also fill the form by hand.</p>
      {error && <Message kind="error" title={error} />}
      {!p.readOnly && (
        <>
          <FileUpload id="author-document" label="Your document" kinds={WORD_OR_PDF} maxBytes={MAX} value={file} onChoose={(f) => { setChosen(f); setFile({ name: f.name, bytes: f.size }); }} onRemove={() => { setChosen(null); setFile(null); }} />
          <YesNo id="author-declaration" label="It holds no real customer data, and I may share it." value={declared} onChange={setDeclared} />
          <div><Button look="main" disabled={!chosen || !declared || busy} onClick={start}>{busy && !ready ? 'Reading the document…' : 'Propose values from it'}</Button></div>
        </>
      )}
      {run?.status === 'RUNNING' && <Message kind="information" title="The AI is reading your document. You can keep working; the proposals appear here." />}
      {run?.status === 'NOT_A_FIT' && <Message kind="error" title="This document cannot be used as it is.">{run.reasons.map((r) => <p key={r}>{r}</p>)}</Message>}
      {run?.status === 'FAILED' && <Message kind="error" title={run.error ?? 'The AI could not propose values from this document.'} />}
      {run?.status === 'JUDGED' && <Message kind="information" title="Your kept values are in your draft. Save to keep them." />}
      {ready && (
        <div data-proposals className="flex min-w-0 flex-col gap-3">
          {ready.notes && <Message kind="information" title="What the document did not say"><p>{ready.notes}</p></Message>}
          {ready.items.map((item) => {
            const j = judgements[item.itemId] ?? { choice: '', reason: '' };
            return (
              <JudgementControl
                key={item.itemId} id={item.itemId} what={p.labels?.[item.itemId] ?? item.label} proposed value={<p className="whitespace-pre-wrap">{asText(item.value)}</p>}
                source={`${item.source.ref}${item.source.quote ? `: “${item.source.quote}”` : ''}`}
                judgement={j} onJudge={(next) => setJudgements((all) => ({ ...all, [item.itemId]: { ...j, ...next } }))}
                replacementGiven={Boolean(j.value?.trim())}
                changeField={<LongTextBox id={`change.${item.itemId}`} label="Your value" value={j.value ?? asText(item.value)} onChange={(v) => setJudgements((all) => ({ ...all, [item.itemId]: { ...j, value: v } }))} />}
              />
            );
          })}
          <div><Button look="main" disabled={!judgedAll || busy} onClick={keep}>Put the kept values in my draft</Button></div>
          {!judgedAll && <p className="font-sans text-base text-muted sm:text-sm">Judge every proposed value first.</p>}
        </div>
      )}
    </section>
  );
}

/** Check and submit: run the check, the one sign-off on the procedure, the signed sheet in Offline mode. */
export function CheckAndSubmit(p: {
  taskId: string; revision: number; readOnly: boolean; unsaved: boolean; offline: boolean; smeName: string;
  signOff: SignOff | null; signedSheet: SignedSheet | null;
  problems: { where: string; text: string }[] | null;
  /** The person's declaration that the task holds no real customer, employer or confidential information. */
  declared: boolean; onDeclare: (value: boolean) => void;
  /** What the sign-off confirms, in words, when the screen signs off more than the procedure. */
  confirmsWords?: string;
  onCheck: () => void; onSigned: (signOff: SignOff, revision: number) => void; onSheet: (sheet: SignedSheet, revision: number) => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [sheet, setSheet] = useState<File | null>(null);
  const [by, setBy] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const off = p.readOnly ? 'This task is read-only.' : p.unsaved ? 'Save your changes first.' : undefined;

  async function signOff() {
    setBusy(true); setError(null);
    const r = await call<{ signOff: SignOff; revision: number }>('POST', `/me/tasks/${p.taskId}/v4/sign-off`, { expectedRevision: p.revision, confirm: true });
    setBusy(false);
    if (!r.data) { setError(r.error ?? 'The sign-off was not recorded.'); return; }
    p.onSigned(r.data.signOff, r.data.revision);
  }
  async function attach() {
    if (!sheet || !by.trim()) return;
    setBusy(true); setError(null);
    const form = new FormData();
    form.append('verifiedBy', by.trim());
    form.append('verification', note.trim());
    form.append('file', sheet);
    const r = await upload<{ signedSheet: SignedSheet; revision: number }>(`/me/tasks/${p.taskId}/v4/signed-sheet`, form);
    setBusy(false);
    if (!r.data) { setError(r.error ?? 'The signed sheet was not attached.'); return; }
    p.onSheet(r.data.signedSheet, r.data.revision);
    setSheet(null);
  }

  return (
    <div data-check-and-submit className="flex min-w-0 flex-col gap-4">
      {error && <Message kind="error" title={error} />}
      {p.offline && (
        <Message kind="information" title={`Offline mode: you are entering this on ${p.smeName}'s behalf.`}>
          <p>The sign-off is marked as entered on their behalf. Attach their signed judgement sheet as proof.</p>
        </Message>
      )}
      <section className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4">
        <h2 className="font-display text-lg font-semibold">1. Run the check</h2>
        <div><Button disabled={p.unsaved} onClick={p.onCheck}>Run the check</Button></div>
        {p.unsaved && <p className="font-sans text-base text-muted sm:text-sm">Save your changes first.</p>}
        {p.problems && (p.problems.length
          ? <Message kind="warning" title={`${p.problems.length === 1 ? '1 thing' : `${p.problems.length} things`} to fix before you submit.`}><ul className="list-disc pl-5">{p.problems.map((x) => <li key={`${x.where}-${x.text}`}>{x.where}: {x.text}</li>)}</ul></Message>
          : <Message kind="information" title="The check found nothing to fix. You can submit." />)}
      </section>
      <section data-sign-off className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4">
        <h2 className="font-display text-lg font-semibold">2. Sign off the procedure</h2>
        <p className="font-sans text-base sm:text-sm">{p.confirmsWords ?? 'You confirm the rule each step relies on at your bank, how each kind of case is recognised, and where a person reviews.'}</p>
        {p.signOff
          ? <p data-signed-off><StatusPill look="good">Signed off</StatusPill>{' '}by {p.signOff.name ?? 'the SME'}{p.signOff.onBehalf ? ', entered on their behalf' : ''}, {new Date(p.signOff.at).toLocaleString()}</p>
          : (
            <>
              <YesNo id="sign-off-confirm" label={`${p.offline ? `${p.smeName} confirms` : 'I confirm'} the procedure as saved.`} value={confirm} onChange={setConfirm} offReason={off} />
              <div><Button look="main" disabled={!confirm || Boolean(off) || busy} onClick={signOff}>Sign off</Button></div>
            </>
          )}
      </section>
      {p.offline && (
        <section data-signed-sheet className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4">
          <h2 className="font-display text-lg font-semibold">3. The signed judgement sheet</h2>
          {p.signedSheet && (
            <p>
              <StatusPill look="good">Attached</StatusPill>{' '}
              <a className="text-action underline" href={`/api/v1/me/tasks/${p.taskId}/v4/signed-sheet`}>{p.signedSheet.fileName}</a>
              {' '}· Verified by {p.signedSheet.verification.by}{p.signedSheet.verification.note ? `: ${p.signedSheet.verification.note}` : ''}
            </p>
          )}
          {!p.readOnly && (
            <>
              <FileUpload id="signed-sheet" label={p.signedSheet ? 'Replace the signed sheet' : 'The signed sheet'} kinds={SHEET_KINDS} maxBytes={MAX} value={sheet ? { name: sheet.name, bytes: sheet.size } : null} onChoose={setSheet} onRemove={() => setSheet(null)} />
              <TextBox id="signed-sheet-by" label="Verified by" help="Your name: you checked that the sheet is signed and matches what is entered." value={by} onChange={setBy} limit={200} />
              <LongTextBox id="signed-sheet-note" label="Verification note" value={note} onChange={setNote} limit={1000} />
              <div><Button disabled={!sheet || !by.trim() || busy} onClick={attach}>Attach the signed sheet</Button></div>
            </>
          )}
        </section>
      )}
      <section data-declaration className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4">
        <h2 className="font-display text-lg font-semibold">{p.offline ? '4' : '3'}. Before you submit</h2>
        <YesNo id="synthetic-declaration" label="The task holds no real customer, employer or confidential information." value={p.declared} onChange={p.onDeclare} offReason={p.readOnly ? 'This task is read-only.' : undefined} />
      </section>
    </div>
  );
}
