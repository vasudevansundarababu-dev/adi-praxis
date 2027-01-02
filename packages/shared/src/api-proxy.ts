/** Bounded server-side same-origin API proxy. No request may choose its upstream host. */
export const JSON_REQUEST_LIMIT = 1024 * 1024;
export const MULTIPART_REQUEST_LIMIT = 10 * 1024 * 1024 + 64 * 1024;
/** E-027 §7.1: "Author with AI from my document" takes Word or PDF files of up to 20 MB; only its upload route. */
export const LARGE_MULTIPART_REQUEST_LIMIT = 20 * 1024 * 1024 + 64 * 1024;
const LARGE_UPLOADS = [/^\/api\/v1\/me\/tasks\/[^/]+\/document-drafts\/sources$/];
/** D-194: an Admin's case keys file (one row per case, every case of the job, no cap) goes as JSON text; only its route, as the API's own limit for it. */
export const LARGE_JSON_REQUEST_LIMIT = 20_000_000;
/** A project's rule library import and its fact maps (a library, its requirements, catalog and fact map) go as JSON
 *  text; only their routes, as the API's own limit for them (LIBRARY_IMPORT_MAX_BYTES, 20 MB). */
export const LIBRARY_IMPORT_REQUEST_LIMIT = 20 * 1024 * 1024;
const LARGE_JSON: [RegExp, number][] = [
  [/^\/api\/v1\/projects\/[^/]+\/tasks\/[^/]+\/case-keys$/, LARGE_JSON_REQUEST_LIMIT],
  [/^\/api\/v1\/projects\/[^/]+\/policy\/library-imports$/, LIBRARY_IMPORT_REQUEST_LIMIT],
  [/^\/api\/v1\/projects\/[^/]+\/policy\/library\/fact-maps$/, LIBRARY_IMPORT_REQUEST_LIMIT],
  // Decision #113: a rule change set from the Rule notebook, published on the library screen (the API's own limit).
  [/^\/api\/v1\/projects\/[^/]+\/policy\/rule-corrections$/, LIBRARY_IMPORT_REQUEST_LIMIT],
];

/** D-088: `allow` limits which API routes this proxy forwards (the SME app passes its allowlist; the console none). */
export interface ProxyOptions {
  allow?: (method: string, pathname: string) => boolean;
}

export async function proxyApi(request: Request, apiBase: string, fetcher: typeof fetch = fetch, opts: ProxyOptions = {}): Promise<Response> {
  const incoming = request.headers.get('x-request-id');
  const requestId = incoming && /^[\w-]{1,100}$/.test(incoming) ? incoming : crypto.randomUUID();
  const error = (status: number, code: string, message: string) => Response.json(
    { error: code, message, requestId },
    { status, headers: { 'x-request-id': requestId, 'cache-control': 'no-store' } },
  );
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/v1/') || /%00/i.test(url.pathname)) return error(400, 'INVALID_ADDRESS', 'This address is invalid.');
  // Refused here, never forwarded: the API is not asked, so it can't be reached through this app.
  if (opts.allow && !opts.allow(request.method, url.pathname)) return error(404, 'NOT_FOUND', 'This address is not available here.');
  let upstream: URL;
  try {
    const origin = new URL(apiBase);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password || origin.search || origin.hash || !['', '/'].includes(origin.pathname)) throw new Error();
    upstream = new URL(url.pathname + url.search, origin);
  } catch { return error(502, 'SERVICE_UNAVAILABLE', 'The service is not available. Please try again later.'); }
  const multipart = request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data');
  const limit = multipart
    ? (LARGE_UPLOADS.some((r) => r.test(url.pathname)) ? LARGE_MULTIPART_REQUEST_LIMIT : MULTIPART_REQUEST_LIMIT)
    : (LARGE_JSON.find(([r]) => r.test(url.pathname))?.[1] ?? JSON_REQUEST_LIMIT);
  if (Number(request.headers.get('content-length') || 0) > limit) return error(413, 'REQUEST_TOO_LARGE', 'This request is too large. Reduce its size and try again.');
  let body: ArrayBuffer | undefined;
  if (request.body && !['GET', 'HEAD'].includes(request.method)) {
    const reader = request.body.getReader();
    let length = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        length += next.value.length;
        if (length > limit) {
          await reader.cancel();
          return error(413, 'REQUEST_TOO_LARGE', 'This request is too large. Reduce its size and try again.');
        }
        chunks.push(next.value);
      }
    } catch { return error(400, 'BAD_REQUEST', 'This request could not be read. Please try again.'); }
    finally { reader.releaseLock(); }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    if (length) body = bytes.buffer;
  }
  const headers = new Headers(request.headers);
  for (const name of ['host', 'connection', 'content-length', 'transfer-encoding', 'keep-alive', 'upgrade', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer']) headers.delete(name);
  headers.set('x-request-id', requestId);
  try {
    const options: NonNullable<Parameters<typeof fetch>[1]> & { cache: 'no-store' } = { method: request.method, headers, body, redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(30_000) };
    const response = await fetcher(upstream, options);
    const out = new Headers(response.headers);
    // Fetch decodes compressed bodies; never forward the old compressed byte count/encoding.
    for (const name of ['content-length', 'content-encoding', 'connection', 'transfer-encoding']) out.delete(name);
    out.set('x-request-id', response.headers.get('x-request-id') || requestId);
    out.set('cache-control', 'no-store');
    return new Response(response.body, { status: response.status, headers: out });
  } catch (err) {
    // The API did not answer within 30 s: say so, rather than suggesting the service is down (D31).
    if (err instanceof Error && err.name === 'TimeoutError') return error(504, 'UPSTREAM_TIMEOUT', 'The service took too long to answer. Please try again.');
    return error(502, 'SERVICE_UNAVAILABLE', 'Could not reach the service. Please try again later.');
  }
}
