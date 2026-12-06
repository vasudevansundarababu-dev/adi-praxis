'use client';

import { matchesQuery } from '@praxis/shared';
import { usePagedRows } from '@praxis/shared/ui/use-page';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ClientPager } from '@/components/pager';
import { mutate } from '@/lib/client-api';
import { AnswerBox } from './answer-box';
import { QuickFixes } from './quick-fixes';
import type { RuleDetailData } from './rule-detail';
import { splitQuestions } from './fix-logic';
import { backHref, replaceUrlParam } from './back-link';
import { approveBlockers, badge, BASIS_TAG, doneForYou, lineBasis, EXCLUDE_GROUPS, EXCLUDE_REASONS, groupOf, nextRule, progress, quoteColour, SHOW_LABEL, understood, type SimpleGroup, type SimpleItem } from './simple-review-logic';

const MARK = ['', 'bg-[#dbeafe] shadow-[inset_0_-2px_#2563eb] dark:bg-[#1e3a5f]', 'bg-[#fef3c7] shadow-[inset_0_-2px_#b45309] dark:bg-[#493512]', 'bg-[#fce7f3] shadow-[inset_0_-2px_#be185d] dark:bg-[#4a2038]'];
const LINE = ['border-l-line', 'border-l-[#2563eb]', 'border-l-[#b45309]', 'border-l-[#be185d]'];
const TONE = { ok: 'bg-success/15 text-success', warn: 'bg-warning/15 text-warning', bad: 'bg-error/15 text-error', n: 'bg-bg text-fg-muted' };
const CHANGE_QUESTION = 'What should change in this rule?';

/**
 * Owner, 27 Nov 2026 ("Yes, build it"; design praxis/mockups/rule-review-simple.html): review rules one at a time. Left:
 * the list (Show, search, 10 a page, progress). Middle: one rule: what the document says (the quotes, coloured by what
 * they back), what the AI understood (plain lines in the same colours), an open question with its answer box, and three
 * buttons: Correct, approve (the existing Mark Reviewed: every server check unchanged), Change something (your words →
 * the answer-fill engine → before/after → Accept), Exclude (with a reason). Right: help. Keys: A, C, X, N.
 */
export function SimpleReview({ projectId, items, rule }: { projectId: string; items: SimpleItem[]; rule: RuleDetailData | null }) {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const show = (params.get('show') as SimpleGroup | null) ?? 'decide';
  const [q, setQState] = useState(() => params.get('q') ?? '');
  const setQ = (v: string) => { setQState(v); replaceUrlParam('q', v || null); };
  const from = backHref(projectId, params.get('from'));
  const [panel, setPanel] = useState<'change' | 'exclude' | null>(null);
  const [reason, setReason] = useState<string>(EXCLUDE_REASONS[0]);
  const [detail, setDetail] = useState('');
  // "Duplicate of another rule…": the rule it duplicates, picked from a searchable list.
  const [dupOf, setDupOf] = useState('');
  const [dupQ, setDupQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // Owner, 27 Nov 2026: AI suggests → a person decides. Each ticked rule's reason starts as the AI's and can be edited.
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const list = useMemo(() => items.filter((i) => i.group === show && matchesQuery([i.ruleKey, i.title, i.document], q)), [items, show, q]);
  const paged = usePagedRows(list, { param: 'listPage', resetKey: `${show}|${q}` });
  const p = progress(items);
  const blockers = rule ? approveBlockers(rule) : [];
  // The list's state lives in the URL (Show, search, page, the rule, where you came from), so Back returns to it.
  const go = (ruleId: string | null, nextShow = show, done = false) => {
    const u = new URLSearchParams();
    u.set('show', nextShow);
    // "none": the list is done; the page shows "All done" instead of opening the first rule of another search.
    if (ruleId || done) u.set('rule', ruleId ?? 'none');
    if (q) u.set('q', q);
    const lp = params.get('listPage');
    if (lp && nextShow === show) u.set('listPage', lp);
    const f = params.get('from');
    if (f) u.set('from', f);
    router.push(`${path}?${u.toString()}`);
  };
  /** Opens the rule after this one in the current list (or before it); returns its place in the list without this rule. */
  const goNext = (opts: { leaving?: boolean; back?: boolean } = {}) => {
    const rest = opts.leaving ? list.filter((x) => x.ruleId !== rule?.ruleId) : list;
    const at = rule ? list.findIndex((x) => x.ruleId === rule.ruleId) : -1;
    let n: SimpleItem | null;
    if (opts.back) n = at > 0 ? list[at - 1]! : null;
    else if (opts.leaving) n = rest[at >= 0 ? Math.min(at, rest.length - 1) : 0] ?? null;
    else n = nextRule(list, rule?.ruleId ?? null);
    if (n && n.ruleId === rule?.ruleId) n = null;
    go(n?.ruleId ?? null, show, !n);
    return n ? { pos: rest.findIndex((x) => x.ruleId === n!.ruleId) + 1, of: rest.length } : null;
  };
  const where = (n: { pos: number; of: number } | null) => (n ? ` Rule ${n.pos} of ${n.of}.` : ' All done in this list.');
  // Back from the full rule page (or the browser's Back): show the latest data, with the rule in view.
  useEffect(() => {
    router.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!rule) return;
    document.querySelector(`[data-rule-id="${rule.ruleId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [rule?.ruleId]);
  // Owner, 27 Nov 2026: before the expert decides, the system fills what it can (the document's own words, "always
  // applies", library defaults from the document): once per rule version, then the page shows the result.
  const prepared = useRef(new Set<string>());
  // While the system fills in, the buttons wait (a click would act on the version before it): until the page shows it.
  const [prepping, setPrepping] = useState<{ ruleId: string; until: string | null } | null>(null);
  const waitingPrep = !!rule && !!prepping && prepping.ruleId === rule.ruleId && (prepping.until === null || prepping.until !== rule.contentHash);
  useEffect(() => {
    // Only in "To decide": the exclude lists send the hashes they show.
    if (!rule || show !== 'decide' || (rule.state !== 'DRAFT' && rule.state !== 'NEEDS_DEFINITION')) return;
    const key = `${rule.ruleId}:${rule.contentHash}`;
    if (prepared.current.has(key)) return;
    prepared.current.add(key);
    setPrepping({ ruleId: rule.ruleId, until: null });
    void mutate<{ changed: boolean; contentHash: string | null }>('POST', `/projects/${projectId}/policy/rules/${rule.ruleId}/prepare`, { expectedContentHash: rule.contentHash }).then((r) => {
      if (r.ok && r.data?.changed && r.data.contentHash) {
        prepared.current.add(`${rule.ruleId}:${r.data.contentHash}`);
        setPrepping({ ruleId: rule.ruleId, until: r.data.contentHash });
        router.refresh();
        setTimeout(() => setPrepping(null), 15_000);
      } else setPrepping(null);
    });
  }, [projectId, rule, router, show]);
  useEffect(() => {
    setPanel(null);
    setDetail('');
    setDupOf('');
    setDupQ('');
  }, [rule?.ruleId]);

  async function approve() {
    if (!rule || blockers.length || waitingPrep) return;
    setBusy(true);
    setMsg(null);
    let r = await mutate('POST', `/projects/${projectId}/policy/rule-versions/${rule.versionId}/review`, { expectedContentHash: rule.contentHash });
    if (!r.ok && r.status === 409 && /changed|newer version/i.test(r.error ?? '')) {
      // The rule changed since the page showed it (the system filled it in, or someone saved it): reload it and, if it is
      // still the rule the reviewer saw approved as ready, try once more.
      const latest = await fetch(`/api/v1/projects/${projectId}/policy/rules/${rule.ruleId}`, { cache: 'no-store' }).then((x) => (x.ok ? (x.json() as Promise<RuleDetailData>) : null)).catch(() => null);
      if (latest && approveBlockers(latest).length === 0) r = await mutate('POST', `/projects/${projectId}/policy/rule-versions/${latest.versionId}/review`, { expectedContentHash: latest.contentHash });
      else {
        setBusy(false);
        router.refresh();
        return setMsg({ kind: 'error', text: 'This rule was changed since you opened it. The page now shows the latest version: check it, then press Correct again.' });
      }
    }
    setBusy(false);
    if (!r.ok) {
      router.refresh();
      return setMsg({ kind: 'error', text: r.status >= 500 || r.status === 0 ? `Not approved: the server could not save it (${r.status ? `error ${r.status}` : 'no connection'}). Nothing was changed. Try again; if it happens again, tell the team.` : `Not approved: ${r.error ?? `the server refused it (${r.status}).`}` });
    }
    setMsg({ kind: 'ok', text: `Approved: ${rule.body.title}.${where(goNext({ leaving: true }))}` });
    router.refresh();
  }
  async function exclude() {
    if (!rule || waitingPrep) return;
    // Each choice checks only its own field (owner bug, 27 Nov 2026: "Other" showed the duplicate's error).
    if (reason === 'Other' && !detail.trim()) return setMsg({ kind: 'error', text: 'Type the reason.' });
    if (reason === 'Duplicate of another rule' && !dupOf) return setMsg({ kind: 'error', text: 'Choose the rule it duplicates.' });
    const why = reason === 'Other' ? detail.trim() : reason === 'Duplicate of another rule' ? `Duplicate of ${dupOf}` : reason;
    setBusy(true);
    setMsg(null);
    const r = await mutate('POST', `/projects/${projectId}/policy/rule-versions/${rule.versionId}/exclude`, { expectedContentHash: rule.contentHash, reason: why });
    setBusy(false);
    if (!r.ok) return setMsg({ kind: 'error', text: r.error ?? 'Not excluded.' });
    setMsg({ kind: 'ok', text: `Excluded: ${rule.body.title}.${where(goNext({ leaving: true }))} You can bring it back from the Excluded list.` });
    router.refresh();
  }
  async function bringBack() {
    if (!rule) return;
    setBusy(true);
    setMsg(null);
    const r = await mutate('POST', `/projects/${projectId}/policy/rules/${rule.ruleId}/restore`, { expectedContentHash: rule.contentHash, reason: detail.trim() });
    setBusy(false);
    if (!r.ok) return setMsg({ kind: 'error', text: r.error ?? 'Not brought back.' });
    setMsg({ kind: 'ok', text: `Brought back for review: ${rule.body.title}.` });
    setDetail('');
    go(rule.ruleId, 'decide');
    router.refresh();
  }
  const reasonFor = (i: SimpleItem) => reasons[i.ruleId] ?? i.ai?.suggestedReason ?? (i.suggestsExclude ? 'Out of scope' : '');
  async function excludePicked() {
    const chosen = items.filter((i) => picked.has(i.ruleId));
    if (chosen.some((c) => !reasonFor(c).trim())) return setMsg({ kind: 'error', text: 'Every rule needs a reason.' });
    setBusy(true);
    const r = await mutate<{ excluded: string[]; skipped: { ruleKey: string; why: string }[] }>('POST', `/projects/${projectId}/policy/rules/exclude-batch`, { items: chosen.map((c) => ({ ruleId: c.ruleId, expectedContentHash: c.contentHash, reason: reasonFor(c).trim() })) });
    setBusy(false);
    if (!r.ok) return setMsg({ kind: 'error', text: r.error ?? 'Nothing was excluded.' });
    setPicked(new Set());
    setConfirming(false);
    setMsg({ kind: 'ok', text: `Excluded ${r.data!.excluded.length} rules. Bring any back from its rule page.` });
    router.refresh();
  }
  async function keep(i: SimpleItem) {
    setBusy(true);
    const r = await mutate('POST', `/projects/${projectId}/policy/rules/${i.ruleId}/exclusion/keep`, { expectedContentHash: i.contentHash });
    setBusy(false);
    if (!r.ok) return setMsg({ kind: 'error', text: r.error ?? 'Not saved.' });
    setPicked((s) => { const n = new Set(s); n.delete(i.ruleId); return n; });
    setMsg({ kind: 'ok', text: `Kept: ${i.title}. It is back in “Needs my decision”.` });
    router.refresh();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || (t && t.closest('input, textarea, select, [contenteditable="true"]'))) return;
      const k = e.key.toLowerCase();
      if (k === 'a') void approve();
      else if (k === 'c') setPanel((x) => (x === 'change' ? null : 'change'));
      else if (k === 'x') setPanel((x) => (x === 'exclude' ? null : 'exclude'));
      else if (k === 'n') goNext();
      else if (k === 'p') goNext({ back: true });
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const questions = rule ? (rule.queueFlags ?? []).flatMap((f) => (f.code === 'open_question' ? splitQuestions(f.message) : f.code === 'needs_review' || f.code === 'outside_scope' ? [f.message] : [])) : [];
  const aids = rule?.aids ?? { fieldLinks: true, aiAnswer: false, aiPaused: false };
  const pos = rule ? list.findIndex((x) => x.ruleId === rule.ruleId) : -1;

  const renderRow = (i: SimpleItem) => {
    const bd = badge(i);
    return (
              <li key={i.ruleId} data-rule-id={i.ruleId} className={`flex items-start gap-2 rounded p-2 ${i.ruleId === rule?.ruleId ? 'bg-success/10 outline outline-2 outline-success' : 'hover:bg-bg'}`}>
                {show === 'exclude' && <input type="checkbox" aria-label={`Select ${i.ruleKey}`} checked={picked.has(i.ruleId)} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(i.ruleId)) n.delete(i.ruleId); else n.add(i.ruleId); return n; })} className="mt-1" />}
                <div className="flex-1">
                  <button type="button" className="flex w-full justify-between gap-2 text-left" onClick={() => go(i.ruleId)} data-rule={i.ruleKey}>
                    <span className="font-medium">{i.title}</span>
                    <span className={`h-fit whitespace-nowrap rounded-full px-2 text-xs ${TONE[bd.tone]}`}>{bd.text}</span>
                  </button>
                  {show === 'exclude' && (
                    <div className="mt-1 text-xs" data-ai-suggestion={i.ruleKey}>
                      {i.source && <p className="border-l-2 border-line pl-2 text-fg-muted">“{i.source.length > 140 ? `${i.source.slice(0, 140)}…` : i.source}”</p>}
                      <p className="mt-0.5">
                        <span className="font-medium">AI:</span> {i.ai?.reason ?? i.suggestsExclude}
                        {i.ai?.duplicateOf && <span className="font-mono"> (keep {i.ai.duplicateOf})</span>}
                        {i.ai?.unsure && <span className="ml-1 rounded bg-warning/15 px-1 text-warning" data-unsure>AI is unsure</span>}
                      </p>
                      <button type="button" className="text-link hover:underline disabled:opacity-50" disabled={busy} onClick={() => void keep(i)}>
                        Keep (it belongs)
                      </button>
                    </div>
                  )}
                </div>
              </li>
    );
  };

  return (
    <div className="mt-4 grid gap-4 xl:grid-cols-[300px_1fr_300px]" data-simple-review>
      <aside className="card p-4 text-sm" aria-label="Your rules">
        <h2 className="font-semibold">Your rules</h2>
        {from && (
          <Link href={from} className="btn btn-secondary mb-2 inline-block !py-0.5 text-xs" data-back>
            ← Back to the review queue
          </Link>
        )}
        <p className="text-fg-muted" data-progress>
          {p.approved} approved · {p.excluded} excluded · {p.decide} to review{p.exclude ? ` · ${p.exclude} suggested to exclude` : ''}
        </p>
        <div className="my-2 h-2 overflow-hidden rounded bg-line" role="progressbar" aria-valuenow={p.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Approved so far">
          <i className="block h-full bg-success" style={{ width: `${p.percent}%` }} />
        </div>
        <label className="flex flex-col gap-0.5">
          <span className="font-medium">Show</span>
          <select className="input" value={show} onChange={(e) => go(null, e.target.value as SimpleGroup)}>
            {(Object.keys(SHOW_LABEL) as SimpleGroup[]).map((g) => (
              <option key={g} value={g}>
                {SHOW_LABEL[g]} ({items.filter((i) => i.group === g).length})
              </option>
            ))}
          </select>
        </label>
        <label className="mt-2 flex flex-col gap-0.5">
          <span className="font-medium">Search</span>
          <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rule name or key" />
        </label>
        {show === 'exclude' ? (
          // Owner, 27 Nov 2026: grouped by the AI's reason, each with its count and a tick for the sure ones; "AI is unsure"
          // suggestions are never ticked by a group tick.
          <div className="mt-2 space-y-3" data-exclude-groups>
            {EXCLUDE_GROUPS.map((g) => {
              const rows = list.filter((i) => groupOf(i) === g.key);
              if (!rows.length) return null;
              const sure = rows.filter((i) => !i.ai?.unsure);
              return (
                <section key={g.key} data-exclude-group={g.key}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold">
                      {g.label} ({rows.length})
                    </h3>
                    <button type="button" className="text-link text-xs hover:underline disabled:opacity-50" disabled={!sure.length} onClick={() => setPicked((s) => new Set([...s, ...sure.map((i) => i.ruleId)]))}>
                      Tick the {sure.length} the AI is sure of
                    </button>
                  </div>
                  <ul className="mt-1 space-y-1" data-rule-list>
                    {rows.map((i) => renderRow(i))}
                  </ul>
                </section>
              );
            })}
            {!list.length && <p className="text-fg-muted">Nothing here.</p>}
          </div>
        ) : (
          <>
            <ul className="mt-2 space-y-1" data-rule-list>
              {paged.items.map((i) => renderRow(i))}
              {!list.length && <li className="text-fg-muted">Nothing here.</li>}
            </ul>
            <ClientPager paged={paged} noun="rules" singular="rule" />
          </>
        )}
        {show === 'exclude' && (
          <div className="mt-2 rounded border border-line p-2" data-exclude-picked>
            <p className="text-xs text-fg-muted">Tick the rules you agree should go, then “Exclude selected”. Each reason starts as the AI’s; change any before you confirm. “Keep” puts a rule back in your list.</p>
            <button type="button" className="text-link text-xs hover:underline" onClick={() => setPicked(new Set(list.map((i) => i.ruleId)))}>
              Tick all {list.length}
            </button>
            {!confirming ? (
              <button type="button" className="btn btn-secondary mt-1 block disabled:opacity-50" disabled={!picked.size || busy} onClick={() => setConfirming(true)}>
                Exclude selected ({picked.size})
              </button>
            ) : (
              <div className="mt-2 space-y-1" role="group" aria-label="Confirm the exclusions" data-exclude-confirm>
                <p className="font-medium">Exclude {picked.size} rule{picked.size === 1 ? '' : 's'}? You decide; the AI only suggested.</p>
                {items.filter((i) => picked.has(i.ruleId)).map((i) => (
                  <label key={i.ruleId} className="flex flex-col gap-0.5 text-xs">
                    <span className="font-mono">{i.ruleKey}</span>
                    <input className="input" value={reasonFor(i)} onChange={(e) => setReasons((r) => ({ ...r, [i.ruleId]: e.target.value }))} aria-label={`Reason for ${i.ruleKey}`} />
                  </label>
                ))}
                <div className="flex gap-2">
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirming(false)}>
                    Cancel
                  </button>
                  <button type="button" className="btn btn-primary disabled:opacity-50" disabled={busy} onClick={() => void excludePicked()}>
                    Exclude {picked.size} rule{picked.size === 1 ? '' : 's'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        <p className="mt-2 text-xs text-fg-muted">Rules the AI thinks don’t belong (AML, business customers, duplicates) are in “AI suggests exclude”. Open it, tick them, and exclude them together with one reason.</p>
      </aside>

      <section className="card p-4" aria-label="This rule" data-simple-rule data-ready-state={waitingPrep ? 'preparing' : 'ready'}>
        {!rule ? (
          <div data-all-done>
            {msg && (
              <p role={msg.kind === 'error' ? 'alert' : 'status'} className={`mb-2 text-sm ${msg.kind === 'error' ? 'text-error' : 'text-success'}`}>
                {msg.text}
              </p>
            )}
            <p className="font-semibold">All done in this list.</p>
            <p className="text-fg-muted">Nothing left in “{SHOW_LABEL[show]}”. Choose another list on the left, or finish:</p>
            <p className="mt-2 flex flex-wrap gap-3 text-sm">
              <Link className="text-link hover:underline" href={`/projects/${projectId}/policy#review-queue`}>
                Confirm all ready
              </Link>
              <Link className="text-link hover:underline" href={`/projects/${projectId}/policy`}>
                Export the policy library (C1)
              </Link>
            </p>
          </div>
        ) : (
          <>
            <p className="text-xs text-fg-muted">
              {rule.citations[0] ? `${rule.citations[0].document}` : 'No source yet'} · <span className="font-mono">{rule.ruleKey}</span>
              {pos >= 0 && ` · Rule ${pos + 1} of ${list.length}`}
            </p>
            <h2 className="mt-1 text-xl font-semibold">{rule.body.title}</h2>
            {waitingPrep && <p className="text-xs text-fg-muted" role="status">Finding the document’s words and filling in what the system can…</p>}
            <h3 className="mt-3 font-semibold">What the document says</h3>
            <div className="mt-1 space-y-1 rounded border-l-4 border-l-line bg-bg p-3 text-[15px]" data-source>
              {rule.citations.length === 0 && <p className="text-warning">No words from the document were found for this rule. “✓ Correct, approve” records each line as confirmed by you.</p>}
              {rule.citations.map((c) => (
                <p key={c.id}>
                  <mark className={`rounded px-0.5 text-fg ${MARK[quoteColour(c.fieldPath)]}`}>{c.quote}</mark> {c.resolution === 'RESOLVED' ? <span className="text-xs text-success">✓</span> : <span className="text-xs text-warning">⚠ not in the document word for word</span>}
                </p>
              ))}
            </div>
            <h3 className="mt-3 font-semibold">
              What the AI understood <span className="text-xs font-normal text-fg-muted">(the coloured words above are where each line comes from)</span>
            </h3>
            <div className="mt-1 grid gap-1.5" data-understood>
              {understood(rule).map((u) => (
                <div key={u.label} className={`grid grid-cols-[110px_1fr] gap-2 rounded border-l-4 bg-bg p-2 ${LINE[u.colour]}`}>
                  <b>{u.label}</b>
                  <span>
                    {u.text}{' '}
                    <span className="ml-1 rounded bg-bg px-1 text-xs text-fg-muted ring-1 ring-line" data-basis={lineBasis(rule, u.label)}>
                      {BASIS_TAG[lineBasis(rule, u.label)]}
                    </span>
                    {u.checkedAs && (
                      <span className="mt-0.5 block text-xs text-fg-muted" data-checked-as>
                        Checked as: <b className="font-medium text-fg">{u.checkedAs}</b>
                      </span>
                    )}
                  </span>
                </div>
              ))}
            </div>
            {questions.map((qq) => (
              <div key={qq} className="mt-3 rounded bg-warning/10 p-3" data-question>
                <b>Question for you:</b> {qq}
                <AnswerBox projectId={projectId} ruleId={rule.ruleId} contentHash={rule.contentHash} question={qq} answers={rule.answers ?? []} aids={aids} />
              </div>
            ))}
            <div className="mt-4 flex flex-wrap gap-2">
              <span className="inline-flex flex-col">
                <button type="button" className="btn btn-primary disabled:opacity-50" disabled={!!blockers.length || busy || waitingPrep} onClick={() => void approve()} data-approve>
                  ✓ Correct, approve
                </button>
                <span className="mt-0.5 max-w-[16rem] text-xs text-fg-muted">This is the correct interpretation, and it applies when shown above.</span>
              </span>
              <button type="button" className="btn btn-secondary" onClick={() => setPanel(panel === 'change' ? null : 'change')} aria-expanded={panel === 'change'} disabled={waitingPrep}>
                ✎ Change something
              </button>
              <button type="button" className="btn btn-secondary text-error" onClick={() => setPanel(panel === 'exclude' ? null : 'exclude')} aria-expanded={panel === 'exclude'} disabled={rule.state === 'EXCLUDED' || rule.state === 'REVIEWED' || waitingPrep}>
                ✕ Exclude
              </button>
              <span className="ml-auto inline-flex gap-1">
                <button type="button" className="btn btn-secondary" onClick={() => goNext({ back: true })} disabled={pos <= 0} data-prev>
                  ← Previous rule
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => goNext()} disabled={list.length < 2} data-next>
                  Next rule →
                </button>
              </span>
            </div>
            <p className="mt-1 text-xs text-fg-muted" data-keys>Keys: A approve · C change · X exclude · N next · P previous</p>
            {(rule.state === 'DRAFT' || rule.state === 'NEEDS_DEFINITION') && <QuickFixes projectId={projectId} rule={rule} />}
            {rule.state === 'EXCLUDED' && (
              <div className="mt-3 flex flex-wrap items-center gap-2 rounded border border-warning p-3 text-sm" data-bring-back>
                <input className="input !w-72 !py-0.5 text-xs" aria-label="Why bring it back" placeholder="For example: it does apply to account opening" value={detail} onChange={(e) => setDetail(e.target.value)} />
                <button type="button" className="btn btn-secondary !py-0.5 text-xs disabled:opacity-50" disabled={busy || !detail.trim()} onClick={() => void bringBack()}>
                  Bring it back for review
                </button>
              </div>
            )}
            {!blockers.length && (rule.state === 'DRAFT' || rule.state === 'NEEDS_DEFINITION') && (
              <p className="mt-2 text-sm text-success" data-ready>
                ✓ Ready to approve: nothing left to fix.
              </p>
            )}
            {blockers.length > 0 && (
              <div className="mt-2 text-sm text-warning" data-blockers>
                <p className="font-medium">Before you can approve:</p>
                <ul className="list-disc pl-5">
                  {blockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>
            )}
            {panel === 'change' && (
              <div className="mt-3 rounded border border-dashed border-line p-3" data-change-panel>
                <p className="font-medium">Tell us what’s wrong, in your own words</p>
                <p className="text-xs text-fg-muted">For example: “It also applies to online applications, not only in branch.” Your words are saved as you type them; the AI shows the change before anything is saved.</p>
                <AnswerBox projectId={projectId} ruleId={rule.ruleId} contentHash={rule.contentHash} question={CHANGE_QUESTION} answers={rule.answers ?? []} aids={aids} />
              </div>
            )}
            {panel === 'exclude' && (
              <div className="mt-3 rounded border border-dashed border-line p-3" data-exclude-panel>
                <label className="flex flex-col gap-0.5">
                  <span className="font-medium">Why doesn’t this rule belong?</span>
                  <select
                    className="input"
                    value={reason}
                    onChange={(e) => {
                      setReason(e.target.value);
                      setMsg(null);
                    }}
                  >
                    {EXCLUDE_REASONS.map((r) => (
                      <option key={r} value={r}>
                        {r === 'Duplicate of another rule' ? 'Duplicate of another rule…' : r === 'Other' ? 'Other (type a reason)' : r}
                      </option>
                    ))}
                  </select>
                </label>
                {reason === 'Other' && (
                  <label className="mt-2 flex flex-col gap-0.5">
                    <span className="font-medium">
                      Your reason <span className="text-error">*</span>
                    </span>
                    <input className="input" required value={detail} onChange={(e) => setDetail(e.target.value)} placeholder="Not relevant to retail onboarding" />
                  </label>
                )}
                {reason === 'Duplicate of another rule' && (
                  <div className="mt-2 flex flex-col gap-1" data-dup-picker>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-medium">Find the rule it duplicates</span>
                      <input className="input" value={dupQ} onChange={(e) => setDupQ(e.target.value)} placeholder="Rule key or title, for example HUMAN-FINAL-DECISION" />
                    </label>
                    <label className="flex flex-col gap-0.5">
                      <span className="font-medium">
                        Rule it duplicates <span className="text-error">*</span>
                      </span>
                      <select className="input" size={6} value={dupOf} onChange={(e) => setDupOf(e.target.value)}>
                        {items
                          .filter((i) => i.ruleId !== rule.ruleId && i.group !== 'excluded' && matchesQuery([i.ruleKey, i.title], dupQ))
                          .slice(0, 50)
                          .map((i) => (
                            <option key={i.ruleId} value={i.ruleKey}>
                              {i.ruleKey} — {i.title}
                              {i.group === 'approved' ? ' (approved)' : ''}
                            </option>
                          ))}
                      </select>
                    </label>
                  </div>
                )}
                <button type="button" className="btn btn-primary mt-2 disabled:opacity-50" disabled={busy || waitingPrep} onClick={() => void exclude()}>
                  Exclude this rule
                </button>
                <p className="mt-1 text-xs text-fg-muted">You can bring it back at any time. Nothing is deleted.</p>
              </div>
            )}
            {msg && (
              <p role={msg.kind === 'error' ? 'alert' : 'status'} className={`mt-2 text-sm ${msg.kind === 'error' ? 'text-error' : 'text-success'}`}>
                {msg.text}
              </p>
            )}
            {(rule.checkFixes ?? []).length > 0 && (
              <div className="mt-3 rounded border border-success/40 bg-success/5 p-2 text-sm" data-check-fixes>
                <p className="font-medium">Fixed for you by the rule check</p>
                <p className="text-xs text-fg-muted">The system corrected these before you saw the rule. They are already in the rule above; nothing for you to do.</p>
                <ul className="mt-1 list-disc pl-5">
                  {(rule.checkFixes ?? []).map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
            )}
            {doneForYou(rule).length > 0 && (
              <p className="mt-3 text-xs text-fg-muted" data-done>
                Done for you:{' '}
                {doneForYou(rule).map((x) => (
                  <span key={x} className="mr-2">
                    {x}
                  </span>
                ))}
              </p>
            )}
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-link">Advanced: every field and the source details</summary>
              <p className="mt-1 text-fg-muted">
                The full rule page (library details, the condition, every quote) is still here for admins:{' '}
                <Link className="text-link hover:underline" href={`/projects/${projectId}/policy/rules/${rule.ruleId}?from=${encodeURIComponent(`${path}?${params.toString()}`)}`} data-full-rule-page>
                  open the full rule page
                </Link>
                .
              </p>
            </details>
            <p className="mt-2 text-xs text-fg-muted">
              <a className="text-link hover:underline" href={`/api/v1/projects/${projectId}/policy/clarifications?format=json`} download data-clarifications-link>
                Download the expert clarifications
              </a>{' '}
              (every “Change something” and answer on this project, word for word, with who and when)
            </p>
          </>
        )}
      </section>

      <aside className="card p-4 text-sm" aria-label="Help for this screen" data-simple-help>
        <h2 className="font-semibold">Help</h2>
        <p className="mt-1"><b className="block">What am I doing?</b>For each rule, check that the AI read the bank’s document correctly. You are the expert: you only judge. The system does the linking and the checks.</p>
        <p className="mt-2"><b className="block">✓ Correct, approve</b>The coloured lines match the document. Example: “Applies to: non-US citizens” matches the blue words in the source. The checks run again when you approve.</p>
        <p className="mt-2"><b className="block">✎ Change something</b>Something is wrong or missing. Say it as you would tell a colleague. The AI shows the change; you accept it. Example: “It also applies to online applications.”</p>
        <p className="mt-2"><b className="block">✕ Exclude</b>The rule doesn’t belong in onboarding. Example: “Report blocked property to OFAC within 10 days” is AML work after opening.</p>
        <p className="mt-2"><b className="block">A yellow question</b>The document doesn’t say. Answer from your experience; your answer is saved word for word under your name. Example: “Mobile licences are fine for branch and online.”</p>
        <p className="mt-2"><b className="block">Always applies</b>The rule covers every application, so there is no “when”. Example: “A human makes the final decision.”</p>
        <p className="mt-2 border-t border-line pt-2 text-xs text-fg-muted">“✓ Correct, approve” is your confirmation: a line with no words from the document is recorded as confirmed by you. The AI never approves anything. Keys: A approve, C change, X exclude, N next, P previous.</p>
      </aside>
    </div>
  );
}
