'use client';

import { useRef, useState, type ReactNode } from 'react';
import { call } from '@/lib/client';
import { TASK_STATUS, type TaskSummary } from '@/lib/work-types';
import { AuthoringConsent } from './authoring-controls';

type TypeSection = { type: string; recognise: string; decision_rule: string };
type ProcedureRow = { check: string; clause: string; needs_first: string[]; result_type: string };
type HumanReview = { role: string; before_action: string; evidence_package: string[] };
type Draft = {
  title: string;
  scenario: string;
  type_sections: TypeSection[];
  procedure_rows: ProcedureRow[];
  human_reviews: HumanReview[];
  coverage: string[];
};
type ReleaseView = {
  bundle_sha256: string;
  common: { id: string; text: string }[];
  types: string[];
  output: { name: string; description: string }[];
};
type CoverageView = {
  sha256: string;
  bundle_sha256: string;
  rows: { coverage_row_id: string; label: string; type_section_key: string; check_ids: string[]; approval_status: 'approved'; approval_revision: number }[];
};
type SignoffScope = 'procedure' | 'coverage_attestation';
type Issue = { path: string; message: string; blocking: boolean };
type Check = { valid: boolean; studioIssues: Issue[]; coverageSha256?: string | null };

export type StudioTaskView = Pick<TaskSummary, 'id' | 'revision' | 'status'> & {
  studioV3: true;
  projectName: string;
  readOnly: boolean;
  authConsent: boolean;
  delegated_pilot?: { approval_provenance: { reason: string }; signed: boolean };
  studio: {
    key: string;
    version: string | number;
    bundle_sha256: string;
    review_only: boolean;
    releaseView: ReleaseView | null;
    coverage?: CoverageView | null;
  };
  output: Partial<Draft> | null;
  submissionVersion?: number | null;
  submittedCoverageSha256?: string | null;
  signedScopes?: SignoffScope[];
};

const RESULT_TYPES = [
  'field_set', 'field_value', 'number', 'date', 'record_set', 'pattern',
  'rule_result', 'decision', 'human_review', 'free_text',
];
const EMPTY_DRAFT: Draft = {
  title: '', scenario: '', type_sections: [], procedure_rows: [], human_reviews: [], coverage: [],
};
const CONTROL = 'w-full rounded border border-line bg-surface px-3 py-2 font-normal';
const BUTTON = 'btn border border-line disabled:opacity-50';

function Field({ name, children }: { name: string; children: ReactNode }) {
  return <label className="grid gap-1 text-sm font-medium"><span>{name}</span>{children}</label>;
}

function updateAt<T>(rows: T[], index: number, update: Partial<T>) {
  return rows.map((row, position) => position === index ? { ...row, ...update } : row);
}

function CommonProposal({ path, items }: { path: string; items: ReleaseView['common'] }) {
  const [commonId, setCommonId] = useState(items[0]?.id ?? '');
  const [text, setText] = useState('');
  const [rationale, setRationale] = useState('');
  const [feedback, setFeedback] = useState<{ message: string; error: boolean }>();
  const [busy, setBusy] = useState(false);

  async function propose() {
    setBusy(true);
    const response = await call<{ proposal_id: string }>('POST', `${path}/studio-proposals`, {
      common_id: commonId, proposed_text: text, rationale,
    });
    setBusy(false);
    if (!response.ok || !response.data) {
      setFeedback({ message: response.error ?? 'Could not send the proposal to Studio.', error: true });
      return;
    }
    setText('');
    setRationale('');
    setFeedback({ message: `Studio proposal ${response.data.proposal_id} is awaiting Admin review.`, error: false });
  }

  if (!items.length) return null;
  return (
    <details className="mt-3 rounded border border-line p-3">
      <summary className="font-medium">Propose a Common procedure change</summary>
      <div className="mt-3 grid gap-3">
        <Field name="Common procedure item"><select className={CONTROL} value={commonId} onChange={e => setCommonId(e.target.value)}>
          {items.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}
        </select></Field>
        <Field name="Proposed wording"><textarea className={CONTROL} value={text} maxLength={5000} onChange={e => setText(e.target.value)} /></Field>
        <Field name="Reason"><textarea className={CONTROL} value={rationale} maxLength={5000} onChange={e => setRationale(e.target.value)} /></Field>
        <button type="button" className={BUTTON} disabled={busy || !text.trim() || !rationale.trim()} onClick={() => void propose()}>Send proposal to Studio</button>
        {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      </div>
    </details>
  );
}

function DraftFields({ draft, view, coverage, disabled, edit }: {
  draft: Draft; view: ReleaseView; coverage: CoverageView | null; disabled: boolean; edit: (changes: Partial<Draft>) => void;
}) {
  const rows = coverage?.rows ?? [];
  const unverifiedSelections = draft.coverage.filter((id) => !rows.some((row) => row.coverage_row_id === id));
  return (
    <fieldset disabled={disabled} className="grid gap-6 min-w-0">
      <section aria-labelledby="task-basics" className="grid gap-3">
        <h2 id="task-basics" className="font-semibold">Task</h2>
        <Field name="Title"><input className={CONTROL} value={draft.title} maxLength={200} onChange={e => edit({ title: e.target.value })} /></Field>
        <Field name="Scenario"><textarea className={CONTROL} value={draft.scenario} rows={3} maxLength={5000} onChange={e => edit({ scenario: e.target.value })} /></Field>
      </section>

      <section aria-labelledby="type-section" className="grid gap-3">
        <h2 id="type-section" className="font-semibold">Type sections</h2>
        {draft.type_sections.map((row, index) => (
          <fieldset key={index} className="grid gap-2 rounded border border-line p-3">
            <legend>Type section {index + 1}</legend>
            <Field name="Application type"><select className={CONTROL} value={row.type} onChange={e => edit({ type_sections: updateAt(draft.type_sections, index, { type: e.target.value }) })}>
              <option value="">Choose a type</option>
              {view.types.map(type => <option key={type}>{type}</option>)}
            </select></Field>
            <Field name="How to recognise it"><textarea className={CONTROL} value={row.recognise} onChange={e => edit({ type_sections: updateAt(draft.type_sections, index, { recognise: e.target.value }) })} /></Field>
            <Field name="Decision rule"><textarea className={CONTROL} value={row.decision_rule} onChange={e => edit({ type_sections: updateAt(draft.type_sections, index, { decision_rule: e.target.value }) })} /></Field>
            {!disabled && <button type="button" className={BUTTON} onClick={() => edit({ type_sections: draft.type_sections.filter((_, i) => i !== index) })}>Remove type section</button>}
          </fieldset>
        ))}
        {!disabled && <button type="button" className={BUTTON} onClick={() => edit({ type_sections: [...draft.type_sections, { type: '', recognise: '', decision_rule: '' }] })}>Add type section</button>}
      </section>

      <section aria-labelledby="procedure" className="grid gap-3">
        <h2 id="procedure" className="font-semibold">Procedure rows</h2>
        {draft.procedure_rows.map((row, index) => (
          <fieldset key={index} className="grid gap-2 rounded border border-line p-3">
            <legend>Procedure row {index + 1}</legend>
            <Field name="Check ID"><input className={CONTROL} value={row.check} onChange={e => edit({ procedure_rows: updateAt(draft.procedure_rows, index, { check: e.target.value }) })} /></Field>
            <Field name="Clause ID"><input className={CONTROL} value={row.clause} onChange={e => edit({ procedure_rows: updateAt(draft.procedure_rows, index, { clause: e.target.value }) })} /></Field>
            <fieldset className="grid gap-1 text-sm">
              <legend>Needs first</legend>
              {[...new Set([...draft.procedure_rows.slice(0, index).map(item => item.check.trim()).filter(Boolean), ...row.needs_first])].map(check => (
                <label key={check} className="flex items-center gap-2">
                  <input type="checkbox" checked={row.needs_first.includes(check)} onChange={e => edit({ procedure_rows: updateAt(draft.procedure_rows, index, { needs_first: e.target.checked ? [...row.needs_first, check] : row.needs_first.filter(item => item !== check) }) })} />
                  {check}
                </label>
              ))}
            </fieldset>
            <Field name="Result type"><select className={CONTROL} value={row.result_type} onChange={e => edit({ procedure_rows: updateAt(draft.procedure_rows, index, { result_type: e.target.value }) })}>
              <option value="">Choose a result type</option>
              {RESULT_TYPES.map(type => <option key={type} value={type}>{type.replaceAll('_', ' ')}</option>)}
            </select></Field>
            {!disabled && <button type="button" className={BUTTON} onClick={() => edit({ procedure_rows: draft.procedure_rows.filter((_, i) => i !== index) })}>Remove procedure row</button>}
          </fieldset>
        ))}
        {!disabled && <button type="button" className={BUTTON} onClick={() => edit({ procedure_rows: [...draft.procedure_rows, { check: '', clause: '', needs_first: [], result_type: '' }] })}>Add procedure row</button>}
      </section>

      <section aria-labelledby="human-reviews" className="grid gap-3">
        <h2 id="human-reviews" className="font-semibold">Human reviews</h2>
        {draft.human_reviews.map((row, index) => (
          <fieldset key={index} className="grid gap-2 rounded border border-line p-3">
            <legend>Human review {index + 1}</legend>
            <Field name="Reviewer role"><input className={CONTROL} value={row.role} onChange={e => edit({ human_reviews: updateAt(draft.human_reviews, index, { role: e.target.value }) })} /></Field>
            <Field name="Before action"><input className={CONTROL} value={row.before_action} onChange={e => edit({ human_reviews: updateAt(draft.human_reviews, index, { before_action: e.target.value }) })} /></Field>
            <Field name="Evidence package (one reference per line)"><textarea className={CONTROL} value={row.evidence_package.join('\n')} onChange={e => edit({ human_reviews: updateAt(draft.human_reviews, index, { evidence_package: e.target.value.split('\n') }) })} /></Field>
            {!disabled && <button type="button" className={BUTTON} onClick={() => edit({ human_reviews: draft.human_reviews.filter((_, i) => i !== index) })}>Remove human review</button>}
          </fieldset>
        ))}
        {!disabled && <button type="button" className={BUTTON} onClick={() => edit({ human_reviews: [...draft.human_reviews, { role: '', before_action: '', evidence_package: [] }] })}>Add human review</button>}
      </section>

      <section aria-labelledby="coverage" className="grid gap-2">
        <h2 id="coverage" className="font-semibold">Coverage</h2>
        {!rows.length && <p className="text-sm text-fg-muted">Approved coverage rows are unavailable for this Studio bundle.</p>}
        {rows.map((row) => (
          <label key={row.coverage_row_id} className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={draft.coverage.includes(row.coverage_row_id)} onChange={event => edit({
              coverage: event.target.checked ? [...draft.coverage, row.coverage_row_id] : draft.coverage.filter((id) => id !== row.coverage_row_id),
            })} />
            <span>{row.label}<span className="block text-xs text-fg-muted">{row.type_section_key} · {row.check_ids.join(', ')} · approval r{row.approval_revision}</span></span>
          </label>
        ))}
        {unverifiedSelections.map((id) => (
          <div key={id} className="flex items-center gap-2 text-sm">
            <span>{id} · saved selection awaiting verification</span>
            <button type="button" className={BUTTON} aria-label={`Remove saved coverage row ${id}`} onClick={() => edit({ coverage: draft.coverage.filter((selected) => selected !== id) })}>Remove</button>
          </div>
        ))}
      </section>
    </fieldset>
  );
}

export function StudioTaskEditor({ task }: { task: StudioTaskView }) {
  const path = `/me/tasks/${task.id}`;
  const view = task.studio.releaseView;
  const coverage = task.studio.coverage?.bundle_sha256 === task.studio.bundle_sha256 ? task.studio.coverage : null;
  const [draft, setDraft] = useState<Draft>(() => ({ ...EMPTY_DRAFT, ...task.output }));
  const [revision, setRevision] = useState(task.revision);
  const [consent, setConsent] = useState(task.authConsent);
  const [submission, setSubmission] = useState(task.submissionVersion ?? null);
  const [submittedCoverage, setSubmittedCoverage] = useState(task.submittedCoverageSha256 ?? null);
  const [status, setStatus] = useState(task.status);
  const [signed, setSigned] = useState(task.signedScopes ?? []);
  const [attested, setAttested] = useState<Partial<Record<SignoffScope, boolean>>>({});
  const [synthetic, setSynthetic] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const requestInProgress = useRef(false);
  const [check, setCheck] = useState<Check>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const editable = !task.readOnly && status !== 'SUBMITTED' && consent && !!view;

  function edit(changes: Partial<Draft>) {
    setDraft(current => ({ ...current, ...changes }));
    setDirty(true);
    setCheck(undefined);
  }

  async function run(action: () => Promise<void>) {
    if (requestInProgress.current) return;
    requestInProgress.current = true;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await action();
    } finally {
      requestInProgress.current = false;
      setBusy(false);
    }
  }

  async function save() {
    const output = {
      ...draft,
      human_reviews: draft.human_reviews.map(row => ({
        ...row,
        evidence_package: row.evidence_package.map(ref => ref.trim()).filter(Boolean),
      })),
    };
    const response = await call<{ revision: number }>('PUT', path, { expectedRevision: revision, output });
    if (!response.data || !response.ok) {
      setError(response.error ?? 'Could not save this revision.');
      return false;
    }
    setDirty(false);
    setRevision(response.data.revision);
    setStatus('IN_PROGRESS');
    setNotice('Draft saved.');
    return true;
  }

  async function validate() {
    setCheck(undefined);
    if (dirty && !(await save())) return;
    const response = await call<Check>('POST', `${path}/check`);
    if (!response.data || !response.ok) {
      setError(response.error ?? 'Could not check the procedure.');
      return;
    }
    setCheck(response.data);
    setNotice(response.data.valid ? 'Studio procedure check passed.' : 'Review the procedure checks below.');
  }

  async function submit() {
    const response = await call<{ version: number; coverageRowsSha256?: string | null }>('POST', `${path}/submit`, { expectedRevision: revision, syntheticDeclaration: true });
    if (!response.data || !response.ok) {
      setCheck(undefined);
      setError(response.error ?? 'Could not submit this revision.');
      return;
    }
    setSubmission(response.data.version);
    setSubmittedCoverage(response.data.coverageRowsSha256 ?? null);
    setSigned([]);
    setAttested({});
    setStatus('SUBMITTED');
    setNotice('Task submitted.');
  }

  async function sign(scope: SignoffScope) {
    if (!submission || !attested[scope]) return;
    const response = await call<{ sha256: string }>('POST', `${path}/signoffs`, {
      scope, bundle_sha256: task.studio.bundle_sha256, submission_version: submission, attest: true,
    });
    if (!response.data || !response.ok) {
      setError(response.error ?? 'Could not record the sign-off.');
      return;
    }
    setSigned(previous => [...previous, scope]);
    setNotice('Sign-off recorded for the submitted version.');
  }

  return (
    <article className="grid gap-5" aria-label="ADI Forge task editor">
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold">{draft.title || task.projectName}</h1>
        <p>{task.studio.key} · version {task.studio.version} · {TASK_STATUS[status]}</p>
        {task.studio.review_only && <p className="text-sm text-fg-muted">Review only</p>}
        {task.delegated_pilot && (
          <p className="text-sm text-fg-muted">
            {task.delegated_pilot.approval_provenance.reason}
            {task.delegated_pilot.signed && <span> · SME sign-off delegated; independent SME review pending</span>}
          </p>
        )}
      </header>
      {!view && <p role="status">The pinned Studio task view is unavailable. The draft cannot be edited until it loads.</p>}
      {!consent && !task.readOnly && view && <AuthoringConsent taskId={task.id} readOnly={false} onReady={() => setConsent(true)} />}
      {view && <>
        <section aria-labelledby="common" className="grid gap-2">
          <h2 id="common" className="font-semibold">Common procedure</h2>
          <dl>{view.common.map(row => <div className="mb-2" key={row.id}><dt className="font-medium">{row.id}</dt><dd>{row.text}</dd></div>)}</dl>
          {editable && <CommonProposal path={path} items={view.common} />}
        </section>
        <DraftFields draft={draft} view={view} coverage={coverage} disabled={!editable || busy} edit={edit} />
        <section aria-labelledby="studio-output">
          <h2 id="studio-output" className="font-semibold">Output description</h2>
          <dl>{view.output.map(row => <div className="mb-2" key={row.name}><dt className="font-medium">{row.name}</dt><dd>{row.description}</dd></div>)}</dl>
        </section>
      </>}
      {editable && <section aria-label="Check and submit" className="grid gap-3">
        <div className="flex flex-wrap gap-2">
          <button type="button" className={BUTTON} disabled={busy || !dirty} onClick={() => void run(async () => { await save(); })}>Save draft</button>
          <button type="button" className={BUTTON} disabled={busy} onClick={() => void run(validate)}>Check procedure</button>
        </div>
        {!!check?.studioIssues.length && <ul className="list-disc pl-5">{check.studioIssues.map((issue, index) => <li key={index}>{issue.path ? `${issue.path} · ` : ''}{issue.message}</li>)}</ul>}
        <label className="flex items-center gap-2"><input type="checkbox" checked={synthetic} disabled={busy} onChange={e => setSynthetic(e.target.checked)} />I confirm the task uses synthetic data.</label>
        <button type="button" className={BUTTON} disabled={busy || dirty || !check?.valid || !synthetic} onClick={() => void run(submit)}>Submit task</button>
      </section>}
      {(status === 'SUBMITTED' || status === 'ACCEPTED') && submission !== null && <section className="grid gap-2" aria-labelledby="sign-off">
        <h2 id="sign-off" className="font-semibold">Sign-off for submission {submission}</h2>
        {([
          ['procedure', 'Procedure', draft.procedure_rows.length > 0],
          ['coverage_attestation', 'Coverage attestation', draft.coverage.length > 0 && !!submittedCoverage],
        ] as const).map(([scope, label, hasEvidence]) => (
          <div key={scope} className="rounded border border-line p-3">
            <h3 className="font-medium">{label}</h3>
            {signed.includes(scope) ? <p>Signed.</p> : hasEvidence ? <>
              <label className="my-2 flex items-center gap-2"><input type="checkbox" checked={attested[scope] ?? false} disabled={busy} onChange={e => setAttested(current => ({ ...current, [scope]: e.target.checked }))} />I attest to the submitted {scope === 'procedure' ? 'procedure' : 'coverage rows'}.</label>
              <button type="button" className={BUTTON} disabled={busy || !attested[scope]} onClick={() => void run(() => sign(scope))}>Record {label.toLowerCase()}</button>
            </> : <p>No submitted evidence is available for this sign-off.</p>}
          </div>
        ))}
      </section>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" className="text-danger">{error}</p>}
    </article>
  );
}
