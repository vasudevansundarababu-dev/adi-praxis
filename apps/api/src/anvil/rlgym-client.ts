/**
 * Server-side client for the new RL Gym's ADI Forge API (AUTHORING-SNAPSHOT §3.2; docs/design/FORGE-RLGYM-V2-DESIGN.md).
 * Base `{RLGYM_API_URL}/api/v1/workspaces/{RLGYM_WORKSPACE}`, `Authorization: Bearer <RL Gym's ADI Forge client key>`,
 * `Idempotency-Key` on every POST. Replies are `{data, meta: {request_id}}`; errors are
 * `{error: {code, message, details, request_id}}`. The key is never logged, echoed or stored.
 */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: 'error' }) => Promise<{ status: number; text(): Promise<string>; headers?: Pick<Headers, 'get'> }>;

export type RlGymResult =
  | { ok: true; httpStatus: number; data: Record<string, unknown>; requestId: string | null }
  | { ok: false; kind: 'rejected' | 'unavailable'; httpStatus: number | null; code: string; message: string; requestId: string | null };

export interface RlGymSettings {
  apiUrl: string;
  workspace: string;
  key: string;
}

export type RlGymExportReadiness = {
  environments: { id: string; ready: boolean }[];
  eval_work: { name: string | null; step: string | null; reference: string | null; status: string | null; gap: string | null }[] | null;
};

/** Connected only when the address, workspace and key are all set (QA today: none of them). */
export const rlGymConnected = (s: Partial<RlGymSettings> | null | undefined): s is RlGymSettings => !!(s?.apiUrl && s.workspace && s.key);

export class RlGymClient {
  constructor(
    private readonly settings: RlGymSettings,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
    private readonly timeoutMs = 120_000,
  ) {}

  /**
   * POST /projects/{project_id}/exports with `Idempotency-Key` = the export's own hash. E-021: `workspace` is the project's
   * own RL Gym workspace when it has one; otherwise the configured one.
   */
  exportProject(projectId: string, body: Record<string, unknown>, idempotencyKey: string, workspace?: string | null) {
    return this.post(`/projects/${encodeURIComponent(projectId)}/exports`, body, idempotencyKey, workspace);
  }

  pushV4Export(projectId: string, bytes: string, digest: string, workspace: string) {
    return this.post(`/v4-export-arrivals/${encodeURIComponent(projectId)}/${digest}`, bytes, digest, workspace, {
      'X-ADI-Content-SHA256': digest,
    });
  }

  pushRuleCorrection(projectId: string, workspace: string, digest: string, body: Record<string, unknown>) {
    return this.post(`/rule-corrections/${encodeURIComponent(projectId)}/${digest}`, body, digest, workspace);
  }

  async readExportReceipt(projectId: string, exportSha256: string, workspace: string) {
    const url = `${this.settings.apiUrl.replace(/\/$/, '')}/api/v1/workspaces/${encodeURIComponent(workspace)}/projects/${encodeURIComponent(projectId)}/exports/${encodeURIComponent(exportSha256)}/receipt`;
    const response = await this.fetchImpl(url, {
      method: 'GET', headers: { Authorization: `Bearer ${this.settings.key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(this.timeoutMs),
    }).catch(() => null);
    if (response?.status !== 200) return null;
    return {
      bytes: await response.text().catch(() => ''),
      sha256: response.headers?.get('X-ADI-Content-SHA256') ?? null,
    };
  }

  async readExportReadiness(projectId: string, releaseId: string, workspace: string): Promise<RlGymExportReadiness | null> {
    const base = this.settings.apiUrl.replace(/\/$/, '');
    const path = `/api/v1/workspaces/${encodeURIComponent(workspace)}/authoring-readiness/${encodeURIComponent(projectId)}/${encodeURIComponent(releaseId)}`;
    try {
      const response = await this.fetchImpl(base + path, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.settings.key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, 3_000)),
        redirect: 'error',
      });
      if (response.status !== 200) return null;
      const { data } = JSON.parse(await response.text());
      if (!Array.isArray(data?.environments) || (data.eval_work !== null && !Array.isArray(data.eval_work))) return null;
      return data;
    } catch {
      return null;
    }
  }

  /** The workspace an export goes to: the project's own, else the configured one. */
  workspaceFor(projectWorkspace?: string | null) {
    return projectWorkspace || this.settings.workspace;
  }

  /** POST /sme-review-batches/{batch_id}/decisions (rlgym.sme-decisions.v1), `Idempotency-Key` per batch and item set. */
  sendDecisions(batchId: string, body: Record<string, unknown>, idempotencyKey: string) {
    return this.post(`/sme-review-batches/${encodeURIComponent(batchId)}/decisions`, body, idempotencyKey);
  }

  private async post(path: string, body: Record<string, unknown> | string, idempotencyKey: string, workspace?: string | null, headers?: Record<string, string>): Promise<RlGymResult> {
    const url = `${this.settings.apiUrl.replace(/\/$/, '')}/api/v1/workspaces/${encodeURIComponent(this.workspaceFor(workspace))}${path}`;
    const ctrl = new AbortController();
    const timeoutMs = typeof body === 'string' ? Math.min(this.timeoutMs, 10_000) : this.timeoutMs;
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.settings.key}`, 'Content-Type': 'application/json', Accept: 'application/json', 'Idempotency-Key': idempotencyKey, ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
        ...(typeof body === 'string' ? { redirect: 'error' } : {}),
        signal: ctrl.signal,
      });
    } catch (e) {
      const aborted = e instanceof Error && e.name === 'AbortError';
      return { ok: false, kind: 'unavailable', httpStatus: null, code: aborted ? 'TIMEOUT' : 'NETWORK', message: aborted ? `RL Gym did not answer within ${timeoutMs / 1000} s.` : 'RL Gym could not be reached.', requestId: null };
    } finally {
      clearTimeout(timer);
    }
    let json: { data?: unknown; meta?: { request_id?: unknown }; error?: { code?: unknown; message?: unknown; request_id?: unknown } } | null = null;
    try {
      json = JSON.parse(await res.text());
    } catch {
      json = null;
    }
    const requestId = typeof json?.meta?.request_id === 'string' ? json.meta.request_id : typeof json?.error?.request_id === 'string' ? json.error.request_id : null;
    if (res.status >= 200 && res.status < 300 && json?.data && typeof json.data === 'object') return { ok: true, httpStatus: res.status, data: json.data as Record<string, unknown>, requestId };
    const code = typeof json?.error?.code === 'string' ? json.error.code : `HTTP_${res.status}`;
    const message = typeof json?.error?.message === 'string' ? json.error.message : `RL Gym answered ${res.status}.`;
    return { ok: false, kind: res.status >= 500 || res.status === 404 ? 'unavailable' : 'rejected', httpStatus: res.status, code, message, requestId };
  }
}
