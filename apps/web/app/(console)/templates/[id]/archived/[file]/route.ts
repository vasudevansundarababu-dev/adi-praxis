import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { AnvilReadiness } from '@/components/templates/anvil-readiness';
import { apiGet, getCurrentUser } from '@/lib/api';
import { archivedSmeResources, knownTemplateId } from '@/lib/archived-sme-resources';
import { mcServer } from '@/lib/mc/server';

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; file: string }> }) {
  const { id, file } = await params;
  const notFound = () => new Response('Not found', { status: 404 });
  if (!knownTemplateId.test(id) || !await getCurrentUser()) return notFound();

  const [{ data: template }, { data: readiness, status }] = await Promise.all([
    mcServer.template(id), apiGet<AnvilReadiness>(`/templates/${id}/anvil`),
  ]);
  if (template?.status !== 'ARCHIVED' || !readiness || status !== 200 || readiness.studioRelease) return notFound();
  const resource = archivedSmeResources(template.workflowName).find((entry) => entry.file === file);
  if (!resource) return notFound();

  const workspace = path.basename(process.cwd()) === 'web' ? process.cwd() : path.join(process.cwd(), 'apps/web');
  const bytes = await readFile(path.join(workspace, 'tutorials', 'archived-sme', resource.file)).catch(() => null);
  if (!bytes) return notFound();
  return new Response(new Uint8Array(bytes), {
    headers: {
      'content-type': resource.type,
      'content-disposition': `attachment; filename="${resource.file}"`,
      'cache-control': 'private, no-store',
    },
  });
}
