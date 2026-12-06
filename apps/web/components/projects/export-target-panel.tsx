'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';

/**
 * E-021 §3.5 step 6: the project's own RL Gym workspace. Changing it applies to the next export only; earlier exports
 * keep the workspace they went to. Without one, exports go to the configured workspace.
 */
export interface ExportTargetState {
  workspace: string | null;
  defaultWorkspace: string | null;
  effective: string | null;
  history: { workspace: string; at: string; by: string | null }[];
  exports: { exportId: string; workspace: string | null; outcome: string; at: string }[];
}

export function ExportTargetPanel({ projectId, state }: { projectId: string; state: ExportTargetState }) {
  const router = useRouter();
  const [value, setValue] = useState(state.workspace ?? '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; error?: string } | null>(null);
  const save = async () => {
    setBusy(true);
    const r = await mutate<{ workspace: string; changed: boolean }>('POST', `/projects/${projectId}/export-target`, { workspace: value.trim() });
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'Not saved' });
    setMsg({ ok: r.data!.changed ? `The next export goes to ${r.data!.workspace}.` : 'No change.' });
    router.refresh();
  };
  return (
    <section aria-labelledby="export-target-h" className="card p-4" data-export-target>
      <h2 id="export-target-h" className="text-lg font-semibold">
        This project’s export target
      </h2>
      <p className="text-sm text-fg-muted">The RL Gym workspace this project’s approved tasks are exported to. Other projects are not affected.</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="block text-sm">
          <span className="font-medium">RL Gym workspace</span>
          <span className="block text-xs text-fg-muted">Its short name in the RL Gym: lower case, digits and hyphens{state.defaultWorkspace ? `. Without one: ${state.defaultWorkspace}` : ''}</span>
          <input className="input mt-1 w-72 font-mono" value={value} onChange={(e) => setValue(e.target.value)} placeholder={state.defaultWorkspace ?? 'workspace'} />
        </label>
        <button type="button" className="btn btn-primary" disabled={busy || !value.trim() || value.trim() === state.workspace} onClick={save}>
          Save target
        </button>
      </div>
      <p className="mt-2 text-sm">
        Next export goes to: <span className="font-mono">{state.effective ?? 'not connected'}</span>
      </p>
      {msg?.error && (
        <p role="alert" className="mt-2 text-sm text-error">
          {msg.error}
        </p>
      )}
      {msg?.ok && (
        <p role="status" className="mt-2 text-sm text-success">
          {msg.ok}
        </p>
      )}
      {state.exports.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-link">Where earlier exports went</summary>
          <ul className="mt-1 space-y-0.5">
            {state.exports.map((e) => (
              <li key={`${e.exportId}-${e.at}`}>
                <span className="font-mono text-xs">{e.exportId}</span> · {e.at.slice(0, 16).replace('T', ' ')} · <span className="font-mono">{e.workspace ?? 'configured workspace'}</span> · {e.outcome}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
