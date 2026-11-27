'use client';

import { LIBRARY_ISSUERS, LIBRARY_PROCESSES, LIBRARY_RULE_KINDS, LIBRARY_SUBJECTS, type PolicyRuleBody } from '@praxis/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { mutate } from '@/lib/client-api';
import { fixItems, type FixItem } from './fix-logic';
import type { RuleDetailData } from './rule-detail';

/**
 * Owner, 27 Nov 2026 ("make the one-rule screen the single place experts go"): every "To fix" item with a one-click fix
 * on the screen where one is possible — a missing library detail (choose it), a quote not found word for word (remove
 * it), no "when" (always applies), no in-force date (enter it). Each is an ordinary rule edit; the checks run again.
 * Anything else links to the full rule page (Advanced).
 */
const label = (v: string) => v.replace(/_/g, ' ');
const OPTIONS: Record<string, readonly string[]> = { kind: LIBRARY_RULE_KINDS, issuer: LIBRARY_ISSUERS, subject: LIBRARY_SUBJECTS, process: LIBRARY_PROCESSES };

export function QuickFixes({ projectId, rule }: { projectId: string; rule: RuleDetailData }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  // After a save, every fix waits until the page shows the saved version, so the next fix starts from it (a quick second
  // click would otherwise send the older rule and be refused, or undo the first fix).
  const [savedHash, setSavedHash] = useState<string | null>(null);
  const waiting = savedHash !== null && savedHash !== rule.contentHash;
  const fixes = fixItems(rule).filter((f) => !f.question);
  if (!fixes.length) return null;
  const cites = rule.citations.map((c) => ({ documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role, quote: c.quote, section: c.locator.section ?? null }));

  async function save(body: PolicyRuleBody, citations = cites, done = 'Saved.') {
    setBusy(true);
    setMsg(null);
    const r = await mutate<{ contentHash: string }>('PUT', `/projects/${projectId}/policy/rules/${rule.ruleId}`, { expectedContentHash: rule.contentHash, body, citations });
    setBusy(false);
    if (r.ok && r.data) setSavedHash(r.data.contentHash);
    if (!r.ok) return setMsg({ kind: 'error', text: r.status === 409 ? 'This rule was changed elsewhere. Reload to see the latest, then redo your change.' : (r.error ?? 'Not saved.') });
    setMsg({ kind: 'ok', text: done });
    setValues({});
    router.refresh();
  }
  const lib = (field: string, value: string) => {
    const l = { ...(rule.body.library ?? {}) } as Record<string, unknown>;
    if (field === 'process') l.scope = { ...((l.scope as object) ?? {}), process: value };
    else l[field] = value;
    return { ...rule.body, library: l } as PolicyRuleBody;
  };

  const fixFor = (f: FixItem) => {
    if (f.quoteIndex !== undefined && rule.citations[f.quoteIndex])
      return (
        <button type="button" className="btn btn-secondary !py-0.5 text-xs disabled:opacity-50" disabled={busy || waiting} onClick={() => void save(rule.body, cites.filter((_, j) => j !== f.quoteIndex), 'Quote removed.')}>
          Remove this quote
        </button>
      );
    if (f.flag === 'library_incomplete' && (OPTIONS[f.field] || f.field === 'jurisdiction'))
      return (
        <span className="inline-flex items-center gap-1">
          {f.field === 'jurisdiction' ? (
            <input className="input !w-28 !py-0.5 text-xs" aria-label="Jurisdiction" placeholder="US or US-CA" value={values.jurisdiction ?? ''} onChange={(e) => setValues((v) => ({ ...v, jurisdiction: e.target.value.trim().toUpperCase() }))} />
          ) : (
            <select className="input !w-auto !py-0.5 text-xs" aria-label={f.label} value={values[f.field] ?? ''} onChange={(e) => setValues((v) => ({ ...v, [f.field]: e.target.value }))}>
              <option value="">Choose…</option>
              {OPTIONS[f.field]!.map((o) => (
                <option key={o} value={o}>
                  {label(o)}
                </option>
              ))}
            </select>
          )}
          <button type="button" className="btn btn-secondary !py-0.5 text-xs disabled:opacity-50" disabled={busy || waiting || !values[f.field]} onClick={() => void save(lib(f.field, values[f.field]!))}>
            Save
          </button>
        </span>
      );
    if (f.flag === 'condition_not_set' || (f.field === 'applies' && f.flag === 'not_ready'))
      return (
        <button type="button" className="btn btn-secondary !py-0.5 text-xs disabled:opacity-50" disabled={busy || waiting} onClick={() => void save({ ...rule.body, condition: null, applicability: { ...rule.body.applicability, universal: true, conditionText: null } }, cites, 'Saved: always applies.')}>
          It always applies
        </button>
      );
    if (f.field === 'effective')
      return (
        <span className="inline-flex items-center gap-1">
          <input type="date" className="input !w-auto !py-0.5 text-xs" aria-label="In force from" value={values.effective ?? ''} onChange={(e) => setValues((v) => ({ ...v, effective: e.target.value }))} />
          <button type="button" className="btn btn-secondary !py-0.5 text-xs disabled:opacity-50" disabled={busy || waiting || !values.effective} onClick={() => void save({ ...rule.body, effective: { ...rule.body.effective, from: values.effective! } })}>
            Save
          </button>
        </span>
      );
    return (
      <Link className="text-xs text-link hover:underline" href={`/projects/${projectId}/policy/rules/${rule.ruleId}`}>
        Fix on the full rule page
      </Link>
    );
  };

  return (
    <div className="mt-3 rounded border border-warning p-3 text-sm" data-quick-fixes>
      <p className="font-semibold">To fix ({fixes.length})</p>
      <ul className="mt-1 space-y-1.5">
        {fixes.map((f) => (
          <li key={f.id} className="flex flex-wrap items-center gap-2" data-quick-fix={f.field}>
            <span>{f.label}</span>
            {fixFor(f)}
          </li>
        ))}
      </ul>
      {msg && (
        <p role={msg.kind === 'error' ? 'alert' : 'status'} className={`mt-1 text-xs ${msg.kind === 'error' ? 'text-error' : 'text-success'}`}>
          {msg.text}
        </p>
      )}
    </div>
  );
}
