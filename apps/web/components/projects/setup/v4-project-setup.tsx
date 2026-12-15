'use client';

import type { ChangeEvent } from 'react';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button, FileUpload, fromC1, Message, ScreenRenderer, SidePanel, type C1ProjectWording, type Entered, type LibraryDocument } from '@praxis/screen-parts';
import type { ScreenView } from '@/components/templates/v4-screens';
import { mutate, upload as uploadFile } from '@/lib/client-api';

type SetupStamp = { name: string; at: string; revision?: number };
type SetupEntry = SetupStamp & { value: unknown; parts?: Record<string, SetupStamp> };
type Confirmation = { by: string; at: string; templateVersion: number };
type Section = { number?: string; heading?: string; text: string };
/** G3g: the file as uploaded and the text read from it are kept by the API; the screen carries their record back on Save. */
type SetupDocument = { name: string; sections: Section[]; source?: Record<string, unknown> };
type DocumentField = { field: string; part?: string };
export type V4SetupView = ScreenView & {
  model: 'v4';
  templateId: string;
  declaration: string;
  revision: number;
  entries: Record<string, SetupEntry>;
  confirmed: Confirmation | null;
  successors: { templateId: string; version: number }[];
  needsSetup: string[];
  ruleFixRequests?: { id: string; kind: string; field: string | null; reason: string; requestedBy: string }[];
  wording?: C1ProjectWording;
};

/** How the sections the document offers read: its own numbers and headings, never numbering it did not have. */
export function sectionNames(sections: Section[]): string {
  const named = sections.flatMap(({ number, heading }) => number ?? heading ? [[number, heading].filter(Boolean).join(' ')] : []);
  if (!named.length) return 'This document has no numbered sections or headings. In the rule box, type the words of the clause you mean.';
  return `Sections you can name in the rule box: ${named.slice(0, 12).join('; ')}${named.length > 12 ? `; and ${named.length - 12} more` : ''}.`;
}

export function V4ProjectSetup({ id, view }: { id: string; view: V4SetupView }) {
  const router = useRouter();
  const endpoint = `/projects/${id}/setup`;
  const [entered, setEntered] = useState<Entered>(() => Object.fromEntries(Object.entries(view.entries).map(([field, entry]) => [field, entry.value])));
  const [changed, setChanged] = useState<string[]>([]);
  const [revision, setRevision] = useState(view.revision);
  const [confirmed, setConfirmed] = useState(view.confirmed);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [upload, setUpload] = useState<DocumentField | null>(null);
  const [target, setTarget] = useState('');
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [read, setRead] = useState<string | null>(null);
  const definition = view.current?.definition;
  const needs = view.template.setup_needs ?? [];
  const queues = needs.flatMap(({ id, kind }) => {
    const name = (Object.hasOwn(entered, id) ? entered[id] : undefined) as { queue_name?: string } | undefined;
    return kind === 'queue' && name?.queue_name?.trim() ? [{ id, name: name.queue_name }] : [];
  });
  const existing = Object.fromEntries(needs.filter(({ kind }) => kind === 'queue').map(({ id }) => [
    `${id}.backup_queue`, queues.filter((queue) => queue.id !== id),
  ]));
  const documents: Record<string, LibraryDocument[]> = {};
  for (const need of needs) {
    if (need.kind !== 'document' && need.kind !== 'rule') continue;
    const value = Object.hasOwn(entered, need.id) ? entered[need.id] : undefined;
    const doc = (need.kind === 'document' ? value : (value as { document?: SetupDocument } | undefined)?.document) as SetupDocument | undefined;
    if (!doc) continue;
    const entry = Object.hasOwn(view.entries, need.id) ? view.entries[need.id] : undefined;
    const source = need.kind === 'rule' ? entry?.parts?.document ?? entry : entry;
    const dirty = changed.includes(need.id);
    const key = need.kind === 'rule' ? `${need.id}.document` : need.id;
    documents[key] = [{
      id: key, name: doc.name, version: dirty ? 'Draft' : String(source?.revision ?? ''), state: 'uploaded',
      who: dirty ? '' : source?.name ?? '', when: !dirty && source ? new Date(source.at).toLocaleString() : '',
    }];
  }

  function change(field: string, value: unknown) {
    if (pending) return;
    setEntered((current) => ({ ...current, [field]: value }));
    setChanged((fields) => fields.includes(field) ? fields : [...fields, field]);
  }

  async function choose(file: File) {
    if (!upload || reading) return;
    const { field, part } = upload;
    setUploadError(null);
    setRead(null);
    setReading(true);
    const form = new FormData();
    form.append('file', file, file.name);
    const response = await uploadFile<{ document: SetupDocument }>(`${endpoint}/documents`, form);
    setReading(false);
    if (!response.ok || !response.data) { setUploadError(response.error ?? 'The document could not be read.'); return; }
    const doc = response.data.document;
    change(field, part ? { ...(entered[field] as object | undefined), [part]: doc } : doc);
    setRead(`${doc.name}: ${sectionNames(doc.sections)}`);
    setUpload(null);
  }

  function changes() {
    return Object.fromEntries(changed.map((field) => {
      const need = needs.find(({ id }) => id === field);
      let value = entered[field];
      if (typeof value === 'string') {
        value = value.trim() === '' ? null : need?.value_kind === 'number' ? Number(value) : value;
      } else if (need?.kind === 'rule' || need?.kind === 'queue') {
        value = Object.fromEntries(Object.entries((value ?? {}) as object).filter(([, part]) => part !== undefined && part !== ''));
      }
      return [field, value ?? null];
    }));
  }

  const expectation = { templateId: view.templateId, declaration: view.declaration, expectedRevision: revision };
  async function write(action: 'draft' | 'confirm' | 'template-version') {
    if (pending || (action === 'draft' && !changed.length)) return;
    setPending(true);
    setError(null);
    const body = action === 'draft' ? { ...expectation, entries: changes() }
      : action === 'template-version' ? { ...expectation, toTemplateId: target } : expectation;
    const response = await mutate<{ revision: number; confirmed: Confirmation | null }>(action === 'draft' ? 'PUT' : 'POST', `${endpoint}/${action}`, body);
    setPending(false);
    if (!response.ok || !response.data) { setError(response.error); return; }
    if (action !== 'template-version') {
      setRevision(response.data.revision);
      setConfirmed(response.data.confirmed);
      setChanged([]);
    }
    router.refresh();
  }

  if (view.fit.length) return <Message kind="error" title="Project Setup could not be drawn.">{view.fit.join(' ')}</Message>;
  const confirmDisabled = pending ? 'Wait for the current change to finish.'
    : changed.length ? 'Save your changes first.' : confirmed ? 'Setup is already confirmed.' : undefined;
  const confirm = () => write('confirm');
  const changeTarget = (event: ChangeEvent<HTMLSelectElement>) => setTarget(event.target.value);

  return <section className="grid min-w-0 gap-4">
    {error && <Message kind="error" title={error} />}
    {view.ruleFixRequests?.map((request) => <Message key={request.id} kind="information"
      title={`Setup fix requested · ${request.kind}`}>
      <p>{request.reason}</p>
      <small>{request.requestedBy} · RL Gym{request.field ? ` · ${request.field}` : ''}</small>
    </Message>)}
    {confirmed && !changed.length && <Message kind="information" title={`Setup confirmed for template version ${confirmed.templateVersion}.`}>
      {confirmed.by} · {new Date(confirmed.at).toLocaleString()}
    </Message>}
    {view.successors.length > 0 && <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); void write('template-version'); }}>
      <label>Newer template version
        <select className="input block" value={target} onChange={changeTarget}>
          <option value="">Choose a version</option>
          {view.successors.map(({ templateId, version }) => <option key={templateId} value={templateId}>Version {version}</option>)}
        </select>
      </label>
      <Button type="submit" disabled={pending || !target || changed.length > 0}>Move to version</Button>
    </form>}
    {definition && view.revision > 0 && view.needsSetup.length > 0 && (
      <Message kind="information" title="Setup still needed">
        {definition.fields.filter(({ field }) => view.needsSetup.includes(field)).map(({ field, label }) =>
          view.wording?.fields.find((words) => words.field === field)?.label ?? label).join(', ')}
      </Message>
    )}
    {definition ? <ScreenRenderer
      {...fromC1({ definition, template: view.template, wording: view.wording })}
      entered={entered} onEnter={change} existing={existing} documents={documents}
      onUpload={(path) => {
        const [field, part] = path.split('.');
        if (field) { setUploadError(null); setRead(null); setUpload({ field, part }); }
      }}
      offReasons={pending ? Object.fromEntries(needs.map(({ id }) => [id, 'Saving Project Setup.'])) : undefined}
      zone="UTC" state={changed.length ? 'unsaved' : revision ? 'saved' : 'untouched'}
      onSave={() => write('draft')} onSubmit={confirm} submitWord="Confirm setup" submitOffReason={confirmDisabled}
      submitWillDo="Confirm these saved values as the project library for this template version."
    /> : <>
      <Message kind="information" title="There is nothing to set up for this template." />
      <Button look="main" disabled={Boolean(confirmDisabled)} onClick={confirm}>Confirm setup</Button>
    </>}
    {read && <Message kind="information" title="Document read">{read}</Message>}
    {upload && <SidePanel title="Upload a document" onClose={() => setUpload(null)}>
      <FileUpload id="project-setup-document" label="Document"
        kinds={[{ name: 'Word', endings: ['.docx'] }, { name: 'PDF', endings: ['.pdf'] }, { name: 'Text', endings: ['.txt'] }, { name: 'Markdown', endings: ['.md'] }]}
        maxBytes={10 * 1024 * 1024} value={null} onChoose={choose} onRemove={() => undefined}
        help={reading ? 'Reading the document.' : 'Word, PDF, text or Markdown. The sections are the document’s own numbers and headings. Text and Markdown start each section with its number, such as 1. or 1.2. A scanned PDF cannot be read.'}
        error={uploadError ?? undefined} />
    </SidePanel>}
  </section>;
}
