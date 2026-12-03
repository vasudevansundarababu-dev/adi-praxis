'use client';

import {
  authorFieldsOf,
  decisionsOf,
  DOC_GAP_CHANGE_LABEL,
  docCaseChoices,
  keyOutputFields,
  keyOutputsText,
  taskSectionsOf,
  templateCriterionCheckOf,
  valueAtPath,
  type DocFit,
  type DocItem,
  type DocJudgement,
  type DocLibraryFill,
  type DocSource,
  type TaskContextV2,
  type TemplateProfileV2,
} from '@praxis/shared';
import { useEffect, useRef, useState } from 'react';
import { call, upload } from '@/lib/client';

/**
 * E-027 §7 and §7.1 (owner, 1 and 2 Dec 2026): "Author with AI from my document" on the SME task screen of a v2 task.
 * 1. Upload: Word or PDF files, and the task's case (or the AI finds the part of the documents about it).
 * 2. The fit check comes first: when the project lacks what the document needs, nothing is filled, each gap is listed
 *    and the Admin follows up.
 * 3. A proposal for each tab, each value with where it came from. Nothing is in the draft yet.
 * 4. The SME marks every item Correct, Change (edited inline) or Exclude; a value that disagrees with the computed key
 *    needs one line of reason.
 * 5. Apply puts the kept items into the SME's draft, which saves as usual. The SME submits; the AI never saves without
 *    Apply, never submits and never decides. Errors are shown as the server words them. The screen never says "skill".
 */

export interface DocDraftProblem {
  section: string;
  path: string;
  message: string;
  level: 'problem' | 'warning';
}
export interface DocDraftRun {
  id: string;
  sourceId: string;
  sourceIds?: string[];
  caseId?: string | null;
  status: 'RUNNING' | 'NOT_A_FIT' | 'READY' | 'FAILED' | 'JUDGED';
  stage: string;
  model: string | null;
  fit: DocFit | null;
  items: DocItem[];
  problems: DocDraftProblem[];
  notes: string | null;
  judgements: { itemId: string; decision: DocJudgement; changed?: boolean; value?: unknown; reason?: string }[] | null;
  error: { kind: string; message: string } | null;
  startedAt: string;
  finishedAt: string | null;
  shownAt?: string | null;
  judgedAt: string | null;
  /** D-192: when the kept items went into the saved draft (Apply). */
  appliedAt?: string | null;
}
export interface DocDraftSource {
  id: string;
  fileName: string;
  sizeBytes: number;
  textChars: number;
  uploadedAt?: string;
}
export interface DocDraftLatest {
  run: DocDraftRun | null;
  sources: DocDraftSource[];
}
export interface DocChoice {
  decision: DocJudgement;
}

/** E-027 §7.1: up to 5 Word or PDF files of up to 20 MB each. */
export const DOC_MAX_FILES = 5;
export const DOC_MAX_MB = 20;

const button = 'rounded-md border border-line px-3 py-1.5 text-sm';
const input = 'mt-1 w-full min-w-0 rounded-md border border-line bg-surface px-2 py-1.5';
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
/** JSON with object keys in order, so two equal values compare equal. */
const stable = (v: unknown): string => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v ?? null));

export const JUDGEMENT_LABEL: Record<DocJudgement, string> = { correct: 'Correct', change: 'Change', exclude: 'Exclude' };

/** The chip beside a proposed value: where it comes from. */
export function sourceChip(s: DocSource): string {
  if (s.kind === 'document') return s.ref && s.ref !== 'the document' ? `Your document, ${s.ref}` : 'Your document';
  if (s.kind === 'rule') return `Rule ${s.ref}`;
  if (s.kind === 'sop') return `SOP ${s.ref}`;
  if (s.kind === 'case') return `Case ${s.ref}`;
  if (s.kind === 'record') return `Record ${s.ref}`;
  if (s.kind === 'key') return 'Computed key';
  if (s.kind === 'library') return 'From the rule library';
  return 'The template';
}

/** A short text for any value (the computed key, a list). */
const plain = (v: unknown): string => (Array.isArray(v) ? v.map(plain).join(', ') : isObj(v) ? Object.entries(v).map(([k, x]) => `${k}: ${plain(x)}`).join('; ') : v === undefined || v === null || v === '' ? '(empty)' : String(v));

/** A proposed value as the SME reads it (with the form: a case's trigger values, a criterion the template checks). */
export function previewOf(it: DocItem, form?: TemplateProfileV2): string {
  const v = it.value;
  switch (it.target.kind) {
    case 'field':
      if (Array.isArray(v)) return v.join(', ');
      if (typeof v === 'boolean') return v ? 'Yes' : 'No';
      return v === undefined || v === null || v === '' ? '(empty)' : String(v);
    case 'sop': {
      const o = isObj(v) ? v : {};
      const c = strs(o.conditional);
      return `Primary: ${String(o.primary ?? '')}. Conditional: ${c.length ? c.join(', ') : 'none'}.`;
    }
    case 'decision_point': {
      const o = isObj(v) ? v : {};
      const rec = strs(o.record);
      return [String(o.step ?? ''), o.ruleId ? `Rule: ${String(o.ruleId)}` : '', o.sopId ? `Leads to: ${String(o.sopId)}` : '', rec.length ? `Record: ${rec.join(', ')}` : ''].filter(Boolean).join(' · ');
    }
    case 'case': {
      const o = isObj(v) ? v : {};
      const e = isObj(o.expected) ? o.expected : {};
      const fx = isObj(o.baseFixture) ? `${String(o.baseFixture.datasetAlias)} v${String(o.baseFixture.datasetVersion)}, ${String(o.baseFixture.caseId)}` : String(o.caseId ?? '');
      const controls = strs(e.criticalControls);
      const evidence = strs(e.evidenceIds);
      // D-191: the values the template's checks compare (C1: the trigger result and checks); missing ones are picked on the tab.
      const keyFields = form ? keyOutputFields(form) : [];
      const keyText = keyFields.length ? keyOutputsText(keyFields, e.outputs) || `${keyFields.map((f) => f.label).join(' and ')}: (you pick them on the tab)` : '';
      return [`Fixture: ${fx}`, `Change: ${String(o.change ?? '')}`, `Expected decision: ${e.decision ? String(e.decision) : '(you pick it on the tab)'}`, keyText, evidence.length ? `Decisive evidence: ${evidence.join(', ')}` : '', controls.length ? `Critical controls: ${controls.join(', ')}` : ''].filter(Boolean).join(' · ');
    }
    case 'criterion': {
      const o = isObj(v) ? v : {};
      const g = form && templateCriterionCheckOf(form.declaredScale, o.criterionId) ? 'checked by the template' : isObj(o.grader) && o.grader.kind ? String(o.grader.kind) : 'you pick the grader on the tab';
      return `${String(o.criterionId ?? '')}${typeof o.points === 'number' ? ` (${o.points} points, ${g})` : ` (${g})`}: ${String(o.text ?? '')}`;
    }
    case 'citation': {
      const o = isObj(v) ? v : {};
      // D-195: named as on the Applicable rules tab; what the rule library gave (the document didn't) is marked beside the
      // value, so nothing is filled silently.
      const fills = new Set<DocLibraryFill>(it.sources.flatMap((s) => (s.kind === 'library' ? (s.fills ?? []) : [])));
      const lib = (k: DocLibraryFill) => (fills.has(k) ? ' (from the rule library)' : '');
      return [
        `${String(o.ruleId ?? '')}${o.ruleVersion !== undefined ? ` version ${String(o.ruleVersion)}` : ''}`,
        o.locator ? `Source page / clause${lib('locator')}: ${String(o.locator)}` : '',
        o.appliesTo ? `Applies to: ${String(o.appliesTo)}` : '',
        o.rationale ? `Applicability rationale${lib('rationale')}: ${String(o.rationale)}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
    }
    case 'profile': {
      const o = isObj(v) ? v : {};
      return `${String(o.profileKey ?? '')} version ${String(o.profileVersion ?? '')}`;
    }
  }
}

/** The inline control a Change opens; null when the item is kept as proposed and changed on its tab after applying. */
export type ChangeControl = { kind: 'text' | 'long_text' | 'number' | 'date' } | { kind: 'select'; options: string[] } | null;

export function changeControlOf(form: TemplateProfileV2, it: DocItem): ChangeControl {
  const t = it.target;
  if (t.kind === 'field') {
    const s = taskSectionsOf(form).find((x) => x.key === it.section);
    const f = s ? authorFieldsOf(s).find((x) => x.key === t.field) : undefined;
    if (!f) return null;
    if (f.type === 'text' || f.type === 'long_text' || f.type === 'number' || f.type === 'date') return { kind: f.type };
    if (f.type === 'pick_list' && f.options?.length) return { kind: 'select', options: f.options.map((o) => o.value) };
    return null;
  }
  if (t.kind === 'decision_point' || t.kind === 'criterion') return { kind: 'long_text' };
  if (t.kind === 'case') {
    const d = decisionsOf(form);
    return d?.length ? { kind: 'select', options: d } : null;
  }
  return null;
}

/** What a Change starts from in its control. */
export function editStartOf(it: DocItem): string {
  const v = it.value;
  if (it.target.kind === 'field') return v === undefined || v === null ? '' : String(v);
  const o = isObj(v) ? v : {};
  if (it.target.kind === 'decision_point') return String(o.step ?? '');
  if (it.target.kind === 'criterion') return String(o.text ?? '');
  if (it.target.kind === 'case') return isObj(o.expected) && typeof o.expected.decision === 'string' ? o.expected.decision : '';
  return '';
}

/** The changed value sent for an item, built from the SME's edit (the server checks it again). */
export function changedValueOf(form: TemplateProfileV2, it: DocItem, edit: string): unknown {
  const c = changeControlOf(form, it);
  if (!c) return undefined;
  if (it.target.kind === 'field') return c.kind === 'number' ? (edit.trim() === '' ? undefined : Number(edit)) : edit;
  const o = isObj(it.value) ? it.value : {};
  if (it.target.kind === 'decision_point') return { ...o, step: edit };
  if (it.target.kind === 'criterion') return { ...o, text: edit };
  if (it.target.kind === 'case') return { ...o, expected: { ...(isObj(o.expected) ? o.expected : {}), decision: edit } };
  return undefined;
}

/** Whether the SME's changed value disagrees with the item's computed key (then one line of reason is needed). */
export function disagreesWithKey(form: TemplateProfileV2, it: DocItem, choice: DocChoice | undefined, edit: string | undefined): boolean {
  if (!it.key || choice?.decision !== 'change') return false;
  const v = changedValueOf(form, it, edit ?? editStartOf(it));
  return v !== undefined && stable(valueAtPath(v, it.key.path)) !== stable(it.key.value);
}

/** How many items still need the SME's judgement (a Change with a control needs a value; a key disagreement a reason). */
export function itemsLeft(form: TemplateProfileV2, items: DocItem[], choices: Record<string, DocChoice>, edits: Record<string, string>, reasons: Record<string, string> = {}): number {
  return items.filter((it) => {
    const c = choices[it.id];
    if (!c) return true;
    if (c.decision === 'change' && !!changeControlOf(form, it) && !(edits[it.id] ?? editStartOf(it)).trim()) return true;
    return disagreesWithKey(form, it, c, edits[it.id]) && (reasons[it.id] ?? '').trim().length < 3;
  }).length;
}

/** The task's tabs the proposal is grouped by (the agent's answer form is never proposed). */
export function proposalTabsOf(form: TemplateProfileV2) {
  return taskSectionsOf(form).filter((s) => s.kind !== 'output');
}

function ChangeInput({ id, label, control, value, set }: { id: string; label: string; control: NonNullable<ChangeControl>; value: string; set: (v: string) => void }) {
  return (
    <label className="block text-sm" htmlFor={id}>
      <span className="font-medium">Your value for {label}</span>
      {control.kind === 'select' ? (
        <select id={id} className={input} value={value} onChange={(e) => set(e.target.value)}>
          <option value="">Choose…</option>
          {control.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : control.kind === 'long_text' ? (
        <textarea id={id} className={input} rows={3} value={value} onChange={(e) => set(e.target.value)} />
      ) : (
        <input id={id} className={input} type={control.kind === 'text' ? 'text' : control.kind} value={value} onChange={(e) => set(e.target.value)} />
      )}
    </label>
  );
}

function ItemRow({ form, runId, it, choice, edit, reason, choose, setEdit, setReason, tabTitle }: { form: TemplateProfileV2; runId: string; it: DocItem; choice: DocChoice | undefined; edit: string | undefined; reason: string | undefined; choose: (d: DocJudgement) => void; setEdit: (v: string) => void; setReason: (v: string) => void; tabTitle: string }) {
  const control = changeControlOf(form, it);
  const quote = it.sources.find((s) => s.quote)?.quote;
  const name = `doc-${runId}-${it.id}`;
  const disagree = disagreesWithKey(form, it, choice, edit);
  return (
    <div className="space-y-1 border-t border-line pt-2 first:border-t-0 first:pt-0" data-doc-item={it.id}>
      <p className="text-sm font-medium">{it.label}</p>
      <p className="whitespace-pre-wrap break-words text-sm">{previewOf(it, form)}</p>
      <ul className="flex flex-wrap gap-1" aria-label={`Where ${it.label} comes from`} data-doc-sources>
        {it.sources.map((s, i) => (
          <li key={i} className="rounded-full border border-line px-2 py-0.5 text-xs" data-source-kind={s.kind}>
            {sourceChip(s)}
          </li>
        ))}
        {it.key && !it.sources.some((s) => s.kind === 'key') && (
          <li className="rounded-full border border-line px-2 py-0.5 text-xs" data-source-kind="key">
            Computed key
          </li>
        )}
      </ul>
      {quote && <blockquote className="border-l-2 border-line pl-2 text-xs text-fg-muted">“{quote}”</blockquote>}
      {it.key && <p className="text-xs text-fg-muted" data-doc-key>The expected result worked out from the rules: {plain(it.key.value)}</p>}
      <div role="radiogroup" aria-label={`Your judgement of ${it.label}`} className="flex flex-wrap gap-4 text-sm">
        {(['correct', 'change', 'exclude'] as const).map((d) => (
          <label key={d} className="flex items-center gap-1">
            <input type="radio" name={name} value={d} checked={choice?.decision === d} onChange={() => choose(d)} />
            {JUDGEMENT_LABEL[d]}
          </label>
        ))}
      </div>
      {choice?.decision === 'change' &&
        (control ? (
          <ChangeInput id={`${name}-value`} label={it.label} control={control} value={edit ?? editStartOf(it)} set={setEdit} />
        ) : (
          <p className="text-xs text-fg-muted">Kept as proposed. Change it on the {tabTitle} tab after applying.</p>
        ))}
      {disagree && (
        <label className="block text-sm" htmlFor={`${name}-reason`}>
          <span className="font-medium">Your value differs from the computed key. Why? (one line)</span>
          <input id={`${name}-reason`} className={input} type="text" maxLength={300} value={reason ?? ''} onChange={(e) => setReason(e.target.value)} />
          <span className="block text-xs text-fg-muted">Your value is kept. The difference goes to your Admin as a possible data or rule problem.</span>
        </label>
      )}
    </div>
  );
}

/**
 * D-192: puts the kept items into the SME's draft (the screen saves it) and, once it is saved, records when, for the
 * owner's timing comparison. A failed record never blocks the SME.
 */
export async function applyAndRecord(taskId: string, runId: string, kept: DocItem[], apply: (kept: DocItem[]) => Promise<boolean>, post: (path: string) => Promise<unknown> = (path) => call('POST', path, {})): Promise<boolean> {
  const saved = await apply(kept);
  if (saved) await post(`/me/tasks/${taskId}/document-drafts/${runId}/applied`).catch(() => undefined);
  return saved;
}

/** `initial` and `initialOpen` are for a screen that already holds the latest run (and for tests); otherwise it loads. */
export function DocumentDraftCard({ taskId, form, ctx, apply, defaultCaseId = null, job = null, initial, initialOpen }: { taskId: string; form: TemplateProfileV2; ctx: TaskContextV2; apply: (kept: DocItem[]) => Promise<boolean>; defaultCaseId?: string | null; job?: { count: number } | null; initial?: DocDraftLatest; initialOpen?: boolean }) {
  const [latest, setLatest] = useState<DocDraftLatest | null>(initial ?? null);
  const [open, setOpen] = useState(initialOpen ?? (!!initial?.run && ['RUNNING', 'READY'].includes(initial.run.status)));
  const [files, setFiles] = useState<File[]>([]);
  const [caseId, setCaseId] = useState<string>(defaultCaseId ?? '');
  const [declared, setDeclared] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, DocChoice>>({});
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [done, setDone] = useState<string | null>(null);
  const [another, setAnother] = useState(false);
  const shown = useRef<string | null>(null);
  const run = latest?.run ?? null;
  // D-194: a job has no one case (its cases are the queue), so there is no case to pick.
  const cases = job ? [] : docCaseChoices(ctx);

  useEffect(() => {
    if (initial) return;
    let live = true;
    void call<DocDraftLatest>('GET', `/me/tasks/${taskId}/document-drafts/latest`).then((r) => {
      if (!live) return;
      if (!r.ok || !r.data) return setError(r.error);
      setLatest(r.data);
      if (r.data.run && ['RUNNING', 'READY'].includes(r.data.run.status)) setOpen(true);
    });
    return () => {
      live = false;
    };
  }, [taskId, initial]);

  // While the AI works, the screen asks for the run every few seconds.
  useEffect(() => {
    if (!run || run.status !== 'RUNNING') return;
    const t = setTimeout(async () => {
      const r = await call<DocDraftRun>('GET', `/me/tasks/${taskId}/document-drafts/${run.id}`);
      if (!r.ok || !r.data) return setError(r.error);
      setError(null);
      setLatest((l) => ({ sources: l?.sources ?? [], run: r.data }));
    }, 2500);
    return () => clearTimeout(t);
  }, [run, taskId]);

  // For the owner's timing comparison: the first time the SME sees a proposal.
  useEffect(() => {
    if (!open || !run || run.status !== 'READY' || run.shownAt || shown.current === run.id) return;
    shown.current = run.id;
    void call('POST', `/me/tasks/${taskId}/document-drafts/${run.id}/shown`, {});
  }, [open, run, taskId]);

  async function start(sourceIds: string[], uploaded: DocDraftSource[] = []) {
    setBusy('Starting…');
    const r = await call<DocDraftRun>('POST', `/me/tasks/${taskId}/document-drafts`, { sourceIds, caseId: job ? null : caseId || null });
    setBusy(null);
    if (!r.ok || !r.data) return setError(r.error);
    setChoices({});
    setEdits({});
    setReasons({});
    setDone(null);
    setAnother(false);
    setLatest((l) => ({ run: r.data, sources: [...uploaded, ...(l?.sources ?? []).filter((s) => !uploaded.some((u) => u.id === s.id))] }));
  }

  async function readDocuments() {
    if (!files.length || !declared) return;
    setError(null);
    const uploaded: DocDraftSource[] = [];
    for (const [i, file] of files.entries()) {
      setBusy(files.length > 1 ? `Uploading ${file.name} (${i + 1} of ${files.length})…` : 'Uploading your document…');
      const fd = new FormData();
      // Fields before the file: the server reads them from the stream first.
      fd.append('declaration', String(declared));
      fd.append('file', file);
      const up = await upload<DocDraftSource>(`/me/tasks/${taskId}/document-drafts/sources`, fd);
      if (!up.ok || !up.data) {
        setBusy(null);
        return setError(`${file.name}: ${up.error}`);
      }
      uploaded.push(up.data);
    }
    setFiles([]);
    await start(uploaded.map((u) => u.id), uploaded);
  }

  async function send(judgements: { itemId: string; decision: DocJudgement; value?: unknown; reason?: string }[]) {
    if (!run) return;
    setError(null);
    setBusy('Putting the kept items into your draft…');
    const r = await call<{ kept: DocItem[]; repeated: boolean }>('POST', `/me/tasks/${taskId}/document-drafts/${run.id}/judgements`, { judgements });
    if (!r.ok || !r.data) {
      setBusy(null);
      return setError(r.error);
    }
    const saved = await applyAndRecord(taskId, run.id, r.data.kept, apply);
    setBusy(null);
    setLatest((l) => (l?.run ? { ...l, run: { ...l.run, status: 'JUDGED', judgedAt: l.run.judgedAt ?? new Date().toISOString(), judgements: l.run.judgements ?? judgements } } : l));
    setDone(`${r.data.kept.length} of ${run.items.length} items are in your draft${saved ? ' and saved' : ''}. Check each tab and change anything you need, then run the checks and submit as usual.`);
    if (!saved) setError('Your draft could not be saved just now. Your changes are kept on this screen; use Save on any tab to try again.');
  }

  function applyKept() {
    if (!run) return;
    const judgements = run.items.map((it) => {
      const c = choices[it.id]!;
      const value = c.decision === 'change' ? changedValueOf(form, it, edits[it.id] ?? editStartOf(it)) : undefined;
      const reason = disagreesWithKey(form, it, c, edits[it.id]) ? reasons[it.id]?.trim() : undefined;
      return { itemId: it.id, decision: c.decision, ...(value !== undefined ? { value } : {}), ...(reason ? { reason } : {}) };
    });
    void send(judgements);
  }

  const tabs = proposalTabsOf(form);
  const left = run?.status === 'READY' ? itemsLeft(form, run.items, choices, edits, reasons) : 0;
  const canUpload = !run || ['NOT_A_FIT', 'FAILED', 'JUDGED'].includes(run.status) || another;
  const kept = (run?.judgements ?? []).filter((j) => j.decision !== 'exclude').length;
  const excluded = (run?.judgements ?? []).filter((j) => j.decision === 'exclude').length;
  const read = run ? (run.sourceIds?.length ? run.sourceIds : [run.sourceId]).map((id) => latest?.sources.find((s) => s.id === id)?.fileName).filter(Boolean) : [];
  const gaps = run?.fit?.gaps ?? [];
  const part = run?.fit?.part ?? null;

  return (
    <section aria-labelledby="doc-draft-heading" className="space-y-3 rounded-md border border-line p-3" data-document-draft>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="doc-draft-heading" className="text-base font-semibold">
          Author with AI from my document
        </h2>
        <button type="button" className={`${button} ml-auto`} aria-expanded={open} {...(open ? { 'aria-controls': 'doc-draft-body' } : {})} onClick={() => setOpen((o) => !o)} data-doc-toggle>
          {open ? 'Hide' : 'Open'}
        </button>
      </div>
      <p className="text-sm text-fg-muted">Upload your own write-up of this case. The AI fills each tab and shows where every value came from. You mark each one Correct, Change or Exclude. Nothing is saved until you press Apply, and only you can Submit.</p>
      {open && (
        <div id="doc-draft-body" className="space-y-3">
          {error && (
            <p role="alert" className="text-sm text-error" data-doc-error>
              {error}
            </p>
          )}
          {done && (
            <p role="status" className="text-sm" data-doc-done>
              {done}
            </p>
          )}
          {busy && (
            <p role="status" className="text-sm">
              {busy}
            </p>
          )}

          {run?.status === 'RUNNING' && (
            <p role="status" aria-live="polite" className="rounded-md border border-line p-2 text-sm" data-doc-running={run.stage}>
              {run.stage === 'fit' ? 'Checking the document fits this task and the project…' : 'Writing a proposal for each tab…'} This can take a few minutes. You can keep working on the tabs meanwhile.
            </p>
          )}

          {run?.status === 'NOT_A_FIT' && run.fit && (
            <div className="space-y-1 rounded-md border border-warning p-2 text-sm" data-doc-not-a-fit>
              <p className="font-medium">{gaps.length ? 'This document doesn’t fit this project yet.' : 'This document doesn’t fit this task.'}</p>
              <p>{run.fit.summary}</p>
              {gaps.length > 0 && (
                <ul className="list-disc pl-5" aria-label="What the project lacks" data-doc-gaps>
                  {gaps.map((g, i) => (
                    <li key={i} data-gap-change={g.change}>
                      {g.need}
                      {g.detail ? ` (${g.detail})` : ''}. <span className="text-fg-muted">Needed: {DOC_GAP_CHANGE_LABEL[g.change]}.</span>
                    </li>
                  ))}
                </ul>
              )}
              <ul className="list-disc pl-5">
                {run.fit.reasons.map((r, i) => (
                  <li key={i}>{r}</li>
                ))}
              </ul>
              <p>{gaps.length ? 'Nothing was filled. Your Admin will follow up; you don’t need to create any data. You can fill the tabs yourself meanwhile.' : 'Nothing was changed. Upload another document, or fill the tabs yourself.'}</p>
            </div>
          )}

          {run?.status === 'FAILED' && (
            <div className="space-y-2" data-doc-failed>
              <p role="alert" className="text-sm text-error">
                {run.error?.message ?? 'The AI could not finish. Your draft is unchanged.'}
              </p>
              <button type="button" className={button} disabled={!!busy} onClick={() => void start(run.sourceIds?.length ? run.sourceIds : [run.sourceId])}>
                Try again with the same document
              </button>
            </div>
          )}

          {run?.status === 'READY' && (
            <div className="space-y-3" data-doc-proposal>
              {run.fit && <p className="text-sm">{run.fit.summary}</p>}
              {(part || read.length > 0) && (
                <p className="text-sm text-fg-muted" data-doc-part>
                  {read.length > 0 ? `Read: ${read.join(', ')}. ` : ''}
                  {part ? `Used: ${part.label}${part.caseId ? ` (case ${part.caseId})` : ''}${part.where ? `, ${part.where}` : ''}.` : ''}
                </p>
              )}
              {tabs.map((s) => {
                const items = run.items.filter((i) => i.section === s.key);
                const cover = run.fit?.covers.find((c) => c.section === s.key);
                const probs = run.problems.filter((p) => p.section === s.key);
                return (
                  <fieldset key={s.key} className="min-w-0 space-y-2 rounded-md border border-line p-3" data-doc-tab={s.key}>
                    <legend className="px-1 text-sm font-semibold">{s.title}</legend>
                    {items.length === 0 && <p className="text-sm text-fg-muted">Nothing proposed for this tab{cover?.note ? ` (${cover.note})` : ''}. Fill it yourself.</p>}
                    {items.map((it) => (
                      <ItemRow
                        key={it.id}
                        form={form}
                        runId={run.id}
                        it={it}
                        tabTitle={s.title}
                        choice={choices[it.id]}
                        edit={edits[it.id]}
                        reason={reasons[it.id]}
                        choose={(d) => setChoices((m) => ({ ...m, [it.id]: { decision: d } }))}
                        setEdit={(v) => setEdits((m) => ({ ...m, [it.id]: v }))}
                        setReason={(v) => setReasons((m) => ({ ...m, [it.id]: v }))}
                      />
                    ))}
                    {probs.length > 0 && (
                      <ul className="space-y-1 text-sm" aria-label={`What the ${s.title} tab still needs`} data-doc-problems>
                        {probs.map((p, i) => (
                          <li key={i} className={p.level === 'warning' ? 'text-warning' : 'text-error'}>
                            {p.level === 'warning' ? 'Check: ' : 'Still needed: '}
                            {p.message}
                          </li>
                        ))}
                      </ul>
                    )}
                  </fieldset>
                );
              })}
              {run.notes && (
                <details className="text-sm">
                  <summary>What the AI left out, and why</summary>
                  <p className="whitespace-pre-wrap">{run.notes}</p>
                </details>
              )}
              <p className="text-sm">Applying puts the items you keep into your draft; a tab’s list (decision points, cases, criteria, rules) is replaced by the kept ones. {left > 0 ? `${left} item${left === 1 ? '' : 's'} still to mark.` : 'Every item is marked.'}</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn btn-primary disabled:opacity-50" disabled={left > 0 || !!busy} onClick={applyKept} data-doc-apply>
                  Apply the kept items to my draft
                </button>
                {!another && (
                  <button type="button" className={button} onClick={() => setAnother(true)}>
                    Use another document instead
                  </button>
                )}
              </div>
            </div>
          )}

          {run?.status === 'JUDGED' && (
            <div className="space-y-2 text-sm" data-doc-judged>
              <p>
                You applied this proposal{run.judgedAt ? ` on ${new Date(run.judgedAt).toLocaleString()}` : ''}: {kept} kept, {excluded} excluded.
              </p>
              {run.judgements && (
                <button type="button" className={button} disabled={!!busy} onClick={() => void send(run.judgements!.map((j) => ({ itemId: j.itemId, decision: j.decision })))}>
                  Put the kept items into my draft again
                </button>
              )}
            </div>
          )}

          {canUpload && (
            <div className="space-y-2 text-sm" data-doc-upload>
              <label className="block" htmlFor="doc-draft-files">
                <span className="font-medium">Your documents</span>
                <span className="block text-xs text-fg-muted">
                  Word (.docx) or PDF, up to {DOC_MAX_FILES} files of {DOC_MAX_MB} MB each. {job ? 'This task is the job, not one case: the AI uses what your documents say about the work itself.' : 'One document may cover several tasks: the AI uses the part about this task’s case.'}
                </span>
              </label>
              <input id="doc-draft-files" type="file" multiple accept=".docx,.pdf" onChange={(e) => setFiles([...(e.target.files ?? [])].slice(0, DOC_MAX_FILES))} className="block w-full text-sm" />
              {files.length > 0 && <p className="text-xs text-fg-muted">{files.map((f) => f.name).join(', ')}</p>}
              {!job && (
              <label className="block" htmlFor="doc-draft-case">
                <span className="font-medium">Which case is this task about?</span>
                <select id="doc-draft-case" className={input} value={caseId} onChange={(e) => setCaseId(e.target.value)}>
                  <option value="">Let the AI find it in my document</option>
                  {cases.map((c) => (
                    <option key={c.caseId} value={c.caseId}>
                      {c.caseId}
                      {c.summary ? ` (${c.summary.slice(0, 80)})` : ''}
                    </option>
                  ))}
                </select>
              </label>
              )}
              <label className="flex items-start gap-2">
                <input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} className="mt-1" />
                <span>These files contain no customer data, and I am allowed to share them. Task content must be invented (synthetic).</span>
              </label>
              <button type="button" className="btn btn-primary disabled:opacity-50" disabled={!files.length || !declared || !!busy} onClick={() => void readDocuments()} data-doc-read>
                Read my documents
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
