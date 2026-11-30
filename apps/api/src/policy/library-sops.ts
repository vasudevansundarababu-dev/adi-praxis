import type { Db, Tx } from '../db';
import { textSha256 } from './text-hash';

/**
 * E-021 §3.5 step 2b (contracts-e022 §5, Authoring's review): the project's approved SOPs, published in the same library
 * revision as the rules. For each SOP document, its newest approved version with the text the agent reads through policy
 * lookup. Primary or conditional is not a library property: the task chooses it when it links the SOP.
 */
export interface LibrarySop {
  sop_id: string;
  title: string;
  version: number;
  document_version_id: string;
  text_sha256: string;
  text: string;
  effective_from?: string;
  jurisdiction?: string;
  approved_by_role: string;
  approved_at: string;
}

export async function librarySops(
  tx: Db | Tx,
  clientId: string,
  projectId: string,
  docText: (dv: { id: string; textStorageKey: string }) => Promise<string | null>,
  problems: string[],
  iso: (j: string | null | undefined) => string | null,
): Promise<LibrarySop[]> {
  const docs = await tx.policyDocument.findMany({ where: { clientId, projectId, libraryKind: 'sop', archivedAt: null }, orderBy: { sopId: 'asc' }, include: { versions: { orderBy: { version: 'desc' } } } });
  if (!docs.length) return [];
  const approvals = await tx.projectContentApproval.findMany({ where: { clientId, projectId, contentType: 'sop' } });
  const byVersion = new Map(approvals.map((a) => [a.contentId, a]));
  const out: LibrarySop[] = [];
  for (const d of docs) {
    const v = d.versions.find((x) => byVersion.has(x.id));
    if (!v || !d.sopId) continue;
    const a = byVersion.get(v.id)!;
    const text = await docText(v);
    if (text === null) {
      problems.push(`SOP ${d.sopId}: the text of version ${v.version} could not be read.`);
      continue;
    }
    const jurisdiction = iso(d.jurisdiction);
    out.push({
      sop_id: d.sopId,
      title: d.title,
      version: v.version,
      document_version_id: v.id,
      text_sha256: textSha256(text),
      text,
      ...(d.effectiveFrom ? { effective_from: d.effectiveFrom.toISOString().slice(0, 10) } : {}),
      ...(jurisdiction ? { jurisdiction } : {}),
      approved_by_role: a.approvedRole.toLowerCase(),
      approved_at: a.approvedAt.toISOString(),
    });
  }
  return out;
}
