import { CANDIDATE_API_ROUTES } from './candidate-api-routes.generated';

export { CANDIDATE_API_ROUTES };

/**
 * D-088 (before any public host): the SME (candidate) app's server forwards only these API routes: the ones the API
 * declares for SMEs (access 'candidate') and the public ones. Everything else (admin, PM, reviewer, partner and
 * service-key routes) is refused at the SME app with 404 and never reaches the API. The list is generated from the API's
 * own route table; apps/api/test/candidate-api-routes.test.ts fails when it drifts (UPDATE_CANDIDATE_ROUTES=1 rewrites it).
 */
export type RouteEntry = readonly [method: string, pattern: string];

const PREFIX = '/api/v1';

/** A matcher for a list of [method, fastify path pattern] (":name" is one segment, "*" the rest). HEAD counts as GET. */
export function routeMatcher(routes: readonly RouteEntry[]) {
  const compiled = routes.map(([method, pattern]) => ({ method: method.toUpperCase(), parts: pattern.split('/').filter(Boolean) }));
  return (method: string, pathname: string): boolean => {
    if (!pathname.startsWith(`${PREFIX}/`)) return false;
    // An encoded slash or backslash, or a dot segment, could reach a different route on the API: never forwarded.
    if (/%2f|%5c|\\/i.test(pathname)) return false;
    const segs = pathname.slice(PREFIX.length).split('/').filter((s, i, a) => s !== '' || i === a.length - 1);
    if (segs.some((s) => s === '.' || s === '..')) return false;
    const m = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase();
    return compiled.some((r) => {
      if (r.method !== m) return false;
      for (let i = 0; i < r.parts.length; i++) {
        const p = r.parts[i]!;
        if (p === '*') return segs.length > i && segs.slice(i).every((s) => s !== '');
        const s = segs[i];
        if (s === undefined || s === '') return false;
        if (!p.startsWith(':') && p !== s) return false;
      }
      return segs.length === r.parts.length;
    });
  };
}

export const candidateRouteAllowed = routeMatcher(CANDIDATE_API_ROUTES);
