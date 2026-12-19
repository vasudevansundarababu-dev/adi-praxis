import type { ProjectDto } from '@praxis/shared';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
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
  const [view, me] = await Promise.all([apiGet<LibraryView>(`/projects/${id}/policy/library`), getCurrentUser()]);
  return <section className="grid gap-4">
    <p className="text-sm"><Link className="underline" href={`/projects/${id}?tab=setup`}>← {project.name}</Link></p>
    <h1 className="font-display text-2xl font-semibold">Rule library</h1>
    <LibraryScreen projectId={id} view={view.data ?? null} isAdmin={me?.roles.includes('ADMIN') ?? false} />
  </section>;
}
