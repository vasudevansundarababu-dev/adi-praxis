import { z } from 'zod';
import { StudioCaseTruthRef } from '../anvil/studio-truth-client';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const EvidenceRef = z.string().min(1).max(250);
export const StoredStudioCaseRef = StudioCaseTruthRef.extend({
  case_truth_sha256: Hash.nullable(),
  evidence_refs: z.array(EvidenceRef).max(50).default([]),
  disputed: z.boolean().default(false),
}).strict();

export const StoredTaskTruth = z.object({
  studio_case_truth: z.object({
    bundle_sha256: Hash,
    environment_sha256: Hash,
    cases: z.array(StoredStudioCaseRef).min(1).max(1000).refine((refs) => new Set(refs.map((ref) => ref.case_id)).size === refs.length),
  }).strict(),
});

export function truthBindingOf(input: unknown, bundleSha256: string) {
  const binding = StoredTaskTruth.safeParse(input).data?.studio_case_truth;
  return binding?.bundle_sha256 === bundleSha256 ? binding : null;
}
