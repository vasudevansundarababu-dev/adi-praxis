import { describe, expect, it } from 'vitest';
import { proxyApi } from '../src/api-proxy';
import { CANDIDATE_API_ROUTES, candidateRouteAllowed, routeMatcher } from '../src/candidate-api-routes';

/**
 * D-088 (before any public host): the SME app's server forwards only the API routes made for SMEs (access 'candidate')
 * and the public ones. Admin, PM, reviewer, partner and service-key routes are refused at the SME app with 404, without
 * reaching the API. The list is generated from the API's own route table (apps/api/test/candidate-api-routes.test.ts
 * fails when it drifts).
 */
describe('D-088: the SME app proxy allowlist', () => {
  it('allows SME and public routes, by method and path pattern', () => {
    expect(candidateRouteAllowed('GET', '/api/v1/me')).toBe(true);
    expect(candidateRouteAllowed('GET', '/api/v1/me/tasks/00000000-0000-4000-8000-000000000000')).toBe(true);
    expect(candidateRouteAllowed('HEAD', '/api/v1/me')).toBe(true);
    expect(candidateRouteAllowed('POST', '/api/v1/candidate-auth/login')).toBe(CANDIDATE_API_ROUTES.some(([m, p]) => m === 'POST' && p === '/candidate-auth/login'));
  });

  it('refuses admin and PM routes, other methods, and odd paths', () => {
    for (const [m, p] of [
      ['GET', '/api/v1/projects/605fed3e-57d5-46b4-914f-0ba58d8cf91f/policy/rules'],
      ['POST', '/api/v1/projects/605fed3e-57d5-46b4-914f-0ba58d8cf91f/policy/library-exports'],
      ['GET', '/api/v1/admin/users'],
      ['GET', '/api/v1/integrations/anvil/templates/contracts'],
      ['DELETE', '/api/v1/me/tasks'],
      ['OPTIONS', '/api/v1/me/tasks'],
      ['GET', '/api/v1/me/tasks/a%2Fb'],
      ['GET', '/api/v1/'],
      ['GET', '/other'],
    ] as const)
      expect(candidateRouteAllowed(m, p), `${m} ${p}`).toBe(false);
  });

  it('matches :params to one segment and * to the rest', () => {
    const match = routeMatcher([['GET', '/me/tasks/:id'], ['GET', '/files/*']]);
    expect(match('GET', '/api/v1/me/tasks/abc')).toBe(true);
    expect(match('GET', '/api/v1/me/tasks/abc/steps')).toBe(false);
    expect(match('GET', '/api/v1/me/tasks/')).toBe(false);
    expect(match('GET', '/api/v1/files/a/b/c')).toBe(true);
    expect(match('POST', '/api/v1/me/tasks/abc')).toBe(false);
  });

  it('the proxy refuses a route that is not allowed with 404, and never calls the API', async () => {
    let calls = 0;
    const upstream: typeof fetch = async () => {
      calls++;
      return Response.json({ ok: true });
    };
    const allow = routeMatcher([['GET', '/me/tasks']]);
    const refused = await proxyApi(new Request('https://sme.example.test/api/v1/projects/x/policy/rules'), 'https://api.example.test', upstream, { allow });
    expect(refused.status).toBe(404);
    expect(await refused.json()).toEqual({ error: 'NOT_FOUND', message: 'This address is not available here.', requestId: expect.any(String) });
    expect(calls).toBe(0);
    const ok = await proxyApi(new Request('https://sme.example.test/api/v1/me/tasks'), 'https://api.example.test', upstream, { allow });
    expect(ok.status).toBe(200);
    expect(calls).toBe(1);
  });
});
