'use client';

import { LIBRARY_CHANGE_KINDS, LIBRARY_ISSUERS, LIBRARY_PROCESSES, LIBRARY_RULE_KINDS, LIBRARY_SUBJECTS, type PolicyRuleBody } from '@praxis/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { mutate } from '@/lib/client-api';
import { fixItems, type FixItem } from './fix-logic';
import { dependsOn, inlineFixFor, suggestedLibrary } from './quick-fix-logic';
import type { RuleDetailData } from './rule-detail';

/**
 * Owner, 27 Nov 2026 ("To fix anything I need to go back to Details page"): every blocker of "Correct, approve" is fixed
 * right here, never on the full rule page. Each control is an ordinary rule edit (the checks run again on the server);
 * after a save every control waits until the page shows the saved version, so the next fix starts from it.
 */
const label = (v: string) => v.replace(/_/g, ' ');
const OPTIONS: Record<string, readonly string[]> = { kind: LIBRARY_RULE_KINDS, issuer: LIBRARY_ISSUERS, subject: LIBRARY_SUBJECTS, process: LIBRARY_PROCESSES };
const TARGET_PATH = { requirement: 'requirement', applicability: 'applicability.conditionText', exceptions: 'exceptions' } as const;
const TARGET_LABEL = { requirement: 'The requirement', applicability: 'When it applies', exceptions: 'The exceptions' } as const;
const TARGET_ROLE = { requirement: 'supports', applicability: 'qualifies', exceptions: 'exception' } as const;
type Doc = { id: string; title: string; jurisdiction: string | null; libraryKind: string | null; effectiveFrom: string | null; versions: { id: string; version: number }[] };
type Fact = { id: string; label: string | null; type: string; allowedValues: (string | number | boolean)[]; definedBy: { ruleId: string; ruleKey: string } | null };

export function QuickFixes({ projectId, rule }: { projectId: string; rule: RuleDetailData }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [savedHash, setSavedHash] = useState<string | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [facts, setFacts] = useState<Fact[]>([]);
  const [docText, setDocText] = useState<{ versionId: string; text: string } | null>(null);
  const waiting = savedHash !== null && savedHash !== rule.contentHash;
  const fixes = fixItems(rule).filter((f) => { const k = inlineFixFor(f); return k !== 'answer' && k !== 'quote-add' && k !== 'exceptions'; });
  const docVersionId = rule.citations[0]?.documentVersionId ?? values.docVersion ?? docs[0]?.versions[0]?.id ?? '';
  const doc = useMemo(() => docs.find((d) => d.versions.some((v) => v.id === docVersionId)) ?? null, [docs, docVersionId]);
  const suggested = suggestedLibrary(doc);
  const set = (k: string, v: string) => setValues((x) => ({ ...x, [k]: v }));
  const val = (k: string, fallback = '') => values[k] ?? fallback;
  const textRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!fixes.length) return;
    void fetch(`/api/v1/projects/${projectId}/policy/documents`, { cache: 'no-store' }).then(async (r) => r.ok && setDocs(((await r.json()) as { items: Doc[] }).items));
    void fetch(`/api/v1/projects/${projectId}/policy/facts`, { cache: 'no-store' }).then(async (r) => r.ok && setFacts(((await r.json()) as { items: Fact[] }).items));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, fixes.length > 0]);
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
  const b = rule.body;
  const withLib = (field: string, value: string) => {
    const l = { ...(b.library ?? {}) } as Record<string, unknown>;
    if (field === 'process') l.scope = { ...((l.scope as object) ?? {}), process: value };
    else l[field] = value;
    return { ...b, library: l } as PolicyRuleBody;
  };
  const always = () => save({ ...b, condition: null, applicability: { ...b.applicability, universal: true, conditionText: null } }, cites, 'Saved: it always applies.');
  const btn = 'btn btn-secondary !py-0.5 text-xs disabled:opacity-50';
  const off = busy || waiting;
  async function showText() {
    if (!docVersionId) return;
    const r = await fetch(`/api/v1/projects/${projectId}/policy/document-versions/${docVersionId}/text`, { cache: 'no-store' });
    if (r.ok) setDocText({ versionId: docVersionId, text: ((await r.json()) as { text: string }).text });
  }
  const takeSelection = (k: string) => {
    const s = window.getSelection()?.toString().trim();
    if (s) set(k, s);
  };

  const quotePicker = (target: 'requirement' | 'applicability' | 'exceptions', extra?: React.ReactNode) => {
    const k = `quote-${target}`;
    return (
      <div className="w-full space-y-1" data-quote-picker={target}>
        {!rule.citations.length && (
          <select className="input !w-auto !py-0.5 text-xs" aria-label="Document to quote from" value={val('docVersion', docVersionId)} onChange={(e) => set('docVersion', e.target.value)}>
            {docs.map((d) => (
              <option key={d.id} value={d.versions[0]?.id}>
                {d.title}
              </option>
            ))}
          </select>
        )}
        <textarea rows={2} className="input text-xs" aria-label={`Words for ${TARGET_LABEL[target]}`} placeholder="Select the words in the document below, or type them exactly as written" value={val(k)} onChange={(e) => set(k, e.target.value)} />
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn} disabled={off || !val(k).trim() || !docVersionId} onClick={() => void save(b, [...cites, { documentVersionId: docVersionId, fieldPath: TARGET_PATH[target], role: TARGET_ROLE[target], quote: val(k).trim(), section: null }], 'Quote saved. It shows ✓ when the words are found in the document.')}>
            Use for: {TARGET_LABEL[target]}
          </button>
          <button type="button" className="text-xs text-link hover:underline" onClick={() => void showText()}>
            Show the document
          </button>
          {extra}
        </div>
        {docText && docText.versionId === docVersionId && (
          <div ref={textRef} className="max-h-48 overflow-y-auto whitespace-pre-wrap rounded border border-line bg-bg p-2 text-xs" onMouseUp={() => takeSelection(k)} data-doc-text>
            {docText.text}
          </div>
        )}
      </div>
    );
  };

  const fixFor = (f: FixItem) => {
    const kind = inlineFixFor(f);
    switch (kind) {
      case 'quote-fix': {
        const i = f.quoteIndex!;
        return (
          <button type="button" className={btn} disabled={off} onClick={() => void save(b, cites.filter((_, j) => j !== i), 'Quote removed.')}>
            Remove this quote
          </button>
        );
      }
      case 'quote-add':
        return quotePicker(f.target as 'requirement' | 'applicability');
      case 'exceptions':
        return quotePicker(
          'exceptions',
          <button type="button" className={btn} disabled={off} onClick={() => void save({ ...b, exceptions: { kind: 'unknown', items: [] } }, cites.filter((c) => !c.fieldPath.startsWith('exceptions')), 'Saved: no exceptions stated.')}>
            There are no exceptions
          </button>,
        );
      case 'library':
        return (
          <span className="inline-flex items-center gap-1">
            <select className="input !w-auto !py-0.5 text-xs" aria-label={f.label} value={val(f.field, (suggested as Record<string, string>)[f.field] ?? '')} onChange={(e) => set(f.field, e.target.value)}>
              <option value="">Choose…</option>
              {OPTIONS[f.field]!.map((o) => (
                <option key={o} value={o}>
                  {label(o)}
                </option>
              ))}
            </select>
            <button type="button" className={btn} disabled={off || !val(f.field, (suggested as Record<string, string>)[f.field] ?? '')} onClick={() => void save(withLib(f.field, val(f.field, (suggested as Record<string, string>)[f.field] ?? '')))}>
              Save
            </button>
          </span>
        );
      case 'jurisdiction':
        return (
          <span className="inline-flex items-center gap-1">
            <input className="input !w-28 !py-0.5 text-xs" aria-label="Jurisdiction" placeholder="US or US-CA" value={val('jurisdiction', suggested.jurisdiction ?? '')} onChange={(e) => set('jurisdiction', e.target.value.trim().toUpperCase())} />
            <button type="button" className={btn} disabled={off || !val('jurisdiction', suggested.jurisdiction ?? '')} onClick={() => void save(withLib('jurisdiction', val('jurisdiction', suggested.jurisdiction ?? '')))}>
              Save
            </button>
          </span>
        );
      case 'condition': {
        const fact = facts.find((x) => x.id === val('fact'));
        const choices = fact ? (fact.type === 'boolean' ? [true, false] : fact.allowedValues) : [];
        return (
          <span className="inline-flex flex-wrap items-center gap-1" data-condition-picker>
            <button type="button" className={btn} disabled={off} onClick={() => void always()}>
              It always applies
            </button>
            <span className="text-xs text-fg-muted">or applies to</span>
            <select className="input !w-auto !py-0.5 text-xs" aria-label="Fact" value={val('fact')} onChange={(e) => setValues((x) => ({ ...x, fact: e.target.value, factValue: '' }))}>
              <option value="">Choose a fact…</option>
              {facts.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label ?? label(x.id)}
                </option>
              ))}
            </select>
            {fact && (choices.length ? (
              <select className="input !w-auto !py-0.5 text-xs" aria-label="Value" value={val('factValue')} onChange={(e) => set('factValue', e.target.value)}>
                <option value="">is…</option>
                {choices.map((c) => (
                  <option key={String(c)} value={String(c)}>
                    {label(String(c))}
                  </option>
                ))}
              </select>
            ) : (
              <input className="input !w-32 !py-0.5 text-xs" aria-label="Value" placeholder="is…" value={val('factValue')} onChange={(e) => set('factValue', e.target.value)} />
            ))}
            <button
              type="button"
              className={btn}
              disabled={off || !fact || !val('factValue')}
              onClick={() => {
                const raw = val('factValue');
                const value = fact!.type === 'boolean' ? raw === 'true' : typeof fact!.allowedValues[0] === 'number' ? Number(raw) : raw;
                void save({ ...b, condition: { fact: fact!.id, op: 'eq', value } as never }, cites, 'Saved: when it applies.');
              }}
            >
              Save
            </button>
          </span>
        );
      }
      case 'date':
        return (
          <span className="inline-flex flex-wrap items-center gap-1">
            {doc?.effectiveFrom && (
              <button type="button" className={btn} disabled={off} onClick={() => void save({ ...b, effective: { ...b.effective, from: doc.effectiveFrom!.slice(0, 10) } })}>
                Use the document’s date ({doc.effectiveFrom.slice(0, 10)})
              </button>
            )}
            <input type="date" className="input !w-auto !py-0.5 text-xs" aria-label="In force from" value={val('effective')} onChange={(e) => set('effective', e.target.value)} />
            <button type="button" className={btn} disabled={off || !val('effective')} onClick={() => void save({ ...b, effective: { ...b.effective, from: val('effective') } })}>
              Save
            </button>
          </span>
        );
      case 'type':
        return (
          <span className="inline-flex flex-wrap gap-1">
            {(['obligation', 'prohibition', 'permission', 'definition'] as const).map((t) => (
              <button key={t} type="button" className={btn} disabled={off} onClick={() => void save({ ...b, requirementType: t })}>
                {t === 'obligation' ? 'Obligation (must)' : t === 'prohibition' ? 'Prohibition (must not)' : t === 'permission' ? 'Permission (may)' : 'Definition'}
              </button>
            ))}
          </span>
        );
      case 'applies':
        return (
          <button type="button" className={btn} disabled={off} onClick={() => void save({ ...b, applicability: { ...b.applicability, universal: true } }, cites, 'Saved: it applies everywhere.')}>
            It applies everywhere
          </button>
        );
      case 'requirement':
        return (
          <span className="inline-flex w-full items-center gap-1">
            <input className="input !py-0.5 text-xs" aria-label="Requirement" placeholder="What the rule requires, in one sentence" value={val('requirement', b.requirement)} onChange={(e) => set('requirement', e.target.value)} />
            <button type="button" className={btn} disabled={off || !val('requirement', b.requirement).trim()} onClick={() => void save({ ...b, requirement: val('requirement', b.requirement).trim() })}>
              Save
            </button>
          </span>
        );
      case 'change':
        return (
          <span className="inline-flex flex-wrap items-center gap-1">
            <select className="input !w-auto !py-0.5 text-xs" aria-label="How it changes the version before" value={val('changeKind')} onChange={(e) => set('changeKind', e.target.value)}>
              <option value="">Choose…</option>
              {LIBRARY_CHANGE_KINDS.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
            <input className="input !w-56 !py-0.5 text-xs" aria-label="Change summary" placeholder="For example: age limit lowered to 16" value={val('changeSummary')} onChange={(e) => set('changeSummary', e.target.value)} />
            <button type="button" className={btn} disabled={off || !val('changeKind') || !val('changeSummary').trim()} onClick={() => void save({ ...b, library: { ...(b.library ?? {}), change: { kind: val('changeKind'), summary: val('changeSummary').trim() } } as PolicyRuleBody['library'] })}>
              Save
            </button>
          </span>
        );
      case 'definition': {
        const defs = dependsOn(f.hint).map((id) => facts.find((x) => x.id === id)?.definedBy).filter((x): x is NonNullable<Fact['definedBy']> => !!x);
        return (
          <span className="inline-flex flex-wrap gap-1">
            {defs.map((d) => (
              <button key={d.ruleId} type="button" className={btn} onClick={() => router.push(`/projects/${projectId}/policy/review?rule=${d.ruleId}`)}>
                Open {d.ruleKey} here
              </button>
            ))}
            {!defs.length && <span className="text-xs text-fg-muted">Approve the rule that defines it first (find it in the list on the left).</span>}
          </span>
        );
      }
      default:
        return null;
    }
  };

  return (
    <div className="mt-3 rounded border border-warning p-3 text-sm" data-quick-fixes>
      <p className="font-semibold">To fix ({fixes.length})</p>
      <ul className="mt-1 space-y-2">
        {fixes.map((f) => (
          <li key={f.id} className="flex flex-wrap items-center gap-2" data-quick-fix={f.field} data-inline-fix={inlineFixFor(f) ?? 'none'}>
            <span>{f.label}</span>
            {fixFor(f)}
          </li>
        ))}
      </ul>
      {waiting && <p className="mt-1 text-xs text-fg-muted">Saving… the next fix opens in a moment.</p>}
      {msg && (
        <p role={msg.kind === 'error' ? 'alert' : 'status'} className={`mt-1 text-xs ${msg.kind === 'error' ? 'text-error' : 'text-success'}`}>
          {msg.text}
        </p>
      )}
    </div>
  );
}
