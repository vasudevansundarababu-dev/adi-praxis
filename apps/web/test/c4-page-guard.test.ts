import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import { middleware } from '../middleware';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('REQ-B04 redirects signed-out page requests and verifies a session before rendering', async () => {
  vi.stubEnv('CONSOLE_AUTH_MODE', 'oidc');
  const origin = 'http://authoring.localhost:19102';
  const nextOrigin = 'http://localhost:19102';
  vi.stubEnv('OIDC_CONSOLE_ORIGIN', origin);
  const verify = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }))
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  vi.stubGlobal('fetch', verify);

  for (const path of ['/', '/templates', '/templates/fixture']) {
    const response = await middleware(new NextRequest(nextOrigin + path));
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe(origin + '/login');
  }
  expect(verify).not.toHaveBeenCalled();

  const request = new NextRequest(nextOrigin + '/templates', {
    headers: { cookie: 'praxis_console_oidc=fixture' },
  });
  const expired = await middleware(request);
  expect(expired.headers.get('location')).toBe(origin + '/login');
  const active = await middleware(request);
  expect(active.headers.get('x-middleware-next')).toBe('1');
  expect(verify).toHaveBeenCalledWith(
    expect.objectContaining({ pathname: '/api/v1/auth/me' }),
    expect.objectContaining({ cache: 'no-store', redirect: 'error' }),
  );
});
