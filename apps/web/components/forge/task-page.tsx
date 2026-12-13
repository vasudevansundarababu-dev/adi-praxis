'use client';

import { getFieldValue, isArrayType, itemFieldsOf, PROFILE_SECTIONS, scoreKeysFor, type ForgeComment, type ItemField, type ProjectPersonDto, type RubricView, type SectionKey, type TemplateProfile, type ValidationRunDto, publicText, ISSUE_OWNER_LABEL } from '@praxis/shared';
import { StudioTaskSummary } from './studio-task-summary';
import { V4DecisionBox, V4TaskReview, type V4ReviewView } from './v4-task-review';
import { SectionsReadView } from './sections-read-view';
import { RubricReadOnly } from './rubric-readonly';
import Link from 'next/link';
import { Message } from '@praxis/screen-parts';
import type { AssignmentReadiness } from '@/lib/forge-console';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ExportState } from '@/components/projects/export-panel';
import { Req } from '@/components/required';
import { mutate } from '@/lib/client-api';
import {
  changeAuthorState,
  decisionBody,
  decisionProblem,
  fmtWhen,
  fullName,
  latestValidation,
  REJECT_REASONS,
  reviewersOf,
  reviewTrail,
  routeLabel,
  smesOf,
  tabHref,
  taskBanner,
  taskName,
  taskStatusLabel,
  taskStatusTone,
  type Decision,
  type DecisionForm,
  type ReviewRoute,
} from '@/lib/forge-console';

/** GET /projects/:id/forge-tasks/:taskId (MVP1 step 2). */
export interface ForgeTaskView {
  taskId: string;
  label: string;
  slotLabel: string;
  status: string;
  reviewRoute: ReviewRoute;
  reviewStage: 'EXPERT_REVIEW' | 'PM_APPROVAL' | null;
  project: { id: string; name: string };
  author: { name: string; email: string | null } | null;
  reviewer: { name: string; email: string | null } | null;
  template: { workflow: string; profileId: string | null; profile: TemplateProfile | null; sectionsForm?: import('@praxis/shared').TemplateProfileV2 | null; agentContext?: import('@praxis/shared/ui/sections-read-view').AgentViewContext | null };
  output: Record<string, unknown> | null;
  outputVersion: number | null;
  versions: { version: number; submittedAt: string; sha256?: string }[];
  studioV3?: boolean;
  /** I8: a task on a published Studio V4 template, read as submitted. */
  v4?: V4ReviewView;
  studioReceipt?: { receipt_sha256: string } | null;
  policySnapshot?: { version: number; digest: string } | null;
  coverageTags: { tags: Record<string, string>; edgeCase: string | null } | null;
  reviews: { id: string; by: string; decision: string; stage: string | null; comments: ForgeComment[] | null; notes: string | null; rejectReason: string | null; version: number | null; at: string }[];
  date: string;
  canDecide: boolean;
  /** PM/Admin: the task is approved and may be sent back to its author for a new revision. */
  canSendBack?: boolean;
  /** Owner, 24 Nov 2026: a PM or Admin may correct a small mistake in an approved task themselves. */
  canCorrect?: boolean;
  waitingFor: 'REVIEWER' | 'PM' | null;
  expectedVersion: number | null;
  expectedRevision: number;
  checklist: { key: string; label: string }[];
  checklistRequired: boolean;
  flaggedDuplicate: boolean;
  confirmCoverage: boolean;
  /** D-016: the procedure with each step's tool purpose, conditional follow-ups and the tool guide's warnings. */
  procedure?: ProcedureView | null;
}
export interface ProcedureView {
  steps: { action: string; tool: string; toolLabel: string | null; followUps: { if?: string; tools: string[] }[] }[];
  warnings: { step: number; code: string; message: string; suggest?: string }[];
}

/** D-016: the reviewer's view of the procedure and the tool guide's warnings (they inform the decision; they do not block it). */
export function ProcedureCard({ procedure }: { procedure: ProcedureView }) {
  return (
    <section aria-labelledby="procedure-h" className="card mb-4 p-5 text-sm" data-procedure>
      <h2 id="procedure-h" className="font-semibold">
        Procedure and tool guide
      </h2>
      <p className="text-xs text-fg-muted">Each step’s tool by its purpose, and what the agent does only when a check finds a problem. Warnings are for your review; they do not block a decision.</p>
      <ol className="mt-3 space-y-2">
        {procedure.steps.map((s, i) => (
          <li key={i}>
            <span className="font-medium">
              {i + 1}. {s.action || '(no action written)'}
            </span>
            <span className="block text-xs text-fg-muted">Tool: {s.toolLabel ?? 'none'}</span>
            {s.followUps.map((f, j) => (
              <span key={j} className="block text-xs text-fg-muted">
                {f.if ? `If ${f.if}: ` : 'Then: '}
                {f.tools.join(' → ')}
              </span>
            ))}
          </li>
        ))}
      </ol>
      {procedure.warnings.length > 0 ? (
        <ul className="mt-3 space-y-1 rounded-md border border-warning/60 bg-warning/10 p-2 text-xs" aria-label="Tool guide warnings">
          {procedure.warnings.map((w, i) => (
            <li key={i}>{w.message}</li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-xs text-success">Every step’s tool fits its words, referral and findings are conditional, and the procedure ends with the recommendation.</p>
      )}
    </section>
  );
}

const REVIEWABLE = ['ASSIGNED', 'IN_PROGRESS', 'SUBMITTED', 'REWORK'];
const DECISION_LABEL: Record<string, string> = { PASS: 'Passed to PM/Admin', ACCEPT: 'Approved', REWORK: 'Sent back for rework', REJECT: 'Rejected' };
const isBlank = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

function scalar(field: ItemField, value: unknown): string {
  if (isBlank(value)) return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v))).join(', ');
  if (typeof value === 'object') return JSON.stringify(value);
  return field.options?.find((o) => o.value === value)?.label ?? String(value);
}

/**
 * D17 (owner, 16 Nov 2026): the S7 rubric, read-only, fits the page. Only #, Criterion, What is assessed, the score
 * levels, Weight and Critical are columns; everything else (group, evidence links, the template's technical evaluator
 * fields, D9) is in the row's Details. The table scrolls sideways inside its box on narrow screens, never the page.
 */
export function CriterionTable({ field, items }: { field: ItemField; items: Record<string, unknown>[] }) {
  const levels = scoreKeysFor(field.scale ?? 'five_two_zero').filter((k) => k.required);
  const shown = new Set<string>(['id', 'name', 'weight', 'critical', ...levels.map((k) => k.key)]);
  const technical = new Set(['evaluatorKind', 'evaluatorVersion', 'outputField', 'comparison', 'expectedValue']);
  const rest = itemFieldsOf(field).filter((s) => !shown.has(s.key));
  const plain = rest.filter((s) => !technical.has(s.key));
  const tech = rest.filter((s) => technical.has(s.key));
  return (
    <div className="max-w-full overflow-x-auto rounded-md border border-hairline" data-criterion-table>
      <table className="w-full min-w-[52rem] table-fixed text-left text-[13px]">
        <colgroup>
          <col className="w-10" />
          <col className="w-44" />
          {levels.map((k) => (
            <col key={k.key} />
          ))}
          <col className="w-16" />
          <col className="w-20" />
        </colgroup>
        <thead className="border-b border-hairline text-fg-muted">
          <tr>
            <th className="px-2 py-1.5 font-semibold">#</th>
            <th className="px-2 py-1.5 font-semibold">Criterion · what is assessed</th>
            {levels.map((k) => (
              <th key={k.key} className="px-2 py-1.5 font-semibold">
                {k.label} · {k.points}
              </th>
            ))}
            <th className="px-2 py-1.5 text-center font-semibold">Weight</th>
            <th className="px-2 py-1.5 text-center font-semibold">Critical</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-hairline">
          {items.map((item, i) => {
            const details = [...plain, ...tech].filter((s) => !isBlank(item[s.key]));
            return (
              <tr key={i} className="align-top" data-criterion-row={String(item.id ?? i)}>
                <td className="px-2 py-1.5 text-fg-muted">{i + 1}</td>
                <td className="px-2 py-1.5 break-words">
                  <strong className="block">{scalar({ key: 'name', type: 'text', label: '', help: '' } as ItemField, item.name)}</strong>
                  <span className="font-mono text-xs text-fg-muted">{String(item.id ?? '')}</span>
                  {details.length > 0 && (
                    <details className="mt-1 text-xs">
                      <summary className="cursor-pointer text-link">Details</summary>
                      <dl className="mt-1 space-y-1">
                        {details.map((s) => (
                          <div key={s.key}>
                            <dt className="text-fg-muted">
                              {s.label}
                              {technical.has(s.key) ? ' · from the template' : ''}
                            </dt>
                            <dd className="break-words">{scalar(s, item[s.key])}</dd>
                          </div>
                        ))}
                      </dl>
                    </details>
                  )}
                </td>
                {levels.map((k) => (
                  <td key={k.key} className="px-2 py-1.5 whitespace-pre-wrap break-words">
                    {isBlank(item[k.key]) ? <span className="text-error">Missing</span> : String(item[k.key])}
                  </td>
                ))}
                <td className="px-2 py-1.5 text-center font-semibold">{isBlank(item.weight) ? '—' : String(item.weight)}</td>
                <td className="px-2 py-1.5 text-center">{item.critical === true ? <span className="font-semibold text-error">Yes</span> : <span className="text-fg-muted">–</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** D29: the technical grading fields of a cited rule (D9) go in the row's Details, not in columns. */
const RECORD_TECHNICAL = new Set(['outputField', 'comparison', 'expectedValue', 'hardFailure']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** D29: a table of records (shown across the full card width, under its label). */
export const isRecordTable = (field: ItemField, value: unknown) => (isArrayType(field.type) || (field.type as string) === 'criterion') && Array.isArray(value) && value.length > 0 && value.every((x) => x && typeof x === 'object' && !Array.isArray(x)) && itemFieldsOf(field).length > 0;

/** D29: a cell, with a version UUID shortened to its first 8 characters (the full value on hover). */
function Cell({ v }: { v: string }) {
  return UUID.test(v) ? (
    <span className="font-mono" title={v}>
      {v.slice(0, 8)}…
    </span>
  ) : (
    <>{v}</>
  );
}

/** D29: a long unbroken value (a checksum, an ID) may wrap anywhere; a date never wraps; other text wraps between words. */
export const wrapClass = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? 'whitespace-nowrap' : /\S{25,}/.test(v) ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre-wrap break-words');

/** One authored value, read-only: arrays of records as a table, other arrays as a list, unknown shapes as JSON. */
export function FieldValue({ field, value }: { field: ItemField; value: unknown }) {
  if (isBlank(value)) return <span className="text-fg-muted">—</span>;
  if (field.type === 'criterion' && Array.isArray(value) && value.every((x) => x && typeof x === 'object' && !Array.isArray(x))) return <CriterionTable field={field} items={value as Record<string, unknown>[]} />;
  if (isArrayType(field.type) && Array.isArray(value)) {
    const all = itemFieldsOf(field);
    if (all.length && value.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
      const rows = value as Record<string, unknown>[];
      // D29: a column that is empty in every row is left out (and named below), so wide record tables such as the
      // Marketing policy rules fit the card instead of running past its right edge. Long unbroken values (checksums,
      // IDs) wrap anywhere, so they can't push the other columns out either.
      const filled = all.filter((s) => rows.some((r) => !isBlank(r[s.key])));
      const subs = filled.filter((s) => !RECORD_TECHNICAL.has(s.key));
      const tech = filled.filter((s) => RECORD_TECHNICAL.has(s.key));
      const empty = all.filter((s) => !filled.includes(s) && !RECORD_TECHNICAL.has(s.key));
      return (
        <div className="min-w-0" data-record-table={field.key}>
          <div className="max-w-full overflow-x-auto rounded-md border border-hairline">
            <table className="w-full min-w-[40rem] text-left text-[13px]">
              <thead className="border-b border-hairline text-fg-muted">
                <tr>
                  <th className="w-8 px-2 py-1.5 align-bottom font-semibold">#</th>
                  {subs.map((s) => (
                    <th key={s.key} className="px-2 py-1.5 align-bottom font-semibold">
                      {s.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline">
                {rows.map((item, i) => (
                  <tr key={i}>
                    <td className="px-2 py-1.5 align-top text-fg-muted">{i + 1}</td>
                    {subs.map((s, j) => (
                      <td key={s.key} className={`min-w-[5rem] px-2 py-1.5 align-top ${wrapClass(scalar(s, item[s.key]))}`}>
                        <Cell v={scalar(s, item[s.key])} />
                        {j === 0 && tech.some((t) => !isBlank(item[t.key])) && (
                          <details className="mt-1 text-xs" data-record-details>
                            <summary className="cursor-pointer text-link">Details</summary>
                            <dl className="mt-1 space-y-1">
                              {tech
                                .filter((t) => !isBlank(item[t.key]))
                                .map((t) => (
                                  <div key={t.key}>
                                    <dt className="text-fg-muted">{t.label} · grading setting</dt>
                                    <dd className="break-words">{scalar(t, item[t.key])}</dd>
                                  </div>
                                ))}
                            </dl>
                          </details>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {empty.length > 0 && <p className="mt-1 text-xs text-fg-muted">Empty in every row, not shown: {empty.map((s) => s.label).join(', ')}.</p>}
        </div>
      );
    }
  }
  if (Array.isArray(value))
    return (
      <ul className="list-disc pl-5">
        {value.map((v, i) => (
          <li key={i} className="whitespace-pre-wrap break-words">
            {typeof v === 'object' ? JSON.stringify(v) : field.options?.find((o) => o.value === v)?.label ?? String(v)}
          </li>
        ))}
      </ul>
    );
  // UI standard 3a: raw detail stays collapsed so the page stays short.
  if (value && typeof value === 'object')
    return (
      <details className="text-xs">
        <summary className="cursor-pointer text-link">Show the full value</summary>
        <pre className="mt-1 whitespace-pre-wrap break-words font-mono text-xs">{JSON.stringify(value, null, 2)}</pre>
      </details>
    );
  return <span className="whitespace-pre-wrap break-words">{scalar(field, value)}</span>;
}

/** The authored form, read-only, section by section in the template's order. Empty fields show a dash. */
export function AuthoredForm({ profile, output, rubric = null }: { profile: TemplateProfile | null; output: Record<string, unknown> | null; rubric?: RubricView | null }) {
  if (!profile) {
    return output ? (
      <section className="card mb-4 p-5">
        <h3 className="mb-3 font-semibold">Authored task</h3>
        <details>
          <summary className="cursor-pointer text-sm text-link">Show the task as entered</summary>
          <pre className="mt-2 whitespace-pre-wrap break-words font-mono text-xs">{JSON.stringify(output, null, 2)}</pre>
        </details>
      </section>
    ) : (
      <p className="card mb-4 p-5 text-sm text-fg-muted">Not authored yet.</p>
    );
  }
  return (
    // D17: room at the end so the floating Help button never sits on the last section's content.
    <div className="pb-24" data-authored-form>
      {profile.sections.map((s) => (
        <section key={s.key} className="card mb-4 min-w-0 p-5" data-section={s.key}>
          <h3 className="mb-3 font-semibold">
            {s.key} · {publicText(s.title)}
          </h3>
          {s.fields.length === 0 ? (
            <p className="text-sm text-fg-muted">Checks and submission only.</p>
          ) : (
            <dl className="grid gap-x-4 gap-y-2.5 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]">
              {s.fields.map((f) => {
                const v = output ? getFieldValue(profile, output, s.key as SectionKey, f) : undefined;
                // D29: a table takes the card's full width, under its label, so it isn't squeezed into the value column.
                const wide = isRecordTable(f, v);
                return (
                <div key={f.key} className="contents">
                  <dt className={wide ? 'font-medium text-fg-muted sm:col-span-2' : 'font-medium text-fg-muted'}>{publicText(f.label)}</dt>
                  <dd className={wide ? 'min-w-0 sm:col-span-2' : 'min-w-0'}>
                    <FieldValue field={f} value={v} />
                    {rubric && f.type === 'criterion' && <RubricReadOnly view={rubric} items={(v as Record<string, unknown>[] | undefined) ?? []} />}
                  </dd>
                </div>
                );
              })}
            </dl>
          )}
        </section>
      ))}
    </div>
  );
}

function AssignReviewer({ projectId, view, people }: { projectId: string; view: ForgeTaskView; people: ProjectPersonDto[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const authorEmail = view.author?.email?.toLowerCase() ?? null;
  const options = reviewersOf(people).filter((r) => r.email !== authorEmail);
  return (
    <div>
      <select
        aria-label="Assign a Reviewer"
        disabled={pending || !options.length}
        defaultValue=""
        className="rounded-md border border-line bg-surface px-2 py-1 text-[13px]"
        onChange={async (e) => {
          const sourcedPersonId = e.target.value;
          if (!sourcedPersonId) return;
          setPending(true);
          setError(null);
          const res = await mutate('POST', `/projects/${projectId}/assignments/direct`, { sourcedPersonId, taskId: view.taskId });
          setPending(false);
          if (!res.ok) {
            e.target.value = '';
            return setError(res.error);
          }
          router.refresh();
        }}
      >
        <option value="">{options.length ? 'Assign reviewer…' : 'No Reviewers on this project yet'}</option>
        {options.map((r) => (
          <option key={r.sourcedPersonId} value={r.sourcedPersonId}>
            {fullName(r)} (Reviewer)
          </option>
        ))}
      </select>
      {error && (
        <p role="alert" className="mt-1 text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * "Change author" (PM or Admin, MVP1 step 9): pick another SME assigned on the project, confirm, and the existing
 * POST /projects/:id/tasks/:taskId/author makes the change. Only before the author starts (owner, 15 Nov): on an In
 * progress or Rework task the control is shown disabled with the reason.
 */
export function ChangeAuthor({ projectId, view, people }: { projectId: string; view: ForgeTaskView; people: ProjectPersonDto[] }) {
  const router = useRouter();
  const [choice, setChoice] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const state = changeAuthorState(view.status, !!view.author);
  if (!state) return null;
  const authorEmail = view.author?.email?.toLowerCase() ?? null;
  const options = smesOf(people).filter((p) => p.email.toLowerCase() !== authorEmail);
  const chosen = options.find((o) => o.sourcedPersonId === choice) ?? null;
  const disabled = state !== 'enabled' || pending || !options.length;

  async function change() {
    if (!chosen) return setError('Choose the new author.');
    setPending(true);
    setError(null);
    const res = await mutate('POST', `/projects/${projectId}/tasks/${view.taskId}/author`, { sourcedPersonId: chosen.sourcedPersonId });
    setPending(false);
    setConfirming(false);
    if (!res.ok) return setError(res.error);
    setChoice('');
    router.refresh();
  }

  return (
    <section aria-labelledby="change-author-h" className="card mb-4 p-5" data-change-author>
      <h3 id="change-author-h" className="mb-2 font-semibold">
        Change author
      </h3>
      <div className="flex flex-wrap items-center gap-2.5">
        <select
          aria-label="New author"
          value={choice}
          disabled={disabled}
          onChange={(e) => {
            setChoice(e.target.value);
            setConfirming(false);
            setError(null);
          }}
          className="rounded-md border border-line bg-surface px-2 py-1.5 text-sm disabled:opacity-60"
        >
          <option value="">{options.length ? 'Choose an SME…' : 'No other SMEs on this project'}</option>
          {options.map((p) => (
            <option key={p.sourcedPersonId} value={p.sourcedPersonId}>
              {fullName(p)} ({p.email})
            </option>
          ))}
        </select>
        {!confirming && (
          <button
            type="button"
            disabled={disabled}
            className="btn btn-secondary disabled:opacity-60"
            onClick={() => (chosen ? (setConfirming(true), setError(null)) : setError('Choose the new author.'))}
          >
            Change author…
          </button>
        )}
      </div>
      {confirming && chosen && (
        <div className="mt-3 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm" data-confirm>
          <p>
            Change the author from {view.author?.name ?? 'the current author'} to {fullName(chosen)}? If this was their only task on the project, {view.author?.name ?? 'the current author'} is released from it.
          </p>
          <div className="mt-2 flex gap-2.5">
            <button type="button" disabled={pending} className="btn btn-primary disabled:opacity-60" onClick={() => void change()}>
              Confirm change
            </button>
            <button type="button" disabled={pending} className="btn btn-secondary disabled:opacity-60" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {state === 'started' && <p className="mt-2 text-xs text-fg-muted">The author can be changed only before they start the task.</p>}
      {error && (
        <p role="alert" className="mt-2 text-sm text-error">
          {error}
        </p>
      )}
    </section>
  );
}

const emptyForm = (): DecisionForm => ({ comments: [{ section: 'S1', text: '' }], notes: '', rejectReason: '', checklist: {}, duplicateOk: false, coverageOk: false, edgeCase: '' });

/** The decision box: only for the person whose turn it is (canDecide). Rework and Reject need a comment for the author. */
export function DecisionBox({ projectId, view }: { projectId: string; view: ForgeTaskView }) {
  const router = useRouter();
  const [f, setF] = useState<DecisionForm>(() => ({ ...emptyForm(), edgeCase: view.coverageTags?.edgeCase ?? '' }));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const sections = view.template.sectionsForm ? view.template.sectionsForm.sections.filter((s) => s.level === 'task').map((s) => ({ key: s.key, title: s.title })) : (view.template.profile?.sections.map((s) => ({ key: s.key, title: s.title })) ?? PROFILE_SECTIONS.map((s) => ({ key: s.key, title: s.title })));
  const needs = {
    checklistKeys: view.checklist.map((c) => c.key),
    checklistRequired: view.checklistRequired,
    duplicateNeeded: view.flaggedDuplicate && view.reviewRoute !== 'SME_EXPERT_PM',
    confirmCoverage: view.confirmCoverage,
    flaggedDuplicate: view.flaggedDuplicate,
    coverageTags: view.coverageTags?.tags ?? {},
  };
  const set = (patch: Partial<DecisionForm>) => {
    setF((x) => ({ ...x, ...patch }));
    setError(null);
  };

  async function decide(decision: Decision) {
    const problem = decisionProblem(decision, f, needs);
    if (problem) return setError(problem);
    if (view.expectedVersion === null) return setError('There is no submitted version to decide on. Reload the page.');
    setPending(true);
    const res = await mutate('POST', `/projects/${projectId}/tasks/${view.taskId}/decision`, decisionBody(decision, f, needs, { version: view.expectedVersion, revision: view.expectedRevision }));
    setPending(false);
    if (!res.ok) return setError(res.error);
    setF(emptyForm());
    router.refresh();
  }

  return (
    <section aria-labelledby="decide-h" className="card mb-4 border-brand-blue p-5" data-decision-box>
      <h3 id="decide-h" className="mb-3 font-semibold">
        Your decision{view.reviewRoute === 'SME_EXPERT_PM' ? ' (final)' : ''}
      </h3>
      <p className="mb-2 text-[13px] text-fg-muted">Comments for the author (required for Rework and Reject), each under one section of the form.</p>
      {f.comments.map((c, i) => (
        <div key={i} className="mb-2 flex flex-wrap items-start gap-2">
          <select
            aria-label={`Section for comment ${i + 1}`}
            value={c.section}
            onChange={(e) => set({ comments: f.comments.map((x, j) => (j === i ? { ...x, section: e.target.value } : x)) })}
            className="rounded-md border border-line bg-surface px-2 py-1.5 text-sm"
          >
            {sections.map((s) => (
              <option key={s.key} value={s.key}>
                {s.key} · {s.title}
              </option>
            ))}
          </select>
          <textarea
            aria-label={`Comment ${i + 1}`}
            rows={2}
            value={c.text}
            onChange={(e) => set({ comments: f.comments.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })}
            className="min-w-[16rem] flex-1 rounded-md border border-line bg-surface px-2 py-1.5 text-sm"
            placeholder="What should the author change here?"
          />
          {f.comments.length > 1 && (
            <button type="button" className="text-sm text-link hover:underline" onClick={() => set({ comments: f.comments.filter((_, j) => j !== i) })}>
              Remove
            </button>
          )}
        </div>
      ))}
      <button type="button" className="text-sm text-link hover:underline" onClick={() => set({ comments: [...f.comments, { section: 'S1', text: '' }] })}>
        + Add another comment
      </button>
      <label className="mt-3 block text-sm">
        <span className="font-medium">Notes (optional)</span>
        <textarea rows={2} value={f.notes} onChange={(e) => set({ notes: e.target.value })} className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1.5 text-sm" />
      </label>
      <label className="mt-3 block text-sm">
        <span className="font-medium">Reason for rejecting (Reject only)</span>
        <select value={f.rejectReason} onChange={(e) => set({ rejectReason: e.target.value as DecisionForm['rejectReason'] })} className="mt-1 block rounded-md border border-line bg-surface px-2 py-1.5 text-sm">
          <option value="">Choose…</option>
          {REJECT_REASONS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      {view.checklistRequired && (
        <fieldset className="mt-3 text-sm" data-checklist>
          <legend className="font-medium">Checklist (every item must hold to approve)</legend>
          {view.checklist.map((c) => (
            <label key={c.key} className="mt-1 flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={f.checklist[c.key] === true} onChange={(e) => set({ checklist: { ...f.checklist, [c.key]: e.target.checked } })} />
              <span>{c.label}</span>
            </label>
          ))}
        </fieldset>
      )}
      {needs.duplicateNeeded && (
        <label className="mt-3 flex items-start gap-2 text-sm" data-duplicate>
          <input type="checkbox" className="mt-1" checked={f.duplicateOk} onChange={(e) => set({ duplicateOk: e.target.checked })} />
          <span>This task looks like an existing one. I checked: it is distinct (needed to approve).</span>
        </label>
      )}
      {view.confirmCoverage && (
        <div className="mt-3 text-sm" data-coverage>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={f.coverageOk} onChange={(e) => set({ coverageOk: e.target.checked })} />
            <span>
              I confirm the coverage this task fills:{' '}
              {Object.entries(view.coverageTags?.tags ?? {})
                .map(([k, v]) => `${k} ${v}`)
                .join(', ') || 'no tags'}{' '}
              (needed to approve).
            </span>
          </label>
          <label className="mt-1 block">
            <span className="text-[13px] text-fg-muted">Edge case</span>
            <input value={f.edgeCase} onChange={(e) => set({ edgeCase: e.target.value })} className="mt-1 block w-full rounded-md border border-line bg-surface px-2 py-1.5 text-sm" />
          </label>
        </div>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-error">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2.5">
        <button type="button" disabled={pending} onClick={() => void decide('APPROVE')} className="btn btn-primary disabled:opacity-60">
          Approve
        </button>
        <button type="button" disabled={pending} onClick={() => void decide('REWORK')} className="btn btn-secondary disabled:opacity-60">
          Rework
        </button>
        <button type="button" disabled={pending} onClick={() => void decide('REJECT')} className="btn btn-secondary text-error disabled:opacity-60">
          Reject
        </button>
      </div>
      <p className="mt-2.5 text-xs text-fg-muted">Approve adds the task to the approved dataset. Rework returns it to the author with your comments. Reject is final and frees the slot.</p>
    </section>
  );
}

/** The editable fields of a task's sections, as (section, field, kind) for the correction box. */
export function correctableFields(output: unknown): { section: string; field: string; kind: 'text' | 'lines' | 'json'; value: unknown }[] {
  const sections = (output && typeof output === 'object' ? (output as { sections?: unknown }).sections : null) as Record<string, Record<string, unknown>> | null;
  if (!sections || typeof sections !== 'object') return [];
  return Object.entries(sections)
    .filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v))
    // S1–S8 in number order; a form with sections by kind keeps its own order (the template's).
    .sort(([a], [b]) => (/^S\d+$/.test(a) && /^S\d+$/.test(b) ? Number(a.slice(1)) - Number(b.slice(1)) : 0))
    .flatMap(([section, fields]) =>
      Object.entries(fields).map(([field, value]) => ({ section, field, value, kind: typeof value === 'string' ? ('text' as const) : Array.isArray(value) && value.every((x) => typeof x === 'string') ? ('lines' as const) : ('json' as const) })),
    );
}
const shownValue = (kind: 'text' | 'lines' | 'json', v: unknown) => (kind === 'text' ? String(v ?? '') : kind === 'lines' ? (v as string[]).join('\n') : JSON.stringify(v, null, 2));

/**
 * Owner, 24 Nov 2026: "as long as it's a small fix I can do it myself". A PM or Admin corrects one field of an approved
 * task, without an SME. Every check runs on the corrected task first; the correction is the approval of a new revision,
 * the earlier approved version is kept, and Re-export sends the corrected revision.
 */
export function CorrectBox({ projectId, view }: { projectId: string; view: ForgeTaskView }) {
  const router = useRouter();
  const fields = correctableFields(view.output);
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState(fields[0] ? `${fields[0].section}.${fields[0].field}` : '');
  const chosen = fields.find((f) => `${f.section}.${f.field}` === pick) ?? null;
  const [text, setText] = useState(chosen ? shownValue(chosen.kind, chosen.value) : '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  function choose(key: string) {
    setPick(key);
    const f = fields.find((x) => `${x.section}.${x.field}` === key);
    setText(f ? shownValue(f.kind, f.value) : '');
    setError(null);
  }
  async function save() {
    if (!chosen) return;
    if (reason.trim().length < 10) return setError('Say what you corrected and why.');
    let value: unknown;
    if (chosen.kind === 'text') value = text;
    else if (chosen.kind === 'lines') value = text.split('\n').map((x) => x.trim()).filter(Boolean);
    else {
      try {
        value = JSON.parse(text);
      } catch {
        return setError('This field holds structured data: keep it as valid JSON.');
      }
    }
    setPending(true);
    setError(null);
    const res = await mutate('POST', `/projects/${projectId}/tasks/${view.taskId}/correct`, { section: chosen.section, field: chosen.field, value, reason: reason.trim(), expectedRevision: view.expectedRevision });
    setPending(false);
    if (!res.ok) return setError(res.error);
    setOpen(false);
    setReason('');
    router.refresh();
  }
  if (!fields.length) return null;
  return (
    <section aria-labelledby="correct-h" className="card mb-4 p-5" data-correct>
      <h3 id="correct-h" className="font-semibold">
        Correct this approved task
      </h3>
      <p className="mt-1 text-[13px] text-fg-muted">
        For a small fix you can make yourself, without sending the task to its author. Every check runs on the corrected task first; if one fails, nothing changes. Saving approves the corrected version as a new revision: the earlier approved version is kept, and Re-export sends the correction to the benchmark.
      </p>
      {!open ? (
        <button type="button" className="btn btn-secondary mt-3" onClick={() => setOpen(true)}>
          Correct this approved task
        </button>
      ) : (
        <div className="mt-3 space-y-3">
          <div>
            <label htmlFor="correct-field" className="text-sm font-medium">
              Field <Req />
            </label>
            <select id="correct-field" className="input mt-1 block" value={pick} onChange={(e) => choose(e.target.value)}>
              {fields.map((f) => (
                <option key={`${f.section}.${f.field}`} value={`${f.section}.${f.field}`}>
                  {f.section} · {f.field}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="correct-value" className="text-sm font-medium">
              Corrected value <Req />
            </label>
            <p className="text-xs text-fg-muted">{chosen?.kind === 'lines' ? 'One item per line.' : chosen?.kind === 'json' ? 'Structured data, shown as JSON. Change only what is wrong.' : 'Text.'}</p>
            <textarea id="correct-value" rows={chosen?.kind === 'text' ? 4 : 10} value={text} onChange={(e) => { setText(e.target.value); setError(null); }} className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1.5 font-mono text-xs" />
          </div>
          <div>
            <label htmlFor="correct-reason" className="text-sm font-medium">
              What you corrected and why <Req />
            </label>
            <textarea id="correct-reason" rows={2} value={reason} onChange={(e) => { setReason(e.target.value); setError(null); }} className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1.5 text-sm" placeholder="For example: added recommend to S3, because S5 step 15 uses it." />
          </div>
          {error && (
            <p role="alert" className="text-sm text-error">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <button type="button" className="btn btn-primary disabled:opacity-60" disabled={pending} onClick={() => void save()}>
              {pending ? 'Checking and saving…' : 'Save and approve the correction'}
            </button>
            <button type="button" className="btn btn-secondary" disabled={pending} onClick={() => { setOpen(false); setError(null); }}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Owner, 23 Nov 2026: send an approved task back to its author for a new revision. The approved record is kept. */
export function SendBackBox({ projectId, view }: { projectId: string; view: ForgeTaskView }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  async function send() {
    if (notes.trim().length < 10) return setError('Say what the author must fix.');
    setPending(true);
    setError(null);
    const res = await mutate('POST', `/projects/${projectId}/tasks/${view.taskId}/send-back`, { notes: notes.trim(), expectedRevision: view.expectedRevision });
    setPending(false);
    if (!res.ok) return setError(res.error);
    setOpen(false);
    setNotes('');
    router.refresh();
  }
  return (
    <section aria-labelledby="send-back-h" className="card mb-4 p-5" data-send-back>
      <h3 id="send-back-h" className="font-semibold">
        Send back for rework
      </h3>
      <p className="mt-1 text-[13px] text-fg-muted">
        The author gets the task back in Rework with your notes, in their bell and on the task page. The approved version stays in the dataset as it is and is not sent to the benchmark while the task is in Rework. When you approve the new version, it replaces this one.
      </p>
      {!open ? (
        <button type="button" className="btn btn-secondary mt-3" onClick={() => setOpen(true)}>
          Send back for rework
        </button>
      ) : (
        <div className="mt-3">
          <label htmlFor="send-back-notes" className="text-sm font-medium">
            What the author must fix <Req />
          </label>
          <textarea id="send-back-notes" rows={4} value={notes} onChange={(e) => { setNotes(e.target.value); setError(null); }} className="mt-1 w-full rounded-md border border-line bg-surface px-2 py-1.5 text-sm" placeholder="For example: S5 step 4 reads document contents with documents.list; use document.read." />
          {error && (
            <p role="alert" className="mt-2 text-sm text-error">
              {error}
            </p>
          )}
          <div className="mt-3 flex gap-2">
            <button type="button" className="btn btn-primary disabled:opacity-60" disabled={pending} onClick={() => void send()}>
              {pending ? 'Sending…' : 'Send back to the author'}
            </button>
            <button type="button" className="btn btn-secondary" disabled={pending} onClick={() => { setOpen(false); setError(null); }}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function ValidateCard({ projectId, recordId, initial }: { projectId: string; recordId: string; initial: ValidationRunDto[] }) {
  const [runs, setRuns] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = latestValidation(runs, recordId);
  return (
    <section className="card mb-4 p-5" data-validate>
      <h3 className="mb-3 flex flex-wrap items-center gap-2.5 font-semibold">
        RL Gym validation <span className="text-xs font-semibold text-fg-muted">checks this task against RL Gym&apos;s export contract; doesn&apos;t export it</span>
      </h3>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={pending}
          className="btn btn-secondary disabled:opacity-60"
          onClick={async () => {
            setPending(true);
            setError(null);
            const res = await mutate<ValidationRunDto>('POST', `/projects/${projectId}/validate`, { recordIds: [recordId] });
            setPending(false);
            if (!res.ok) return setError(res.error);
            setRuns((r) => [res.data!, ...r]);
          }}
        >
          Validate
        </button>
        <span className="text-sm" role="status">
          {latest ? (
            <>
              <span className={`pill ${latest.result.status === 'valid' ? 'pill-success' : latest.result.status === 'needs_fix' ? 'pill-warning' : ''}`}>
                {latest.result.status === 'valid' ? 'Valid' : latest.result.status === 'needs_fix' ? 'Needs fixing' : 'Not validated'}
              </span>{' '}
              <span className="text-fg-muted">
                {latest.run.createdAt.slice(0, 16).replace('T', ' ')} · {latest.result.issues.length} {latest.result.issues.length === 1 ? 'fix' : 'fixes'}
              </span>
            </>
          ) : (
            <span className="text-fg-muted">Not validated yet.</span>
          )}
        </span>
      </div>
      {latest && latest.result.issues.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-sm">
          {latest.result.issues.map((x, i) => (
            <li key={i} data-issue-code={x.code}>
              <span className="font-mono text-xs">{x.code}</span> {x.message}
              {x.owner && <> · to fix: {ISSUE_OWNER_LABEL[x.owner]}{x.retryHelps ? ' (trying again may help)' : ''}</>}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-error">
          {error}
        </p>
      )}
      <p className="mt-2.5 text-xs text-fg-muted">PM or Admin. Fixes are listed per task; nothing changes automatically. &quot;Valid&quot; isn&apos;t approval or RL Gym readiness.</p>
    </section>
  );
}

/** MVP1 task page: the authored form read-only, the review trail, and the decision box when it is the viewer's turn. */
export function ForgeTaskPage({ code, view, people, exportState, rubric = null, assignmentReadiness }: { code: string; view: ForgeTaskView; people: ProjectPersonDto[]; exportState: ExportState | null; rubric?: RubricView | null; assignmentReadiness?: AssignmentReadiness }) {
  const projectId = view.project.id;
  const last = view.reviews.at(-1) ?? null;
  const decided = ['ACCEPTED', 'REWORK', 'REJECTED'].includes(view.status);
  const trail = reviewTrail(view);
  const recordId = exportState?.tasks.find((t) => t.taskId === view.taskId)?.recordId ?? null;
  const canPickReviewer = !assignmentReadiness?.reason && view.reviewRoute === 'SME_EXPERT_PM' && !view.reviewer && !!view.author && REVIEWABLE.includes(view.status);
  const showReview = ['SUBMITTED', 'ACCEPTED', 'REWORK', 'REJECTED'].includes(view.status) || canPickReviewer;
  const meta = view.author ? `Authored by ${view.author.name} · ${fmtWhen(view.date)}` : 'No author assigned';
  return (
    <div>
      <Link href={tabHref(projectId, 'tasks')} className="text-sm text-link hover:underline">
        ← {view.project.name} · Tasks
      </Link>
      <div className="mt-2 mb-1 flex flex-wrap items-center gap-3">
        <h1 className="text-[22px] font-semibold">
          {code} · {taskName(view.label)}
        </h1>
        <span className={`pill ${taskStatusTone(view.status)}`}>{taskStatusLabel(view.status)}</span>
      </div>
      <p className="mb-3 text-sm text-fg-muted">
        {meta}
        {view.outputVersion ? ` · version ${view.outputVersion}` : ''}
      </p>
      <p className="mb-4 rounded-xl border border-warning/40 bg-warning/5 px-4 py-3 text-sm" data-banner>
        {taskBanner(view.status, decided && last ? last : null)}
        {decided && last?.rejectReason ? ` Reason: ${REJECT_REASONS.find((r) => r.value === last.rejectReason)?.label ?? last.rejectReason}.` : ''}
      </p>

      {assignmentReadiness?.reason ? <Message kind="warning" title={assignmentReadiness.reason}>
        <Link href={tabHref(projectId, 'setup')} className="text-action underline">Open Project Setup</Link>
      </Message> : <ChangeAuthor projectId={projectId} view={view} people={people} />}

      {view.v4 ? <V4TaskReview projectId={projectId} taskId={view.taskId} view={view.v4} /> : view.studioV3 ? <StudioTaskSummary task={view} /> : view.template.sectionsForm ? <SectionsReadView form={view.template.sectionsForm} output={view.status === 'CREATED' ? null : view.output} ctx={view.template.agentContext} /> : <AuthoredForm profile={view.template.profile} output={view.status === 'CREATED' ? null : view.output} rubric={rubric} />}

      {view.status === 'ACCEPTED' && recordId && <ValidateCard projectId={projectId} recordId={recordId} initial={exportState?.runs ?? []} />}

      {showReview && (
        <section className="card mb-4 p-5" data-review-card>
          <h3 className="mb-3 flex flex-wrap items-center gap-2.5 font-semibold">
            Review <span className="text-xs font-semibold text-fg-muted">{routeLabel(view.reviewRoute)} · set at project creation, read-only</span>
          </h3>
          <ol className="flex flex-wrap gap-2.5 text-[13px]" data-trail>
            {trail.map((s, i) => (
              <li key={s.role} className="contents">
                {i > 0 && (
                  <span aria-hidden className="self-center text-fg-muted">
                    →
                  </span>
                )}
                <div className={`min-w-44 rounded-xl border px-3.5 py-2.5 ${s.state === 'current' ? 'border-brand-blue' : 'border-hairline'}`} data-step={s.role}>
                  <span className={`pill ${s.state === 'done' ? 'pill-success' : s.state === 'current' ? 'pill-info' : ''}`}>{s.role}</span>
                  <div className="mt-1.5 font-semibold">{s.role === 'Reviewer' && canPickReviewer ? <AssignReviewer projectId={projectId} view={view} people={people} /> : s.who}</div>
                  <div className="text-xs text-fg-muted">{s.note}</div>
                </div>
              </li>
            ))}
          </ol>
          <p className="mt-2.5 text-xs text-fg-muted">
            {view.reviewRoute === 'SME_EXPERT_PM'
              ? 'The PM or Admin assigns the Reviewer for this task (never its author). The Reviewer checks first; Rework there goes straight back to the author. Only the PM/Admin approval adds the task to the dataset.'
              : 'The PM or Admin reviews directly. Approve adds the task to the dataset.'}
          </p>
          {view.reviews.length > 0 && (
            // UI standard 3a: the decision history is collapsed; the Review card above shows where the task is now.
            <details className="mt-3">
            <summary className="cursor-pointer text-sm font-medium text-link">Decision history ({view.reviews.length})</summary>
            <ul className="mt-2 space-y-2 text-sm" data-decisions>
              {[...view.reviews].reverse().map((r) => (
                <li key={r.id} className="rounded-lg border border-hairline p-3">
                  <p className="font-medium">
                    {DECISION_LABEL[r.decision] ?? r.decision} · {r.by} · {fmtWhen(r.at)}
                    {r.version ? ` · version ${r.version}` : ''}
                  </p>
                  {(r.comments ?? []).map((c, i) => (
                    <p key={i} className="mt-1">
                      <span className="font-mono text-xs">{c.section}</span> {c.text}
                    </p>
                  ))}
                  {r.notes && <p className="mt-1 text-fg-muted">{r.notes}</p>}
                </li>
              ))}
            </ul>
            </details>
          )}
        </section>
      )}

      {view.procedure && <ProcedureCard procedure={view.procedure} />}
      {view.canDecide && (view.v4
        ? view.expectedVersion !== null && <V4DecisionBox projectId={projectId} taskId={view.taskId} expectedVersion={view.expectedVersion} expectedRevision={view.expectedRevision} />
        : <DecisionBox projectId={projectId} view={view} />)}
      {view.canCorrect && <CorrectBox projectId={projectId} view={view} />}
      {view.canSendBack && <SendBackBox projectId={projectId} view={view} />}
      {!view.canDecide && view.waitingFor === 'REVIEWER' && (
        <p className="card mb-4 p-5 text-sm" data-waiting>
          <strong>Waiting for the Reviewer.</strong> The decision box opens here once {view.reviewer?.name ?? 'the Reviewer'} passes the task to the PM/Admin.
        </p>
      )}
      {!view.canDecide && view.waitingFor === 'PM' && (
        <p className="card mb-4 p-5 text-sm" data-waiting>
          <strong>Waiting for the PM/Admin.</strong> You can&apos;t decide on a task you wrote or whose author you declared a conflict with.
        </p>
      )}
    </div>
  );
}
