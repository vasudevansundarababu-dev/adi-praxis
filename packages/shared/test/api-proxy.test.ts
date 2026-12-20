import { describe, expect, it } from 'vitest';
import { JSON_REQUEST_LIMIT, LARGE_JSON_REQUEST_LIMIT, LARGE_MULTIPART_REQUEST_LIMIT, LIBRARY_IMPORT_REQUEST_LIMIT, MULTIPART_REQUEST_LIMIT, proxyApi } from '../src/api-proxy';

describe('tester #160: bounded same-origin proxy', () => {
  it.each([2, 10])('returns a JSON413 for a %sMB body, including without Content-Length', async (mb) => {
    let calls = 0;
    const upstream: typeof fetch = async () => { calls++; return Response.json({ ok: true }); };
    for (const declared of [true, false]) {
      const body = JSON.stringify({ name: 'x'.repeat(mb * 1024 * 1024) });
      const request = new Request('https://web.example.test/api/v1/projects', { method: 'POST', body, headers: { 'content-type': 'application/json', ...(declared ? { 'content-length': String(body.length) } : {}) } });
      const response = await proxyApi(request, 'https://api.example.test', upstream);
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({ error: 'REQUEST_TOO_LARGE', message: expect.any(String), requestId: response.headers.get('x-request-id') });
    }
    expect(calls).toBe(0);
  });

  it('checks actual bytes when the caller lies about request length', async () => {
    let called = false;
    const request = new Request('https://web.example.test/api/v1/projects', { method: 'POST', body: 'x'.repeat(JSON_REQUEST_LIMIT + 1), headers: { 'content-length': '1' } });
    expect((await proxyApi(request, 'https://api.example.test', async () => { called = true; return new Response(); })).status).toBe(413);
    expect(called).toBe(false);
  });

  it('preserves audience credentials and idempotency, pins the host and keeps distinct cookies', async () => {
    const request = new Request('https://untrusted.example/api/v1/auth/login?q=1', { method: 'POST', body: '{}', headers: { cookie: 'praxis_candidate=fake', authorization: 'Bearer fake', 'idempotency-key': 'fixed-test-key', host: 'untrusted.example' } });
    const response = await proxyApi(request, 'https://api.example.test', async (url, init) => {
      expect(String(url)).toBe('https://api.example.test/api/v1/auth/login?q=1');
      const headers = new Headers(init?.headers);
      expect(headers.get('cookie')).toBe('praxis_candidate=fake');
      expect(headers.get('authorization')).toBe('Bearer fake');
      expect(headers.get('idempotency-key')).toBe('fixed-test-key');
      expect(headers.has('host')).toBe(false);
      const out = new Headers({ 'content-encoding': 'gzip', 'content-length': '100' });
      out.append('set-cookie', 'a=fake; HttpOnly; Path=/');
      out.append('set-cookie', 'b=fake; HttpOnly; Path=/');
      return new Response('{"ok":true}', { headers: out });
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.getSetCookie()).toHaveLength(2);
    expect(response.headers.has('content-length')).toBe(false);
    expect(response.headers.has('content-encoding')).toBe(false);
  });

  it('does not expose network errors or encoded NUL to the API', async () => {
    const response = await proxyApi(new Request('https://web.example/api/v1/projects'), 'https://api.example', async () => { throw new Error('private internal host details'); });
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('private internal');
    let called = false;
    expect((await proxyApi(new Request('https://web.example/api/v1/projects/%00'), 'https://api.example', async () => { called = true; return new Response(); })).status).toBe(400);
    expect(called).toBe(false);
  });

  it('E-027: only the document-authoring upload takes up to 20 MB; every other upload keeps 10 MB', async () => {
    const forwarded: string[] = [];
    const upstream: typeof fetch = async (url, init) => { forwarded.push(`${new URL(String(url)).pathname} ${(init?.body as ArrayBuffer).byteLength}`); return Response.json({ ok: true }); };
    const send = (path: string, bytes: number, declared = true) => proxyApi(new Request(`https://web.example.test${path}`, { method: 'POST', body: new Uint8Array(bytes), headers: { 'content-type': 'multipart/form-data; boundary=x', ...(declared ? { 'content-length': String(bytes) } : {}) } }), 'https://api.example.test', upstream);
    const docs = '/api/v1/me/tasks/7b0c5a52-6f0e-4f43-9d8e-0d3c7f1e2a10/document-drafts/sources';
    const fifteen = 15 * 1024 * 1024;
    expect((await send(docs, fifteen)).status).toBe(200);
    expect((await send(docs, fifteen, false)).status).toBe(200);
    expect((await send(docs, LARGE_MULTIPART_REQUEST_LIMIT + 1)).status).toBe(413);
    expect((await send(docs, LARGE_MULTIPART_REQUEST_LIMIT + 1, false)).status).toBe(413);
    // The KYC "Start from a document" upload and every other multipart route are unchanged.
    expect((await send('/api/v1/me/tasks/7b0c5a52-6f0e-4f43-9d8e-0d3c7f1e2a10/sources', fifteen)).status).toBe(413);
    expect((await send('/api/v1/me/tasks/7b0c5a52-6f0e-4f43-9d8e-0d3c7f1e2a10/sources', fifteen, false)).status).toBe(413);
    expect((await send(`${docs}/x`, fifteen)).status).toBe(413);
    expect((await send('/api/v1/me/tasks/7b0c5a52-6f0e-4f43-9d8e-0d3c7f1e2a10/sources', MULTIPART_REQUEST_LIMIT)).status).toBe(200);
    // A JSON body on the same path keeps the JSON limit.
    const json = await proxyApi(new Request(`https://web.example.test${docs}`, { method: 'POST', body: 'x'.repeat(JSON_REQUEST_LIMIT + 1), headers: { 'content-type': 'application/json' } }), 'https://api.example.test', upstream);
    expect(json.status).toBe(413);
    expect(forwarded).toEqual([`${docs} ${fifteen}`, `${docs} ${fifteen}`, `/api/v1/me/tasks/7b0c5a52-6f0e-4f43-9d8e-0d3c7f1e2a10/sources ${MULTIPART_REQUEST_LIMIT}`]);
  });

  it('D-194: only the case keys route takes a JSON body over 1 MB (up to the API’s own limit for it)', async () => {
    const forwarded: string[] = [];
    const upstream: typeof fetch = async (url, init) => { forwarded.push(`${new URL(String(url)).pathname} ${(init?.body as ArrayBuffer).byteLength}`); return Response.json({ ok: true }); };
    const send = (path: string, bytes: number, declared = true) => proxyApi(new Request(`https://web.example.test${path}`, { method: 'POST', body: new Uint8Array(bytes), headers: { 'content-type': 'application/json', ...(declared ? { 'content-length': String(bytes) } : {}) } }), 'https://api.example.test', upstream);
    const keys = '/api/v1/projects/7b0c5a52-6f0e-4f43-9d8e-0d3c7f1e2a10/tasks/0d3c7f1e-2a10-4f43-9d8e-7b0c5a526f0e/case-keys';
    const five = 5 * 1024 * 1024;
    expect((await send(keys, five)).status).toBe(200);
    expect((await send(keys, five, false)).status).toBe(200);
    expect((await send(keys, LARGE_JSON_REQUEST_LIMIT + 1)).status).toBe(413);
    expect((await send(keys, LARGE_JSON_REQUEST_LIMIT + 1, false)).status).toBe(413);
    // Every other JSON route keeps 1 MB, the task's other routes included.
    expect((await send('/api/v1/projects/7b0c5a52-6f0e-4f43-9d8e-0d3c7f1e2a10/tasks/0d3c7f1e-2a10-4f43-9d8e-7b0c5a526f0e/review', JSON_REQUEST_LIMIT + 1)).status).toBe(413);
    expect((await send(`${keys}/x`, JSON_REQUEST_LIMIT + 1)).status).toBe(413);
    expect(forwarded).toEqual([`${keys} ${five}`, `${keys} ${five}`]);
  });

  it('a rule library import and its fact maps take a JSON body up to the API’s own 20 MB; every other JSON route keeps 1 MB', async () => {
    const forwarded: string[] = [];
    const upstream: typeof fetch = async (url, init) => { forwarded.push(`${new URL(String(url)).pathname} ${(init?.body as ArrayBuffer).byteLength}`); return Response.json({ ok: true }); };
    const send = (path: string, bytes: number, declared = true) => proxyApi(new Request(`https://web.example.test${path}`, { method: 'POST', body: new Uint8Array(bytes), headers: { 'content-type': 'application/json', ...(declared ? { 'content-length': String(bytes) } : {}) } }), 'https://api.example.test', upstream);
    const project = '/api/v1/projects/7b0c5a52-6f0e-4f43-9d8e-0d3c7f1e2a10/policy';
    const imports = `${project}/library-imports`;
    const factMaps = `${project}/library/fact-maps`;
    const oneAndHalf = 1.5 * 1024 * 1024;
    expect(LIBRARY_IMPORT_REQUEST_LIMIT).toBe(20 * 1024 * 1024); // the API's LIBRARY_IMPORT_MAX_BYTES
    expect((await send(imports, oneAndHalf)).status).toBe(200);
    expect((await send(imports, oneAndHalf, false)).status).toBe(200);
    expect((await send(factMaps, oneAndHalf)).status).toBe(200);
    expect((await send(imports, LIBRARY_IMPORT_REQUEST_LIMIT)).status).toBe(200); // exactly the API's limit
    expect((await send(imports, LIBRARY_IMPORT_REQUEST_LIMIT + 1)).status).toBe(413);
    expect((await send(imports, LIBRARY_IMPORT_REQUEST_LIMIT + 1, false)).status).toBe(413);
    expect((await send(factMaps, LIBRARY_IMPORT_REQUEST_LIMIT + 1)).status).toBe(413);
    // The library's other routes and every other JSON route keep 1 MB.
    for (const other of [`${project}/library`, `${project}/library/approvals`, `${project}/library/publications`,
      `${imports}/x`, `${factMaps}/x`, '/api/v1/projects']) {
      expect((await send(other, JSON_REQUEST_LIMIT + 1)).status, other).toBe(413);
    }
    expect((await send(`${project}/library/approvals`, JSON_REQUEST_LIMIT)).status).toBe(200);
    expect(forwarded.map((f) => f.split(' ')[0])).toEqual([imports, imports, factMaps, imports, `${project}/library/approvals`]);
  });

  it('a slow API is a distinct timeout, not "could not reach the service" (D31)', async () => {
    const slow = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError'); };
    const response = await proxyApi(new Request('https://web.example/api/v1/me/tasks/x/suggestions', { method: 'POST' }), 'https://api.example', slow);
    expect(response.status).toBe(504);
    expect(await response.json()).toMatchObject({ error: 'UPSTREAM_TIMEOUT', message: 'The service took too long to answer. Please try again.' });
  });
});
