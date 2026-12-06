import { CandidateRule, type CandidateCitation, type Locator } from '@praxis/shared';
import { lineOf } from '../document-reader';

/**
 * Maps one provider "rule" object (shaped by EXTRACTION_JSON_SCHEMA) to the canonical candidate. Unknown or
 * malformed fields become null/unknown; the rule is dropped only when it has neither a requirement nor a title.
 */
export function toCandidate(raw: unknown, citations: CandidateCitation[]): CandidateRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, max = 4000) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
  const arr = (v: unknown) => (Array.isArray(v) ? v.map((x) => str(x, 200)).filter((x): x is string => !!x).slice(0, 50) : []);
  const date = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const requirement = str(r.requirement);
  const title = str(r.title, 500) ?? requirement?.slice(0, 120) ?? null;
  if (!requirement && !title) return null;
  const exceptions = arr(r.exceptions);
  const kind = r.exceptionsKind === 'none' || r.exceptionsKind === 'listed' ? (r.exceptionsKind as 'none' | 'listed') : exceptions.length ? 'listed' : 'unknown';
  const parsed = CandidateRule.safeParse({
    title,
    requirement: requirement ?? '',
    requirementType: ['obligation', 'prohibition', 'permission', 'definition'].includes(r.requirementType as string) ? r.requirementType : 'unknown',
    applicability: { actors: arr(r.actors), actions: arr(r.actions), channels: arr(r.channels), locales: arr(r.locales), jurisdictions: arr(r.jurisdictions), conditionText: str(r.conditionText) },
    prerequisites: arr(r.prerequisites),
    exceptions: { kind, items: kind === 'listed' ? exceptions.map((statement) => ({ statement, conditions: null })) : [] },
    effective: { from: date(r.effectiveFrom), to: date(r.effectiveTo), conditionText: null },
    evidenceNeeds: arr(r.evidenceNeeds),
    uncertainty: arr(r.uncertainty),
    citations,
  });
  return parsed.success ? parsed.data : null;
}

/** A candidate is Needs definition when a reviewer must supply a core part before it can be reviewed (S1 R05). */
export function needsDefinition(c: CandidateRule): boolean {
  const a = c.applicability;
  const hasScope = a.universal || a.actors.length + a.actions.length + a.channels.length + a.entities.length > 0 || !!a.conditionText;
  return !c.requirement || c.requirementType === 'unknown' || !hasScope || c.citations.length === 0;
}

// Providers tokenise quotes ("customers only . Never"): spacing around punctuation is not a difference in wording.
const squash = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/ ?([.,;:!?)\]]) ?/g, '$1 ')
    .replace(/([([]) /g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

export interface ResolvedCitation {
  quote: string;
  locator: Locator;
  resolution: 'RESOLVED' | 'QUOTE_MISMATCH' | 'UNRESOLVED';
}

/**
 * Checks a proposed quote against Praxis's own reading of the exact document version (S2 §9). A page or line is only
 * recorded when the quote is found there; provider page numbers are never trusted on their own.
 */
export function resolveCitation(c: CandidateCitation, doc: { text: string; pages: string[]; format: string }): ResolvedCitation {
  const base: Locator = { kind: 'text_span', page: null, renditionPage: null, lineStart: null, lineEnd: null, charStart: null, charEnd: null, section: null, chunkId: c.chunkId ?? null, boxes: null };
  const q = squash(c.quote);
  if (q.length < 8) return { quote: c.quote, locator: { ...base, kind: 'manual_reference' }, resolution: 'UNRESOLVED' };
  if (doc.format === 'pdf' && doc.pages.length) {
    const order = c.page ? [c.page - 1, ...doc.pages.map((_, i) => i).filter((i) => i !== c.page! - 1)] : doc.pages.map((_, i) => i);
    for (const i of order) {
      if (i >= 0 && i < doc.pages.length && squash(doc.pages[i]!).includes(q)) return { quote: c.quote, locator: { ...base, kind: 'page_region', page: i + 1 }, resolution: 'RESOLVED' };
    }
    return { quote: c.quote, locator: { ...base, kind: 'page_region', page: null }, resolution: 'QUOTE_MISMATCH' };
  }
  const span = findSpan(doc.text, c.quote);
  if (!span) return { quote: c.quote, locator: base, resolution: 'QUOTE_MISMATCH' };
  return {
    quote: c.quote,
    locator: { ...base, charStart: span[0], charEnd: span[1], lineStart: lineOf(doc.text, span[0]), lineEnd: lineOf(doc.text, Math.max(span[0], span[1] - 1)) },
    resolution: 'RESOLVED',
  };
}

/**
 * Finds a quote in text and returns its exact [start, end) offsets in the original text. Tolerant only of spacing
 * (runs of whitespace, spaces a provider adds around punctuation), typographic quotes and dashes, letter case, and
 * Markdown emphasis or code marks (*, _, `) around words. Every word and punctuation mark must still be there, in order:
 * a quote that is not in the document stays a mismatch (PR-R02). Marks that join two words with no space between them
 * (America/New_York, snake_case) are part of the wording: the document must hold the same marks there, or the same
 * marks escaped (New\_York in Markdown), so the quote is found however its lines are broken (D-188).
 */
export function findSpan(text: string, quote: string): [number, number] | null {
  const exact = text.indexOf(quote);
  if (exact >= 0) return [exact, exact + quote.length];
  const parts = quote.normalize('NFKC').trim().match(/\s+|[\p{L}\p{N}]+|[^\s\p{L}\p{N}]/gu) ?? [];
  // Each word or punctuation mark, with what the quote has between it and the one before: spacing and Markdown marks.
  const tokens: { t: string; word: boolean; gap: string }[] = [];
  let gap = '';
  for (const p of parts) {
    if (/^\s+$/.test(p) || /^[*_`]$/.test(p)) gap += p;
    else {
      tokens.push({ t: p, word: /[\p{L}\p{N}]/u.test(p), gap });
      gap = '';
    }
  }
  if (!tokens.length || tokens.length > 800) return null;
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/['\u2018\u2019]/g, "['\u2018\u2019]").replace(/["\u201C\u201D]/g, '["\u201C\u201D]').replace(/[-\u2013\u2014]/g, '[-\u2013\u2014]');
  const MARKS = '[*_`]*';
  let re = esc(tokens[0]!.t);
  for (let i = 1; i < tokens.length; i++) {
    const a = tokens[i - 1]!;
    const b = tokens[i]!;
    // Next to punctuation, spacing is free. Two words the quote separates must stay separate words; two words it joins
    // with marks only (New_York) stay joined by the same marks.
    const join = !(a.word && b.word) ? '[\\s*_`]*' : /\s/.test(b.gap) ? `${MARKS}\\s+${MARKS}` : [...b.gap].map((m) => `\\\\?${esc(m)}`).join('');
    re += join + esc(b.t);
  }
  const m = new RegExp(re, 'iu').exec(text.normalize('NFKC'));
  return m ? [m.index, m.index + m[0].length] : null;
}
