import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { candidateRouteAllowed } from '@praxis/shared/candidate-api-routes';
import { describe, expect, it } from 'vitest';
import { GET } from '../app/api/v1/[...path]/route';

/**
 * D-088 (before any public host): the SME app's server forwards only the API routes made for SMEs and the public ones.
 * Every API call the SME app's browser code makes must be on the allowlist, and an admin route is refused here (404)
 * without reaching the API.
 */
const ROOT = path.resolve(import.meta.dirname, '..');
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    if (n === 'node_modules' || n.startsWith('.next') || n === 'test') return [];
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}
/** [method, path] for each literal API call in the browser code: call('GET', '/me/…'), upload('/…'), fetch('/api/v1/…'). */
function calls(): { method: string; path: string; raw: string; file: string }[] {
  const out: { method: string; path: string; raw: string; file: string }[] = [];
  const sample = (p: string) => p.replace(/\$\{[^}]*\}/g, '00000000-0000-4000-8000-000000000000').replace(/\?.*$/, '');
  for (const file of ['app', 'components', 'lib'].flatMap((d) => files(path.join(ROOT, d)))) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/\bcall(?:<[^>()]*>)?\(\s*'(GET|POST|PUT)',\s*[`'](\/[^`']+)[`']/g)) out.push({ method: m[1]!, path: `/api/v1${sample(m[2]!)}`, raw: m[2]!, file });
    for (const m of src.matchAll(/\bupload(?:<[^>()]*>)?\(\s*[`'](\/[^`']+)[`']/g)) out.push({ method: 'POST', path: `/api/v1${sample(m[1]!)}`, raw: m[1]!, file });
    for (const m of src.matchAll(/\bfetch\(\s*[`'](\/api\/v1\/[^`']+)[`'](?:\s*,\s*\{[^}]*method:\s*'(GET|POST|PUT|PATCH|DELETE)')?/g)) out.push({ method: m[2] ?? 'GET', path: sample(m[1]!), raw: m[1]!, file });
  }
  return out;
}

describe('D-088: the SME app proxy allowlist', () => {
  it('every literal API call the SME app makes is allowed', () => {
    // A call whose last segment is a variable action (`conversation/${path}`) is checked with each action it is called with.
    const DYNAMIC: Record<string, string[]> = { '/conversation/${path}': ['consent', 'decision', 'messages', 'review'] };
    const all = calls().flatMap((c) => {
      const hit = Object.entries(DYNAMIC).find(([k]) => c.raw.endsWith(k));
      return hit ? hit[1].map((a) => ({ ...c, path: c.path.replace(/[^/]+$/, a) })) : [c];
    });
    expect(all.length).toBeGreaterThan(40);
    const refused = all.filter((c) => !candidateRouteAllowed(c.method, c.path)).map((c) => `${c.method} ${c.path} (${path.relative(ROOT, c.file)})`);
    expect(refused).toEqual([]);
  });

  it('the proxy route refuses an admin route with 404 and never calls the API', async () => {
    const before = globalThis.fetch;
    let called = 0;
    globalThis.fetch = (async () => {
      called++;
      return Response.json({ ok: true });
    }) as typeof fetch;
    try {
      const res = await GET(new Request('http://sme.localhost/api/v1/projects/00000000-0000-4000-8000-000000000000/policy/rules'));
      expect(res.status).toBe(404);
      expect(called).toBe(0);
      const ok = await GET(new Request('http://sme.localhost/api/v1/me'));
      expect(ok.status).toBe(200);
      expect(called).toBe(1);
    } finally {
      globalThis.fetch = before;
    }
  });
});
