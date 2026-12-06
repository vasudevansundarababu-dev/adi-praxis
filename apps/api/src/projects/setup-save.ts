import { RegulationsContent, type SectionKind } from '@praxis/shared';
import { jcsSha256 } from '../anvil/jcs';
import type { Db, Tx } from '../db';
import type { AuditInput } from '../platform/audit';

/**
 * E-021 §3.5: saving a bank profile or a section's content as its next immutable version. Identical content is not a new
 * version (the newest one is returned with created false). The caller checks the content and its access first; nothing
 * here confirms anything. Shared by the setup routes and "Import from design" (E-030).
 */
type Audit = (a: AuditInput) => Promise<void>;

export async function saveProfileVersion(tx: Tx, audit: Audit, input: { clientId: string; projectId: string; actorId: string; profileKey: string; body: unknown }) {
  const sha = jcsSha256(input.body);
  const latest = await tx.projectProfile.findFirst({ where: { projectId: input.projectId, profileKey: input.profileKey }, orderBy: { version: 'desc' } });
  if (latest?.bodySha256 === sha) {
    await audit({ entityType: 'ProjectProfile', entityId: latest.id, action: 'project_profile.unchanged', after: { projectId: input.projectId, profileKey: latest.profileKey, version: latest.version } });
    return { row: latest, sha, created: false };
  }
  const row = await tx.projectProfile.create({ data: { clientId: input.clientId, projectId: input.projectId, profileKey: input.profileKey, version: (latest?.version ?? 0) + 1, body: input.body as object, bodySha256: sha, createdById: input.actorId } });
  await audit({ entityType: 'ProjectProfile', entityId: row.id, action: 'project_profile.saved', after: { projectId: input.projectId, profileKey: row.profileKey, version: row.version, bodySha256: sha } });
  return { row, sha, created: true };
}

export async function saveSectionVersion(tx: Tx, audit: Audit, input: { clientId: string; projectId: string; actorId: string; section: { key: string; kind: SectionKind }; content: unknown }) {
  const sha = jcsSha256(input.content);
  const latest = await tx.projectSectionContent.findFirst({ where: { projectId: input.projectId, sectionKey: input.section.key }, orderBy: { version: 'desc' } });
  if (latest?.contentSha256 === sha && latest.kind === input.section.kind) {
    await audit({ entityType: 'ProjectSectionContent', entityId: latest.id, action: 'project_section.unchanged', after: { projectId: input.projectId, sectionKey: latest.sectionKey, version: latest.version } });
    return { row: latest, sha, created: false };
  }
  const row = await tx.projectSectionContent.create({ data: { clientId: input.clientId, projectId: input.projectId, sectionKey: input.section.key, kind: input.section.kind, version: (latest?.version ?? 0) + 1, content: input.content as object, contentSha256: sha, createdById: input.actorId } });
  await audit({ entityType: 'ProjectSectionContent', entityId: row.id, action: 'project_section.saved', after: { projectId: input.projectId, sectionKey: row.sectionKey, kind: row.kind, version: row.version, contentSha256: sha } });
  return { row, sha, created: true };
}

/** D-173: each regulation's text is this project's regulation document at that version and fingerprint. */
export async function regulationTextProblems(tx: Db | Tx, projectId: string, content: unknown): Promise<string[]> {
  const r = RegulationsContent.safeParse(content);
  if (!r.success) return [];
  const out: string[] = [];
  for (const [i, g] of r.data.regulations.entries()) {
    if (!g.text) continue;
    const v = await tx.policyDocumentVersion.findFirst({ where: { documentId: g.text.documentId, version: g.text.documentVersion, document: { projectId, libraryKind: 'regulation', archivedAt: null } }, select: { sha256: true } });
    if (!v) out.push(`Regulation ${i + 1} (${g.regulationId}): its text is not version ${g.text.documentVersion} of a regulation document of this project`);
    else if (v.sha256 !== g.text.sha256) out.push(`Regulation ${i + 1} (${g.regulationId}): its text’s fingerprint is not version ${g.text.documentVersion}’s`);
  }
  return out;
}
