import type { Db, Tx } from '../db';

/**
 * Owner, 27 Nov 2026: "All I can say is this is the correct interpretation of rule and it is correctly applied when."
 * The expert's judgment is the proof for a line that has no words from the document: "✓ Correct, approve" IS that
 * confirmation. A missing quote no longer blocks approval; what backs each line is recorded on the approved version
 * (and in the audit and the C1 export), so the evidence stays honest:
 * - document_quote: a quote found in the document word for word;
 * - expert_clarified: the expert's own words ("Change something", or an answer) changed this line, and the change was accepted;
 * - expert_confirmed: the expert approved the line as it reads, with no words from the document.
 * Still blocking (the expert must decide): an unanswered question, a choice the system can't default (the requirement
 * type), and a stored quote that isn't in the document (it contradicts the document: remove it).
 */
export const BACKING_LINES = ['requires', 'applies', 'exceptions', 'where'] as const;
export type BackingLine = (typeof BACKING_LINES)[number];
export type LineBacking =
  | { basis: 'document_quote'; quotes: number }
  | { basis: 'expert_confirmed'; by: string; byName: string; at: string; documentVersionId: string | null; section: string | null; page: number | null }
  | { basis: 'expert_clarified'; by: string; byName: string; at: string; clarification: string; answerId: string; quotes: number };
export type Backing = Record<BackingLine, LineBacking>;

/** The "missing quote" messages of evidenceProblems: the expert's confirmation backs these lines instead. */
const BACKABLE = /^Link the (requirement to a quote|applicability condition to a source quote|listed exceptions to a source quote)/;
export const isBackable = (message: string) => BACKABLE.test(message);
/** The review problems that still block approval (a missing quote does not). */
export const blockingProblems = (problems: readonly string[]) => problems.filter((p) => !isBackable(p));

const LINE_OF_PATH = (path: string): BackingLine | null => (path.startsWith('requirement') ? 'requires' : path.startsWith('applicability') || path.startsWith('condition') ? 'applies' : path.startsWith('exceptions') ? 'exceptions' : path.startsWith('library') ? 'where' : null);

/** Which line an accepted answer field changes. */
export const LINE_OF_FIELD: Record<string, BackingLine> = {
  requirement: 'requires',
  applies_to: 'applies',
  condition: 'applies',
  exceptions: 'exceptions',
  kind: 'where',
  issuer: 'where',
  jurisdiction: 'where',
  subject: 'where',
  process: 'where',
  customer_types: 'where',
  product_lines: 'where',
  channels: 'where',
  effective_from: 'where',
};

export interface Clarified {
  line: BackingLine;
  answerId: string;
  text: string;
  by: string;
  byName: string;
  at: string;
}

type Cite = { fieldPath: string; resolution: string; documentVersionId?: string; locator?: unknown };

/** What backs each line of a version, as approved by `by` at `at` (pure; the unit test drives it). */
export function lineBacking(citations: readonly Cite[], who: { by: string; byName: string; at: string }, clarified: readonly Clarified[] = []): Backing {
  const out = {} as Backing;
  const anyDoc = citations.find((c) => c.resolution === 'RESOLVED') ?? citations[0];
  const loc = (anyDoc?.locator ?? {}) as { section?: string | null; page?: number | null };
  for (const line of BACKING_LINES) {
    const quotes = citations.filter((c) => c.resolution === 'RESOLVED' && LINE_OF_PATH(c.fieldPath) === line).length;
    const c = [...clarified].reverse().find((x) => x.line === line);
    if (c) out[line] = { basis: 'expert_clarified', by: c.by, byName: c.byName, at: c.at, clarification: c.text, answerId: c.answerId, quotes };
    else if (quotes) out[line] = { basis: 'document_quote', quotes };
    else out[line] = { basis: 'expert_confirmed', by: who.by, byName: who.byName, at: who.at, documentVersionId: anyDoc?.documentVersionId ?? null, section: loc.section ?? null, page: loc.page ?? null };
  }
  return out;
}

/** The accepted clarifications (and answers) that changed lines of this rule since its last approval. */
export async function clarifiedLines(tx: Db | Tx, clientId: string, ruleId: string): Promise<Clarified[]> {
  const lastApproved = await tx.policyRuleVersion.findFirst({ where: { ruleId, state: 'REVIEWED', reviewedAt: { not: null } }, orderBy: { reviewedAt: 'desc' }, select: { reviewedAt: true } });
  const answers = await tx.policyQuestionAnswer.findMany({ where: { clientId, ruleId }, select: { id: true, answer: true, question: true, answeredById: true } });
  if (!answers.length) return [];
  const events = await tx.auditEvent.findMany({ where: { clientId, action: 'policy.answer_changes_accepted', entityType: 'PolicyQuestionAnswer', entityId: { in: answers.map((a) => a.id) }, ...(lastApproved?.reviewedAt ? { createdAt: { gt: lastApproved.reviewedAt } } : {}) }, orderBy: { createdAt: 'asc' }, select: { entityId: true, after: true, createdAt: true } });
  const users = await tx.user.findMany({ where: { id: { in: [...new Set(answers.map((a) => a.answeredById))] } }, select: { id: true, name: true } });
  const out: Clarified[] = [];
  for (const e of events) {
    const a = answers.find((x) => x.id === e.entityId)!;
    const fields = ((e.after as { fields?: string[] } | null)?.fields ?? []).map((f) => LINE_OF_FIELD[f]).filter((l): l is BackingLine => !!l);
    for (const line of new Set(fields)) out.push({ line, answerId: a.id, text: a.answer, by: a.answeredById, byName: users.find((u) => u.id === a.answeredById)?.name ?? 'Unknown', at: e.createdAt.toISOString() });
  }
  return out;
}

/** The backing to store on a version being approved now by `actorId`. */
export async function backingFor(tx: Db | Tx, input: { clientId: string; ruleId: string; actorId: string; at: Date; citations: readonly Cite[] }): Promise<Backing> {
  const user = await tx.user.findFirst({ where: { id: input.actorId }, select: { name: true } }).catch(() => null);
  return lineBacking(input.citations, { by: input.actorId, byName: user?.name ?? 'Unknown', at: input.at.toISOString() }, await clarifiedLines(tx, input.clientId, input.ruleId));
}

/**
 * C1 policy-library v1.1 (Studio 75b97ba, 27 Nov 2026): ONE backing per rule version, {kind, by, at, clarification},
 * by = the expert's Authoring user id. The lines that make a claim about the document decide it: Requires, Applies to,
 * and Exceptions when the rule lists any. Any expert line makes the version expert-backed (clarified wins over
 * confirmed; the latest clarification, word for word). "Where" (the library details) was never backed by a quote in
 * C1, so it does not decide the version's backing (else every version would read expert-confirmed).
 */
export function exportBacking(b: Backing | null | undefined, opts: { exceptionsListed: boolean }): { kind: 'document_quote' | 'expert_confirmed' | 'expert_clarified'; by?: string; at?: string; clarification?: string } | undefined {
  if (!b) return undefined;
  const lines = (['requires', 'applies', ...(opts.exceptionsListed ? (['exceptions'] as const) : [])] as const).map((l) => b[l]).filter(Boolean);
  const clarified = lines.filter((x): x is Extract<LineBacking, { basis: 'expert_clarified' }> => x.basis === 'expert_clarified').sort((x, y) => x.at.localeCompare(y.at)).at(-1);
  if (clarified) return { kind: 'expert_clarified', by: clarified.by, at: clarified.at, clarification: clarified.clarification };
  const confirmed = lines.find((x): x is Extract<LineBacking, { basis: 'expert_confirmed' }> => x.basis === 'expert_confirmed');
  if (confirmed && confirmed.by && confirmed.at) return { kind: 'expert_confirmed', by: confirmed.by, at: confirmed.at };
  return { kind: 'document_quote' };
}
