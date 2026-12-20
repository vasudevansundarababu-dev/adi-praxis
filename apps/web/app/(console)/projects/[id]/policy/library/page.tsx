import type { ProjectDto } from '@praxis/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Message } from '@praxis/screen-parts';
import { LibraryScreen, type LibraryView } from '@/components/policy/library-screen';
import { apiGet, getCurrentUser } from '@/lib/api';

export const metadata: Metadata = { title: 'Rule library' };

/**
 * 20 Dec 2026: the project's rule library in Authoring (owner, 19 Dec: rules belong to Authoring). The Admin imports a
 * library file (its rules arrive as drafts), reads each rule with its requirement, approves, excludes with a reason,
 * and publishes. A project's Setup names a library; it never copies or changes it.
 */
export default async function ProjectLibraryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { data: project } = await apiGet<ProjectDto>(`/projects/${id}`);
  if (!project) notFound();
  const [view, me] = await Promise.all([apiGet<LibraryView & { movedTo?: { id: string; name: string; by: string; at: string } | null }>(`/projects/${id}/policy/library`), getCurrentUser()]);
  const moved = view.data?.movedTo ?? null;
  return <section className="grid gap-4">
    <p className="text-sm"><Link className="underline" href={`/projects/${id}?tab=setup`}>← {project.name}</Link></p>
    <h1 className="font-display text-2xl font-semibold">Rule library</h1>
    {/* 20 Dec 2026: a library moved into Admin → Rule libraries is read here and changed there. */}
    {moved && <Message kind="information" title={`This library moved to the rule library "${moved.name}" (by ${moved.by}, ${new Date(moved.at).toLocaleString()}). It is read-only here.`}>
      <Link className="underline" href={`/rule-libraries/${moved.id}`}>Open {moved.name}</Link>
    </Message>}
    <LibraryScreen projectId={id} view={view.data ?? null} isAdmin={!moved && (me?.roles.includes('ADMIN') ?? false)} />
  </section>;
}
