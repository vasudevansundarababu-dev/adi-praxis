'use client';

import { caseScriptLines } from '@praxis/shared';
import { useMemo, useState } from 'react';
import { mutate } from '@/lib/client-api';

/** D-198: one dataset version's case scripts, as Authoring keeps them (fetched from Studio once, checked against the manifest). */
export interface CaseScriptsVersion {
  alias: string;
  version: number;
  state: 'waiting' | 'loaded' | 'refused';
  note: string | null;
  checkedAt: string | null;
  cases: number;
}
export interface CaseScriptsCase {
  caseId: string;
  fixture: { datasetAlias: string; datasetVersion: number; caseId: string } | null;
  timeLayer: boolean;
  clockNow: string | null;
  clockLocal: string | null;
  datasetScript: unknown;
  override: { script: unknown; sha256: string; at: string; byId: string } | null;
}
export interface CaseScriptsState {
  applies: boolean;
  canEdit: boolean;
  timeZone?: string | null;
  versions: CaseScriptsVersion[];
  cases: CaseScriptsCase[];
}

const when = (s: string) => s.replace('T', ' ');

/** "AML-UC2 version 3: loaded (240 cases)" / "…: still loading from Studio (Studio answered 503: …)". */
export const versionLine = (v: CaseScriptsVersion) =>
  `${v.alias} version ${v.version}: ${
    v.state === 'loaded'
      ? `loaded (${v.cases} case${v.cases === 1 ? '' : 's'})`
      : v.state === 'waiting'
        ? `still loading from Studio${v.note ? ` (${v.note})` : ''}. Authoring tries again on its own; you can load them now.`
        : `refused${v.note ? `: ${v.note}` : ''}. Nothing from Studio’s answer was kept; Studio has to fix the version.`
  }`;

/** The script in plain words, or the empty-script line. */
function ScriptLines({ script, testId }: { script: unknown; testId: string }) {
  const lines = caseScriptLines(script);
  if (!lines.length) return <p className="text-fg-muted">None: each tool answers from the case’s records.</p>;
  return (
    <ul className="ml-4 list-disc" data-script-lines={testId}>
      {lines.map((s, i) => (
        <li key={i}>
          <span className="font-mono text-xs">{s.operation}</span>
          {s.match ? <span className="text-fg-muted"> ({s.match})</span> : null}
          <ul className="ml-4">
            {s.calls.map((c, j) => (
              <li key={j}>{c}</li>
            ))}
          </ul>
          {s.note ? <p className="text-xs text-fg-muted">{s.note}</p> : null}
        </li>
      ))}
    </ul>
  );
}

const SKELETON = { script_version: 2, scripts: [] };

/**
 * D-198 (Studio v6, the time layer; owner answer 5(a): one source, a PM may override one task). The dataset gives each
 * case its clock and its tools' scripted outcomes; Authoring keeps the copy it checked against the manifest, and the agent
 * gets it exactly. Here a PM or Admin sees, per case, the clock and the dataset's script, loads a version's scripts again
 * when Studio was down, and may replace one case's script for this task only (checked like Studio's import and against
 * the template's tools; every change is recorded). Scripts hold no answers: those are in the keys.
 */
export function CaseScriptsPanel({ projectId, taskId, initial }: { projectId: string; taskId: string; initial: CaseScriptsState }) {
  const [state, setState] = useState(initial);
  const [pick, setPick] = useState(initial.cases[0]?.caseId ?? '');
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const c = useMemo(() => state.cases.find((x) => x.caseId === pick) ?? null, [state.cases, pick]);
  if (!state.applies) return null;
  const overridden = state.cases.filter((x) => x.override).length;

  const reload = async () => {
    const res = await fetch(`/api/v1/projects/${projectId}/tasks/${taskId}/case-scripts`, { cache: 'no-store' });
    if (res.ok) setState((await res.json()) as CaseScriptsState);
  };
  const begin = () => {
    setMessage(null);
    setProblems([]);
    setBusy(true);
  };
  const loadAgain = async (v: CaseScriptsVersion) => {
    begin();
    const r = await mutate<CaseScriptsVersion>('POST', `/projects/${projectId}/case-scripts/load`, { alias: v.alias, version: v.version });
    setBusy(false);
    if (!r.ok || !r.data) return setMessage(r.error ?? 'The scripts could not be loaded.');
    setMessage(versionLine(r.data));
    await reload();
  };
  const save = async () => {
    if (!c || draft === null) return;
    let script: unknown;
    try {
      script = JSON.parse(draft);
    } catch {
      setProblems([]);
      return setMessage('The script isn’t valid JSON; nothing was changed.');
    }
    begin();
    const r = await mutate<{ unchanged: boolean }>('PUT', `/projects/${projectId}/tasks/${taskId}/case-scripts/${encodeURIComponent(c.caseId)}`, { script });
    setBusy(false);
    if (!r.ok || !r.data) {
      setMessage(r.error ?? 'The script could not be saved.');
      return setProblems(r.problems ?? []);
    }
    setDraft(null);
    setMessage(r.data.unchanged ? 'This script is already the one for this case; nothing changed.' : `Saved: the agent gets this script for ${c.caseId} in this task.`);
    await reload();
  };
  const clear = async () => {
    if (!c) return;
    begin();
    const res = await fetch(`/api/v1/projects/${projectId}/tasks/${taskId}/case-scripts/${encodeURIComponent(c.caseId)}`, { method: 'DELETE', headers: { 'idempotency-key': crypto.randomUUID() } });
    setBusy(false);
    if (!res.ok) {
      const j = (await res.json().catch(() => null)) as { message?: string } | null;
      return setMessage(j?.message ?? 'The override could not be cleared.');
    }
    setDraft(null);
    setMessage(`Cleared: the agent gets the dataset’s script for ${c.caseId} again.`);
    await reload();
  };

  return (
    <section aria-labelledby="case-scripts-h" className="card mb-4 p-5 text-sm" data-case-scripts>
      <h2 id="case-scripts-h" className="text-base font-semibold">
        Case scripts <span className="ml-1 rounded bg-surface-muted px-1.5 py-0.5 text-xs font-normal text-fg-muted">from the dataset</span>
      </h2>
      <p className="mt-1 text-fg-muted">
        The dataset gives each case its clock and its tools’ scripted outcomes: what a tool answers on its first, second and later calls, and what arrives later. The agent gets them exactly, and the SME sees them read only. You may replace one case’s script for this task; every change is recorded. Scripts hold no answers: those are in the case keys.
      </p>
      <ul className="mt-3 space-y-2" data-case-scripts-versions>
        {state.versions.map((v) => (
          <li key={`${v.alias}@${v.version}`} className="flex flex-wrap items-center gap-2" data-case-scripts-version={v.state}>
            <span>{versionLine(v)}</span>
            {v.state !== 'loaded' && (
              <button type="button" className="btn btn-secondary disabled:opacity-50" disabled={busy} onClick={() => void loadAgain(v)} data-case-scripts-load>
                {busy ? 'Loading…' : 'Load the scripts again'}
              </button>
            )}
          </li>
        ))}
      </ul>
      {state.cases.length > 0 && (
        <div className="mt-4 space-y-3">
          <label className="block" htmlFor="case-scripts-pick">
            <span className="font-medium">Case</span>
            <span className="ml-2 text-xs text-fg-muted">
              {state.cases.length} case{state.cases.length === 1 ? '' : 's'}
              {overridden ? `; ${overridden} with a script for this task only` : ''}
            </span>
          </label>
          <select
            id="case-scripts-pick"
            className="input max-w-md"
            value={pick}
            onChange={(e) => {
              setPick(e.target.value);
              setDraft(null);
              setMessage(null);
              setProblems([]);
            }}
            data-case-scripts-pick
          >
            {state.cases.map((x) => (
              <option key={x.caseId} value={x.caseId}>
                {x.caseId}
                {x.override ? ' (this task’s script)' : ''}
              </option>
            ))}
          </select>
          {c && (
            <div className="rounded-md border border-line p-3" data-case-scripts-case={c.caseId}>
              <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr]">
                <dt className="text-fg-muted">Now</dt>
                <dd data-case-scripts-clock>{c.clockLocal ? `${when(c.clockLocal)}${state.timeZone ? ` (${state.timeZone})` : ''}` : c.clockNow ? `${when(c.clockNow)} (doesn’t fit the bank profile’s time zone; the task can’t be submitted)` : '—'}</dd>
                {c.fixture && c.fixture.caseId !== c.caseId && (
                  <>
                    <dt className="text-fg-muted">Dataset case</dt>
                    <dd>{c.fixture.caseId}</dd>
                  </>
                )}
              </dl>
              <p className="mt-3 font-medium">The dataset’s script{c.override ? ' (not used in this task)' : ''}</p>
              <ScriptLines script={c.datasetScript} testId="dataset" />
              {c.override && (
                <>
                  <p className="mt-3 font-medium" data-case-scripts-overridden>
                    This task’s script <span className="font-normal text-fg-muted">(set {new Date(c.override.at).toLocaleString('en-US')}; the agent gets this one)</span>
                  </p>
                  <ScriptLines script={c.override.script} testId="override" />
                </>
              )}
              {state.canEdit ? (
                <div className="mt-4 space-y-2">
                  {draft === null ? (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="btn btn-secondary" onClick={() => setDraft(JSON.stringify(c.override?.script ?? c.datasetScript ?? SKELETON, null, 2))} data-case-scripts-edit>
                        {c.override ? 'Change this task’s script' : 'Replace the script for this task'}
                      </button>
                      {c.override && (
                        <button type="button" className="btn btn-secondary disabled:opacity-50" disabled={busy} onClick={() => void clear()} data-case-scripts-clear>
                          Use the dataset’s script again
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      <label className="block" htmlFor="case-scripts-json">
                        <span className="font-medium">The script for {c.caseId} in this task</span>
                        <span className="block text-xs text-fg-muted">
                          A whole case script (script_version 2): each entry names a tool’s operation, and its calls say what the tool answers each time it’s called, with anything that changes later. Only the template’s tools, and none it refuses. No member may be named answer, expected, key or keys.
                        </span>
                      </label>
                      <textarea id="case-scripts-json" className="input h-64 w-full font-mono text-xs" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} data-case-scripts-json />
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className="btn btn-primary disabled:opacity-50" disabled={busy} onClick={() => void save()} data-case-scripts-save>
                          {busy ? 'Checking…' : 'Save for this task'}
                        </button>
                        <button type="button" className="btn btn-secondary" onClick={() => setDraft(null)}>
                          Cancel
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <p className="mt-3 text-xs text-fg-muted">A case’s script changes only before the task is submitted.</p>
              )}
            </div>
          )}
        </div>
      )}
      {message && (
        <p className="mt-3" role="status" data-case-scripts-message>
          {message}
        </p>
      )}
      {problems.length > 0 && (
        <ul className="mt-2 list-disc space-y-1 pl-5 text-error" data-case-scripts-problems>
          {problems.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
