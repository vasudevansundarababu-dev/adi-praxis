'use client';

import { KYC_SECTIONS, type TaskCheck } from '@praxis/shared';
import { useState, useEffect } from 'react';
import { Req, RequiredNote } from '@/components/required';
import type { CheckResult } from '@/lib/work-types';

const sectionTitle = (id: string) => KYC_SECTIONS.find((s) => s.id === id)?.title ?? id;
/** How a failing check's section is named: the form's own title (sections by kind), else S1–S8 with its title. */
export const checkSectionLabel = (section: string, titles?: Record<string, string>) => titles?.[section] ?? `${section} ${sectionTitle(section)}`;

/**
 * D-164: why "Run checks" failed, in the service's own words when it gave a reason (a named error such as a rate
 * limit); an unexpected failure (INTERNAL, whose message says nothing) keeps the plain retry. Pure.
 */
export const checkErrorMessage = (body: unknown) => {
  const b = body && typeof body === 'object' ? (body as { error?: unknown; message?: unknown }) : {};
  return b.error !== 'INTERNAL' && typeof b.message === 'string' && b.message.trim() ? b.message : 'Could not run the checks. Try again.';
};

/** D-164: the note shown when the duplicate check could not run (the other checks did; submitting waits for it). */
export function SimilarityUnavailable({ message }: { message: string }) {
  return (
    <p role="status" className="rounded-md border border-warning p-3 text-sm" data-similarity-unavailable>
      {message}
    </p>
  );
}

/**
 * W06 — runs every automated check, shows the closest existing tasks (briefs only) and any likely-real data, and
 * submits after the synthetic-data declaration. Submission is blocked by any failing check or unexplained flag.
 */
/**
 * E-027 §2 (D-170): `layout: 'bar'` puts Run checks and Submit in one row at the top of the tabbed task screen;
 * `blocked` keeps Submit off with its reason (a tab not complete); `onResult` gives each Run checks' result to the tabs.
 */
export function SubmitPanel(props: { taskId: string; flush: () => Promise<boolean>; revision: () => number; onSubmitted: () => void; onGoTo?: (section: string) => void; sectionTitles?: Record<string, string>; declaration?: string; submitLabel?: string; authorship?: string; layout?: 'panel' | 'bar'; blocked?: string; onResult?: (r: CheckResult) => void }) {
  const [humanOnly,setHumanOnly]=useState(false),[questions,setQuestions]=useState<string[]>([]),[resolutions,setResolutions]=useState<Record<string,string>>({});
  useEffect(()=>{void fetch(`/api/v1/me/tasks/${props.taskId}/conversation`).then(r=>r.ok?r.json():null).then(v=>{setHumanOnly(!!v?.state?.humanOnly);setQuestions(v?.state?.unresolved??[]);}).catch(()=>{});},[props.taskId]);
  const [result, setResult] = useState<CheckResult | null>(null);
  const [explanations, setExplanations] = useState<Record<string, string>>({});
  const [declared, setDeclared] = useState(false);
  const [authored, setAuthored] = useState(false);
  const signed = declared && (!props.authorship || authored);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    setPending(true);
    setError(null);
    if (!await props.flush()) { setPending(false);setError('Save your changes before running checks.');return; }
    const res = await fetch(`/api/v1/me/tasks/${props.taskId}/check`, { method: 'POST' });
    setPending(false);
    if (!res.ok) return setError(checkErrorMessage(await res.json().catch(() => null)));
    const r = (await res.json()) as CheckResult;
    setResult(r);
    props.onResult?.(r);
  }
  async function submit() {
    setPending(true);
    setError(null);
    if (!(await props.flush())) {
      setPending(false);
      return setError('Your latest changes could not be saved yet, so nothing was submitted.');
    }
    if (humanOnly) {
      const review=await fetch(`/api/v1/me/tasks/${props.taskId}/conversation/review`,{method:'POST',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:JSON.stringify({expectedRevision:props.revision(),ownWork:true,noExternalLlm:true,authorisedSources:true,resolutions:questions.map(question=>({question,answer:resolutions[question]??''}))})});
      if(!review.ok){const problem=await review.json().catch(()=>null);setPending(false);setError(problem?.message??'Resolve authorship and reconciliation checks first.');return;}
    }
    const res = await fetch(`/api/v1/me/tasks/${props.taskId}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() },
      body: JSON.stringify({ expectedRevision: props.revision(), syntheticDeclaration: true, flagExplanations: Object.fromEntries(Object.entries(explanations).filter(([, v]) => v.trim())) }),
    });
    const body = await res.json().catch(() => null);
    setPending(false);
    if (res.ok) return props.onSubmitted();
    if (body?.error === 'CHECKS_FAILED') {
      const r: CheckResult = { checks: body.details.checks, flags: body.details.flags, similar: result?.similar ?? [] };
      setResult(r);
      props.onResult?.(r);
    }
    setError(body?.message ?? 'Could not submit.');
  }

  const failing = (result?.checks ?? []).filter((c) => !c.ok && c.severity !== 'warning');
  const warnings = (result?.checks ?? []).filter((c) => !c.ok && c.severity === 'warning');
  const unexplained = (result?.flags ?? []).filter((f) => !explanations[f.id]?.trim());
  const bySection = failing.reduce<Record<string, TaskCheck[]>>((m, c) => ({ ...m, [c.section]: [...(m[c.section] ?? []), c] }), {});

  const bar = props.layout === 'bar';
  const runButton = (
    <button type="button" disabled={pending} onClick={check} className="btn btn-secondary disabled:opacity-60">
      {pending ? 'Checking…' : 'Run checks'}
    </button>
  );
  const submitButton = (
    <button type="button" disabled={pending || !signed || !result || failing.length > 0 || unexplained.length > 0 || !!props.blocked} onClick={submit} className="btn btn-primary disabled:opacity-50">
      {props.submitLabel ?? 'Submit for review'}
    </button>
  );
  const hint = props.blocked ? (
    <p className="text-sm text-fg-muted" data-submit-blocked>
      {props.blocked}
    </p>
  ) : !result ? (
    <p className="text-sm text-fg-muted">Run the checks first.</p>
  ) : null;

  return (
    <section aria-labelledby="w06-h" className={bar ? 'space-y-2 rounded-md border border-line p-3' : 'space-y-4'} data-task-actions={bar ? '' : undefined}>
      <h2 id="w06-h" className={bar ? 'sr-only' : 'text-lg font-semibold'}>Check and submit</h2>
      {!bar && <RequiredNote />}
      {bar && (
        <div className="flex flex-wrap items-center gap-2">
          {runButton}
          {submitButton}
          {hint}
        </div>
      )}
      {humanOnly&&<p className="text-sm">By submitting, I confirm this revision is my work: I wrote it, or I read, changed where needed and accepted every suggested text in it; I didn’t paste answers from outside tools; and all sources are authorised. Similarity signals require human review and do not prove authorship.</p>}
      {humanOnly&&<div className="space-y-3">{questions.map(q=><label key={q} className="block text-sm">{q}<textarea value={resolutions[q]??''} onChange={e=>setResolutions(r=>({...r,[q]:e.target.value}))} className="mt-1 w-full rounded border border-line bg-surface p-2" placeholder="Explain how the saved task resolves this question…"/></label>)}<button type="button" disabled={pending||!signed} className="rounded border border-line p-2 disabled:opacity-50" onClick={async()=>{setPending(true);setError(null);if(!await props.flush()){setPending(false);setError('Save changes first.');return;}const r=await fetch(`/api/v1/me/tasks/${props.taskId}/conversation/review`,{method:'POST',headers:{'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:JSON.stringify({expectedRevision:props.revision(),ownWork:true,noExternalLlm:true,authorisedSources:true,resolutions:questions.map(question=>({question,answer:resolutions[question]??''}))})});setPending(false);if(!r.ok){const b=await r.json().catch(()=>null);setError(b?.message??'Resolve questions first.');}else{setQuestions([]);setResult(null);}}}>Confirm authorship and reconciliation</button></div>}
      {!bar && runButton}
      {result && (
        <div aria-live="polite" className="space-y-4">
          {failing.length === 0 ? (
            <p className="text-success">All automated checks pass.</p>
          ) : (
            <div role="alert" className="rounded-md border border-error p-3">
              <p className="font-medium">{failing.length} check(s) need attention</p>
              {Object.entries(bySection).map(([section, list]) => (
                <div key={section} className="mt-2">
                  {props.onGoTo ? (
                    <button type="button" onClick={() => props.onGoTo!(section)} className="text-link underline">
                      {checkSectionLabel(section, props.sectionTitles)}
                    </button>
                  ) : (
                    <p className="font-medium">{props.sectionTitles?.[section] ?? section}</p>
                  )}
                  <ul className="list-disc pl-5 text-sm">
                    {list.map((c) => (
                      <li key={c.id}>{c.message}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
          {warnings.length > 0 && (
            <ul className="list-disc pl-5 text-sm text-warning">
              {warnings.map((c) => (
                <li key={c.id}>{c.message}</li>
              ))}
            </ul>
          )}
          {result.flags.length > 0 && (
            <div className="rounded-md border border-warning p-3 text-sm">
              <p className="font-medium">Possible real data</p>
              <p className="text-fg-muted">Replace these with synthetic values (use the generator), or explain why they are not real. The Validator sees your explanation.</p>
              <ul className="mt-2 space-y-2">
                {result.flags.map((f) => (
                  <li key={f.id}>
                    <span className="font-mono">{f.excerpt}</span> <span className="text-fg-muted">({f.kind.toLowerCase().replace(/_/g, ' ')} in {f.path})</span>
                    <Req />
                    <label className="mt-1 block">
                      <span className="sr-only">Explanation for {f.excerpt}</span>
                      <input aria-required="true" value={explanations[f.id] ?? ''} onChange={(e) => setExplanations({ ...explanations, [f.id]: e.target.value })} placeholder="Why this is not real data" className="w-full rounded-md border border-line bg-surface px-2 py-1" />
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {result.similarityUnavailable && <SimilarityUnavailable message={result.similarityUnavailable} />}
          {result.similar.length > 0 && (
            <div className="text-sm">
              <p className="font-medium">Closest existing tasks</p>
              <p className="text-fg-muted">Make your case clearly different from these.</p>
              <ul className="mt-1 space-y-1">
                {result.similar.map((m, i) => (
                  <li key={i} className={m.flagged ? 'text-warning' : ''}>
                    {Math.round(m.score * 100)}% similar{m.flagged ? ' (likely duplicate)' : ''}: {m.brief ?? 'another task'}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" aria-required="true" checked={declared} onChange={(e) => setDeclared(e.target.checked)} className="mt-1" />
        <span>
          {humanOnly ? 'This revision is my work; I wrote it or accepted every suggested text in it after reading it; I didn’t paste answers from outside tools; all sources are authorised and the case contains no real personal or confidential data.' : props.declaration ?? 'I won’t use real customer, employer or account information.'}
          <Req />
        </span>
      </label>
      {props.authorship && (
        <label className="flex items-start gap-2 text-sm" data-authorship-declaration>
          <input type="checkbox" aria-required="true" checked={authored} onChange={(e) => setAuthored(e.target.checked)} className="mt-1" />
          <span>
            {props.authorship}
            <Req />
          </span>
        </label>
      )}
      {!bar && submitButton}
      {!bar && hint}
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
    </section>
  );
}
