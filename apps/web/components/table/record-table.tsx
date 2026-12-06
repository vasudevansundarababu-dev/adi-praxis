import type { ReactNode } from 'react';

/**
 * The one place for list markup (UI standard §3a; D-197 audit, D-199). Until the cross-app table spec lands, tables built
 * or changed since D-199 use these pieces, so the switch to the shared component touches one file:
 * - `Toolbar`: search at the left, then filters (dropdowns), then the one primary action at the right (§3a.3);
 * - `EmptyState`: what creates the first record and where (§3 rule 9);
 * - `NoMatches`: "No matches for 'x'. Clear search" (§3a.2);
 * - `TableLoading`: a loading line while a client fetch runs.
 * The pager stays `ClientPager` / `UrlPager` (components/pager.tsx), 10 rows, page in the URL.
 */
export function Toolbar({ search, filters, primary }: { search?: ReactNode; filters?: ReactNode; primary?: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-end gap-3" data-table-toolbar>
      {search && <div className="min-w-56 flex-1">{search}</div>}
      {filters && <div className="flex flex-wrap items-end gap-3">{filters}</div>}
      {primary && <div className="ml-auto">{primary}</div>}
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="rounded border border-dashed border-line p-3 text-sm text-fg-muted" data-empty-state>
      {children}
    </p>
  );
}

export function NoMatches({ query, onClear, what = 'search' }: { query: string; onClear: () => void; what?: 'search' | 'filters' }) {
  return (
    <p className="text-sm text-fg-muted" data-no-matches>
      {what === 'search' ? <>No matches for ‘{query}’. </> : <>No matches for these filters. </>}
      <button type="button" className="text-link hover:underline" onClick={onClear}>
        {what === 'search' ? 'Clear search' : 'Clear filters'}
      </button>
    </p>
  );
}

export function TableLoading({ what }: { what: string }) {
  return (
    <p className="text-sm text-fg-muted" role="status" aria-busy="true" data-table-loading>
      Loading {what}…
    </p>
  );
}
