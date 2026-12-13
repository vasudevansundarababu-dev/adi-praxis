import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Message } from '@praxis/screen-parts';
import { ScreenApproval, type ScreenView } from '@/components/templates/v4-screens';
import { apiGet, getCurrentUser } from '@/lib/api';
import { knownTemplateId } from '@/lib/archived-sme-resources';

const screens = [
  { id: 'sme_task', label: 'SME task screen' },
  { id: 'project_setup', label: 'Project Setup' },
] as const;

export default async function ScreensPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ screen?: string }>;
}) {
  const { id } = await params;
  if (!knownTemplateId.test(id) || !(await getCurrentUser())?.roles.includes('ADMIN')) notFound();
  const selected = (await searchParams).screen === 'project_setup' ? screens[1] : screens[0];
  const { data, status } = await apiGet<ScreenView>(`/templates/${id}/screens/${selected.id}`);
  if (status === 404) notFound();
  return (
    <div className="grid gap-4">
      <Link href={`/templates/${id}`} className="text-sm text-link">← Template</Link>
      <h1 className="text-2xl font-semibold">Screens</h1>
      <nav aria-label="Screens" className="flex flex-wrap gap-2">
        {screens.map((screen) => (
          <Link key={screen.id} aria-current={screen.id === selected.id ? 'page' : undefined}
            className="btn btn-secondary" href={`?screen=${screen.id}`}>{screen.label}</Link>
        ))}
      </nav>
      <h2 className="text-lg font-semibold">{selected.label}</h2>
      {data
        ? <ScreenApproval key={`${selected.id}:${data.current?.definition.version}:${data.draft?.revision ?? ''}`} id={id} view={data} />
        : <Message kind="error" title="The screen could not be loaded. Reload this page to try again." />}
    </div>
  );
}
