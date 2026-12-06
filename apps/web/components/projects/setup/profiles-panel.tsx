'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';

/**
 * E-021 Profile kind: a project's bank profiles (one per entity). Each save is a new version; the newest version is
 * confirmed by the PM or Admin. Tasks pin a confirmed version through their Facts. Nothing is overwritten.
 */
type Unit = 'minutes' | 'hours' | 'business_hours' | 'business_days';
type Dur = { amount: number; unit: Unit };
export interface ProfileBody {
  name: string;
  entity: string;
  jurisdiction: string;
  currency: string;
  time_zone: string;
  calendar: { name: string; weekend_days: number[]; working_hours?: { start: string; end: string }; holidays: { date: string; name: string }[] };
  queues: { queue_id: string; purpose: string; backup_queue_id?: string; ack_target: Dur }[];
  internal_due_times: { item: string; due: Dur }[];
  delegated_authority: { role: string; may: string[]; may_not: string[] }[];
  source_hierarchy: string[];
}
export interface ProfileItem {
  key: string;
  versions: { version: number; body: ProfileBody; bodySha256: string; createdAt: string; confirmed: { role: string; at: string } | null; fromDesignRun?: string | null }[];
}

const UNITS: [Unit, string][] = [
  ['minutes', 'minutes'],
  ['hours', 'hours'],
  ['business_hours', 'business hours'],
  ['business_days', 'business days'],
];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const BLANK: ProfileBody = { name: '', entity: '', jurisdiction: '', currency: '', time_zone: '', calendar: { name: '', weekend_days: [0, 6], holidays: [] }, queues: [], internal_due_times: [], delegated_authority: [], source_hierarchy: [] };
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
const clean = (b: ProfileBody): ProfileBody => ({ ...b, queues: b.queues.map((q) => (q.backup_queue_id ? q : { queue_id: q.queue_id, purpose: q.purpose, ack_target: q.ack_target })) });

function DurationInput({ value, onChange, label }: { value: Dur; onChange: (d: Dur) => void; label: string }) {
  return (
    <span className="flex gap-1">
      <input className="input w-20" type="number" min={1} aria-label={`${label}: amount`} value={value.amount} onChange={(e) => onChange({ ...value, amount: Number(e.target.value) })} />
      <select className="input" aria-label={`${label}: unit`} value={value.unit} onChange={(e) => onChange({ ...value, unit: e.target.value as Unit })}>
        {UNITS.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </span>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="font-medium">{label}</span>
      {hint && <span className="block text-xs text-fg-muted">{hint}</span>}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

export function ProfileForm({ projectId, profileKey, item, isNew, onDone }: { projectId: string; profileKey: string; item: ProfileItem | null; isNew: boolean; onDone: () => void }) {
  const router = useRouter();
  const latest = item?.versions[0] ?? null;
  const [key, setKey] = useState(profileKey);
  const [b, setB] = useState<ProfileBody>(latest ? structuredClone(latest.body) : structuredClone(BLANK));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; problems?: string[]; ok?: string } | null>(null);
  const set = (patch: Partial<ProfileBody>) => setB((x) => ({ ...x, ...patch }));
  // Both times or neither: an empty pair removes the working hours.
  const setHours = (patch: Partial<{ start: string; end: string }>) => {
    const wh = { start: b.calendar.working_hours?.start ?? '', end: b.calendar.working_hours?.end ?? '', ...patch };
    set({ calendar: { ...b.calendar, working_hours: wh.start || wh.end ? wh : undefined } });
  };
  const changed = !latest || JSON.stringify(clean(b)) !== JSON.stringify(clean(latest.body));

  const save = async () => {
    setBusy(true);
    const r = await mutate<{ version: number; created: boolean }>('POST', `/projects/${projectId}/setup/profiles`, { profileKey: key, body: clean(b) });
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'Not saved', problems: r.problems });
    setMsg({ ok: r.data!.created ? `Saved as version ${r.data!.version}. Confirm it when it is right.` : 'No change since the last version.' });
    if (isNew) onDone();
    router.refresh();
  };
  const confirm = async () => {
    if (!latest) return;
    setBusy(true);
    const r = await mutate(`POST`, `/projects/${projectId}/setup/profiles/${key}/versions/${latest.version}/confirm`);
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'Not confirmed' });
    setMsg({ ok: `Version ${latest.version} confirmed.` });
    router.refresh();
  };

  return (
    <div className="mt-4 space-y-4" data-profile-form={key || 'new'}>
      <div className="grid gap-4 md:grid-cols-3">
        {isNew && (
          <Field label="Profile key *" hint="Lower case and hyphens, for example next-bank-india. It never changes.">
            <input className="input w-full" value={key} onChange={(e) => setKey(e.target.value)} />
          </Field>
        )}
        <Field label="Name *">
          <input className="input w-full" value={b.name} onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="Entity *" hint="Capitals and hyphens, for example NB-IN">
          <input className="input w-full" value={b.entity} onChange={(e) => set({ entity: e.target.value })} />
        </Field>
        <Field label="Jurisdiction *" hint="ISO code, for example IN or US-NY">
          <input className="input w-full" value={b.jurisdiction} onChange={(e) => set({ jurisdiction: e.target.value })} />
        </Field>
        <Field label="Currency *" hint="For example INR or USD">
          <input className="input w-full" value={b.currency} onChange={(e) => set({ currency: e.target.value })} />
        </Field>
        <Field label="Time zone *" hint="Due times and windows are counted in it, for example Asia/Kolkata">
          <input className="input w-full" value={b.time_zone} onChange={(e) => set({ time_zone: e.target.value })} />
        </Field>
        <Field label="Business calendar *" hint="Business days skip its weekend days and holidays">
          <input className="input w-full" value={b.calendar.name} onChange={(e) => set({ calendar: { ...b.calendar, name: e.target.value } })} />
        </Field>
      </div>
      <fieldset className="text-sm">
        <legend className="font-medium">Weekend days</legend>
        <span className="mt-1 flex flex-wrap gap-3">
          {DAYS.map((d, i) => (
            <label key={d} className="flex items-center gap-1">
              <input type="checkbox" checked={b.calendar.weekend_days.includes(i)} onChange={(e) => set({ calendar: { ...b.calendar, weekend_days: e.target.checked ? [...b.calendar.weekend_days, i].sort() : b.calendar.weekend_days.filter((x) => x !== i) } })} />
              {d}
            </label>
          ))}
        </span>
      </fieldset>

      <fieldset className="text-sm" data-working-hours>
        <legend className="font-medium">Working hours</legend>
        <span className="block text-xs text-fg-muted">Local time in the profile’s time zone. Needed when an acknowledgement target or due time counts business hours.</span>
        <span className="mt-1 flex flex-wrap items-center gap-2">
          <input className="input" type="time" aria-label="Working hours: from" value={b.calendar.working_hours?.start ?? ''} onChange={(e) => setHours({ start: e.target.value })} />
          <span aria-hidden="true">to</span>
          <input className="input" type="time" aria-label="Working hours: to" value={b.calendar.working_hours?.end ?? ''} onChange={(e) => setHours({ end: e.target.value })} />
        </span>
      </fieldset>

      <div>
        <h4 className="font-semibold">Holidays</h4>
        {b.calendar.holidays.map((h, i) => (
          <div key={i} className="mt-1 flex flex-wrap gap-2">
            <input className="input" type="date" aria-label={`Holiday ${i + 1}: date`} value={h.date} onChange={(e) => set({ calendar: { ...b.calendar, holidays: b.calendar.holidays.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)) } })} />
            <input className="input" aria-label={`Holiday ${i + 1}: name`} value={h.name} onChange={(e) => set({ calendar: { ...b.calendar, holidays: b.calendar.holidays.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) } })} />
            <button type="button" className="text-sm text-link hover:underline" onClick={() => set({ calendar: { ...b.calendar, holidays: b.calendar.holidays.filter((_, j) => j !== i) } })}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" className="btn btn-secondary mt-2" onClick={() => set({ calendar: { ...b.calendar, holidays: [...b.calendar.holidays, { date: '', name: '' }] } })}>
          Add a holiday
        </button>
      </div>

      <div>
        <h4 className="font-semibold">Queues, backups and acknowledgement targets</h4>
        {b.queues.map((q, i) => {
          const setQ = (patch: Partial<ProfileBody['queues'][number]>) => set({ queues: b.queues.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
          return (
            <div key={i} className="mt-1 flex flex-wrap items-center gap-2" data-queue-row>
              <input className="input font-mono text-xs" placeholder="Queue id" aria-label={`Queue ${i + 1}: id`} value={q.queue_id} onChange={(e) => setQ({ queue_id: e.target.value })} />
              <input className="input" placeholder="Purpose" aria-label={`Queue ${i + 1}: purpose`} value={q.purpose} onChange={(e) => setQ({ purpose: e.target.value })} />
              <input className="input font-mono text-xs" placeholder="Backup queue id" aria-label={`Queue ${i + 1}: backup`} value={q.backup_queue_id ?? ''} onChange={(e) => setQ({ backup_queue_id: e.target.value || undefined })} />
              <DurationInput label={`Queue ${i + 1}: acknowledgement target`} value={q.ack_target} onChange={(d) => setQ({ ack_target: d })} />
              <button type="button" className="text-sm text-link hover:underline" onClick={() => set({ queues: b.queues.filter((_, j) => j !== i) })}>
                Remove
              </button>
            </div>
          );
        })}
        <button type="button" className="btn btn-secondary mt-2" onClick={() => set({ queues: [...b.queues, { queue_id: '', purpose: '', ack_target: { amount: 30, unit: 'minutes' } }] })}>
          Add a queue
        </button>
      </div>

      <div>
        <h4 className="font-semibold">Internal due times</h4>
        {b.internal_due_times.map((d, i) => (
          <div key={i} className="mt-1 flex flex-wrap items-center gap-2">
            <input className="input" placeholder="What is due" aria-label={`Due time ${i + 1}: item`} value={d.item} onChange={(e) => set({ internal_due_times: b.internal_due_times.map((x, j) => (j === i ? { ...x, item: e.target.value } : x)) })} />
            <DurationInput label={`Due time ${i + 1}`} value={d.due} onChange={(due) => set({ internal_due_times: b.internal_due_times.map((x, j) => (j === i ? { ...x, due } : x)) })} />
            <button type="button" className="text-sm text-link hover:underline" onClick={() => set({ internal_due_times: b.internal_due_times.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" className="btn btn-secondary mt-2" onClick={() => set({ internal_due_times: [...b.internal_due_times, { item: '', due: { amount: 1, unit: 'business_days' } }] })}>
          Add a due time
        </button>
      </div>

      <div>
        <h4 className="font-semibold">Delegated authority</h4>
        <p className="text-xs text-fg-muted">Who may do what. List actions separated by commas.</p>
        {b.delegated_authority.map((a, i) => (
          <div key={i} className="mt-1 grid gap-2 md:grid-cols-[1fr_2fr_2fr_auto]">
            <input className="input" placeholder="Role" aria-label={`Authority ${i + 1}: role`} value={a.role} onChange={(e) => set({ delegated_authority: b.delegated_authority.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)) })} />
            <input className="input" placeholder="May" aria-label={`Authority ${i + 1}: may`} value={a.may.join(', ')} onChange={(e) => set({ delegated_authority: b.delegated_authority.map((x, j) => (j === i ? { ...x, may: list(e.target.value) } : x)) })} />
            <input className="input" placeholder="May not" aria-label={`Authority ${i + 1}: may not`} value={a.may_not.join(', ')} onChange={(e) => set({ delegated_authority: b.delegated_authority.map((x, j) => (j === i ? { ...x, may_not: list(e.target.value) } : x)) })} />
            <button type="button" className="text-sm text-link hover:underline" onClick={() => set({ delegated_authority: b.delegated_authority.filter((_, j) => j !== i) })}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" className="btn btn-secondary mt-2" onClick={() => set({ delegated_authority: [...b.delegated_authority, { role: '', may: [], may_not: [] }] })}>
          Add a role
        </button>
      </div>

      <Field label="Source hierarchy" hint="Which evidence wins when sources disagree, strongest first, separated by commas">
        <input className="input w-full" value={b.source_hierarchy.join(', ')} onChange={(e) => set({ source_hierarchy: list(e.target.value) })} />
      </Field>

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
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" disabled={busy || !changed} onClick={save}>
          {latest ? `Save as version ${latest.version + 1}` : 'Save version 1'}
        </button>
        {latest && !latest.confirmed && (
          <button type="button" className="btn btn-secondary" disabled={busy || changed} onClick={confirm} data-confirm-profile>
            Confirm version {latest.version}
          </button>
        )}
        {latest?.confirmed && <span className="text-xs text-fg-muted">Version {latest.version} confirmed {latest.confirmed.at.slice(0, 16).replace('T', ' ')} ({latest.confirmed.role === 'ADMIN' ? 'Admin' : 'PM'}). Tasks keep the version they were written against.</span>}
      </div>
    </div>
  );
}

export function ProfilesPanel({ projectId, items }: { projectId: string; items: ProfileItem[] }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="space-y-3" data-profiles>
      {items.length === 0 && !adding && <p className="card border-dashed p-4 text-sm text-fg-muted">No profile yet. Add one for each bank entity the tasks use (for example Next Bank India and Next Bank US).</p>}
      {items.map((it) => {
        const latest = it.versions[0]!;
        return (
          <details key={it.key} className="card p-4" open={items.length === 1} data-profile={it.key}>
            <summary className="cursor-pointer">
              <span className="font-semibold">{latest.body.name}</span>{' '}
              <span className="text-sm text-fg-muted">
                ({latest.body.entity}, {latest.body.jurisdiction})
              </span>{' '}
              {latest.confirmed ? <span className="pill pill-success">Confirmed · version {latest.version}</span> : <span className="pill pill-warning">Version {latest.version} not confirmed</span>}{' '}
              {latest.fromDesignRun && (
                <span className="pill pill-info" data-from-design>
                  From design run {latest.fromDesignRun}
                </span>
              )}
            </summary>
            {/* Keyed by the newest version, so a version saved elsewhere (an import from design) opens fresh. */}
            <ProfileForm key={`${it.key}@${latest.version}`} projectId={projectId} profileKey={it.key} item={it} isNew={false} onDone={() => undefined} />
          </details>
        );
      })}
      {adding ? (
        <div className="card p-4">
          <h3 className="font-semibold">New profile</h3>
          <ProfileForm projectId={projectId} profileKey="" item={null} isNew onDone={() => setAdding(false)} />
        </div>
      ) : (
        <button type="button" className="btn btn-secondary" onClick={() => setAdding(true)}>
          Add a profile
        </button>
      )}
    </div>
  );
}
