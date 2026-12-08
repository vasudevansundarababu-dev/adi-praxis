import { z } from 'zod';
import { AppError } from '../lib/errors';
import { jcsSha256 } from './jcs';
import type { FetchLike } from './rlgym-client';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Id = z.string().min(1).max(200);
export const StudioCaseTruthRef = z.object({
  version_id: Id,
  case_id: Id,
  case_truth_sha256: Hash,
}).strict();
export type StudioCaseTruthRef = z.infer<typeof StudioCaseTruthRef>;

const Truth = z.object({ case_id: Id, decision: Id }).passthrough();

export class StudioTruthClient {
  constructor(
    private readonly baseUrl: string,
    private readonly key: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async read(binding: { projectId: string; bundleSha256: string; environmentSha256: string }, ref: StudioCaseTruthRef) {
    const project = encodeURIComponent(binding.projectId);
    const version = encodeURIComponent(ref.version_id);
    const caseId = encodeURIComponent(ref.case_id);
    const expected = ref.case_truth_sha256;
    const query = new URLSearchParams({ sha256: expected, bundle_sha256: binding.bundleSha256, environment_sha256: binding.environmentSha256 });
    const url = `${this.baseUrl.replace(/\/$/, '')}/api/v1/integrations/authoring/projects/${project}/registry/versions/${version}/cases/${caseId}/truth?${query}`;
    const response = await this.fetchImpl(url, {
      method: 'GET', headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(25_000),
    }).catch(() => null);
    if (!response || response.status !== 200) {
      throw new AppError(503, 'STUDIO_TRUTH_UNAVAILABLE', 'Studio did not return truth for this authorized case reference.');
    }
    const body = await response.text().then((text) => JSON.parse(text) as unknown).catch(() => null);
    const parsed = Truth.safeParse(body);
    if (!parsed.success || parsed.data.case_id !== ref.case_id ||
      response.headers?.get('X-ADI-Content-SHA256') !== expected || jcsSha256(body) !== expected) {
      throw new AppError(502, 'STUDIO_TRUTH_MISMATCH', 'Studio truth did not match its exact case and content hash.');
    }
    return parsed.data;
  }
}
