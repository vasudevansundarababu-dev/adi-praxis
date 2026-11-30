import { parsePage, slicePage } from '@praxis/shared';
import Link from 'next/link';
import { type SearchParams, UrlPager } from '@/components/pager';
import { EmptyState } from '@/components/table/record-table';
import { apiGet, getCurrentUser } from '@/lib/api';
export const metadata = { title: 'Approved task exports' };
type RecordDto = { id: string; seq: string; contentHash: string; projectId: string; workflow: string; output: Record<string, unknown>; createdAt: string };

/** D-121: the approved exports are searched by the API (record number, id, workflow, source hash), page 1 on each search. */
export default async function DatasetPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const user = await getCurrentUser();
  if (!user?.roles.includes('ADMIN')) return <p>Administrator access is required.</p>;
  const sp = await searchParams;
  const after = typeof sp.after === 'string' ? sp.after : undefined;
  const q = typeof sp.q === 'string' ? sp.q.trim().slice(0, 200) : '';
  const { status, data } = await apiGet<{ items: RecordDto[]; next: string | null }>(`/dataset/records?limit=500${after && /^\d+$/.test(after) ? `&after=${after}` : ''}${q ? `&q=${encodeURIComponent(q)}` : ''}`);
  if (!data) return <p>Unable to load exports ({status}).</p>;
  const paged = slicePage(data.items, parsePage(sp.page));
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Approved task exports</h1>
      <p className="max-w-3xl text-sm text-fg-muted">Download a versioned executable task after author submission and an Admin acceptance decision. Import the JSON in RL Gym, inspect its validation and source revision, then qualify its Harbor package. Rights declarations and source reviews remain subject to RL Gym’s own review. Source uploads are excluded.</p>
      <a className="text-link underline" href="/api/v1/dataset/export">Download existing NDJSON dataset</a>
      <form method="get" className="flex flex-wrap items-end gap-2" role="search" data-table-toolbar>
        <label className="flex flex-col text-sm">
          <span>Search approved exports</span>
          <input type="search" name="q" defaultValue={q} className="input w-80" placeholder="Record number, id, workflow or source hash" />
        </label>
        <button type="submit" className="btn btn-secondary">Search</button>
      </form>
      {data.items.length === 0 ? (
        q ? (
          <p className="text-sm" data-no-matches>
            No matches for ‘{q}’.{' '}
            <Link className="text-link underline" href="/dataset">
              Clear search
            </Link>
          </p>
        ) : (
          <EmptyState>No approved task yet. A record appears here when an Admin accepts a submitted task on Reviews.</EmptyState>
        )
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th>Record</th>
                <th>Workflow</th>
                <th>Source hash</th>
                <th>Export</th>
              </tr>
            </thead>
            <tbody>
              {paged.items.map((r) => (
                <tr key={r.id} className="border-t border-line">
                  <td className="py-3">
                    {r.seq}
                    <p className="text-xs">{r.id}</p>
                  </td>
                  <td>{r.workflow}</td>
                  <td className="max-w-xs break-all text-xs">
                    {r.contentHash}
                    <p>
                      <a className="text-link underline" href={`/api/v1/dataset/records/${r.id}/lineage`}>
                        Inspect lineage
                      </a>
                    </p>
                  </td>
                  <td>
                    {r.output?.praxisContract ? (
                      <a className="text-link underline" href={`/api/v1/dataset/records/${r.id}/praxis-contract?envelope=true`}>
                        Download task with lineage
                      </a>
                    ) : (
                      'No executable contract'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <UrlPager searchParams={sp} page={paged.page} total={paged.total} shown={paged.items.length} noun="records" singular="record" />
        </div>
      )}
      {data.next && <Link className="text-link underline" href={`/dataset?after=${data.next}${q ? `&q=${encodeURIComponent(q)}` : ''}`}>Next records</Link>}
      <p className="text-xs text-fg-muted">The task download preserves the exact task payload, its hash, and source record/review metadata in one file for RL Gym import. Source review does not grant RL Gym rights approval.</p>
    </div>
  );
}
