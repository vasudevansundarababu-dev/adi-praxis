import { projectSectionsOf, RegulationsContent, sectionOf, TableContent, type TemplateProfileV2 } from '@praxis/shared';
import type { Db, Tx } from '../db';
import { textSha256 } from './text-hash';

/**
 * D-175 (contracts-e022 addendum A2 §3, approved by the owner on 1 Dec 2026): the project's regulations and tables in its
 * library revision, from their newest confirmed versions. The RL Gym serves them to the agent (`regulation.read`,
 * `table.read`, banking-tools v4) from the revision a task pins. Never guessed: a template section with nothing confirmed,
 * or a regulation's text that can't be read, is a problem, and publishing is refused with the whole list.
 */
export interface LibraryRegulation {
  regulation_id: string;
  title: string;
  jurisdiction: string;
  version: string;
  effective_from?: string;
  effective_note?: string;
  issuer: string;
  status: string;
  source: string;
  by_reference: boolean;
  text?: string;
  text_sha256?: string;
  approved_by_role: string;
  approved_at: string;
}
export interface LibraryTable {
  table_key: string;
  title: string;
  version: number;
  columns: { key: string; label: string; type: string }[];
  rows: Record<string, unknown>[];
  approved_by_role: string;
  approved_at: string;
}

/** The newest confirmed version of a project-level section of a kind, with its confirmation, or null. */
async function confirmedVersion(tx: Db | Tx, clientId: string, projectId: string, sectionKey: string, kind: string) {
  const rows = await tx.projectSectionContent.findMany({ where: { clientId, projectId, sectionKey, kind }, orderBy: { version: 'desc' } });
  if (!rows.length) return null;
  const approvals = await tx.projectContentApproval.findMany({ where: { clientId, projectId, contentType: 'section', contentId: { in: rows.map((r) => r.id) } } });
  const byRow = new Map(approvals.map((a) => [a.contentId, a]));
  for (const row of rows) {
    const approval = byRow.get(row.id);
    if (approval) return { row, approval };
  }
  return null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The regulations of the template's regulations section (none when it has none). */
export async function libraryRegulations(tx: Db | Tx, clientId: string, projectId: string, form: TemplateProfileV2 | null, docText: (dv: { id: string; textStorageKey: string }) => Promise<string | null>, problems: string[]): Promise<LibraryRegulation[]> {
  const s = form ? sectionOf(form, 'regulations', 'project') : null;
  if (!s) return [];
  const c = await confirmedVersion(tx, clientId, projectId, s.key, 'regulations');
  if (!c) {
    problems.push(`${s.title}: no confirmed version yet. Confirm the regulations, then publish.`);
    return [];
  }
  const parsed = RegulationsContent.safeParse(c.row.content);
  if (!parsed.success) {
    problems.push(`${s.title}: version ${c.row.version} can't be read.`);
    return [];
  }
  const approvedBy = c.approval.approvedRole.toLowerCase();
  const approvedAt = c.approval.approvedAt.toISOString();
  const out: LibraryRegulation[] = [];
  for (const g of parsed.data.regulations) {
    let text: string | null = null;
    if (g.text) {
      const dv = await tx.policyDocumentVersion.findFirst({ where: { documentId: g.text.documentId, version: g.text.documentVersion, document: { clientId, projectId, libraryKind: 'regulation' } } });
      if (!dv || dv.sha256 !== g.text.sha256) {
        problems.push(`Regulation ${g.regulationId}: its text (version ${g.text.documentVersion}) is not this project's.`);
        continue;
      }
      text = await docText(dv);
      if (text === null) {
        problems.push(`Regulation ${g.regulationId}: the text of version ${g.text.documentVersion} could not be read.`);
        continue;
      }
    }
    out.push({
      regulation_id: g.regulationId,
      title: g.title,
      jurisdiction: g.jurisdiction,
      version: g.version,
      ...(DAY.test(g.effective) ? { effective_from: g.effective } : { effective_note: g.effective }),
      issuer: g.issuer,
      status: g.status,
      source: g.source,
      by_reference: text === null,
      ...(text !== null ? { text, text_sha256: textSha256(text) } : {}),
      approved_by_role: approvedBy,
      approved_at: approvedAt,
    });
  }
  return out;
}

/** The template's tables, each with its columns and its newest confirmed rows. */
export async function libraryTables(tx: Db | Tx, clientId: string, projectId: string, form: TemplateProfileV2 | null, problems: string[]): Promise<LibraryTable[]> {
  if (!form) return [];
  const out: LibraryTable[] = [];
  for (const s of projectSectionsOf(form).filter((x) => x.kind === 'table')) {
    const c = await confirmedVersion(tx, clientId, projectId, s.key, 'table');
    if (!c) {
      problems.push(`${s.title}: no confirmed version yet. Confirm it, then publish.`);
      continue;
    }
    const parsed = TableContent.safeParse(c.row.content);
    if (!parsed.success) {
      problems.push(`${s.title}: version ${c.row.version} can't be read.`);
      continue;
    }
    out.push({
      table_key: s.key,
      title: s.title,
      version: c.row.version,
      columns: s.fields.map((f) => ({ key: f.key, label: f.label, type: f.type })),
      rows: parsed.data.rows,
      approved_by_role: c.approval.approvedRole.toLowerCase(),
      approved_at: c.approval.approvedAt.toISOString(),
    });
  }
  return out;
}
