import { z } from 'zod';
import { jcs, jcsSha256 } from '../anvil/jcs';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Id = z.string().min(1).max(200);
const Row = z.object({
  coverage_row_id: Id,
  label: z.string().min(1).max(500),
  type_section_key: Id,
  check_ids: z.array(Id).min(1).max(1000),
  approval_status: z.literal('approved'),
  approval_revision: z.number().int().positive(),
}).strict();
const Projection = z.object({ bundle_sha256: Hash, rows: z.array(Row).max(1000) }).strict();

export type StudioCoverageRead = { bytes: string; sha256: string | null };
export type StudioCoverageProjection = z.infer<typeof Projection> & { sha256: string };

export function verifiedCoverageProjection(bundleSha256: string, content: StudioCoverageRead | null): StudioCoverageProjection | null {
  if (!content || !Hash.safeParse(content.sha256).success) return null;
  let json: unknown;
  try {
    json = JSON.parse(content.bytes);
  } catch {
    return null;
  }
  const result = Projection.safeParse(json).data;
  if (!result || result.bundle_sha256 !== bundleSha256 || jcs(result) !== content.bytes || jcsSha256(result) !== content.sha256) return null;
  if (new Set(result.rows.map((row) => row.coverage_row_id)).size !== result.rows.length ||
    result.rows.some((row) => new Set(row.check_ids).size !== row.check_ids.length)) return null;
  return { ...result, sha256: content.sha256! };
}
