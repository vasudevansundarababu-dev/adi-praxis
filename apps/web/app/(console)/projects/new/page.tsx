import type { DemographicAttributeDto, JobDescriptionDto, TemplateDto } from '@praxis/shared';
import type { Metadata } from 'next';
import { ProjectWizard } from '@/components/projects/wizard';
import { apiGet, getCurrentUser } from '@/lib/api';
import { NoAccess } from '@/components/no-access';

export const metadata: Metadata = { title: 'New project' };

export default async function NewProjectPage({ searchParams }: { searchParams: Promise<{ templateId?: string }> }) {
  const { templateId } = await searchParams;
  const user = (await getCurrentUser())!;
  if (!user.roles.some((r) => r === 'ADMIN' || r === 'PM')) return <NoAccess need="Admins" />;
  const [t, a, j, releases] = await Promise.all([
    apiGet<{ items: TemplateDto[] }>('/templates?view=offerable'),
    apiGet<{ items: DemographicAttributeDto[] }>('/demographic-attributes'),
    apiGet<{ items: JobDescriptionDto[] }>('/job-descriptions'),
    apiGet<{ items: Array<{ id: string; key: string; version: string; bundleSha256: string; qualification: string; template: TemplateDto }> }>('/templates/studio-releases'),
  ]);
  const studio = releases.data?.items ?? [];
  const legacy = (t.data?.items ?? []).filter((item) => !studio.some((release) => release.id === item.id));
  const qualified = studio.filter((release) => release.qualification === 'qualified');
  const pins = Object.fromEntries(qualified.map((release) => [release.id, { key: release.key, version: release.version, bundle_sha256: release.bundleSha256 }]));
  const templates = [...qualified.map((release) => release.template), ...legacy];
  return (
    // "Create project" on the Templates directory pre-selects its template (S1-15).
    <ProjectWizard templates={preselect(templates, templateId)} studioPins={pins} attributes={a.data?.items ?? []} jobDescriptions={j.data?.items ?? []} project={null} />
  );
}

function preselect(templates: TemplateDto[], id: string | undefined): TemplateDto[] {
  const chosen = templates.find((t) => t.id === id);
  return chosen ? [chosen, ...templates.filter((t) => t !== chosen)] : templates;
}
