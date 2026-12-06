/**
 * Owner, 27 Nov 2026: "I cannot change the rule book or policy." When a line has no words from the document, the
 * system looks for the document's own words that back it: in table cells, headings and text wrapped over lines. The
 * match ignores spacing, letter case, Markdown marks and PDF line breaks (and hyphenation), but what it returns is
 * always the document's exact text (a substring of it), so the quote check finds it word for word. Deterministic, no
 * AI and no cost. It never invents words: below the thresholds it returns null.
 */
const STOP = new Set('a an and are as at be by for from has have if in into is it its of on or that the their them then there these this to was were which who will with must shall may should can not no any all each every other than such only also be been being our we you your us he she they his her its an'.split(' '));

type Tok = { w: string; start: number; end: number };
const tokens = (s: string, offset = 0): Tok[] => [...s.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu)].map((m) => ({ w: m[0].toLowerCase().replace(/[’]/g, "'"), start: offset + m.index!, end: offset + m.index! + m[0].length }));
const content = (ts: readonly Tok[]) => ts.filter((t) => t.w.length > 1 && !STOP.has(t.w));
const stem = (w: string) => w.replace(/(?:'s|ies|es|s)$/, (m) => (m === 'ies' ? 'y' : ''));

export interface WordsMatch {
  /** The document's exact text. */
  quote: string;
  start: number;
  end: number;
  /** Share of the line's content words found in the passage (0–1). */
  recall: number;
  /** Share of the passage's content words that are the line's (0–1). */
  precision: number;
}

/** Segments where backing words live: lines, table cells, and runs of 2–3 lines (wrapped text, a cell split over lines). */
function segments(text: string): { start: number; end: number }[] {
  const lines: { start: number; end: number }[] = [];
  let at = 0;
  for (const l of text.split('\n')) {
    lines.push({ start: at, end: at + l.length });
    at += l.length + 1;
  }
  const out: { start: number; end: number }[] = [];
  for (const [i, l] of lines.entries()) {
    out.push(l);
    // Table cells: "| Minor | U.S. Passport (unexpired) |" → each cell, and each pair of neighbouring cells.
    const raw = text.slice(l.start, l.end);
    if (raw.includes('|')) {
      const cells: { start: number; end: number }[] = [];
      let c = l.start;
      for (const part of raw.split('|')) {
        if (part.trim()) cells.push({ start: c, end: c + part.length });
        c += part.length + 1;
      }
      out.push(...cells);
      for (let k = 0; k + 1 < cells.length; k++) out.push({ start: cells[k]!.start, end: cells[k + 1]!.end });
    }
    // Sentences inside a long line.
    for (const m of raw.matchAll(/[^.!?;]+[.!?;]?/g)) if (m[0].trim().length > 12 && m[0].length < raw.length) out.push({ start: l.start + m.index!, end: l.start + m.index! + m[0].length });
    for (const n of [2, 3]) if (i + n <= lines.length) out.push({ start: l.start, end: lines[i + n - 1]!.end });
  }
  return out;
}

/** Trims Markdown and table marks from the ends of a passage, keeping the document's exact words inside. */
function tidy(text: string, start: number, end: number): { start: number; end: number } {
  while (start < end && /[\s|#>*_`\-•]/.test(text[start]!)) start++;
  while (end > start && /[\s|*_`]/.test(text[end - 1]!)) end--;
  return { start, end };
}

export function findDocumentWords(text: string, line: string, opts: { minRecall?: number; minPrecision?: number } = {}): WordsMatch | null {
  const want = content(tokens(line));
  if (want.length < 2) return null;
  const wantSet = new Set(want.map((t) => stem(t.w)));
  const minRecall = opts.minRecall ?? 0.6;
  const minPrecision = opts.minPrecision ?? 0.34;
  let best: (WordsMatch & { score: number }) | null = null;
  for (const seg of segments(text)) {
    const have = content(tokens(text.slice(seg.start, seg.end), seg.start));
    if (!have.length || have.length > want.length * 4 + 12) continue;
    const haveSet = new Set(have.map((t) => stem(t.w)));
    const hit = [...wantSet].filter((w) => haveSet.has(w)).length;
    const recall = hit / wantSet.size;
    const precision = have.filter((t) => wantSet.has(stem(t.w))).length / have.length;
    if (recall < minRecall || precision < minPrecision || hit < Math.min(3, wantSet.size)) continue;
    const score = (2 * recall * precision) / (recall + precision) - (seg.end - seg.start) / 1e6;
    if (!best || score > best.score) {
      const t = tidy(text, seg.start, seg.end);
      best = { quote: text.slice(t.start, t.end), start: t.start, end: t.end, recall, precision, score };
    }
  }
  if (!best || best.quote.trim().length < 8) return null;
  const { score: _score, ...match } = best;
  return match;
}
