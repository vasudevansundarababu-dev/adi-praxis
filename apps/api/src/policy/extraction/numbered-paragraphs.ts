import type { CandidateRule } from '@praxis/shared';
import { findSpan } from './normalise';

/**
 * D-185 (A1; design D-201; 2 Dec 2026): a bank's numbered paragraph ("PIL-TRG-US-01. For scenario …") is one rule,
 * keyed by its number exactly. An extractor may read one paragraph as several rules: in the UC1 US pilot, three numbered
 * paragraphs became eight rules. This pass runs after the extractor and before any rule is saved. It puts the
 * candidates of one numbered paragraph back together as one rule, whose requirement is the paragraph's own words.
 * It is deterministic: no AI decides it. A candidate outside a numbered paragraph passes through as it is.
 */

/**
 * A paragraph's number: an id of capitals and digits with at least one hyphen, then a full stop, at the start of a line.
 * Markdown heading, bullet or emphasis marks around it are allowed ("**PIL-CLS-01.**").
 */
const NUMBER = /^(?:#{1,6}\s+|[-*+]\s+|>\s*)?[*_]{0,2}([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)[*_]{0,2}\.[*_]{0,2}(?:\s+|$)/;
/** A rule id is up to 80 characters: a longer number isn't taken as one, leaving room for -2, -3, … when it is already used. */
const MAX_NUMBER = 72;
/** The schema's limits (CandidateRule): a title, a requirement or a quote, a list item, and the list lengths. */
const MAX = { title: 200, text: 4000, item: 200, list: 50, precedence: 20, exceptions: 20, citations: 40 };

export interface NumberedParagraph {
  number: string;
  /** [start, end) in the document's text. */
  start: number;
  end: number;
  text: string;
  /** The paragraph's words after its number. */
  body: string;
}

/** The document's numbered paragraphs. One runs from a numbered line to the next blank line or the next numbered line. Pure. */
export function numberedParagraphs(text: string): NumberedParagraph[] {
  const out: NumberedParagraph[] = [];
  let cur: { number: string; start: number; bodyAt: number; end: number } | null = null;
  const close = () => {
    if (cur) {
      const t = text.slice(cur.start, cur.end);
      out.push({ number: cur.number, start: cur.start, end: cur.end, text: t, body: text.slice(cur.bodyAt, cur.end).replace(/\s+/g, ' ').trim() });
    }
    cur = null;
  };
  let pos = 0;
  for (const raw of text.split('\n')) {
    const lineStart = pos;
    pos += raw.length + 1;
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (!line.trim()) {
      close();
      continue;
    }
    const indent = line.length - line.trimStart().length;
    const m = NUMBER.exec(line.slice(indent));
    if (m && m[1]!.length <= MAX_NUMBER) {
      close();
      cur = { number: m[1]!, start: lineStart + indent, bodyAt: lineStart + indent + m[0].length, end: lineStart + line.length };
    } else if (cur) cur.end = lineStart + line.length;
  }
  close();
  return out;
}

/** Where a candidate sits in the document: its requirement quote, else its requirement, else any other quote. */
function spanOf(text: string, c: CandidateRule): [number, number] | null {
  const quotes = [...c.citations.filter((x) => x.fieldPath === 'requirement').map((x) => x.quote), c.requirement, ...c.citations.filter((x) => x.fieldPath !== 'requirement').map((x) => x.quote)];
  for (const q of quotes) {
    if (!q?.trim()) continue;
    const s = findSpan(text, q);
    if (s) return s;
  }
  return null;
}

export interface ExtractedRule {
  candidate: CandidateRule;
  /** The paragraph's number, the rule's id exactly (null = the candidate's own key, as before). */
  ruleKey: string | null;
  /** How many of the extractor's candidates this rule is. */
  parts: number;
}

/**
 * The extractor's candidates as the rules to save: one per numbered paragraph, keyed by its number, and every other
 * candidate as it is, in the order the extractor gave them. Pure.
 */
export function oneRulePerNumberedParagraph(text: string, candidates: CandidateRule[]): ExtractedRule[] {
  const paragraphs = numberedParagraphs(text);
  if (!paragraphs.length) return candidates.map((candidate) => ({ candidate, ruleKey: null, parts: 1 }));
  type Group = { paragraph: NumberedParagraph; members: CandidateRule[] };
  const slots: (ExtractedRule | Group)[] = [];
  const groups = new Map<NumberedParagraph, Group>();
  for (const c of candidates) {
    const s = spanOf(text, c);
    const p = s ? (paragraphs.find((x) => s[0] >= x.start && s[0] < x.end) ?? null) : null;
    if (!p) {
      slots.push({ candidate: c, ruleKey: null, parts: 1 });
      continue;
    }
    let g = groups.get(p);
    if (!g) {
      g = { paragraph: p, members: [] };
      groups.set(p, g);
      slots.push(g);
    }
    g.members.push(c);
  }
  return slots.flatMap((x) => ('paragraph' in x ? merge(text, x.paragraph, x.members) : [x]));
}

const json = (v: unknown) => JSON.stringify(v ?? null);
const cut = (s: string, max: number) => {
  if (s.length <= max) return s;
  const at = s.slice(0, max - 1).lastIndexOf(' ');
  return `${s.slice(0, at > max / 2 ? at : max - 1).replace(/[\s,;:.–—-]+$/, '')}…`;
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Items of one list across the members, without repeats, and where each member's item i landed. */
function union<T>(members: CandidateRule[], get: (c: CandidateRule) => T[], max: number, key: (t: T) => string = json) {
  const out: T[] = [];
  const at = new Map<string, number>();
  const moved: Map<number, number>[] = [];
  members.forEach((c, k) => {
    const m = new Map<number, number>();
    get(c).forEach((t, i) => {
      const kk = key(t);
      let j = at.get(kk);
      if (j === undefined && out.length < max) {
        j = out.length;
        out.push(t);
        at.set(kk, j);
      }
      if (j !== undefined) m.set(i, j);
    });
    moved[k] = m;
  });
  return { out, moved };
}

const LISTS = ['applicability.actors', 'applicability.actions', 'applicability.entities', 'applicability.channels', 'applicability.locales', 'applicability.jurisdictions', 'prerequisites', 'evidenceNeeds', 'uncertainty', 'precedence', 'exceptions.items'] as const;
type ListPath = (typeof LISTS)[number];
const LIST_PATH = new RegExp(`^(${LISTS.map(escape).join('|')})\\.(\\d+)(.*)$`);

function merge(text: string, p: NumberedParagraph, members: CandidateRule[]): ExtractedRule[] {
  // The whole paragraph with its number: with single spaces when the quote resolver finds it so, else exactly as in the
  // document (the resolver can't match an id such as America/New_York across lines once its spacing is changed).
  const spaced = p.text.replace(/\s+/g, ' ').trim();
  const quote = findSpan(text, spaced) ? spaced : p.text;
  // A paragraph longer than a rule can hold stays as the extractor read it.
  if (!p.body || quote.length > MAX.text) return members.map((candidate) => ({ candidate, ruleKey: null, parts: 1 }));
  const first = members[0]!;
  const n = members.length;
  const same = <T>(get: (c: CandidateRule) => T) => members.every((c) => json(get(c)) === json(get(first)));
  const notes: string[] = [];

  const ownTitle = (c: CandidateRule) => c.title.replace(new RegExp(`^${escape(p.number)}[\\s.:–—-]*`), '').trim() || c.title;
  const titles = [...new Map(members.map((c) => [ownTitle(c).toLowerCase(), ownTitle(c)])).values()];
  const title = cut(n === 1 ? first.title : titles.join('; '), MAX.title);

  const kinds = [...new Set(members.map((c) => c.requirementType))];
  const requirementType = kinds.length === 1 ? kinds[0]! : 'unknown';
  if (n > 1) notes.push(cut(`One numbered paragraph (${p.number}) the extractor read as ${n} rules; it is one rule here.`, MAX.item));
  if (kinds.length > 1) notes.push(cut(`Its parts were read as different kinds of rule (${kinds.join(', ')}); choose one.`, MAX.item));
  if (!same((c) => c.effective)) notes.push('Its parts had different effective dates; check them.');
  if (!same((c) => c.visibility)) notes.push('Its parts had different visibility; check who sees this rule.');

  const lists = {} as Record<ListPath, { out: unknown[]; moved: Map<number, number>[] }>;
  const A = ['actors', 'actions', 'entities', 'channels', 'locales', 'jurisdictions'] as const;
  for (const a of A) lists[`applicability.${a}`] = union(members, (c) => c.applicability[a], MAX.list, (t) => String(t).toLowerCase());
  lists.prerequisites = union(members, (c) => c.prerequisites, MAX.list, (t) => String(t).toLowerCase());
  lists.evidenceNeeds = union(members, (c) => c.evidenceNeeds, MAX.list, (t) => String(t).toLowerCase());
  lists.uncertainty = union(members, (c) => c.uncertainty, MAX.list - notes.length, (t) => String(t).toLowerCase());
  lists.precedence = union(members, (c) => c.precedence, MAX.precedence, (t) => `${t.ruleKey}|${t.relation}`);
  lists['exceptions.items'] = union(members, (c) => c.exceptions.items, MAX.exceptions);
  const conditions = [...new Set(members.map((c) => c.applicability.conditionText?.trim()).filter((x): x is string => !!x))];
  const exceptionItems = lists['exceptions.items'].out as CandidateRule['exceptions']['items'];

  // Each member's quotes, but the requirement's: its list items' quotes follow them to where they landed in the rule.
  const citations: CandidateRule['citations'] = [{ fieldPath: 'requirement', role: 'supports', quote, page: members.flatMap((c) => c.citations.filter((x) => x.fieldPath === 'requirement' && x.page !== null).map((x) => x.page))[0] ?? null, chunkId: null, lineStart: null, lineEnd: null, confidence: null }];
  const seen = new Set([`requirement|${quote}`]);
  members.forEach((c, k) => {
    for (const x of c.citations) {
      if (x.fieldPath === 'requirement' || x.fieldPath === 'title') continue;
      let fieldPath = x.fieldPath;
      const m = LIST_PATH.exec(fieldPath);
      if (m) {
        const j = lists[m[1] as ListPath].moved[k]?.get(Number(m[2]));
        if (j === undefined) continue;
        fieldPath = `${m[1]}.${j}${m[3]}`;
      }
      const id = `${fieldPath}|${x.quote}`;
      if (seen.has(id) || citations.length >= MAX.citations) continue;
      seen.add(id);
      citations.push({ ...x, fieldPath });
    }
  });

  const candidate: CandidateRule = {
    ...first,
    ruleKey: p.number,
    title,
    requirement: p.body,
    requirementType,
    applicability: {
      universal: members.every((c) => c.applicability.universal),
      actors: lists['applicability.actors'].out as string[],
      actions: lists['applicability.actions'].out as string[],
      entities: lists['applicability.entities'].out as string[],
      channels: lists['applicability.channels'].out as string[],
      locales: lists['applicability.locales'].out as string[],
      jurisdictions: lists['applicability.jurisdictions'].out as string[],
      conditionText: conditions.length ? cut(conditions.join('; '), MAX.text) : null,
    },
    prerequisites: lists.prerequisites.out as string[],
    precedence: lists.precedence.out as CandidateRule['precedence'],
    exceptions: { kind: exceptionItems.length ? 'listed' : members.every((c) => c.exceptions.kind === 'none') ? 'none' : 'unknown', items: exceptionItems },
    evidenceNeeds: lists.evidenceNeeds.out as string[],
    verificationHint: members.map((c) => c.verificationHint).find((h) => !!h) ?? null,
    uncertainty: [...notes, ...(lists.uncertainty.out as string[])].slice(0, MAX.list),
    citations,
  };
  // Parts the members don't share are left for the PM rather than taken from one of them.
  for (const k of ['annotation', 'condition', 'library'] as const) if (!same((c) => c[k])) delete candidate[k];
  return [{ candidate, ruleKey: p.number, parts: n }];
}
