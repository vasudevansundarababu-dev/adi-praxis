export type SpotReviewState = {
  mode: 'blind_truth';
  batches: { id: string; state: string; matched: number; compared: number; items: { id: string; case_id: string }[] }[];
  disputes: { id: string; caseId: string; label: string }[];
  agreement: { matched: number; compared: number; rate: number | null };
};

export function SpotReviewPanel({ state }: { state: SpotReviewState }) {
  return (
    <section className="rounded-md border border-line p-4" aria-labelledby="truth-spot-reviews">
      <h2 id="truth-spot-reviews" className="text-lg font-semibold">Truth spot reviews</h2>
      <p className="text-sm">{state.agreement.rate == null ? 'Agreement pending' : `Agreement ${Math.round(state.agreement.rate * 100)}% (${state.agreement.matched}/${state.agreement.compared})`}</p>
      {!state.batches.length && <p className="mt-2 text-sm text-fg-muted">No blind spot reviews yet.</p>}
      {!!state.batches.length && (
        <ul className="mt-2 list-disc pl-5 text-sm">
          {state.batches.map((batch) => <li key={batch.id}>{batch.items.length} cases · {batch.state === 'open' ? 'Waiting for SME' : batch.state === 'pending_truth' ? 'Waiting for verified computed truth' : 'Submitted'}</li>)}
        </ul>
      )}
      {!!state.disputes.length && (
        <ul className="mt-2 list-disc pl-5 text-sm">
          {state.disputes.map((dispute) => <li key={dispute.id}>{dispute.caseId} · Computed truth dispute</li>)}
        </ul>
      )}
    </section>
  );
}
