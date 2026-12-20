import type { FetchLike } from './rlgym-client';

/**
 * 20 Dec 2026: the tools of a Studio environment version, read over the trusted Authoring–Studio link (the C4 key,
 * `GET /api/v1/registry/v4/environment-versions?version_id={id}`, which answers the version with its `operations`, each
 * naming its tool in `tool_id`). Tools live in
 * the environment (principle 6): Authoring only shows them; a new one is asked for, never added here.
 */
export type ToolsResult = { ok: true; tools: string[] } | { ok: false; message: string };
export interface EnvironmentReader { tools(versionId: string): Promise<ToolsResult> }

const NOT_CONNECTED = 'The tool list has not reached Authoring: the Studio link is not set up here.';

export class StudioEnvironmentReader implements EnvironmentReader {
  private readonly cache = new Map<string, string[]>();
  constructor(private readonly apiUrl: string, private readonly key: string, private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike) {}
  async tools(versionId: string): Promise<ToolsResult> {
    if (!this.apiUrl || !this.key) return { ok: false, message: NOT_CONNECTED };
    const hit = this.cache.get(versionId);
    if (hit) return { ok: true, tools: hit };
    try {
      // Studio serves one version by query (20 Dec 2026: a path form was asked for, which Studio has no route for: 404).
      const url = new URL('/api/v1/registry/v4/environment-versions', this.apiUrl);
      url.searchParams.set('version_id', versionId);
      const res = await this.fetchImpl(url.toString(), {
        method: 'GET', headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10_000),
      });
      if (res.status !== 200) return { ok: false, message: `Studio answered ${res.status} for this environment version.` };
      const body = JSON.parse(await res.text()) as { environment?: { operations?: unknown } };
      const ops = Array.isArray(body.environment?.operations) ? body.environment!.operations as unknown[] : [];
      const tools = [...new Set(ops.map((o) => typeof o === 'string' ? o : o && typeof o === 'object'
        ? String((o as Record<string, unknown>).tool_id ?? (o as Record<string, unknown>).name ?? (o as Record<string, unknown>).id ?? (o as Record<string, unknown>).operation ?? '') : '').filter(Boolean))];
      this.cache.set(versionId, tools);
      return { ok: true, tools };
    } catch {
      return { ok: false, message: 'Studio could not be reached for the tool list.' };
    }
  }
}

export class NoEnvironmentReader implements EnvironmentReader {
  async tools(): Promise<ToolsResult> { return { ok: false, message: NOT_CONNECTED }; }
}
