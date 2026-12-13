'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { fromC1, Message, ScreenRenderer, type C1ScreenDefinition, type C1Template, type Entered } from '@praxis/screen-parts';
import { mutate } from '@/lib/client-api';

type Approval = NonNullable<C1ScreenDefinition['approved']>;
type Inherited = { templateVersion: number; screenVersion: number; approval: Approval };
type FieldReview = { field: string; changed: boolean; removed?: true; inherited?: Inherited };
export type ScreenView = {
  template: C1Template;
  current: {
    definition: C1ScreenDefinition;
    review: FieldReview[];
    inherited?: Inherited;
  } | null;
  fit: string[];
  draft?: { revision: number; definition: C1ScreenDefinition; review: FieldReview[] } | null;
};

export function V4ScreenFrame({ view, readOnly }: { view: ScreenView; readOnly?: boolean }) {
  const [entered, setEntered] = useState<Entered>({});
  const [saved, setSaved] = useState(false);
  const [showReadOnly, setShowReadOnly] = useState(false);
  const definition = view.draft?.definition ?? view.current?.definition;

  if (!definition) return <Message kind="information" title="There is nothing to set up for this template." />;
  if (view.fit.length) return <Message kind="error" title="This screen does not fit the template."><ul>{view.fit.map((line) => <li key={line}>{line}</li>)}</ul></Message>;

  return (
    <div className="template-screen grid w-full min-w-0 gap-4">
      {showReadOnly && <Message kind="information" title="Project Setup is available to review." />}
      <ScreenRenderer
        {...fromC1({ definition, template: view.template })}
        entered={entered} onEnter={(id, value) => { setEntered((entries) => ({ ...entries, [id]: value })); setSaved(false); }}
        offReasons={readOnly ? Object.fromEntries(definition.fields.map(({ field }) => [field, 'Project Setup is available to review.'])) : undefined}
        zone="UTC" state={saved ? 'saved' : Object.keys(entered).length ? 'unsaved' : 'untouched'}
        onSave={() => readOnly ? setShowReadOnly(true) : setSaved(true)} onSubmit={() => undefined}
        submitOffReason={readOnly ? 'Project Setup is available to review.' : 'This is a preview.'}
      />
    </div>
  );
}

type Placement = C1ScreenDefinition['fields'][number];

function stamp(approval: Approval) {
  return <>{approval.by.name} on <time dateTime={approval.at}>{new Date(approval.at).toLocaleString()}</time></>;
}

export function ScreenApproval({ id, view }: { id: string; view: ScreenView }) {
  const router = useRouter();
  const current = view.current;
  const definition = view.draft?.definition ?? current?.definition;
  const [fields, setFields] = useState(definition?.fields ?? []);
  const [tabs, setTabs] = useState(definition?.tabs ?? []);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!definition || !current) return <V4ScreenFrame view={view} />;

  const endpoint = `/templates/${id}/screens/${definition.screen}`;
  const expectation = { expectedVersion: current.definition.version, expectedDraft: view.draft?.revision ?? null };
  const tabOf = new Map(definition.tabs.map((tab) => [tab.id, tab.label]));
  const updateField = (i: number, changes: Partial<Placement>) => {
    setFields((rows) => rows.map((row, index) => index === i ? { ...row, ...changes } : row));
  };
  async function run(approve: boolean) {
    setPending(true);
    setError(null);
    const response = approve
      ? await mutate('POST', `${endpoint}/approve`, expectation)
      : await mutate('PUT', `${endpoint}/draft`, { ...expectation, fields, tabs });
    setPending(false);
    if (!response.ok) setError(response.error);
    else { setEditing(false); router.refresh(); }
  }

  return (
    <section className="grid min-w-0 gap-4">
      <div className="card space-y-2 p-4">
        <p>Definition version {current.definition.version}{current.definition.default ? ' · Default' : ''}{view.draft ? ` · Draft ${view.draft.revision}` : ''}</p>
        {current.definition.approved ? <p>Approved by {stamp(current.definition.approved)}</p> :
          current.inherited ? <p>Approval inherited from template version {current.inherited.templateVersion}, definition version {current.inherited.screenVersion}. Approved by {stamp(current.inherited.approval)}.</p> :
          <p>Awaiting approval</p>}
        {view.fit.length === 0 && <p>Fits template version {view.template.template.version}.</p>}
        <ul className="space-y-1">
          {(view.draft?.review ?? current.review).map(({ field, changed, removed, inherited }) => {
            const placement = definition.fields.find((item) => item.field === field);
            return <li key={field}>
              {placement?.label ?? field.replaceAll('_', ' ')}{placement && ` · ${tabOf.get(placement.tab)}`}
              {removed ? ' · Removed' : changed ? ' · Review needed' : ''}
              {inherited && <> · Approval inherited from {stamp(inherited.approval)}</>}
            </li>;
          })}
        </ul>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-secondary" disabled={pending} onClick={() => { setFields(definition.fields); setTabs(definition.tabs); setEditing(!editing); }}>{editing ? 'Cancel edit' : 'Edit definition'}</button>
          {!editing && <button type="button" className="btn btn-primary" disabled={pending || view.fit.length > 0} onClick={() => run(true)}>Approve and store</button>}
        </div>
      </div>
      {error && <Message kind="error" title={error} />}
      {editing ? (
        <form className="card grid gap-4 p-4" onSubmit={(event) => { event.preventDefault(); void run(false); }}>
          {tabs.map((tab, i) => <fieldset key={tab.id} className="grid gap-2 border-b border-line pb-3">
            <legend>{definition.tabs[i]?.label}</legend>
            <label>Tab label<input required className="input block w-full" value={tab.label} onChange={(e) => setTabs((rows) => rows.map((row, j) => j === i ? { ...row, label: e.target.value } : row))} /></label>
            <label>Tab guidance<input required className="input block w-full" value={tab.what_to_do} onChange={(e) => setTabs((rows) => rows.map((row, j) => j === i ? { ...row, what_to_do: e.target.value } : row))} /></label>
          </fieldset>)}
          {fields.map((field, i) => <fieldset key={field.field} className="grid gap-2 border-b border-line pb-3">
            <legend>{definition.fields[i]?.label}</legend>
            <label>Label<input required className="input block w-full" value={field.label} onChange={(e) => updateField(i, { label: e.target.value })} /></label>
            <label>Help<input className="input block w-full" value={field.help ?? ''} onChange={(e) => updateField(i, { help: e.target.value || undefined })} /></label>
            {definition.screen === 'sme_task' && <label>Tab<select className="input block w-full" value={field.tab} onChange={(e) => updateField(i, { tab: e.target.value })}>{tabs.map((tab) => <option key={tab.id} value={tab.id}>{tab.label}</option>)}</select></label>}
            <label>Position<input type="number" required min={1} className="input block" value={field.order} onChange={(e) => updateField(i, { order: e.target.valueAsNumber })} /></label>
          </fieldset>)}
          <button type="submit" className="btn btn-primary justify-self-start" disabled={pending}>Save preview</button>
        </form>
      ) : <V4ScreenFrame key={view.draft?.revision ?? current.definition.version} view={view} />}
    </section>
  );
}
