'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { canonicalJson } from '@praxis/shared';
import { mutate, upload } from '@/lib/client-api';

/**
 * E-021 project-level sections without their own store: the Environment and data binding (kind "inputs"), the rubric
 * defaults (kind "rubric"), and any other kind, filled through the section's declared fields. Each save is a new version;
 * the newest version is confirmed by the PM or Admin.
 */
export interface DeclaredField {
  key: string;
  type: string;
  label: string;
  help: string;
  required?: unknown;
  options?: { value: string; label: string }[];
}
export interface SectionData {
  section: { key: string; title: string; kind: string; help: string | null; fields: DeclaredField[] };
  declaredScale: { kind: string; criteria?: number; pointsEach?: number; total: number; passMark: number; criticalFailures: { id: string; text: string; check?: { kind: string; summary: string } }[]; criterionChecks?: { id: string; check: { kind: string; summary: string } }[] } | null;
  /** The template's own environment (Studio key without version); the binding must use it. Null when it declares none. */
  environmentFamily?: string | null;
  datasets: { alias: string; version: number; sha256: string; receivedAt: string }[];
  versions: { version: number; content: Record<string, unknown>; contentSha256: string; createdAt: string; confirmed: { role: string; at: string } | null; problems: string[]; fromDesignRun?: string | null }[];
}

type Binding = { environment: { id: string; version: string }; dataset: { alias: string; version: number } };
type Defaults = { passMark: number; criticalFailures: string[] };

function initial(d: SectionData): Record<string, unknown> {
  const latest = d.versions[0]?.content;
  if (latest) return structuredClone(latest);
  if (d.section.kind === 'inputs') return { environment: { id: d.environmentFamily ?? '', version: '' }, dataset: { alias: '', version: 1 } };
  if (d.section.kind === 'rubric') return { passMark: d.declaredScale?.passMark ?? 0, criticalFailures: [] };
  if (d.section.kind === 'table') return { rows: [] };
  if (d.section.kind === 'regulations') return { regulations: [] };
  return { values: {} };
}

/** D-172: rows per page in a table (the console's convention). */
const PAGE = 10;

function FieldInput({ f, value, onChange, idPrefix = 'field' }: { f: DeclaredField; value: unknown; onChange: (v: unknown) => void; idPrefix?: string }) {
  const id = `${idPrefix}-${f.key}`;
  const label = (
    <label htmlFor={id} className="block text-sm font-medium">
      {f.label}
      {f.required === true ? ' *' : ''}
      <span className="block text-xs font-normal text-fg-muted">{f.help}</span>
    </label>
  );
  switch (f.type) {
    case 'long_text':
      return (
        <div>
          {label}
          <textarea id={id} className="input mt-1 min-h-20 w-full" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)} />
        </div>
      );
    case 'number':
      return (
        <div>
          {label}
          <input id={id} type="number" className="input mt-1 w-40" value={typeof value === 'number' ? value : ''} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
        </div>
      );
    case 'date':
      return (
        <div>
          {label}
          <input id={id} type="date" className="input mt-1" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)} />
        </div>
      );
    case 'pick_list':
      return (
        <div>
          {label}
          <select id={id} className="input mt-1" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)}>
            <option value="">Choose…</option>
            {(f.options ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      );
    case 'multi_select': {
      const arr = Array.isArray(value) ? (value as string[]) : [];
      return (
        <fieldset>
          <legend className="text-sm font-medium">
            {f.label}
            <span className="block text-xs font-normal text-fg-muted">{f.help}</span>
          </legend>
          {(f.options ?? []).map((o) => (
            <label key={o.value} className="mr-3 text-sm">
              <input type="checkbox" checked={arr.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...arr, o.value] : arr.filter((x) => x !== o.value))} /> {o.label}
            </label>
          ))}
        </fieldset>
      );
    }
    case 'text':
      return (
        <div>
          {label}
          <input id={id} className="input mt-1 w-full" value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value || undefined)} />
        </div>
      );
    default:
      // Lists and records: edited as JSON (the same checks run on save).
      return (
        <div>
          {label}
          <textarea id={id} className="input mt-1 min-h-24 w-full font-mono text-xs" defaultValue={value === undefined ? '' : JSON.stringify(value, null, 2)} onBlur={(e) => {
            try {
              onChange(e.target.value.trim() ? JSON.parse(e.target.value) : undefined);
            } catch {
              /* left as typed; the save reports it */
            }
          }} />
        </div>
      );
  }
}


type Row = Record<string, unknown>;
const cellText = (v: unknown) => (v === undefined || v === null ? '' : typeof v === 'string' ? v : String(v));

/**
 * D-172 (A2 §1, E-029 widget `table_editor`): a project-level table: rows under the columns the template's family defines
 * (UC1's escalation matrix). Search, "Add a row", 10 rows per page; one row is edited at a time below the table. The
 * first column is each row's key. Save as version and Confirm are the panel's, as for every setup section.
 */
export function TableEditor({ section, rows, setRows }: { section: SectionData['section']; rows: Row[]; setRows: (rows: Row[]) => void }) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<number | null>(null);
  const cols = section.fields;
  const keyCol = cols[0];
  const needle = q.trim().toLowerCase();
  const filtered = rows.map((r, i) => ({ r, i })).filter(({ r }) => !needle || cols.some((c) => cellText(r[c.key]).toLowerCase().includes(needle)));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const at = Math.min(page, pages - 1);
  const shown = filtered.slice(at * PAGE, at * PAGE + PAGE);
  const name = (r: Row, i: number) => cellText(keyCol ? r[keyCol.key] : '') || `row ${i + 1}`;
  const add = () => {
    setRows([...rows, {}]);
    setEditing(rows.length);
    setQ('');
    setPage(Math.floor(rows.length / PAGE));
  };
  const remove = (i: number) => {
    setRows(rows.filter((_, j) => j !== i));
    setEditing(null);
  };
  const edit = editing !== null && editing < rows.length ? editing : null;
  return (
    <div className="space-y-3" data-table-editor={section.key}>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${section.key}-search`} className="sr-only">
          Search {section.title}
        </label>
        <input id={`${section.key}-search`} type="search" className="input w-64" placeholder="Search rows" value={q} onChange={(e) => {
          setQ(e.target.value);
          setPage(0);
        }} />
        <span className="text-xs text-fg-muted">
          {rows.length} {rows.length === 1 ? 'row' : 'rows'}
          {keyCol ? ` · ${keyCol.label} is each row’s key` : ''}
        </span>
        <button type="button" className="btn btn-primary ml-auto" onClick={add}>
          Add a row
        </button>
      </div>
      {!rows.length ? (
        <p className="rounded-md border border-dashed border-line p-4 text-sm text-fg-muted" data-table-empty>
          No rows yet. Add the first row.
        </p>
      ) : !filtered.length ? (
        <p className="text-sm text-fg-muted" data-table-no-match>
          No matches for “{q.trim()}”.{' '}
          <button type="button" className="text-link underline" onClick={() => setQ('')}>
            Clear search
          </button>
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-table-rows>
            <thead>
              <tr>
                {cols.map((c) => (
                  <th key={c.key} scope="col" className="py-1 pr-3 text-left text-xs font-semibold text-fg-muted">
                    {c.label}
                  </th>
                ))}
                <th scope="col" className="py-1 text-left text-xs font-semibold text-fg-muted">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ r, i }) => (
                <tr key={i} className={`border-t border-line ${edit === i ? 'bg-surface' : ''}`} data-table-row={name(r, i)}>
                  {cols.map((c) => (
                    <td key={c.key} className="py-1.5 pr-3 align-top">
                      {cellText(r[c.key]) || <span className="text-fg-muted">—</span>}
                    </td>
                  ))}
                  <td className="whitespace-nowrap py-1.5 align-top">
                    <button type="button" className="text-link underline" aria-label={`Edit ${name(r, i)}`} onClick={() => setEditing(i)}>
                      Edit
                    </button>{' '}
                    <button type="button" className="text-link underline" aria-label={`Remove ${name(r, i)}`} onClick={() => remove(i)}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <nav aria-label={`${section.title} pages`} className="flex items-center gap-2 text-sm">
          <button type="button" className="btn btn-secondary" disabled={at === 0} onClick={() => setPage(at - 1)}>
            Previous
          </button>
          <span>
            Page {at + 1} of {pages}
          </span>
          <button type="button" className="btn btn-secondary" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
            Next
          </button>
        </nav>
      )}
      {edit !== null && (
        <fieldset className="space-y-3 rounded-md border border-line p-3" data-table-row-form>
          <legend className="px-1 text-sm font-medium">Row {edit + 1}</legend>
          {cols.map((c, k) => (
            <FieldInput key={c.key} idPrefix={`${section.key}-row`} f={k === 0 ? { ...c, required: true } : c} value={rows[edit]![c.key]} onChange={(v) => setRows(rows.map((x, j) => (j === edit ? Object.fromEntries(Object.entries({ ...x, [c.key]: v }).filter(([, val]) => val !== undefined)) : x)))} />
          ))}
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>
              Done
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => remove(edit)}>
              Remove this row
            </button>
          </div>
        </fieldset>
      )}
    </div>
  );
}


/** D-173 (A2 §2): one regulation of the project's regulations library, as the PM edits it. */
type Regulation = { regulationId?: string; title?: string; jurisdiction?: string; version?: string; effective?: string; issuer?: string; status?: string; source?: string; text?: { documentId: string; documentVersion: number; sha256: string }; byReference?: boolean };
const REGULATION_FIELDS: DeclaredField[] = [
  { key: 'regulationId', type: 'text', label: 'Regulation id', help: 'This project’s key for it, used when a bank rule says it implements it (for example US-BSA-SAR).', required: true },
  { key: 'title', type: 'long_text', label: 'Citation and title', help: 'For example: 31 CFR 1020.320, Reports by banks of suspicious transactions.', required: true },
  { key: 'jurisdiction', type: 'text', label: 'Jurisdiction', help: 'An ISO code: US, IN, or US-CA for California.', required: true },
  { key: 'version', type: 'text', label: 'Version', help: '"current", or the year of the version that applies.', required: true },
  { key: 'effective', type: 'text', label: 'Effective', help: 'The date it takes effect (YYYY-MM-DD), or a note such as "case-date specific".', required: true },
  { key: 'issuer', type: 'text', label: 'Issuer', help: 'Who issued it, for example FinCEN or the RBI.', required: true },
  { key: 'status', type: 'text', label: 'Status', help: 'For example Published.', required: true },
  { key: 'source', type: 'text', label: 'Source', help: 'Where it can be read: a citation or a web address.', required: true },
];
const textState = (g: Regulation) => (g.byReference ? 'By reference' : g.text ? `Text v${g.text.documentVersion}` : 'No text yet');

/**
 * D-173 (A2 §2, E-029 widget `regulations_library`): the project's regulations, separate from the bank's rules. Each has
 * its citation and title, jurisdiction, version, when it takes effect, issuer, status and source, and either its text
 * (uploaded or pasted, held as a policy document of kind "regulation") or "by reference". Search, add, 10 a page; one
 * regulation is edited at a time below the list. Save as version and Confirm are the panel's.
 */
export function RegulationsEditor({ projectId, regulations, setRegulations }: { projectId: string; regulations: Regulation[]; setRegulations: (next: Regulation[]) => void }) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<number | null>(null);
  const [paste, setPaste] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ error?: string; ok?: string } | null>(null);
  const needle = q.trim().toLowerCase();
  const filtered = regulations.map((g, i) => ({ g, i })).filter(({ g }) => !needle || [g.regulationId, g.title, g.jurisdiction, g.issuer].some((x) => (x ?? '').toLowerCase().includes(needle)));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const at = Math.min(page, pages - 1);
  const shown = filtered.slice(at * PAGE, at * PAGE + PAGE);
  const edit = editing !== null && editing < regulations.length ? editing : null;
  const name = (g: Regulation, i: number) => g.regulationId || `regulation ${i + 1}`;
  const set = (i: number, patch: Partial<Regulation>) => setRegulations(regulations.map((x, j) => (j === i ? (Object.fromEntries(Object.entries({ ...x, ...patch }).filter(([, v]) => v !== undefined)) as Regulation) : x)));
  const add = () => {
    setRegulations([...regulations, { status: 'Published' }]);
    setEditing(regulations.length);
    setQ('');
    setPage(Math.floor(regulations.length / PAGE));
  };
  const remove = (i: number) => {
    setRegulations(regulations.filter((_, j) => j !== i));
    setEditing(null);
  };
  const holdText = async (i: number, mode: 'file' | 'text') => {
    const g = regulations[i]!;
    if (!g.title?.trim()) return setNote({ error: 'Write its citation and title first.' });
    if (mode === 'file' && !file) return setNote({ error: 'Choose the file.' });
    if (mode === 'text' && !paste.trim()) return setNote({ error: 'Paste the text first.' });
    setBusy(true);
    type Held = { documentId: string; version: number; sha256: string; created: boolean };
    let r;
    if (mode === 'file') {
      const fd = new FormData();
      if (g.text?.documentId) fd.append('documentId', g.text.documentId);
      fd.append('title', g.title.trim());
      fd.append('file', file!);
      r = await upload<Held>(`/projects/${projectId}/setup/regulations`, fd);
    } else r = await mutate<Held>('POST', `/projects/${projectId}/setup/regulations/text`, { ...(g.text?.documentId ? { documentId: g.text.documentId } : {}), title: g.title.trim(), text: paste, format: 'md' });
    setBusy(false);
    if (!r.ok || !r.data) return setNote({ error: r.error ?? 'Not held.' });
    set(i, { text: { documentId: r.data.documentId, documentVersion: r.data.version, sha256: r.data.sha256 }, byReference: undefined });
    setPaste('');
    setFile(null);
    setNote({ ok: r.data.created ? `Text version ${r.data.version} held. Save the library as a new version to keep it.` : `The same text is already version ${r.data.version}.` });
  };
  return (
    <div className="space-y-3" data-regulations-editor>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="regulations-search" className="sr-only">
          Search regulations
        </label>
        <input id="regulations-search" type="search" className="input w-64" placeholder="Search regulations" value={q} onChange={(e) => {
          setQ(e.target.value);
          setPage(0);
        }} />
        <span className="text-xs text-fg-muted">
          {regulations.length} {regulations.length === 1 ? 'regulation' : 'regulations'}
        </span>
        <button type="button" className="btn btn-primary ml-auto" onClick={add}>
          Add a regulation
        </button>
      </div>
      {!regulations.length ? (
        <p className="rounded-md border border-dashed border-line p-4 text-sm text-fg-muted" data-regulations-empty>
          No regulations yet. Add the first: upload its text, paste it, or add it by reference.
        </p>
      ) : !filtered.length ? (
        <p className="text-sm text-fg-muted">
          No matches for “{q.trim()}”.{' '}
          <button type="button" className="text-link underline" onClick={() => setQ('')}>
            Clear search
          </button>
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-regulations-rows>
            <thead>
              <tr>
                {['Id', 'Citation and title', 'Jurisdiction', 'Version', 'Effective', 'Issuer', 'Text'].map((h) => (
                  <th key={h} scope="col" className="py-1 pr-3 text-left text-xs font-semibold text-fg-muted">
                    {h}
                  </th>
                ))}
                <th scope="col" className="py-1 text-left text-xs font-semibold text-fg-muted">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ g, i }) => (
                <tr key={i} className={`border-t border-line ${edit === i ? 'bg-surface' : ''}`} data-regulation-row={name(g, i)}>
                  <td className="py-1.5 pr-3 align-top font-mono text-xs">{g.regulationId || '—'}</td>
                  <td className="py-1.5 pr-3 align-top">{g.title || '—'}</td>
                  <td className="py-1.5 pr-3 align-top">{g.jurisdiction || '—'}</td>
                  <td className="py-1.5 pr-3 align-top">{g.version || '—'}</td>
                  <td className="py-1.5 pr-3 align-top">{g.effective || '—'}</td>
                  <td className="py-1.5 pr-3 align-top">{g.issuer || '—'}</td>
                  <td className="py-1.5 pr-3 align-top">{textState(g)}</td>
                  <td className="whitespace-nowrap py-1.5 align-top">
                    <button type="button" className="text-link underline" aria-label={`Edit ${name(g, i)}`} onClick={() => setEditing(i)}>
                      Edit
                    </button>{' '}
                    <button type="button" className="text-link underline" aria-label={`Remove ${name(g, i)}`} onClick={() => remove(i)}>
                      Remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <nav aria-label="Regulations pages" className="flex items-center gap-2 text-sm">
          <button type="button" className="btn btn-secondary" disabled={at === 0} onClick={() => setPage(at - 1)}>
            Previous
          </button>
          <span>
            Page {at + 1} of {pages}
          </span>
          <button type="button" className="btn btn-secondary" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
            Next
          </button>
        </nav>
      )}
      {edit !== null && (
        <fieldset className="space-y-3 rounded-md border border-line p-3" data-regulation-form>
          <legend className="px-1 text-sm font-medium">Regulation {edit + 1}</legend>
          {REGULATION_FIELDS.map((fld) => (
            <FieldInput key={fld.key} idPrefix="regulation" f={fld} value={(regulations[edit] as Record<string, unknown>)[fld.key]} onChange={(v) => set(edit, { [fld.key]: typeof v === 'string' && fld.key === 'jurisdiction' ? v.trim().toUpperCase() : v } as Partial<Regulation>)} />
          ))}
          <fieldset className="space-y-2 rounded-md border border-line p-3 text-sm">
            <legend className="px-1 font-medium">Its text *</legend>
            <label className="mr-4 inline-flex items-center gap-1">
              <input type="radio" name="regulation-text" checked={!regulations[edit]!.byReference} onChange={() => set(edit, { byReference: undefined })} /> Hold its text
            </label>
            <label className="inline-flex items-center gap-1">
              <input type="radio" name="regulation-text" checked={!!regulations[edit]!.byReference} onChange={() => set(edit, { byReference: true, text: undefined })} /> By reference (the source only)
            </label>
            {!regulations[edit]!.byReference && (
              <div className="space-y-2" data-regulation-text>
                <p className="text-xs text-fg-muted">{regulations[edit]!.text ? `Held: text version ${regulations[edit]!.text!.documentVersion}. Upload or paste again to make the next version.` : 'Upload the regulation (PDF, Word, text or Markdown) or paste its text.'}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="regulation-file" className="sr-only">
                    The regulation’s file
                  </label>
                  <input id="regulation-file" type="file" accept=".pdf,.docx,.txt,.md" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void holdText(edit, 'file')}>
                    Upload
                  </button>
                </div>
                <label htmlFor="regulation-paste" className="block text-xs font-medium">
                  Or paste its text
                </label>
                <textarea id="regulation-paste" className="input min-h-24 w-full" value={paste} onChange={(e) => setPaste(e.target.value)} />
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void holdText(edit, 'text')}>
                  Use this text
                </button>
              </div>
            )}
          </fieldset>
          {note && <p role={note.error ? 'alert' : 'status'} className={`text-sm ${note.error ? 'text-error' : 'text-success'}`}>{note.error ?? note.ok}</p>}
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>
              Done
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => remove(edit)}>
              Remove this regulation
            </button>
          </div>
        </fieldset>
      )}
    </div>
  );
}

/**
 * D-163 (R-8, the UC2–UC4 rehearsal): whether the form holds the saved version, whatever the key order. The database
 * keeps JSON keys in its own order (dataset before environment), so comparing JSON text left Confirm disabled after
 * every save until the page was reloaded. Pure.
 */
export function sameContent(a: unknown, b: unknown): boolean {
  try {
    return canonicalJson(a) === canonicalJson(b);
  } catch {
    return JSON.stringify(a) === JSON.stringify(b);
  }
}

export function SectionContentPanel({ projectId, data }: { projectId: string; data: SectionData }) {
  const router = useRouter();
  const [c, setC] = useState<Record<string, unknown>>(() => initial(data));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; problems?: string[]; ok?: string } | null>(null);
  const latest = data.versions[0] ?? null;
  const changed = !latest || !sameContent(c, latest.content);
  const kind = data.section.kind;

  const save = async () => {
    setBusy(true);
    const r = await mutate<{ version: number; created: boolean }>('POST', `/projects/${projectId}/setup/sections/${data.section.key}`, { content: c });
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'Not saved', problems: r.problems });
    setMsg({ ok: r.data!.created ? `Saved as version ${r.data!.version}. Confirm it when it is right.` : 'No change since the last version.' });
    router.refresh();
  };
  const confirm = async () => {
    if (!latest) return;
    setBusy(true);
    const r = await mutate('POST', `/projects/${projectId}/setup/sections/${data.section.key}/versions/${latest.version}/confirm`);
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'Not confirmed', problems: r.problems });
    setMsg({ ok: `Version ${latest.version} confirmed.` });
    router.refresh();
  };

  let form: React.ReactNode;
  if (kind === 'table') {
    const rows = Array.isArray(c.rows) ? (c.rows as Record<string, unknown>[]) : [];
    form = <TableEditor section={data.section} rows={rows} setRows={(next) => setC({ ...c, rows: next })} />;
  } else if (kind === 'regulations') {
    const regulations = Array.isArray(c.regulations) ? (c.regulations as Record<string, unknown>[]) : [];
    form = <RegulationsEditor projectId={projectId} regulations={regulations} setRegulations={(next) => setC({ ...c, regulations: next })} />;
  } else if (kind === 'inputs') {
    const b = c as unknown as Binding;
    const setB = (patch: Partial<Binding>) => setC({ ...b, ...patch } as unknown as Record<string, unknown>);
    form = (
      <div className="grid gap-4 md:grid-cols-2">
        <label className="block text-sm">
          <span className="font-medium">Environment *</span>
          <span className="block text-xs text-fg-muted">{data.environmentFamily ? 'The template’s own environment in Studio' : 'The environment key in Studio, for example aml-uc2-env'}</span>
          <input className="input mt-1 w-full font-mono" readOnly={!!data.environmentFamily} value={data.environmentFamily ?? b.environment.id} onChange={(e) => setB({ environment: { ...b.environment, id: e.target.value } })} />
        </label>
        <label className="block text-sm">
          <span className="font-medium">Environment version *</span>
          <span className="block text-xs text-fg-muted">The released version number</span>
          <input className="input mt-1 w-32" value={b.environment.version} onChange={(e) => setB({ environment: { ...b.environment, version: e.target.value } })} />
        </label>
        <label className="block text-sm">
          <span className="font-medium">Dataset *</span>
          <span className="block text-xs text-fg-muted">The dataset alias in Studio{data.datasets.length ? '; versions Studio has sent are listed below' : ''}</span>
          <input className="input mt-1 w-full font-mono" value={b.dataset.alias} onChange={(e) => setB({ dataset: { ...b.dataset, alias: e.target.value } })} />
        </label>
        <label className="block text-sm">
          <span className="font-medium">Dataset version *</span>
          <input type="number" min={1} className="input mt-1 w-32" value={b.dataset.version} onChange={(e) => setB({ dataset: { ...b.dataset, version: Number(e.target.value) } })} />
        </label>
        {data.datasets.length > 0 && (
          <div className="text-sm md:col-span-2">
            <p className="font-medium">Dataset versions received from Studio</p>
            <ul className="mt-1 flex flex-wrap gap-2">
              {data.datasets.map((d) => (
                <li key={`${d.alias}-${d.version}`}>
                  <button type="button" className="chip" aria-pressed={b.dataset.alias === d.alias && b.dataset.version === d.version} onClick={() => setB({ dataset: { alias: d.alias, version: d.version } })}>
                    {d.alias} {d.version}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    );
  } else if (kind === 'rubric') {
    const d = c as unknown as Defaults;
    const sc = data.declaredScale;
    // contracts-e022 addendum A1 §4: when the template sets every critical failure and how each is checked, the project
    // adds none of its own (a new task's rubric does not take them).
    const allChecked = !!sc && sc.criticalFailures.length > 0 && sc.criticalFailures.every((x) => !!x.check);
    form = (
      <div className="space-y-3">
        {sc && (
          <p className="text-sm">
            Scale from the template: <span className="font-medium">{sc.criteria && sc.pointsEach ? `${sc.criteria} criteria × ${sc.pointsEach} points` : `${sc.total} points`}</span>, {sc.kind === 'all_or_zero' ? 'all or zero' : 'three levels per criterion'}. Template critical failures: {sc.criticalFailures.map((x) => `${x.id} ${x.text}`).join('; ') || 'none'}.
          </p>
        )}
        <label className="block text-sm">
          <span className="font-medium">Pass mark *</span>
          <span className="block text-xs text-fg-muted">Out of {sc?.total ?? '—'} points</span>
          <input type="number" className="input mt-1 w-32" value={d.passMark} onChange={(e) => setC({ ...d, passMark: Number(e.target.value) })} />
        </label>
        {sc?.criticalFailures.some((x) => x.check) && (
          <ul className="list-disc pl-5 text-xs text-fg-muted" data-control-checks>
            {sc.criticalFailures.map((x) =>
              x.check ? (
                <li key={x.id}>
                  <span className="font-mono">{x.id}</span> how it is checked: {x.check.summary}
                </li>
              ) : null,
            )}
          </ul>
        )}
        {sc?.criterionChecks?.length ? (
          // D-191: rubric criteria the template checks itself (C1: the trigger result and checks); every task's rubric has them.
          <ul className="list-disc pl-5 text-xs text-fg-muted" data-criterion-checks>
            {sc.criterionChecks.map((x) => (
              <li key={x.id}>
                <span className="font-mono">{x.id}</span> is checked by the template: {x.check.summary}
              </li>
            ))}
          </ul>
        ) : null}
        {allChecked ? (
          <p className="text-sm text-fg-muted" data-no-extra-controls>
            The template says how each of its critical failures is checked, so this project adds none of its own.
          </p>
        ) : (
          <label className="block text-sm">
            <span className="font-medium">Extra critical failures for this project</span>
            <span className="block text-xs text-fg-muted">One per line. Any one fails the case whatever the points.</span>
            <textarea className="input mt-1 min-h-20 w-full" value={d.criticalFailures.join('\n')} onChange={(e) => setC({ ...d, criticalFailures: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean) })} />
          </label>
        )}
      </div>
    );
  } else {
    const values = ((c as { values?: Record<string, unknown> }).values ?? {}) as Record<string, unknown>;
    form = (
      <div className="space-y-4">
        {data.section.fields.map((f) => (
          <FieldInput key={f.key} f={f} value={values[f.key]} onChange={(v) => setC({ values: Object.fromEntries(Object.entries({ ...values, [f.key]: v }).filter(([, x]) => x !== undefined)) })} />
        ))}
      </div>
    );
  }

  return (
    <div className="card space-y-4 p-4" data-section-content={data.section.key}>
      {latest?.fromDesignRun && (
        <p className="text-sm text-fg-muted" data-from-design>
          <span className="pill pill-info">From design run {latest.fromDesignRun}</span> Version {latest.version} was imported from the design.{latest.confirmed ? '' : ' Check it, then confirm it.'}
        </p>
      )}
      {form}
      {msg?.error && (
        <div role="alert" className="text-sm text-error">
          <p>{msg.error}</p>
          {msg.problems && (
            <ul className="list-disc pl-5">
              {msg.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {msg?.ok && (
        <p role="status" className="text-sm text-success">
          {msg.ok}
        </p>
      )}
      {latest && !latest.confirmed && !changed && latest.problems.length > 0 && (
        <div role="alert" className="text-sm text-error" data-confirm-blocked>
          <p>Version {latest.version} can’t be confirmed yet:</p>
          <ul className="list-disc pl-5">
            {latest.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" disabled={busy || !changed} onClick={save}>
          {latest ? `Save as version ${latest.version + 1}` : 'Save version 1'}
        </button>
        {latest && !latest.confirmed && (
          <button type="button" className="btn btn-secondary" disabled={busy || changed || latest.problems.length > 0} onClick={confirm}>
            Confirm version {latest.version}
          </button>
        )}
        {latest?.confirmed && <span className="text-xs text-fg-muted">Version {latest.version} confirmed {latest.confirmed.at.slice(0, 16).replace('T', ' ')}.</span>}
      </div>
    </div>
  );
}
