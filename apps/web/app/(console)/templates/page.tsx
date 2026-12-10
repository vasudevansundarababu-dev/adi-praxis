import type { Metadata } from 'next';
import Link from 'next/link';
import { DirectoryView } from '@/components/templates/directory/directory-view';
import { McHeader } from '@/components/templates/mc-header';
import type { StudioRelease } from '@/components/templates/anvil-readiness';
import { apiGet, getCurrentUser } from '@/lib/api';
import { mcServer } from '@/lib/mc/server';
import { queryParam, searchIds, type SearchParams } from '@/lib/paging';

export const metadata: Metadata = { title: 'Templates' };

/** Screen 1 (PRD §5.1). No New template or Add domain controls (S1-12, S1-13): workflows come from the seed or Save Variant. */
export default async function TemplatesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const archived = sp.archived === 'true';
  const [user, releases, { data, status }] = await Promise.all([
    getCurrentUser(),
    archived ? null : apiGet<{ items: StudioRelease[] }>('/templates/studio-releases'),
    mcServer.directory(archived),
  ]);
  const domain = typeof sp.domain === 'string' ? sp.domain : undefined;
  const q = queryParam(sp);
  const matchIds = await searchIds('templates', q);
  const isAdmin = user!.roles.includes('ADMIN');
  if (releases?.data?.items.length) {
    return (
      <div>
        <h1 className="text-2xl font-semibold">Templates</h1>
        <Link href="/templates?archived=true" className="text-sm text-link hover:underline">Archived</Link>
        <table className="card mt-4 w-full text-left text-sm">
          <thead><tr className="border-b border-line"><th className="p-3">Template</th><th className="p-3">Version</th><th className="p-3">Qualification receipt</th></tr></thead>
          <tbody>
            {releases.data.items.map((release) => (
              <tr key={release.id} className="border-b border-line">
                <td className="p-3"><Link href={`/templates/${release.id}`} className="text-link hover:underline">{release.key}</Link></td>
                <td className="p-3">{release.version}</td>
                <td className="p-3">{release.receiptId ?? 'Pending qualification'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div>
      <McHeader isAdmin={isAdmin} />
      <h1 className="mt-4 text-2xl font-semibold">Harbor Templates Directory</h1>
      <p className="mt-1 text-sm text-fg-muted">
        {isAdmin
          ? 'Templates by domain, as released from Studio. Open a version to view it, and publish or retire it. Templates are changed only in Studio.'
          : 'Published workflow templates you can create projects from.'}
      </p>
      <Link href={archived ? '/templates' : '/templates?archived=true'} className="text-sm text-link hover:underline">{archived ? 'Current templates' : 'Archived'}</Link>
      {data ? (
        <DirectoryView data={data} domainFilter={domain} searchParams={sp} query={q} matchIds={matchIds} />
      ) : (
        <p role="alert" className="mt-6 text-error">
          Could not load the templates directory ({status}). Try again in a moment.
        </p>
      )}
    </div>
  );
}
