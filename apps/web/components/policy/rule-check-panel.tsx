'use client';

import { matchesQuery } from '@praxis/shared';
import { usePagedRows } from '@praxis/shared/ui/use-page';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { ClientPager } from '@/components/pager';
import { EmptyState, NoMatches, TableLoading, Toolbar } from '@/components/table/record-table';
import { ShortHash } from '@/components/hash';

export interface RuleCheckData {
  /** Null when the project has no fact catalog yet (D-144). */
  package: { id: string; version: number; sha256: string; publisher: string; catalog: string; catalogId: string; projectCatalog: string | null } | null;
  checked: number;
  willFix: { ruleId: string; ruleKey: string; title: string; fixes: string[] }[];
  pm: { ruleId: string; ruleKey: string; title: string; state: string; code: string; words: string; action: string }[];
  questions: { id: string; ruleIds: string[]; ruleKeys: string[]; code: string; question: string; choices: string[] }[];
}

/** The questions as one plain-text sheet the PM sends the expert in one sitting (one choice per question). */
export function questionSheet(qs: RuleCheckData['questions']): string {
  return qs
    .map((q, i) => [`${i + 1}. ${q.question}`, ...q.choices.map((c, j) => `   ${String.fromCharCode(97 + j)}) ${c}`)].join('\n'))
    .join('\n\n');
}

/**
 * E-012 §3.4 (owner, 28 Nov 2026), for the PM on the Review rules tab: the rule check over the project. Nothing here
 * blocks the expert: the system fixes the mechanical problems when a rule opens; the PM sees the fixes it can't make
 * with certainty; meaning problems are one batched question list, copied in one go for the expert.
 */
export function RuleCheckPanel({ projectId, initial }: { projectId: string; initial?: RuleCheckData | null }) {
  const [data, setData] = useState<RuleCheckData | null>(initial ?? null);
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState('');
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (initial) return;
    void fetch(`/api/v1/projects/${projectId}/policy/rule-check`, { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<RuleCheckData>) : Promise.reject(new Error(String(r.status)))))
      .then(setData)
      .catch(() => setFailed(true));
  }, [projectId, initial]);
  const pm = useMemo(() => (data?.pm ?? []).filter((p) => matchesQuery([p.ruleKey, p.title, p.words], q)), [data, q]);
  const pmPaged = usePagedRows(pm, { param: 'checkPage', resetKey: q });
  const qPaged = usePagedRows(data?.questions ?? [], { param: 'questionsPage' });
  const fixPaged = usePagedRows(data?.willFix ?? [], { param: 'fixesPage' });

  return (
    <section className="card mt-4 p-4" id="rule-check" aria-labelledby="rule-check-h" data-rule-check>
      <h2 id="rule-check-h" className="text-lg font-semibold">
        Rule check
      </h2>
      <p className="mt-1 text-sm text-fg-muted">
        Every rule is checked before the expert sees it, so the benchmark can use it: it has an in-force date, its “when it applies” uses facts the cases carry, and it reads as “applies when”. The
        system fixes what it can; nothing here stops the expert.
      </p>
      {failed && <p className="mt-2 text-sm text-error" role="alert">The rule check couldn’t be loaded. Reload the page to try again.</p>}
      {!data && !failed && <TableLoading what="the rule check" />}
      {data && (
        <>
          {data.package ? (
            <p className="mt-2 text-xs text-fg-muted" data-check-package>
              Checked {data.checked} rules against {data.package.catalog} (rule-check package v{data.package.version}, <ShortHash value={data.package.sha256} label="rule-check package SHA-256" />
              {data.package.publisher === 'authoring-copy' ? ', a copy kept here until Studio publishes it' : ''}
              {data.package.publisher === 'project' ? ', made from this project’s fact catalog: Studio has no check package for it yet, so no value is changed to a code' : ''}).
              {data.package.projectCatalog && data.package.projectCatalog !== data.package.catalogId && <span className="text-warning"> The project uses {data.package.projectCatalog}, a different fact catalog.</span>}
            </p>
          ) : (
            <p className="mt-2 text-xs text-warning" data-check-package="none">
              Checked {data.checked} rules without a fact catalog: the in-force date and library details are checked, but not “when it applies”. Load the fact catalog on the Facts tab.
            </p>
          )}

          <h3 className="mt-4 font-medium">Fixed by the system when the rule opens ({data.willFix.length})</h3>
          {data.willFix.length === 0 ? (
            <EmptyState>Nothing waiting: no draft has a problem the system can fix on its own.</EmptyState>
          ) : (
            <>
              <ul className="mt-1 space-y-1 text-sm" data-check-will-fix>
                {fixPaged.items.map((r) => (
                  <li key={r.ruleId}>
                    <span className="font-mono text-xs">{r.ruleKey}</span>: {r.fixes.join(' ')}
                  </li>
                ))}
              </ul>
              <ClientPager paged={fixPaged} noun="rules" singular="rule" />
            </>
          )}

          <h3 className="mt-4 font-medium">For the PM: fixes the system can’t make for certain ({data.pm.length})</h3>
          {data.pm.length === 0 ? (
            <EmptyState>Nothing for you to fix. Rules with problems the system can’t fix for certain are listed here.</EmptyState>
          ) : (
            <>
              {data.pm.length > 10 && (
                <Toolbar
                  search={
                    <label className="block text-sm">
                      <span className="sr-only">Search the PM list</span>
                      <input type="search" className="input w-72" placeholder="Search by rule or problem" value={q} onChange={(e) => setQ(e.target.value)} />
                    </label>
                  }
                />
              )}
              {pm.length === 0 ? (
                <NoMatches query={q} onClear={() => setQ('')} />
              ) : (
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full text-sm" data-check-pm>
                    <thead>
                      <tr className="text-left text-fg-muted">
                        <th className="py-1 pr-3">Rule</th>
                        <th className="py-1 pr-3">Problem</th>
                        <th className="py-1">What to do</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pmPaged.items.map((p) => (
                        <tr key={`${p.ruleId}-${p.code}-${p.words}`} className="border-t border-line align-top">
                          <td className="py-1 pr-3">
                            <Link className="font-mono text-xs text-link hover:underline" href={`/projects/${projectId}/policy/rules/${p.ruleId}`}>
                              {p.ruleKey}
                            </Link>
                            <div className="text-xs text-fg-muted">{p.title}</div>
                          </td>
                          <td className="py-1 pr-3">{p.words}</td>
                          <td className="py-1">{p.action}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <ClientPager paged={pmPaged} noun="items" singular="item" />
                </div>
              )}
            </>
          )}

          <h3 className="mt-4 font-medium">Questions for the expert ({data.questions.length})</h3>
          {data.questions.length === 0 ? (
            <EmptyState>No questions. Questions appear here when a rule’s meaning is unclear (for example a “when” that can never be true).</EmptyState>
          ) : (
            <>
              <p className="text-sm text-fg-muted">One list in plain language, one choice per question. Copy it and send it to the expert in one sitting; their answers are entered on each rule.</p>
              <button
                type="button"
                className="btn mt-2"
                data-copy-questions
                onClick={() => {
                  void navigator.clipboard?.writeText(questionSheet(data.questions)).then(() => setCopied(true));
                }}
              >
                {copied ? 'Copied' : `Copy all ${data.questions.length} questions`}
              </button>
              <ol className="mt-2 space-y-2 text-sm" data-check-questions>
                {qPaged.items.map((x) => (
                  <li key={x.id} data-question-id={x.id}>
                    <p>{x.question}</p>
                    <ul className="ml-5 list-[lower-alpha] text-fg-muted">
                      {x.choices.map((c) => (
                        <li key={c}>{c}</li>
                      ))}
                    </ul>
                    <p className="text-xs">
                      {x.ruleIds.map((id, i) => (
                        <Link key={id} className="mr-2 font-mono text-link hover:underline" href={`/projects/${projectId}/policy/rules/${id}`}>
                          {x.ruleKeys[i]}
                        </Link>
                      ))}
                    </p>
                  </li>
                ))}
              </ol>
              <ClientPager paged={qPaged} noun="questions" singular="question" />
            </>
          )}
        </>
      )}
    </section>
  );
}
