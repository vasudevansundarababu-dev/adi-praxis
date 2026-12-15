import type { Metadata } from 'next';
import { pageTitle } from '@/lib/brand';
import { redirect } from 'next/navigation';
import { CalibrationList, type CalibrationListItem } from '@/components/forge/calibration';
import { api, getMe } from '@/lib/api';

export const metadata: Metadata = { title: { absolute: pageTitle('Label narratives') } };

/** M4: narratives the RL Gym asked this SME to label, so its wording judge can be checked against a person. */
export default async function CalibrationPage() {
  if (!(await getMe())) redirect('/sign-in');
  const { data } = await api<{ items: CalibrationListItem[] }>('/me/calibration');
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">Label narratives</h1>
      <p className="max-w-3xl text-sm text-fg-muted">
        The benchmark checks written narratives with an AI judge. Your labels are how that judge is checked: it is used only once it agrees with you on every point.
      </p>
      {data ? <CalibrationList items={data.items} /> : <p className="card p-5 text-sm text-error">Your labelling work could not be loaded. Reload the page to try again.</p>}
    </div>
  );
}
