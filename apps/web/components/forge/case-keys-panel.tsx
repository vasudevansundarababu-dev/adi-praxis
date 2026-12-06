'use client';

import { KEY_PARTS_SENT } from '@praxis/shared';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';

/** D-194: the summary of a job task's case keys (never a row's values). */
export interface CaseKeysSummary {
  fileName: string;
  sha256: string | null;
  loadedAt: string;
  loadedById: string;
  dataset: { alias: string; version: number };
  count: number;
  samples: number;
  /** Cases held back for the time layer (needs_time_layer): in the approved record, not sent to the RL Gym this run. */
  held?: number;
  decisions: Record<string, number>;
}
export interface CaseKeysState {
  applies: boolean;
  keys: CaseKeysSummary | null;
  canLoad: boolean;
}
type LoadResult = CaseKeysSummary & { unchanged: boolean; extraFields: string[]; scriptsFromDataset?: boolean; scriptsSetAside?: number };

/** D-198: the fields beyond the contract's that the export sends on: the key parts the RL Gym's graders read. */
export const SENT_EXTRA_FIELDS: readonly string[] = KEY_PARTS_SENT;

/**
 * After a load: the count; the fields beyond the contract's, those sent with each case's expected values apart from those
 * kept grader-only; and, for a dataset with the time layer, that each case's clock and scripts come from the dataset.
 */
export const loadedMessage = (k: Pick<CaseKeysSummary, 'count' | 'samples' | 'held'>, extraFields: string[], scripts?: { fromDataset?: boolean; setAside?: number }) => {
  const sent = extraFields.filter((f) => SENT_EXTRA_FIELDS.includes(f));
  const kept = extraFields.filter((f) => !SENT_EXTRA_FIELDS.includes(f));
  const aside = scripts?.setAside ?? 0;
  return (
    `Loaded ${casesLine(k)}.` +
    (sent.length ? ` Sent to the RL Gym with each case’s expected values: ${sent.join(', ')}.` : '') +
    (kept.length ? ` Also kept with the keys (grader-only, not sent to the RL Gym): ${kept.join(', ')}.` : '') +
    (scripts?.fromDataset ? ` Each case’s clock and scripted outcomes come from the dataset${aside ? `; the scripts of ${aside} row${aside === 1 ? '' : 's'} in the file were set aside` : ''}.` : '')
  );
};

/** "240 cases (24 samples for the SME to judge); 10 held back (…)". */
export const casesLine = (k: Pick<CaseKeysSummary, 'count' | 'samples' | 'held'>) =>
  `${k.count} case${k.count === 1 ? '' : 's'}${k.samples ? ` (${k.samples} sample${k.samples === 1 ? '' : 's'} for the SME to judge)` : ''}${k.held ? `; ${k.held} held back (they need the time layer, so the RL Gym doesn’t run them yet)` : ''}`;

/**
 * D-194 (owner, 2 Dec 2026: "a task is the job and the cases are the queue"). An Admin loads the job's case keys
 * (keys-grader.json: one row per case, the rule-computed answers) onto the task. They are grader-only: the SME and the
 * agent never see them, and they never go to Studio. The server builds the task's Cases list from them, and the export
 * to the RL Gym carries every case with its expected values.
 */
export function CaseKeysPanel({ projectId, taskId, initial }: { projectId: string; taskId: string; initial: CaseKeysState }) {
  const [state, setState] = useState(initial);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  if (!state.applies) return null;
  const k = state.keys;
  const load = async () => {
    if (!file) return;
    setBusy(true);
    setMessage(null);
    setProblems([]);
    const content = await file.text();
    const r = await mutate<LoadResult>('POST', `/projects/${projectId}/tasks/${taskId}/case-keys`, { fileName: file.name, content });
    setBusy(false);
    if (!r.ok || !r.data) {
      setMessage(r.error ?? 'The keys could not be loaded.');
      setProblems(r.problems ?? []);
      return;
    }
    const { unchanged, extraFields, scriptsFromDataset, scriptsSetAside, ...keys } = r.data;
    setState({ ...state, keys });
    setFile(null);
    setMessage(unchanged ? 'This file is already loaded; nothing changed.' : loadedMessage(keys, extraFields, { fromDataset: scriptsFromDataset, setAside: scriptsSetAside }));
  };
  return (
    <section aria-labelledby="case-keys-h" className="card mb-4 p-5 text-sm" data-case-keys>
      <h2 id="case-keys-h" className="text-base font-semibold">
        Case keys <span className="ml-1 rounded bg-surface-muted px-1.5 py-0.5 text-xs font-normal text-fg-muted">grader-only</span>
      </h2>
      <p className="mt-1 text-fg-muted">This task is the job: the agent works the case assigned to it from the queue, one per run. Each case is graded against its own key. The SME and the agent never see the keys, and they never go to Studio.</p>
      {k ? (
        <dl className="mt-3 grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr]" data-case-keys-loaded={k.count}>
          <dt className="text-fg-muted">Cases</dt>
          <dd>{casesLine(k)}</dd>
          <dt className="text-fg-muted">Dataset</dt>
          <dd>
            {k.dataset.alias} version {k.dataset.version}
          </dd>
          <dt className="text-fg-muted">Decisions</dt>
          <dd>
            {Object.entries(k.decisions)
              .map(([d, n]) => `${d.replace(/_/g, ' ')}: ${n}`)
              .join(' · ')}
          </dd>
          <dt className="text-fg-muted">File</dt>
          <dd>
            {k.fileName}{k.sha256 ? ` (SHA-256 ${k.sha256.slice(0, 12)}…)` : ''}, loaded {new Date(k.loadedAt).toLocaleString('en-US')}
          </dd>
        </dl>
      ) : (
        <p className="mt-3" data-case-keys-none>
          No case keys loaded yet. Until they are, this task has no cases and can’t be submitted.
        </p>
      )}
      {state.canLoad ? (
        <div className="mt-4 space-y-2">
          <label className="block" htmlFor="case-keys-file">
            <span className="font-medium">{k ? 'Replace the keys' : 'Load the keys'}</span>
            <span className="block text-xs text-fg-muted">The keys file (keys-grader.json): its rows under “keys”, one per case, and their number under “cases”. Every row is checked against the project’s dataset and the template; any problem loads nothing.</span>
          </label>
          <input id="case-keys-file" type="file" accept=".json,application/json" className="block w-full text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <button type="button" className="btn btn-primary disabled:opacity-50" disabled={!file || busy} onClick={() => void load()} data-case-keys-load>
            {busy ? 'Checking…' : 'Load keys'}
          </button>
        </div>
      ) : (
        <p className="mt-3 text-xs text-fg-muted">Only an Admin loads keys, before the task is submitted.</p>
      )}
      {message && (
        <p className="mt-3" role="status" data-case-keys-message>
          {message}
        </p>
      )}
      {problems.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-error" data-case-keys-problems>
          {problems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
