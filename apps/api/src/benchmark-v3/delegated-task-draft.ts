import { DelegatedApprovalProvenance } from '@praxis/shared';
import { z } from 'zod';
import { StudioTaskPatch } from './task-draft';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Locator = z.string().trim().min(1).max(300);
const SourceBase = z.object({ check: Locator, document: Locator, sha256: Hash });
const Source = z.union([
  SourceBase.extend({ section: Locator }).strict(),
  SourceBase.extend({ row: Locator }).strict(),
]);

export const DelegatedTaskDraftRequest = z.object({
  task_id: z.string().uuid(),
  expected_revision: z.number().int().nonnegative(),
  bundle_sha256: Hash,
  output: StudioTaskPatch,
  sources: z.array(Source).max(2000),
}).strict().refine(({ output, sources }) => {
  const checks = new Set(output.procedure_rows?.map((row) => row.check));
  const cited = new Set(sources.map((source) => source.check));
  return checks.size === cited.size && [...cited].every((check) => checks.has(check));
}, { message: 'Cite every procedure check and use only checks in this draft.', path: ['sources'] });

const SavedDraft = z.object({
  actor_id: z.string().uuid(),
  bundle_sha256: Hash,
  output_sha256: Hash,
  revision: z.number().int().positive(),
  sources: z.array(Source),
  approval_provenance: DelegatedApprovalProvenance,
}).strict();

export function persistedDelegatedTaskDraft(drafting: unknown) {
  const marker = (drafting as { delegatedPilotDraft?: unknown } | null)?.delegatedPilotDraft;
  return SavedDraft.safeParse(marker).data;
}
