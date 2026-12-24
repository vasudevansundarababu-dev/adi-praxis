import { createHash } from 'node:crypto';
import { jcs } from '../anvil/jcs';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';

/**
 * TASK-NB Phase E (owner, 22 Dec 2026, D22): the owner's marks on a library's rules arrive with the library import.
 * - universal: the rule has no "applies when" because it applies to every case in scope;
 * - guidance: scope, definition or guidance, with no "is met when" on purpose; it is not graded.
 *
 * Two forms are read, and nothing else: a marks file ({universal: [rule id], guidance: [rule id], by?, on?, words?}),
 * and the marks a draft revision carries on its rules (marked_universal, marked_guidance). Marks are review
 * information: they never change a rule version's content or hash, and they approve nothing (principle 12). The
 * import keeps them in its record; the latest import that carried marks gives the library's marks. Generic: nothing
 * here names a rule, bank or use case.
 */
export const MARK_LISTS = ['universal', 'guidance'] as const;
export type MarkList = (typeof MARK_LISTS)[number];
export interface RuleMarks {
  universal: string[];
  guidance: string[];
  /** Where the marks came from, as the file says it (who, when, their words), and the file's jcs SHA-256. */
  sources: { form: 'marks_file' | 'draft_revision'; by: string | null; on: string | null; words: string | null; sha256: string }[];
}

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 2000) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const RULE_ID = /^.{1,80}$/;
const sha = (v: unknown) => createHash('sha256').update(jcs(v), 'utf8').digest('hex');

/** The marks file, checked whole. Throws 422 with every problem. */
export function readMarksFile(raw: unknown): RuleMarks {
  if (!record(raw)) throw new AppError(422, 'RULE_MARKS_INVALID', 'The rule marks file must be an object with universal and guidance lists.');
  const problems: string[] = [];
  const lists = Object.fromEntries(MARK_LISTS.map((k) => {
    const v = raw[k];
    if (v === undefined) return [k, []];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && RULE_ID.test(x))) { problems.push(`The rule marks file's ${k} must be a list of rule ids.`); return [k, []]; }
    return [k, [...new Set(v as string[])].sort()];
  })) as Record<MarkList, string[]>;
  if (raw.universal === undefined && raw.guidance === undefined) problems.push('The rule marks file has neither a universal nor a guidance list.');
  if (problems.length) throw new AppError(422, 'RULE_MARKS_INVALID', problems.join(' '), { problems });
  return { ...lists, sources: [{ form: 'marks_file', by: text(raw.by, 200), on: text(raw.on, 40), words: text(raw.words), sha256: sha(raw) }] };
}

/** The marks a draft revision's rules carry. None when no rule is marked. */
export function marksOfDraftRules(rules: unknown[], meta: { by: string | null; on: string | null; sha256: string }): RuleMarks | null {
  const lists: Record<MarkList, Set<string>> = { universal: new Set(), guidance: new Set() };
  for (const r of rules) {
    if (!record(r) || typeof r.rule_id !== 'string' || !RULE_ID.test(r.rule_id)) continue;
    if (r.marked_universal === true) lists.universal.add(r.rule_id);
    if (r.marked_guidance === true) lists.guidance.add(r.rule_id);
  }
  if (!lists.universal.size && !lists.guidance.size) return null;
  return { universal: [...lists.universal].sort(), guidance: [...lists.guidance].sort(), sources: [{ form: 'draft_revision', words: null, ...meta }] };
}

/** Both forms together: the union of each list, every source kept. */
export function mergeMarks(...all: (RuleMarks | null)[]): RuleMarks | null {
  const present = all.filter((m): m is RuleMarks => !!m);
  if (!present.length) return null;
  return {
    universal: [...new Set(present.flatMap((m) => m.universal))].sort(),
    guidance: [...new Set(present.flatMap((m) => m.guidance))].sort(),
    sources: present.flatMap((m) => m.sources),
  };
}

/** What the marks say against a rule's latest version, in plain words (warnings: nothing is changed or refused). */
export function markWarnings(marks: RuleMarks, latest: Map<string, { version: number; condition: unknown; check: { when?: unknown } | null }>): string[] {
  const out: string[] = [];
  for (const id of marks.guidance) {
    const v = latest.get(id);
    if (v?.check) out.push(`${id} is marked guidance (not graded), but version ${v.version} carries a requirement check, so a published revision grades it. A new version without the check, or the owner's word on the mark, settles it.`);
  }
  for (const id of marks.universal) {
    const v = latest.get(id);
    if (v && ((v.condition !== null && v.condition !== undefined) || v.check?.when)) out.push(`${id} is marked universal (applies to every case in scope), but version ${v.version} has an "applies when".`);
  }
  return out;
}

/** The library's marks: those of the latest import that carried any. */
export async function currentMarks(db: Db | Tx, projectId: string): Promise<RuleMarks | null> {
  const rows = await db.policyLibraryImport.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, select: { report: true } });
  for (const r of rows) {
    const m = (r.report as { marks?: unknown } | null)?.marks;
    if (record(m) && Array.isArray(m.universal) && Array.isArray(m.guidance)) return m as unknown as RuleMarks;
  }
  return null;
}

/** A rule's marks, for the library screen. */
export const marksOf = (marks: RuleMarks | null, ruleKey: string): MarkList[] => (marks ? MARK_LISTS.filter((k) => marks[k].includes(ruleKey)) : []);
