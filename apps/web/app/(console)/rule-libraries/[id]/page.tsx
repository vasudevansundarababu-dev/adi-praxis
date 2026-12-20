import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { LibraryScreen, type LibraryView } from '@/components/policy/library-screen';
import { RuleLibraryHeader, type RuleLibraryEntry } from '@/components/policy/rule-libraries';
import { apiGet, getCurrentUser } from '@/lib/api';

export const metadata: Metadata = { title: 'Rule library' };

/**
 * One rule library under Admin (owner, 20 Dec 2026): import a library file (its rules arrive as drafts), read each rule
 * with its requirement, approve all or one, exclude with a reason, and publish revisions. Admins act; PMs read.
 */
export default async function RuleLibraryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [{ data }, me] = await Promise.all([apiGet<{ library: RuleLibraryEntry; view: LibraryView }>(`/rule-libraries/${id}`), getCurrentUser()]);
  if (!data) notFound();
  return <section className="grid gap-4">
    <p className="text-sm"><Link className="underline" href="/rule-libraries">← Rule libraries</Link></p>
    <h1 className="font-display text-2xl font-semibold">{data.library.name}</h1>
    <RuleLibraryHeader library={data.library} />
    <LibraryScreen projectId="" libraryId={id} view={data.view} isAdmin={me?.roles.includes('ADMIN') ?? false} />
  </section>;
}
