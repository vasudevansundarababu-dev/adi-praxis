import type { Metadata } from 'next';
import { pageTitle } from '@/lib/brand';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { CalibrationLabelling, type CalibrationView } from '@/components/forge/calibration';
import { api, getMe } from '@/lib/api';

export const metadata: Metadata = { title: { absolute: pageTitle('Label narratives') } };

/** M4: one set of narratives to label, one at a time, blind. */
export default async function CalibrationBatchPage({ params }: { params: Promise<{ batchId: string }> }) {
  const { batchId } = await params;
  if (!(await getMe())) redirect(`/sign-in?returnTo=${encodeURIComponent(`/calibration/${batchId}`)}`);
  const { data } = await api<CalibrationView>(`/me/calibration/${batchId}`);
  if (!data) notFound();
  return (
    <div className="space-y-4">
      <Link href="/calibration" className="text-sm text-link hover:underline">All labelling work</Link>
      <h1 className="text-2xl font-bold tracking-tight">{data.title}</h1>
      <CalibrationLabelling initial={data} />
    </div>
  );
}
