'use client';

import type { ProjectDto, StudioProjectPin } from '@praxis/shared';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { ShortHash } from '@/components/hash';
import { mutate } from '@/lib/client-api';

type Clause = string | { status: 'not_applicable'; reason: string };
type Scalar = string | number | boolean;
type ValueSet = {
  clause_map: Record<string, Clause>;
  thresholds: Record<string, Scalar>;
  escalation_roles: Record<string, string>;
  extra_bank_gates: Record<string, unknown>[];
};
export type ReviewedRequirements = { clause_ids: string[]; threshold_keys: string[]; reviewer_roles: string[] };
export type SavedValues = NonNullable<ProjectDto['values']> & {
  values: Partial<ValueSet> | null;
  sources: { name: string; sha256: string }[];
};
export type LibraryRevision = { revision: number; sha256: string };

const input = 'mt-1 block w-full rounded border border-line bg-surface px-2 py-1 text-sm';
const states = { missing: 'Waiting for project values', blocked: 'Required values missing', draft: 'Ready for Admin approval', approved: 'Approved' };

function thresholdValue(value: string): Scalar {
  if (value === 'true' || value === 'false') return value === 'true';
  if (/^-?\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value))) return Number(value);
  return value;
}

export function StudioProjectSetup({ project, saved, requirements, library, targets, isAdmin }: {
  project: ProjectDto & { template: StudioProjectPin };
  saved: SavedValues | null;
  requirements: ReviewedRequirements | null;
  library: LibraryRevision | null;
  targets: StudioProjectPin[];
  isAdmin: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notApplicable, setNotApplicable] = useState(() => new Set(
    Object.entries(saved?.values?.clause_map ?? {}).flatMap(([id, value]) => typeof value === 'string' ? [] : [id]),
  ));
  const base = `/projects/${project.id}/setup`;
  const status = saved?.state ?? 'missing';
  const values = saved?.values;
  const reviewOnly = project.benchmark_binding?.state === 'review_only';

  async function send(endpoint: string, payload: object) {
    setBusy(true);
    setError(null);
    const response = await mutate('POST', `${base}/${endpoint}`, payload);
    setBusy(false);
    if (!response.ok) return setError(response.error);
    setEditing(false);
    router.refresh();
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!requirements) return;
    const form = new FormData(event.currentTarget);
    const read = (key: string) => String(form.get(key) ?? '').trim();
    const clause_map: Record<string, Clause> = { ...values?.clause_map };
    const thresholds: Record<string, Scalar> = { ...values?.thresholds };
    const escalation_roles: Record<string, string> = { ...values?.escalation_roles };
    for (const id of requirements.clause_ids) {
      const val = read(`clause:${id}`);
      if (val) clause_map[id] = notApplicable.has(id) ? { status: 'not_applicable', reason: val } : val;
      else delete clause_map[id];
    }
    for (const id of requirements.threshold_keys) {
      const val = read(`threshold:${id}`);
      if (val) thresholds[id] = thresholdValue(val);
      else delete thresholds[id];
    }
    for (const id of requirements.reviewer_roles) {
      const val = read(`role:${id}`);
      if (val) escalation_roles[id] = val;
      else delete escalation_roles[id];
    }
    void send('imports', { values: { ...values, clause_map, thresholds, escalation_roles }, sources: saved?.sources ?? [], proposed_by: 'admin' });
  }

  function rebind(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next = targets.find((target) => target.bundle_sha256 === form.get('bundle'));
    if (next) void send('move', { template: next, reason: String(form.get('reason') ?? '').trim() });
  }

  return (
    <div className="space-y-4">
      <section className="card space-y-3 p-4" aria-labelledby="project-values">
        <h2 className="text-lg font-semibold" id="project-values">Project values</h2>
        <p>{project.template.key} · {project.template.version} · <ShortHash value={project.template.bundle_sha256} label="bundle SHA-256" /></p>
        {reviewOnly && <p className="text-sm">SME review only. Studio qualification is pending for this bundle.</p>}
        <dl className="space-y-1 text-sm">
          <div><dt className="inline font-medium">Status</dt> <dd className="inline">{saved?.approval_provenance?.reason ?? states[status]}</dd></div>
          {saved?.revision && saved.sha256 && <div><dt className="inline font-medium">Values revision</dt> <dd className="inline">{saved.revision} · <ShortHash value={saved.sha256} label="values SHA-256" /></dd></div>}
          <div><dt className="inline font-medium">Published policy library</dt> <dd className="inline">{library ? <>Revision {library.revision} · <ShortHash value={library.sha256} label="policy library SHA-256" /></> : 'Waiting for publication'}</dd></div>
        </dl>
        {!!saved?.unmapped.length && <ul className="list-disc pl-5 text-sm">{saved.unmapped.map((id) => <li key={id}>{id}</li>)}</ul>}
        {!editing && values && (
          <dl className="grid gap-2 text-sm sm:grid-cols-3">
            <div><dt className="font-medium">Clause mappings</dt><dd>{Object.keys(values.clause_map ?? {}).length}</dd></div>
            <div><dt className="font-medium">Thresholds</dt><dd>{Object.keys(values.thresholds ?? {}).length}</dd></div>
            <div><dt className="font-medium">Escalation roles</dt><dd>{Object.keys(values.escalation_roles ?? {}).length}</dd></div>
          </dl>
        )}
        {!requirements && <p className="text-sm">Studio value requirements are unavailable for this bundle.</p>}
        {!editing && isAdmin && (
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-secondary" type="button" disabled={!requirements || busy} onClick={() => setEditing(true)}>{values ? 'Review or edit values' : 'Enter values'}</button>
            {status === 'draft' && saved?.revision && (
              <button className="btn btn-primary" type="button" disabled={busy} onClick={() => send(`values/${saved.revision}/approve`, {})}>Approve revision {saved.revision}</button>
            )}
          </div>
        )}
        {editing && requirements && (
          <form onSubmit={save} className="space-y-3" aria-label="Project value mappings">
            {requirements.clause_ids.map((id) => {
              const clause = values?.clause_map?.[id];
              const na = notApplicable.has(id);
              return (
                <fieldset key={id} className="rounded border border-line p-2">
                  <legend className="px-1 text-sm font-medium">{id}</legend>
                  <label className="flex gap-2 text-sm">
                    <input type="checkbox" checked={na} onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setNotApplicable((previous) => {
                        const next = new Set(previous);
                        if (checked) next.add(id);
                        else next.delete(id);
                        return next;
                      });
                    }} />
                    Not applicable
                  </label>
                  <label className="mt-1 block text-sm">
                    {na ? 'Reason' : 'Bank rule ID'}
                    <input key={String(na)} name={`clause:${id}`} className={input} defaultValue={typeof clause === 'string' ? (na ? '' : clause) : (na ? clause?.reason : '')} />
                  </label>
                </fieldset>
              );
            })}
            {requirements.threshold_keys.map((id) => (
              <label key={id} className="block text-sm">{id}<input name={`threshold:${id}`} className={input} defaultValue={String(values?.thresholds?.[id] ?? '')} /></label>
            ))}
            {requirements.reviewer_roles.map((id) => (
              <label key={id} className="block text-sm">Escalation for {id}<input name={`role:${id}`} className={input} defaultValue={values?.escalation_roles?.[id]} /></label>
            ))}
            <div className="flex gap-2">
              <button className="btn btn-primary" disabled={busy} type="submit">Save proposed revision</button>
              <button className="btn btn-secondary" type="button" onClick={() => setEditing(false)}>Done</button>
            </div>
          </form>
        )}
      </section>
      {targets.length > 0 && !reviewOnly && (
        <section className="card p-4" aria-labelledby="studio-rebind">
          <h2 id="studio-rebind" className="text-lg font-semibold">Rebind to a Studio version</h2>
          <form className="mt-2 space-y-3" onSubmit={rebind}>
            <label className="block text-sm">Template version
              <select className={input} name="bundle" required defaultValue=""><option value="" disabled>Choose a qualified version</option>
                {targets.map((target) => <option key={target.bundle_sha256} value={target.bundle_sha256}>{target.key} · {target.version}</option>)}
              </select>
            </label>
            <label className="block text-sm">Reason<input className={input} name="reason" required maxLength={2000} /></label>
            <button className="btn btn-secondary" disabled={busy} type="submit">Rebind project</button>
          </form>
        </section>
      )}
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
    </div>
  );
}
