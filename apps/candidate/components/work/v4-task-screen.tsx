'use client';

import { useState } from 'react';
import {
  FloatingHelp, fromC1, Message, ScreenRenderer, useFieldInFocus,
  type C1ProjectWording, type C1ScreenDefinition, type C1Template, type Entered, type FormState,
} from '@praxis/screen-parts';
import { call } from '@/lib/client';

export type V4TaskView = {
  studioV4: true;
  studioV3?: false;
  id: string;
  revision: number;
  projectName: string;
  readOnly: boolean;
  savedAt: string | null;
  entries: Entered;
  screen: {
    template: C1Template;
    current: { definition: C1ScreenDefinition } | null;
    fit: string[];
    wording?: C1ProjectWording;
  };
};

export function V4TaskScreen({ task }: { task: V4TaskView }) {
  const definition = task.screen.current?.definition;
  const [tab, setTab] = useState(definition?.tabs[0]?.id);
  const [entered, setEntered] = useState(task.entries);
  const [revision, setRevision] = useState(task.revision);
  const [savedAt, setSavedAt] = useState(task.savedAt);
  const [state, setState] = useState<FormState>(task.savedAt ? 'saved' : 'untouched');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notReached, setNotReached] = useState(false);
  const field = useFieldInFocus();
  const currentTab = definition?.tabs.find((item) => item.id === tab);
  const placement = definition?.fields.find((item) => item.tab === tab && item.field === field.fieldId?.split('.')[0]);

  const words = task.screen.wording?.fields.find((item) => item.field === placement?.field);

  async function save() {
    if (saving || task.readOnly || state !== 'unsaved') return;
    setSaving(true);
    setError(null);
    const response = await call<{ revision: number; savedAt: string }>('PUT', `/me/tasks/${task.id}`, {
      expectedRevision: revision, output: entered,
    });
    setSaving(false);
    setNotReached(response.status === 0);
    if (!response.data) {
      setError(response.error ?? 'The draft could not be saved.');
      return;
    }
    setRevision(response.data.revision);
    setSavedAt(response.data.savedAt);
    setState('saved');
  }

  if (!definition || task.screen.fit.length) {
    return <Message kind="error" title="The task screen could not be drawn.">{task.screen.fit.map((line) => <p key={line}>{line}</p>)}</Message>;
  }

  return (
    <section className="template-screen grid min-w-0 gap-4">
      <h1 className="text-2xl font-semibold">{task.projectName}</h1>
      {error && <Message kind="error" title={error} />}
      <ScreenRenderer
        {...fromC1({ definition, template: task.screen.template, wording: task.screen.wording })}
        entered={entered}
        onEnter={(id, value) => { if (!saving && !task.readOnly) { setEntered((entries) => ({ ...entries, [id]: value })); setState('unsaved'); } }}
        offReasons={task.readOnly || saving ? Object.fromEntries(definition.fields.map(({ field }) => [field, task.readOnly ? 'This task is read-only.' : 'Saving the draft.'])) : undefined}
        zone="UTC" state={state} tab={tab} onTab={setTab} notReached={notReached}
        savedAt={savedAt ? new Date(savedAt).toLocaleString() : undefined}
        onSave={save} onSubmit={() => undefined}
        submitOffReason={task.readOnly ? 'This task is read-only.' : 'Submission is not available for this task yet.'}
      />
      <FloatingHelp context={{ screen: 'Task', tab: currentTab?.label, ...(placement ? field : {}) }}>
        <p>{currentTab?.what_to_do}</p>
        {(words?.help ?? placement?.help) && <p>{words?.help ?? placement?.help}</p>}
        {words?.help_steps && <ol>{words.help_steps.map((step, i) => <li key={i}>{step}</li>)}</ol>}
      </FloatingHelp>
    </section>
  );
}
