'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';
import { afterImport, importAction, initialTicks, partBlocked, partsInWords, readDesignFile, type DesignImportPlan, type DesignImportRecord, type DesignPartKey } from './design-import-logic';

/**
 * E-030 "Import from design" on the Setup tab (the owner's "both, start with B", 2 Dec 2026). The PM chooses the
 * template design's setup values; the review shows, per part, what importing it adds, what the project already holds
 * and keeps, and anything the design leaves out. Only the ticked parts are imported, as new versions and drafts the PM
 * still confirms, ticks or approves on each tab.
 */
const list = (items: string[], className = '') =>
  items.length > 0 && (
    <ul className={`list-disc pl-5 ${className}`}>
      {items.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  );

export function DesignImportReview({ plan, ticked, busy, onToggle, onImport, onCancel }: { plan: DesignImportPlan; ticked: DesignPartKey[]; busy: boolean; onToggle: (p: DesignPartKey) => void; onImport: () => void; onCancel: () => void }) {
  const action = importAction(plan, ticked);
  return (
    <div className="mt-4 space-y-3" data-design-review>
      <p className="text-sm">
        Design run <span className="font-mono">{plan.designRun}</span>
        {plan.bank ? ` · bank ${plan.bank}` : ''}. Tick the parts to import. What the project already holds stays as it is, and nothing is confirmed, ticked or published for you.
      </p>
      <ul className="space-y-3">
        {plan.parts.map((p) => {
          const blocked = partBlocked(p);
          return (
            <li key={p.part} className="rounded border border-line p-3" data-design-part={p.part} data-blocked={blocked ? 'yes' : 'no'}>
              <label className="flex items-start gap-2 font-medium">
                <input type="checkbox" className="mt-1" checked={!blocked && ticked.includes(p.part)} disabled={busy || !!blocked} onChange={() => onToggle(p.part)} aria-describedby={`design-part-${p.part}`} />
                <span>{p.title}</span>
              </label>
              <div id={`design-part-${p.part}`} className="ml-6 mt-1 space-y-1 text-sm">
                {blocked && <p className="text-fg-muted">{blocked}</p>}
                {list(p.changes)}
                {p.keeps.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-fg-muted">Already in the project, kept as it is</p>
                    {list(p.keeps, 'text-fg-muted')}
                  </div>
                )}
                {p.notes.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-warning">Notes</p>
                    {list(p.notes)}
                  </div>
                )}
                {p.problems.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-error">Problems</p>
                    {list(p.problems, 'text-error')}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" disabled={busy || !!action.disabledReason} onClick={onImport} aria-describedby={action.disabledReason ? 'design-import-why' : undefined} data-design-import-button>
          {action.label}
        </button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        {action.disabledReason && (
          <span id="design-import-why" className="text-sm text-fg-muted">
            {action.disabledReason}
          </span>
        )}
      </div>
    </div>
  );
}

export function DesignImport({ projectId, history }: { projectId: string; history: DesignImportRecord[] }) {
  const router = useRouter();
  const [file, setFile] = useState<unknown>(null);
  const [banks, setBanks] = useState<string[]>([]);
  const [bank, setBank] = useState('');
  const [plan, setPlan] = useState<DesignImportPlan | null>(null);
  const [ticked, setTicked] = useState<DesignPartKey[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ error?: string; problems?: string[]; ok?: string; next?: string[] } | null>(null);
  const [inputKey, setInputKey] = useState(0);

  const reset = () => {
    setFile(null);
    setBanks([]);
    setBank('');
    setPlan(null);
    setTicked([]);
    setInputKey((k) => k + 1);
  };
  const preview = async (f: unknown, b: string | null) => {
    setBusy(true);
    const r = await mutate<DesignImportPlan>('POST', `/projects/${projectId}/setup/design-import?dryRun=1`, { file: f, ...(b ? { bank: b } : {}) });
    setBusy(false);
    if (!r.ok) {
      setPlan(null);
      return setMsg({ error: r.error ?? 'The file could not be read.', problems: r.problems });
    }
    setPlan(r.data!);
    setTicked(initialTicks(r.data!.parts));
  };
  const choose = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    setMsg(null);
    setPlan(null);
    if (!f) return;
    const read = readDesignFile(await f.text(), f.size);
    if (!read.ok) return setMsg({ error: read.error });
    setFile(read.file);
    setBanks(read.banks);
    setBank('');
    if (read.banks.length <= 1) await preview(read.file, null);
  };
  const importTicked = async () => {
    if (!plan) return;
    setBusy(true);
    const r = await mutate<{ designRun: string; applied: DesignPartKey[] }>('POST', `/projects/${projectId}/setup/design-import`, { file, ...(plan.bank ? { bank: plan.bank } : {}), parts: ticked });
    setBusy(false);
    if (!r.ok) return setMsg({ error: r.error ?? 'Not imported', problems: r.problems });
    const done = plan.parts.filter((p) => r.data!.applied.includes(p.part)).map((p) => p.title);
    setMsg({ ok: `Imported from design run ${r.data!.designRun}: ${done.join(', ')}. Nothing is confirmed yet. Next:`, next: afterImport(plan, r.data!.applied) });
    reset();
    router.refresh();
  };

  return (
    <details className="card p-4" data-design-import>
      <summary className="cursor-pointer font-semibold">Import from design</summary>
      <p className="mt-2 max-w-3xl text-sm text-fg-muted">
        Fill this project’s setup from the template design’s setup values: the bank profile, regulations, bank rules, SOPs, tables such as the escalation matrix, and the environment and data. Choose the setup values file (…-setup-values.json) or the design bundle (bundle.json). You see what each part adds before anything is saved.
      </p>
      <label className="mt-3 block text-sm">
        <span className="font-medium">Design file</span>
        <span className="block text-xs text-fg-muted">JSON, up to 2 MB</span>
        <input key={inputKey} type="file" accept=".json,application/json" className="mt-1 block" disabled={busy} onChange={choose} />
      </label>
      {banks.length > 1 && (
        <label className="mt-3 block text-sm">
          <span className="font-medium">Bank</span>
          <span className="block text-xs text-fg-muted">The bundle has setup values for {banks.length} banks. Choose the one this project is for.</span>
          <select
            className="input mt-1"
            value={bank}
            disabled={busy}
            onChange={(e) => {
              setBank(e.target.value);
              setMsg(null);
              if (e.target.value) void preview(file, e.target.value);
              else setPlan(null);
            }}
          >
            <option value="">Choose a bank</option>
            {banks.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
      )}
      {msg?.error && (
        <div role="alert" className="mt-3 text-sm text-error">
          <p>{msg.error}</p>
          {msg.problems && list(msg.problems)}
        </div>
      )}
      {msg?.ok && (
        <div role="status" className="mt-3 text-sm text-success">
          <p>{msg.ok}</p>
          {msg.next && list(msg.next, 'text-fg')}
        </div>
      )}
      {plan && <DesignImportReview plan={plan} ticked={ticked} busy={busy} onToggle={(p) => setTicked((t) => (t.includes(p) ? t.filter((x) => x !== p) : [...t, p]))} onImport={importTicked} onCancel={reset} />}
      {history.length > 0 && (
        <details className="mt-4 text-sm" data-design-imports>
          <summary className="cursor-pointer text-link">Earlier imports ({history.length})</summary>
          <ul className="mt-1 space-y-1">
            {history.map((h) => (
              <li key={h.id}>
                {h.createdAt.slice(0, 16).replace('T', ' ')} · design run <span className="font-mono">{h.designRun}</span>
                {h.bank ? ` (${h.bank})` : ''} · {partsInWords(h.summary?.parts)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </details>
  );
}
