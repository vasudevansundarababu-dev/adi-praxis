import type { RuleDetailData } from './rule-detail';

/**
 * Owner, 27 Nov 2026 ("Yes, build it"; design: praxis/mockups/rule-review-simple.html): pure helpers for the one-rule
 * review screen. Reads only what the server already sent; every check stays on the server.
 */
export type SimpleGroup = 'decide' | 'exclude' | 'approved' | 'excluded';
export interface SimpleItem {
  ruleId: string;
  ruleKey: string;
  versionId: string;
  contentHash: string;
  state: string;
  title: string;
  group: SimpleGroup;
  ready: boolean;
  question: boolean;
  suggestsExclude: string | null;
  document: string | null;
  /** The AI's exclusion suggestion (a suggestion only; a person excludes or keeps). */
  ai?: { category: string | null; reason: string; duplicateOf: string | null; suggestedReason: string; unsure?: boolean; model: string; at: string } | null;
  /** The rule's source sentence. */
  source?: string | null;
}

export const SHOW_LABEL: Record<SimpleGroup, string> = { decide: 'Needs my decision', exclude: 'AI suggests exclude', approved: 'Approved', excluded: 'Excluded' };

/** The badge on a rule in the list. */
export function badge(i: SimpleItem): { text: string; tone: 'ok' | 'warn' | 'bad' | 'n' } {
  if (i.group === 'approved') return { text: 'Approved', tone: 'ok' };
  if (i.group === 'excluded') return { text: 'Excluded', tone: 'n' };
  if (i.group === 'exclude') return { text: 'Exclude?', tone: 'bad' };
  if (i.question) return { text: 'Question', tone: 'warn' };
  return i.ready ? { text: 'Check', tone: 'n' } : { text: 'Fix', tone: 'warn' };
}

/** Counts for the progress line: approved, suggested to exclude, still to review. */
export function progress(items: readonly SimpleItem[]) {
  const approved = items.filter((i) => i.group === 'approved').length;
  const excluded = items.filter((i) => i.group === 'excluded').length;
  const exclude = items.filter((i) => i.group === 'exclude').length;
  const decide = items.filter((i) => i.group === 'decide').length;
  const total = items.length - excluded;
  return { approved, excluded, exclude, decide, total, percent: total ? Math.round((approved / total) * 100) : 0 };
}

/** The rule after `ruleId` in `list` (round again from the top), or null when the list is empty. */
export function nextRule(list: readonly SimpleItem[], ruleId: string | null): SimpleItem | null {
  if (!list.length) return null;
  const i = list.findIndex((x) => x.ruleId === ruleId);
  return list[(i + 1) % list.length] ?? null;
}

/** Which colour each quote's field gets: 1 = when it applies (blue), 2 = what it requires (amber), 3 = exceptions (pink). */
export function quoteColour(fieldPath: string): 1 | 2 | 3 | 0 {
  const k = fieldPath.split('.')[0];
  return k === 'applicability' || k === 'condition' ? 1 : k === 'requirement' ? 2 : k === 'exceptions' ? 3 : 0;
}

export interface Understood {
  label: string;
  text: string;
  colour: 0 | 1 | 2 | 3;
  /** Whether a quote found word for word backs this line ("always applies" needs none). */
  backed: boolean;
  /**
   * "Applies to" only: the condition the system checks, in words, when it says something other than the line's words
   * (pass A defect, 27 Nov 2026: the words were clarified but the checked condition stayed; it must be seen before ✓).
   */
  checkedAs?: string;
}

/** The checked condition in words: "always applies", the catalog label of the condition, or "not set". */
export function checkedCondition(d: Pick<RuleDetailData, 'body' | 'library'>): string | null {
  if (d.body.condition === null) return 'always applies within its process';
  if (d.body.condition === undefined) return 'not set yet';
  return d.library?.conditionSet && d.library.conditionText ? d.library.conditionText : null;
}
const withChecked = (line: Understood, checked: string | null): Understood => (checked && checked !== line.text ? { ...line, checkedAs: checked } : line);

/** "What the AI understood": the rule's lines in plain words, each with the colour of the quote that backs it. */
export function understood(d: Pick<RuleDetailData, 'body' | 'citations' | 'library'> & { understanding?: RuleDetailData['understanding'] }): Understood[] {
  const found = (c: 1 | 2 | 3) => d.citations.some((x) => quoteColour(x.fieldPath) === c && x.resolution === 'RESOLVED');
  // The AI's own plain lines when its pass ran for this version; each is coloured, and "backed", only by quotes the
  // server found word for word in the document.
  const u = d.understanding;
  if (u) {
    const always = u.always || d.body.condition === null;
    const noExceptions = /^none/i.test(u.lines.exceptions.trim());
    return [
      withChecked({ label: 'Applies to', text: u.lines.appliesTo || (always ? 'Every application (always applies)' : 'Not set yet'), colour: always ? 0 : 1, backed: always || found(1) }, always ? null : checkedCondition(d)),
      { label: 'Requires', text: u.lines.requires || d.body.requirement, colour: 2, backed: found(2) },
      { label: 'Exceptions', text: u.lines.exceptions || 'None stated', colour: noExceptions ? 0 : 3, backed: noExceptions || found(3) },
      { label: 'Where', text: u.lines.where || 'Not set yet', colour: 0, backed: !!u.lines.where },
    ];
  }
  const b = d.body;
  const always = b.condition === null || (b.applicability?.universal && !b.applicability?.conditionText);
  // Words for who or when it applies (the document's, or the expert's clarification) are shown as they are.
  const applies = b.applicability?.conditionText ? b.applicability.conditionText : always ? 'Every application (always applies)' : d.library?.conditionSet && d.library.conditionText ? d.library.conditionText : 'Not set yet';
  const lib = b.library ?? {};
  const where = [lib.jurisdiction, lib.issuer, lib.scope?.process?.replace(/_/g, ' '), lib.scope?.channels?.join(' and ')].filter(Boolean).join(' · ');
  const out: Understood[] = [
    withChecked({ label: 'Applies to', text: applies, colour: always ? 0 : 1, backed: !!always || found(1) }, b.applicability?.conditionText || !always ? checkedCondition(d) : null),
    { label: 'Requires', text: b.requirement || 'No requirement yet', colour: 2, backed: found(2) },
  ];
  if (b.exceptions?.kind === 'listed' && b.exceptions.items.length) out.push({ label: 'Exceptions', text: b.exceptions.items.map((x) => x.statement).join('; '), colour: 3, backed: found(3) });
  else out.push({ label: 'Exceptions', text: b.exceptions?.kind === 'none' ? 'None (the document says so)' : 'None stated', colour: 0, backed: true });
  out.push({ label: 'Where', text: where || 'Not set yet', colour: 0, backed: !!where });
  return out;
}

/** "Done for you": the checks that already pass, in plain words. */
export function doneForYou(d: Pick<RuleDetailData, 'body' | 'citations' | 'library' | 'evidenceProblems' | 'definitionProblems'>): string[] {
  const out: string[] = [];
  if (d.citations.length && !(d.evidenceProblems ?? []).length) out.push('✓ Every line backed by the document');
  else if (d.citations.some((c) => quoteColour(c.fieldPath) === 2 && c.resolution === 'RESOLVED')) out.push('✓ Requirement backed by the document');
  if (d.body.condition === null) out.push('✓ Always applies: no “when” needed');
  if (d.body.library?.jurisdiction) out.push(`✓ Jurisdiction ${d.body.library.jurisdiction}`);
  if (d.library?.inForce) out.push(d.library.inForce.source === 'document' ? '✓ In force from the document’s date' : `✓ In force from ${d.library.inForce.from}`);
  return out;
}

/**
 * Owner, 27 Nov 2026: a line with no words from the document is backed by the expert's "✓ Correct, approve" (recorded
 * per line), so a missing quote never blocks. The same messages the server lets through (backing.ts isBackable).
 */
export const isBackable = (m: string) => /^Link the (requirement to a quote|applicability condition to a source quote|listed exceptions to a source quote)/.test(m) || /^No quote from the source says when this rule applies/.test(m);

export type LineBasis = 'document_quote' | 'expert_confirmed' | 'expert_clarified';
const LINE_PATH: Record<string, string[]> = { 'Applies to': ['applicability', 'condition'], Requires: ['requirement'], Exceptions: ['exceptions'], Where: ['library'] };
const LINE_FIELDS: Record<string, string[]> = { 'Applies to': ['applies_to', 'condition'], Requires: ['requirement'], Exceptions: ['exceptions'], Where: ['kind', 'issuer', 'jurisdiction', 'subject', 'process', 'customer_types', 'product_lines', 'channels', 'effective_from'] };
const BACKING_KEY: Record<string, string> = { 'Applies to': 'applies', Requires: 'requires', Exceptions: 'exceptions', Where: 'where' };

/** What backs a line: the approved version's record, else what approving now would record. */
export function lineBasis(d: Pick<RuleDetailData, 'citations' | 'answers' | 'backing'>, label: string): LineBasis {
  const stored = d.backing?.[BACKING_KEY[label] ?? '']?.basis;
  if (stored === 'document_quote' || stored === 'expert_confirmed' || stored === 'expert_clarified') return stored;
  if ((d.answers ?? []).some((a) => a.accepted.some((f) => (LINE_FIELDS[label] ?? []).includes(f)))) return 'expert_clarified';
  if (d.citations.some((c) => c.resolution === 'RESOLVED' && (LINE_PATH[label] ?? []).some((p) => c.fieldPath.startsWith(p)))) return 'document_quote';
  return 'expert_confirmed';
}
export const BASIS_TAG: Record<LineBasis, string> = { document_quote: 'document quote ✓', expert_confirmed: 'confirmed by you', expert_clarified: 'clarified by you' };

/** Why "Correct, approve" is not possible yet, in plain words (empty = it is). The server checks again on approve. */
export function approveBlockers(d: Pick<RuleDetailData, 'state' | 'queueFlags' | 'evidenceProblems' | 'definitionProblems'>): string[] {
  if (d.state === 'REVIEWED') return ['Already approved.'];
  if (d.state === 'EXCLUDED') return ['Excluded. Bring it back for review first (below).'];
  const msgs = [...(d.queueFlags ?? []).map((f) => f.message), ...(d.definitionProblems ?? []), ...(d.evidenceProblems ?? [])];
  return [...new Set(msgs.flatMap((m) => m.split(/(?<=\.)\s+(?=[A-Z“"])/)).map((m) => m.trim()).filter((m) => m && !isBackable(m)))];
}

export const EXCLUDE_REASONS = ['AML, not account opening', 'Business customers only (we review individuals)', 'Duplicate of another rule', 'Other'] as const;

/** The groups of "AI suggests exclude", in order (owner, 27 Nov 2026). */
export const EXCLUDE_GROUPS = [
  { key: 'aml_after_opening', label: 'AML, after the account is open' },
  { key: 'legal_entity', label: 'Legal-entity customers' },
  { key: 'duplicate', label: 'Duplicates' },
  { key: 'other', label: 'Task design or other' },
] as const;
export const groupOf = (i: Pick<SimpleItem, 'ai'>) => (i.ai?.category && ['aml_after_opening', 'legal_entity', 'duplicate'].includes(i.ai.category) ? i.ai.category : 'other');
