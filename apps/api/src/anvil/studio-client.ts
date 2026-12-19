import { jcs, jcsSha256 } from './jcs';
import type { FetchLike } from './rlgym-client';
import type { StudioCoverageRead } from '../benchmark-v3/coverage-rows';
import type { PolicyFactProjectionRead } from '../benchmark-v3/policy-fact-catalog';
import type { StudioProcedureRows } from '../benchmark-v3/task-draft';

/**
 * Server-side client for Studio's next-version inbox (AUTHORING-SPEC 1.5; AUTHORING-SNAPSHOT 3.3). Authoring sends
 * `more_data` and `new_case_kind` items and reads their state back (Studio's status webhook is not built yet).
 *
 * Authentication: `STUDIO_INBOX_KEY` as a bearer key when set (the production key is not decided). Locally Studio
 * trusts service headers instead (`X-Tenant-Id`, `X-Actor-Id`, `X-Actor-Kind: service`), so those are sent when
 * `STUDIO_TENANT_ID` and `STUDIO_ACTOR_ID` are set. The key is never logged or stored.
 */
export interface StudioSettings {
  apiUrl: string;
  key: string;
  tenantId: string;
  actorId: string;
  actorRoles: string;
}

export const studioConnected = (s: Partial<StudioSettings> | null | undefined): s is StudioSettings => !!(s?.apiUrl && (s.key || (s.tenantId && s.actorId)));

export type StudioResult = { ok: true; httpStatus: number; data: Record<string, unknown> } | { ok: false; kind: 'rejected' | 'unavailable'; httpStatus: number | null; code: string; message: string };

/** Only these fields are sent: Studio refuses unknown fields. */
export interface InboxItemBody {
  /** E-022 §3 / contracts-e022 §13: `edge_case_request` from a template-driven (v2) task. */
  kind: 'more_data' | 'new_case_kind' | 'new_edge_case_family' | 'new_edge_case_variant' | 'edge_case_request' | 'new_tool';
  source: 'adi-forge';
  template_id: string;
  version: number;
  project_id: string;
  summary: string;
  evidence: Record<string, unknown>[];
  needed_by?: string;
  /** 20 Dec 2026: the environment version a `new_tool` request is for. */
  environment_version?: string;
}

/** Acknowledges the immutable Publish receipt after the person's transaction commits. */
export class StudioPublicationClient {
  constructor(
    private readonly apiUrl: string,
    private readonly key: string,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {}

  async send(receipt: unknown): Promise<string> {
    if (!this.key) return 'Run C4 setup to enable the Authoring to Studio link.';
    try {
      const digest = jcsSha256(receipt);
      const response = await this.fetchImpl(new URL('/api/v1/registry/v4/publish-receipts', this.apiUrl).toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.key}`,
          'Idempotency-Key': `publish-receipt:${digest}`,
        },
        body: jcs(receipt),
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      const result = JSON.parse(await response.text()) as { receipt_sha256?: string; error?: { message?: string } };
      return response.status >= 200 && response.status < 300 && result.receipt_sha256 === digest
        ? 'Studio received the publication.'
        : result.error?.message ?? 'Studio did not confirm the publication receipt.';
    } catch {
      return 'Studio could not be reached for the publication receipt.';
    }
  }
}

export class StudioClient {
  constructor(
    private readonly settings: StudioSettings,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
    private readonly timeoutMs = 30_000,
  ) {}

  sendInboxItem(body: InboxItemBody, idempotencyKey: string) {
    return this.call('POST', '/api/v1/inbox-items', body as unknown as Record<string, unknown>, idempotencyKey);
  }

  readInboxItem(id: string) {
    return this.call('GET', `/api/v1/inbox-items/${encodeURIComponent(id)}`);
  }

  /** E-001/E-002: Studio's coverage check (a read; no Idempotency-Key). Answers coverage-check.v1. */
  coverageCheck(body: Record<string, unknown>) {
    return this.call('POST', '/api/v1/coverage-checks', body);
  }

  /** E-001 §6b: the edge-case families of a template version's environment (edge-case-catalog.v2; 404 = use S4). */
  edgeCaseCatalog(templateId: string, version: number) {
    return this.call('GET', `/api/v1/templates/${encodeURIComponent(templateId)}/versions/${version}/edge-case-catalog`);
  }

  /**
   * D-198 (Studio v6, contracts proposal §5): a dataset version's case scripts, each with its clock, script_sha256 and
   * timeline; `caseId` for one case. A read, with the same identity as the inbox. The path follows Studio's other content
   * reads (`/api/v1/content/{type}/{id}/versions/{version}`).
   */
  getCaseScripts(alias: string, version: number | string, caseId?: string) {
    return this.call('GET', `/api/v1/content/dataset_version/${encodeURIComponent(alias)}/versions/${encodeURIComponent(String(version))}/case-scripts${caseId ? `?case_id=${encodeURIComponent(caseId)}` : ''}`);
  }

  /** E-001 §6b: a batch of SME (or Admin) outcomes, outcome-request.v1; stored whole or not at all. */
  writeOutcomes(body: Record<string, unknown>, idempotencyKey: string) {
    return this.call('POST', '/api/v1/outcome-requests', body, idempotencyKey);
  }

  readCompiledBundle(sha256: string) {
    return this.call('GET', `/api/v1/compiled-bundles/${encodeURIComponent(sha256)}`);
  }

  async readV3AuthoringView(bundleSha256: string) {
    const response = await this.call('GET', `/api/v1/compiled-bundles/${encodeURIComponent(bundleSha256)}/authoring-view`);
    return response.ok ? response.data : null;
  }

  async validateV3Procedure(bundleSha256: string, input: { rows_sha256: string; rows: StudioProcedureRows }) {
    const response = await this.call('POST', `/api/v1/compiled-bundles/${encodeURIComponent(bundleSha256)}/procedure-validations`, input);
    return response.ok ? response.data : null;
  }

  async readV3CoverageRows(bundleSha256: string): Promise<StudioCoverageRead | null> {
    return this.readHashedContent(`/api/v1/compiled-bundles/${encodeURIComponent(bundleSha256)}/coverage-rows`);
  }

  readV3PolicyFactProjection(bundleSha256: string): Promise<PolicyFactProjectionRead | null> {
    return this.readHashedContent(`/api/v1/compiled-bundles/${encodeURIComponent(bundleSha256)}/policy-fact-catalog`);
  }

  private async readHashedContent(path: string) {
    try {
      const response = await this.fetchImpl(`${this.settings.apiUrl.replace(/\/$/, '')}${path}`, {
        method: 'GET', headers: this.headers(), signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (response.status !== 200) return null;
      return { bytes: await response.text(), sha256: response.headers?.get('X-ADI-Content-SHA256') ?? null };
    } catch {
      return null;
    }
  }

  async readProjectValueRequirements(bundleSha256: string) {
    const result = await this.call('GET', `/api/v1/compiled-bundles/${encodeURIComponent(bundleSha256)}/project-value-requirements`);
    if (!result.ok) return null;
    return result.data;
  }

  async readQualifiedDatasetRef(releaseSha256: string) {
    const response = await this.call('GET', `/api/v1/releases/${encodeURIComponent(releaseSha256)}/dataset-ref`);
    return response.ok ? response.data : null;
  }

  readMetricProtocol(sha256: string) {
    return this.call('GET', `/api/v1/metric-protocols/${encodeURIComponent(sha256)}`);
  }

  readPilotEvidence(sha256: string, sourceEvidenceId: string) {
    return this.call('GET', `/api/v1/pilot-evidence/${encodeURIComponent(sha256)}?source_evidence_id=${encodeURIComponent(sourceEvidenceId)}`);
  }

  private headers(idempotencyKey?: string): Record<string, string> {
    const h: Record<string, string> = { Accept: 'application/json' };
    if (this.settings.key) h.Authorization = `Bearer ${this.settings.key}`;
    if (this.settings.tenantId && this.settings.actorId) Object.assign(h, { 'X-Tenant-Id': this.settings.tenantId, 'X-Actor-Id': this.settings.actorId, 'X-Actor-Kind': 'service', 'X-Actor-Roles': this.settings.actorRoles || 'service' });
    if (idempotencyKey) h['Idempotency-Key'] = idempotencyKey;
    return h;
  }

  private async call(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>, idempotencyKey?: string): Promise<StudioResult> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.fetchImpl(`${this.settings.apiUrl.replace(/\/$/, '')}${path}`, { method, headers: { ...this.headers(idempotencyKey), ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: ctrl.signal });
    } catch (e) {
      const aborted = e instanceof Error && e.name === 'AbortError';
      return { ok: false, kind: 'unavailable', httpStatus: null, code: aborted ? 'TIMEOUT' : 'NETWORK', message: aborted ? 'Studio did not answer in time.' : 'Studio could not be reached.' };
    } finally {
      clearTimeout(timer);
    }
    let json: Record<string, unknown> | null = null;
    try {
      json = JSON.parse(await res.text()) as Record<string, unknown>;
    } catch {
      json = null;
    }
    // Studio answers plain objects; accept a {data} envelope too.
    const data = json && typeof json.data === 'object' && json.data && !Array.isArray(json.data) ? (json.data as Record<string, unknown>) : json;
    if (res.status >= 200 && res.status < 300 && data) return { ok: true, httpStatus: res.status, data };
    // adi.utility.error.v1 is a top-level {code, message}; older answers nest it under error or detail.
    const err = (json?.error ?? json?.detail ?? (json && typeof json.code === 'string' ? json : null)) as { code?: unknown; message?: unknown } | null;
    const code = typeof err?.code === 'string' ? err.code : `HTTP_${res.status}`;
    const message = typeof err?.message === 'string' ? err.message : `Studio answered ${res.status}.`;
    return { ok: false, kind: res.status >= 500 || res.status === 404 ? 'unavailable' : 'rejected', httpStatus: res.status, code, message };
  }
}
