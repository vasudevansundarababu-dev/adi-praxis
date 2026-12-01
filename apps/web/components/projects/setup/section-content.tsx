'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { canonicalJson } from '@praxis/shared';
import { mutate } from '@/lib/client-api';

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
  declaredScale: { kind: string; criteria?: number; pointsEach?: number; total: number; passMark: number; criticalFailures: { id: string; text: string; check?: { kind: string; summary: string } }[] } | null;
  /** The template's own environment (Studio key without version); the binding must use it. Null when it declares none. */
  environmentFamily?: string | null;
  datasets: { alias: string; version: number; sha256: string; receivedAt: string }[];
  versions: { version: number; content: Record<string, unknown>; contentSha256: string; createdAt: string; confirmed: { role: string; at: string } | null; problems: string[] }[];
}

type Binding = { environment: { id: string; version: string }; dataset: { alias: string; version: number } };
type Defaults = { passMark: number; criticalFailures: string[] };

function initial(d: SectionData): Record<string, unknown> {
  const latest = d.versions[0]?.content;
  if (latest) return structuredClone(latest);
  if (d.section.kind === 'inputs') return { environment: { id: d.environmentFamily ?? '', version: '' }, dataset: { alias: '', version: 1 } };
  if (d.section.kind === 'rubric') return { passMark: d.declaredScale?.passMark ?? 0, criticalFailures: [] };
  return { values: {} };
}

function FieldInput({ f, value, onChange }: { f: DeclaredField; value: unknown; onChange: (v: unknown) => void }) {
  const id = `field-${f.key}`;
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
  if (kind === 'inputs') {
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
