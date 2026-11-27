/**
 * Owner, 27 Nov 2026: "When I go to Advanced and the rule page, I should have a back button that goes back to the same
 * page I came from, highlighting the record I was editing." A page passes where it is (`?from=`, its own path and query,
 * which hold the filter, search, page and selected rule); the next page shows "← Back" to exactly there. Only a page of
 * the same project's policy area is accepted (never another site).
 */
export function backHref(projectId: string, from: string | null | undefined): string | null {
  if (!from) return null;
  return from.startsWith(`/projects/${projectId}/policy`) && !from.startsWith('//') && !/[\\\s]/.test(from.split('?')[0]!) ? from : null;
}

/** Sets (or removes) one URL parameter without a server round trip, so Back and refresh keep it. */
export function replaceUrlParam(name: string, value: string | null) {
  if (typeof window === 'undefined') return;
  const u = new URL(window.location.href);
  if (value === null || value === '') u.searchParams.delete(name);
  else u.searchParams.set(name, value);
  window.history.replaceState(window.history.state, '', `${u.pathname}${u.search}${u.hash}`);
  window.dispatchEvent(new Event('forge:urlchange'));
}
