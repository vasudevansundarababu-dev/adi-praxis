'use client';

import { Button, ChoiceRadio, FileUpload, Message, StatusPill, Table, type ChosenFile } from '@praxis/screen-parts';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { call } from '@/lib/client';

/**
 * M4: labelling narratives for the RL Gym's wording judge. The SME reads one narrative at a time and marks each point
 * Met or Not met. Nothing is suggested, and where the narrative came from shows only after it is submitted. The SME may
 * instead export the narratives to Excel, label them there, and import the file; the import is checked first
 * and saves nothing unless every check passes. Standard widgets only.
 */

export interface CalibrationListItem { id: string; title: string; kind: string; project: string | null; total: number; labelled: number }
export interface CalibrationView {
  id: string;
  title: string;
  kind: string;
  project: string | null;
  points: { id: string; text: string }[];
  total: number;
  labelled: number;
  approved: boolean;
  next: { itemId: string; number: number; narrative: string } | null;
  done: { itemId: string; number: number; narrative: string; labels: Record<string, boolean>; via: string; source: string }[];
}
interface Check { check: string; ok: boolean; detail: string }

const KIND: Record<string, string> = { label: 'First labels', cross_check: 'Second opinion', spot_check: 'Benchmark spot check' };
const MET = [{ value: 'met', label: 'Met' }, { value: 'not_met', label: 'Not met' }];

export function CalibrationList({ items }: { items: CalibrationListItem[] }) {
  const router = useRouter();
  return (
    <Table
      title="Labelling work"
      columns={[{ id: 'title', label: 'Set', searchable: true, sortable: true }, { id: 'project', label: 'Project', searchable: true, sortable: true }, { id: 'kind', label: 'Kind' }, { id: 'left', label: 'Left to label', number: true, sortable: true }, { id: 'state', label: 'Status' }]}
      rows={items.map((b) => ({ id: b.id, values: { title: b.title, project: b.project ?? '', kind: KIND[b.kind] ?? b.kind, left: b.total - b.labelled, state: b.labelled >= b.total ? 'Done' : b.labelled ? 'Started' : 'Not started' } }))}
      draw={(row, col) => (col.id === 'state' ? <StatusPill look={row.values.state === 'Done' ? 'good' : row.values.state === 'Started' ? 'attention' : 'neutral'}>{String(row.values.state)}</StatusPill> : undefined)}
      rowActions={[{ label: 'Open', onAction: (row) => router.push(`/calibration/${row.id}`) }]}
      emptyText="No narratives are waiting for you to label."
    />
  );
}

export function CalibrationLabelling({ initial }: { initial: CalibrationView }) {
  const [view, setView] = useState(initial);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [lastSource, setLastSource] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const next = view.approved ? null : view.done.find((d) => d.itemId === editing) ?? view.next;
  const missing = view.points.filter((p) => !Object.hasOwn(choice, p.id));
  useEffect(() => {
    if (editing) document.getElementById('narrative-h')?.focus();
  }, [editing]);

  async function submit() {
    if (!next) return;
    if (missing.length) return setError(`Mark every point first: ${missing.map((p) => p.id).join(', ')}.`);
    setBusy(true);
    setError(null);
    const labels = Object.fromEntries(view.points.map((p) => [p.id, choice[p.id] === 'met']));
    const res = await call<CalibrationView & { source: string }>('POST', `/me/calibration/${view.id}/items/${next.itemId}/labels`, { labels });
    setBusy(false);
    if (!res.ok || !res.data) return setError(res.error ?? 'The labels were not saved. Try again.');
    setLastSource(res.data.source);
    setView({ ...res.data, project: view.project });
    setEditing(null);
    setChoice({});
  }

  return (
    <div className="space-y-6">
      <p className="text-sm text-fg-muted">
        {KIND[view.kind] ?? view.kind}
        {view.project ? ` · ${view.project}` : ''} · {view.labelled} of {view.total} labelled
      </p>
      <p className="text-sm text-fg-muted">
        {view.approved ? 'The judge was approved for this set. Its labels are closed.' : 'You can change a label until the judge is approved'}
      </p>
      {lastSource && (
        <Message kind="information" title="Saved. This narrative came from:">
          {lastSource}
        </Message>
      )}
      {error && <Message kind="error" title={error} />}
      {next ? (
        <section aria-labelledby="narrative-h" className="card space-y-4 p-5">
          <h2 id="narrative-h" tabIndex={-1} className="font-semibold">Narrative {next.number} of {view.total}</h2>
          <p className="text-sm text-fg-muted">Judge only what the narrative says. Mark each point Met if the narrative states it, Not met if it does not.</p>
          <blockquote className="whitespace-pre-wrap rounded-md border border-line p-4 text-sm" data-narrative>
            {next.narrative}
          </blockquote>
          {view.points.map((p) => (
            <ChoiceRadio key={`${next.itemId}-${p.id}`} id={`point-${p.id}`} label={`${p.id}. ${p.text}`} required choices={MET} value={Object.hasOwn(choice, p.id) ? choice[p.id]! : ''} onChange={(v) => setChoice({ ...choice, [p.id]: v })} />
          ))}
          <Button look="main" disabled={busy} onClick={submit}>{editing ? 'Save label changes' : 'Submit labels'}</Button>
          {editing && <Button disabled={busy} onClick={() => { setEditing(null); setChoice({}); }}>Cancel</Button>}
        </section>
      ) : !view.approved && (
        <Message kind="information" title="Every narrative in this set is labelled.">The RL Gym reads your labels from here. Thank you.</Message>
      )}
      {!view.approved && <ExcelPanel batchId={view.id} onImported={(v) => {
        setView({ ...v, project: view.project }); setEditing(null); setChoice({});
      }} />}
      {view.done.length > 0 && (
        <section aria-labelledby="done-h" className="space-y-2">
          <h2 id="done-h" className="font-semibold">Labelled</h2>
          <Table
            title="Labelled narratives"
            titleHidden
            columns={[{ id: 'number', label: 'Narrative', number: true, sortable: true }, { id: 'labels', label: 'Your labels' }, { id: 'via', label: 'Given on' }, { id: 'source', label: 'Came from', searchable: true }]}
            rows={view.done.map((d) => ({ id: d.itemId, values: { number: d.number, labels: view.points.map((p) => `${p.id} ${d.labels[p.id] ? 'Met' : 'Not met'}`).join(' · '), via: d.via === 'excel' ? 'Excel' : 'Screen', source: d.source } }))}
            rowActions={view.approved || busy ? [] : [{ label: 'Change label', onAction: (row) => {
              const item = view.done.find((d) => d.itemId === row.id);
              if (!item) return;
              setEditing(item.itemId);
              setChoice(Object.fromEntries(Object.entries(item.labels).map(([point, met]) => [point, met ? 'met' : 'not_met'])));
              setError(null);
              setLastSource(null);
            } }]}
            emptyText="Nothing labelled yet."
          />
        </section>
      )}
    </div>
  );
}

function ExcelPanel({ batchId, onImported }: { batchId: string; onImported: (v: CalibrationView) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [chosen, setChosen] = useState<ChosenFile | null>(null);
  const [checks, setChecks] = useState<Check[] | null>(null);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function importFile() {
    if (!file) return;
    setBusy(true);
    setOutcome(null);
    const form = new FormData();
    form.append('file', file, file.name);
    const res = await fetch(`/api/v1/me/calibration/${batchId}/excel`, { method: 'POST', headers: { 'idempotency-key': crypto.randomUUID() }, body: form }).catch(() => null);
    const body = (await res?.json().catch(() => null)) as { saved?: number; changed?: number; checks?: Check[]; message?: string } | null;
    setBusy(false);
    setChecks(body?.checks ?? null);
    if (!res?.ok) return setOutcome({ ok: false, text: body?.message ?? 'The file was not imported. Try again.' });
    const changed = body?.changed ?? 0;
    setOutcome({ ok: true, text: `${changed} existing labels changed. ${(body?.saved ?? 0) - changed} new labels saved.` });
    setFile(null);
    setChosen(null);
    const fresh = await call<CalibrationView>('GET', `/me/calibration/${batchId}`);
    if (fresh.ok && fresh.data) onImported(fresh.data);
  }

  return (
    <section aria-labelledby="excel-h" className="card space-y-4 p-5">
      <h2 id="excel-h" className="font-semibold">Label in Excel instead</h2>
      <p className="text-sm text-fg-muted">
        Export the narratives with your current labels, choose Met or Not met in each point column, then import the file here. You can also import a file you previously exported from this batch.
      </p>
      <Button onClick={() => { window.location.href = `/api/v1/me/calibration/${batchId}/excel`; }}>Export to Excel</Button>
      <FileUpload id="calibration-file" label="Labelled Excel file" kinds={[{ name: 'Excel', endings: ['.xlsx'] }]} maxBytes={10 * 1024 * 1024} value={chosen} onChoose={(f) => { setFile(f); setChosen({ name: f.name, bytes: f.size }); setChecks(null); setOutcome(null); }} onRemove={() => { setFile(null); setChosen(null); }} />
      <Button look="plain" disabled={!file || busy} onClick={importFile}>Import labels</Button>
      {outcome && <Message kind={outcome.ok ? 'information' : 'error'} title={outcome.text} />}
      {checks && (
        <Table
          title="Import checks"
          columns={[{ id: 'check', label: 'Check' }, { id: 'result', label: 'Result' }, { id: 'detail', label: 'Detail' }]}
          rows={checks.map((c, n) => ({ id: String(n), values: { check: c.check, result: c.ok ? 'Passed' : 'Failed', detail: c.detail } }))}
          draw={(row, col) => (col.id === 'result' ? <StatusPill look={row.values.result === 'Passed' ? 'good' : 'problem'}>{String(row.values.result)}</StatusPill> : undefined)}
          emptyText="No checks ran."
        />
      )}
    </section>
  );
}
