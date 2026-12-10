import type { Metadata } from 'next';
import { pageTitle } from '@praxis/shared/theme';
import { redirect } from 'next/navigation';
import { TruthSpotReview, type TruthSpotBatch } from '@/components/forge/truth-spot-review';
import { EdgeOutcomes, type MyOutcomeBatch } from '@/components/forge/edge-outcomes';
import { api, getMe } from '@/lib/api';

export const metadata: Metadata = { title: { absolute: pageTitle('Edge-case outcomes') } };

/** E-001 §6b: the edge-case variants a PM asked this SME to give expected outcomes for, in one batch. */
export default async function EdgeOutcomesPage() {
  if (!(await getMe())) redirect('/sign-in');
  const { data } = await api<{ items: (TruthSpotBatch | MyOutcomeBatch)[] }>('/me/edge-outcomes');
  const spot = data?.items.filter((batch): batch is TruthSpotBatch => 'mode' in batch && batch.mode === 'blind_truth') ?? [];
  const legacy = data?.items.filter((batch): batch is MyOutcomeBatch => !('mode' in batch && batch.mode === 'blind_truth')) ?? [];
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">Edge-case outcomes</h1>
      {spot.map((batch) => <TruthSpotReview key={batch.id} batch={batch} />)}
      {data && (legacy.length > 0 || !spot.length) && <EdgeOutcomes batches={legacy} />}
      {!data && <p className="card p-5 text-sm text-error">The batches could not be loaded. Reload the page to try again.</p>}
    </div>
  );
}
