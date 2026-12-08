'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { call } from '@/lib/client';

type Judgment = { decision: string; rationale: string; evidence_refs: string[] };
type Comparison = { state: 'matched' | 'disputed' | 'pending_truth'; computed_decision?: string };
type ReviewCase = { id: string; case_id: string; evidence_refs: string[]; answer: Judgment | null; comparison?: Comparison };
export type TruthSpotBatch = {
  id: string;
  mode: 'blind_truth';
  projectName: string;
  state: 'open' | 'submitted' | 'pending_truth';
  matched: number;
  compared: number;
  items: ReviewCase[];
};

export function TruthSpotReview({ batch }: { batch: TruthSpotBatch }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [answers, setAnswers] = useState(() => new Set(batch.items.filter((item) => item.answer).map((item) => item.id)));
  const [changed, setChanged] = useState(() => new Set<string>());
  const [error, setError] = useState<string | null>(null);
  const path = `/me/edge-outcomes/${batch.id}`;
  const open = batch.state === 'open';

  async function save(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    const result = await call('PUT', `${path}/items/${id}`, {
      mode: 'blind_truth',
      decision: String(fields.get('decision') ?? '').trim(),
      rationale: String(fields.get('rationale') ?? '').trim(),
      evidence_refs: fields.getAll('evidence').map(String),
    });
    setBusy(false);
    if (!result.ok) return setError(result.error ?? 'The judgment could not be saved.');
    setAnswers((previous) => new Set(previous).add(id));
    setChanged((previous) => new Set([...previous].filter((item) => item !== id)));
  }

  async function submit() {
    setBusy(true);
    setError(null);
    const result = await call('POST', `${path}/submit`, {});
    setBusy(false);
    if (!result.ok) return setError(result.error ?? 'The spot review could not be submitted.');
    router.refresh();
  }

  return (
    <section className="card space-y-3 p-4" aria-labelledby={`spot-${batch.id}`}>
      <h2 id={`spot-${batch.id}`} className="text-lg font-semibold">{batch.projectName} · Truth spot review</h2>
      {open
        ? <p className="text-sm">Record your own judgment from the case evidence. Save every case before submitting for comparison.</p>
        : <p role="status" className="text-sm">Judgments submitted. {batch.compared ? `${batch.matched} of ${batch.compared} matched computed truth.` : 'No computed comparisons yet.'}</p>}
      {batch.items.map((item) => (
        <article key={item.id} className="space-y-2 rounded border border-line p-3">
          <h3 className="font-medium">Case {item.case_id}</h3>
          {open ? (
            <form className="space-y-2" onSubmit={(event) => save(event, item.id)} onChange={() => setChanged((previous) => new Set(previous).add(item.id))}>
              <label className="block text-sm">Decision<input className="input mt-1 block w-full" name="decision" required maxLength={250} defaultValue={item.answer?.decision} /></label>
              <label className="block text-sm">Rationale<textarea className="input mt-1 block w-full" name="rationale" required maxLength={3000} defaultValue={item.answer?.rationale} /></label>
              <fieldset className="space-y-1">
                <legend className="text-sm font-medium">Vetted evidence references</legend>
                {item.evidence_refs.map((ref) => (
                  <label key={ref} className="flex items-baseline gap-2 break-all text-sm">
                    <input type="checkbox" name="evidence" value={ref} defaultChecked={item.answer?.evidence_refs.includes(ref)} />{ref}
                  </label>
                ))}
              </fieldset>
              <button className="btn btn-secondary" type="submit" disabled={busy}>Save judgment</button>
              {answers.has(item.id) && !changed.has(item.id) && <span role="status" className="ml-2 text-sm">Saved</span>}
            </form>
          ) : (
            <dl className="space-y-1 text-sm">
              <div><dt className="inline font-medium">Your decision</dt> <dd className="inline">{item.answer?.decision ?? 'Unavailable'}</dd></div>
              {item.answer?.rationale && <div><dt className="inline font-medium">Rationale</dt> <dd className="inline">{item.answer.rationale}</dd></div>}
              <div><dt className="inline font-medium">Comparison</dt> <dd className="inline">
                {item.comparison?.state === 'disputed' ? 'Computed truth disputed' : item.comparison?.state === 'matched' ? 'Matched computed truth' : 'Waiting for computed truth'}
              </dd></div>
              {item.comparison?.computed_decision && <div><dt className="inline font-medium">Computed decision</dt> <dd className="inline">{item.comparison.computed_decision}</dd></div>}
            </dl>
          )}
        </article>
      ))}
      {open && <button className="btn btn-primary" type="button" disabled={busy || answers.size !== batch.items.length || changed.size > 0} onClick={submit}>Submit spot review</button>}
      {error && <p role="alert" className="text-sm text-error">{error}</p>}
    </section>
  );
}
