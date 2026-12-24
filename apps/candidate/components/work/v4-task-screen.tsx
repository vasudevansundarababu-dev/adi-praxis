'use client';

import { useState, type ReactNode } from 'react';
import {
  FloatingHelp, fromC1, Message, MultiChoice, ScreenRenderer, useFieldInFocus,
  type C1ProjectWording, type C1ScreenDefinition, type C1Template, type Entered, type FormState, type HelpContext,
} from '@praxis/screen-parts';
import { call } from '@/lib/client';
import {
  AuthorFromDocument, CheckAndSubmit, ProcedurePanel, ScoringPanel,
  type DraftRun, type ProcedureItem, type ScoringView, type SignedSheet, type SignOff,
} from './v4-task-parts';

export type V4TaskView = {
  studioV4: true;
  studioV3?: false;
  id: string;
  revision: number;
  projectName: string;
  readOnly: boolean;
  savedAt: string | null;
  entries: Entered;
  scopeChoices?: string[];
  scopeRecordKinds?: string[];
  screen: {
    template: C1Template;
    current: { definition: C1ScreenDefinition } | null;
    fit: string[];
    wording?: C1ProjectWording;
  };
  /** I7: filled by the API; left out by older fixtures. */
  status?: string;
  sme?: { name: string | null; email: string | null };
  scoring?: ScoringView;
  procedure?: { items: ProcedureItem[]; values: Record<string, string> };
  signOff?: SignOff | null;
  signedSheet?: SignedSheet | null;
  offline?: boolean;
  submission?: { version: number; submittedAt: string } | null;
  /** The latest Author-from-a-document run, when the page loaded one. */
  draftRun?: DraftRun | null;
};

const EMPTY_SCORING: ScoringView = { steps: [], reviews: [], gates: [], parts: [], criticalFailures: [] };

/** The help's question with the page, tab and field it was asked on (REQ-F05). It goes to the read-only Support Bot. */
export function helpRequest(task: { id: string; projectName: string }, question: string, context: HelpContext, fieldHelp?: string) {
  return {
    question,
    screen: {
      path: `/tasks/${task.id}`, title: `${task.projectName}: task`, headings: [context.screen, context.tab].filter((x): x is string => Boolean(x)),
      fields: context.fieldId ? [{ label: context.fieldLabel ?? context.fieldId, name: context.fieldId, type: 'field', required: false, ...(fieldHelp ? { help: fieldHelp.slice(0, 300) } : {}) }] : [],
    },
  };
}

/** REQ-F14: what the screen says when a save failed. Nothing typed is cleared, whatever the failure. */
export function saveProblems(response: { code?: string | null; details?: unknown }): string[] {
  if (response.code !== 'SCREEN_ENTRIES_INVALID' || !response.details || typeof response.details !== 'object') return [];
  const { problems } = response.details as { problems?: unknown };
  return Array.isArray(problems) ? problems.map((p) => typeof p === 'string' ? p : JSON.stringify(p)) : [];
}

export function SaveProblemList({ problems }: { problems: string[] }) {
  return problems.length > 0 && <ul className="list-disc pl-5">{problems.map((text, index) => <li key={index}>{text}</li>)}</ul>;
}

export function captureSaveErrors(problems: string[], fields: { fieldId: string }[]) {
  return Object.fromEntries(fields.flatMap(({ fieldId }) => {
    const problem = problems.filter((text) => text === `The value for "${fieldId}" does not match its field kind.`);
    return problem.length ? [[fieldId, problem.join(' ')]] : [];
  }));
}

export function saveFailure(response: { status: number; error: string | null }) {
  return {
    notReached: response.status === 0,
    message: response.status === 0
      ? 'Your changes have not reached the server. They are still on this screen; save again when you are back online.'
      : response.error ?? 'The draft could not be saved.',
  };
}

/** `startTab` opens the screen on a given tab (the first tab otherwise). */
export function ScopeChecklist({ choices, value, onChange, offReason }: {
  choices?: string[]; value?: string[]; onChange: (value: string[]) => void; offReason?: string;
}) {
  if (!choices?.length) return null;
  return <MultiChoice id="scopeRecordKinds" label="Scope" help="Keep checked the kinds of records the agent may read."
    choices={choices.map((kind) => ({ value: kind, label: kind }))} value={value ?? choices}
    onChange={onChange} readOnly={Boolean(offReason)} offReason={offReason} />;
}

export function V4TaskScreen({ task, startTab }: { task: V4TaskView; startTab?: string }) {
  const definition = task.screen.current?.definition;
  const [tab, setTab] = useState(startTab ?? definition?.tabs[0]?.id);
  const [scopeRecordKinds, setScopeRecordKinds] = useState(task.scopeRecordKinds);
  const [entered, setEntered] = useState(task.entries);
  const [procedure, setProcedure] = useState<Record<string, string>>(task.procedure?.values ?? {});
  const [proposed, setProposed] = useState<string[]>([]);
  const [revision, setRevision] = useState(task.revision);
  const [savedAt, setSavedAt] = useState(task.savedAt);
  const [state, setState] = useState<FormState>(task.savedAt ? 'saved' : 'untouched');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string[]>([]);
  const [notReached, setNotReached] = useState(false);
  const [signOff, setSignOff] = useState<SignOff | null>(task.signOff ?? null);
  const [sheet, setSheet] = useState<SignedSheet | null>(task.signedSheet ?? null);
  const [problems, setProblems] = useState<{ where: string; text: string }[] | null>(null);
  const [declared, setDeclared] = useState(false);
  const [submitted, setSubmitted] = useState(task.status === 'SUBMITTED' ? task.submission ?? { version: 0, submittedAt: '' } : null);
  const readOnly = task.readOnly || Boolean(submitted);
  const field = useFieldInFocus();
  const currentTab = definition?.tabs.find((item) => item.id === tab);
  const placement = definition?.fields.find((item) => item.tab === tab && item.field === field.fieldId?.split('.')[0]);
  const words = task.screen.wording?.fields.find((item) => item.field === placement?.field);
  // The procedure boxes sit outside the screen definition: the help knows them too (REQ-F05).
  const procedureItem = task.procedure?.items.find((item) => `procedure.${item.id}` === field.fieldId);
  const helpField = placement ? field : procedureItem ? { fieldId: field.fieldId, fieldLabel: procedureItem.label } : {};
  // The project's own wording comes first, where the project adjusted it (I5).
  const fieldHelp = words?.help ?? placement?.help ?? procedureItem?.help;
  const smeName = task.sme?.name ?? task.sme?.email ?? 'the SME';

  function edited() { setState('unsaved'); setProblems(null); }

  async function save() {
    if (saving || readOnly || state !== 'unsaved') return;
    setSaving(true);
    setError(null);
    setInvalid([]);
    const response = await call<{ revision: number; savedAt: string; signOff: SignOff | null }>('PUT', `/me/tasks/${task.id}/v4`, {
      expectedRevision: revision, output: entered, procedure, scopeRecordKinds,
    });
    setSaving(false);
    // REQ-F14: when the save did not reach the server, say so and keep what was typed (nothing on screen is cleared).
    setNotReached(response.status === 0);
    if (!response.data) {
      setError(saveFailure(response).message);
      setInvalid(saveProblems(response));
      return;
    }
    setRevision(response.data.revision);
    setSavedAt(response.data.savedAt);
    setSignOff(response.data.signOff);
    setProposed([]);
    setState('saved');
  }

  async function check() {
    const r = await call<{ ready: boolean; problems: { where: string; text: string }[] }>('POST', `/me/tasks/${task.id}/v4/check`, {});
    if (!r.data) { setError(r.error ?? 'The check could not run.'); return; }
    setProblems(r.data.problems);
  }

  async function submit() {
    if (readOnly || state === 'unsaved' || !problems || problems.length || !declared) return;
    setError(null);
    const r = await call<{ status: string; version: number }>('POST', `/me/tasks/${task.id}/submit`, { expectedRevision: revision, syntheticDeclaration: true });
    if (!r.data) { setError(r.error ?? 'The task was not submitted.'); return; }
    setSubmitted({ version: r.data.version, submittedAt: new Date().toISOString() });
  }

  async function ask(question: string, context: HelpContext) {
    // The help is the in-app Support Bot: it is given the page, the tab and the field, and only answers (REQ-F05, F06).
    const r = await call<{ answer: string }>('POST', '/me/support/ask', helpRequest(task, question, context, fieldHelp));
    return r.data?.answer ?? r.error ?? 'The help could not answer just now.';
  }

  if (!definition || task.screen.fit.length) {
    return <Message kind="error" title="The task screen could not be drawn.">{task.screen.fit.map((line) => <p key={line}>{line}</p>)}</Message>;
  }

  const firstOf = (group: string) => definition.tabs.find((t) => t.group === group)?.id;
  const offReason = readOnly ? (submitted ? 'This task is submitted.' : 'This task is read-only.') : saving ? 'Saving the draft.' : undefined;
  const reference: Record<string, ReactNode> = {};
  const author = firstOf('author');
  if (author) {
    reference[author] = (
      <>
        <AuthorFromDocument
          taskId={task.id} readOnly={readOnly} initial={task.draftRun ?? null}
          labels={Object.fromEntries(definition.fields.map((f) => [f.field, task.screen.wording?.fields.find((w) => w.field === f.field)?.label ?? f.label]))}
          onKeep={(kept) => {
            setEntered((all) => ({ ...all, ...kept.fields }));
            setProcedure((all) => ({ ...all, ...kept.procedure }));
            setProposed([...Object.keys(kept.fields), ...Object.keys(kept.procedure)]);
            edited();
          }}
        />
        <SaveProblemList problems={invalid.filter((text) => text.startsWith('Choose each Scope record kind '))} />
        <ScopeChecklist choices={task.scopeChoices} value={scopeRecordKinds} offReason={offReason}
          onChange={(value) => { setScopeRecordKinds(value); edited(); }} />
        <ProcedurePanel
          items={task.procedure?.items ?? []} values={procedure} proposed={proposed}
          errors={Object.fromEntries((task.procedure?.items ?? []).map(({ id }) => [id, invalid.filter((text) => text.startsWith(`The value for "${id}" `) && !text.endsWith('its field kind.')).join(' ')]))} readOnly={readOnly} offReason={offReason}
          onEnter={(id, value) => { if (!offReason) { setProcedure((all) => ({ ...all, [id]: value })); edited(); } }}
        />
      </>
    );
  }
  const scored = firstOf('how_it_is_scored');
  if (scored) reference[scored] = <ScoringPanel scoring={task.scoring ?? EMPTY_SCORING} />;
  const checkTab = firstOf('check_and_submit');
  if (checkTab) {
    reference[checkTab] = (
      <CheckAndSubmit
        taskId={task.id} revision={revision} readOnly={readOnly} unsaved={state === 'unsaved'} offline={Boolean(task.offline)} smeName={smeName}
        signOff={signOff} signedSheet={sheet} problems={problems} onCheck={check} declared={declared} onDeclare={setDeclared}
        onSigned={(s, r) => { setSignOff(s); setRevision(r); setProblems(null); }}
        onSheet={(s, r) => { setSheet(s); setRevision(r); setProblems(null); }}
      />
    );
  }

  const submitOffReason = readOnly
    ? offReason
    : state === 'unsaved' ? 'Save your changes first.'
      : !problems ? 'Run the check on the "Check and submit" tab first.'
        : problems.length ? 'Fix what the check found first.'
          : !declared ? 'Confirm the task holds no real customer, employer or confidential information.' : undefined;

  return (
    <section className="template-screen grid min-w-0 gap-4">
      <h1 className="text-2xl font-semibold">{task.projectName}</h1>
      {task.offline && <p data-offline-mode className="font-sans text-base text-muted sm:text-sm">Offline mode: entered on {smeName}&apos;s behalf{task.sme?.email ? ` (${task.sme.email})` : ''}.</p>}
      {submitted && <Message kind="information" title={`Submitted${submitted.version ? ` (version ${submitted.version})` : ''}. It now waits for approval.`} />}
      {error && <Message kind="error" title={error}><SaveProblemList problems={invalid} /></Message>}
      <ScreenRenderer
        {...fromC1({ definition, template: task.screen.template, wording: task.screen.wording })}
        entered={entered} errors={captureSaveErrors(invalid, definition.fields.map(({ field }) => ({ fieldId: field })))}
        onEnter={(id, value) => { if (!offReason) { setEntered((entries) => ({ ...entries, [id]: value })); setProposed((p) => p.filter((x) => x !== id)); edited(); } }}
        proposed={proposed} onAccept={(id) => setProposed((p) => p.filter((x) => x !== id))}
        offReasons={offReason ? Object.fromEntries(definition.fields.map(({ field: f }) => [f, offReason])) : undefined}
        zone="UTC" state={state} tab={tab} onTab={setTab} notReached={notReached}
        savedAt={savedAt ? new Date(savedAt).toLocaleString() : undefined}
        onSave={save} onSubmit={submit} submitWord="Submit"
        submitWillDo={task.offline ? `Submits the task on ${smeName}'s behalf for approval.` : 'Submits the task for approval.'}
        submitOffReason={submitOffReason}
        reference={reference}
      />
      <FloatingHelp context={{ screen: 'Task', tab: currentTab?.label, ...helpField }} onAsk={ask}>
        <p>{currentTab?.what_to_do}</p>
        {fieldHelp && <p>{fieldHelp}</p>}
        {words?.help_steps && <ol>{words.help_steps.map((step, i) => <li key={i}>{step}</li>)}</ol>}
      </FloatingHelp>
    </section>
  );
}
