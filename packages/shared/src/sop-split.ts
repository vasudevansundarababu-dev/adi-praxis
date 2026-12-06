import { SOP_ID } from './template-profile/v2-content';

/**
 * D-186 (A2; 2 Dec 2026): one file holding several SOPs. Each SOP starts with a line that begins with its id, as a
 * heading: "SOP-L1-TRIAGE — Level 1 alert triage", "## ESC-02: Level 2 escalation", "**ESC-03.** Urgent routing".
 * Pure and deterministic: the same text always gives the same headings, so the API reads the file again when the PM
 * adds the SOPs, and saves exactly what the review showed.
 */
export interface SopHeading {
  /** In the file's order, from 0. */
  index: number;
  /** The heading's line, from 1. */
  line: number;
  /** Where the heading's line starts in the text. */
  start: number;
  sopId: string;
  /** The heading's title ('' when the line holds only the id). */
  title: string;
  /** The heading's part of the text, from its line to the next heading's line. */
  chars: number;
  /** Of which under the heading's line (0 = nothing under it). */
  bodyChars: number;
  /** The first words under the heading, for the review. */
  preview: string;
}

export interface SopChoice {
  /** The heading's index. */
  index: number;
  sopId: string;
  title: string;
}

/** The most SOP headings one file may hold. */
export const MAX_SOPS_PER_FILE = 50;
/** An SOP's title, as the single upload takes it. */
export const SOP_TITLE_MAX = 300;
export const NO_SOPS_FOUND = 'No SOP found in this file. Each SOP starts with a line that begins with its id, such as “SOP-L1-TRIAGE — Level 1 alert triage” or “## ESC-02: Level 2 escalation”.';

/** A heading on a plain line (not a Markdown heading) is short, like a heading; a sentence is not one. */
const PLAIN = { chars: 120, words: 14 };
/** A line's start: an optional Markdown heading mark, then the id (capitals and digits with at least one hyphen). */
const START = /^(#{1,6}[ \t]+)?[*_]{0,2}([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+)[*_]{0,2}(.*)$/;
const FENCE = /^(```|~~~)/;
const PREVIEW = 160;

/** Emphasis marks and a Markdown heading's closing #s off a title. */
const clean = (s: string) =>
  s
    .replace(/[ \t]+#+[ \t]*$/, '')
    .replace(/^[*_\s]+|[*_\s]+$/g, '')
    .trim();

/** The title after a heading's id ('' for the id alone), or null when the line isn't a heading. */
function titleAfter(rest: string, markdown: boolean): string | null {
  const r = rest.replace(/^([.:—–])[*_]{1,2}/, '$1');
  if (!r.replace(/[*_\s]/g, '')) return '';
  const m = /^[ \t]*[—–:][ \t]*(.*)$/.exec(r) ?? /^\.(?:[ \t]+(.*))?$/.exec(r) ?? /^[ \t]+-[ \t]+(.*)$/.exec(r) ?? (markdown ? /^[ \t]+(.*)$/.exec(r) : null);
  return m ? clean(m[1] ?? '') : null;
}

const preview = (body: string) => {
  const s = body.replace(/\s+/g, ' ').trim();
  if (s.length <= PREVIEW) return s;
  const at = s.slice(0, PREVIEW).lastIndexOf(' ');
  return `${s.slice(0, at > PREVIEW / 2 ? at : PREVIEW)}…`;
};

/** The SOP headings in a file's text, in order. Lines inside fenced code blocks are never headings. Pure. */
export function splitSops(text: string): SopHeading[] {
  const found: { line: number; start: number; lineEnd: number; sopId: string; title: string }[] = [];
  let pos = 0;
  let lineNo = 0;
  let fenced = false;
  for (const raw of text.split('\n')) {
    const start = pos;
    lineNo++;
    pos += raw.length + 1;
    const t = raw.trim();
    if (FENCE.test(t)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || !t) continue;
    const m = START.exec(t);
    if (!m || !SOP_ID.test(m[2]!)) continue;
    const markdown = !!m[1];
    const title = titleAfter(m[3]!, markdown);
    if (title === null || title.length > (markdown ? SOP_TITLE_MAX : PLAIN.chars)) continue;
    if (!markdown && title.split(/\s+/).filter(Boolean).length > PLAIN.words) continue;
    found.push({ line: lineNo, start, lineEnd: start + raw.length, sopId: m[2]!, title });
  }
  return found.map((h, index) => {
    const end = found[index + 1]?.start ?? text.length;
    const body = text.slice(Math.min(h.lineEnd, end), end).trim();
    return { index, line: h.line, start: h.start, sopId: h.sopId, title: h.title, chars: text.slice(h.start, end).trimEnd().length, bodyChars: body.length, preview: preview(body) };
  });
}

/**
 * The text of each ticked SOP: from its heading's line to the next ticked heading's line. A heading that isn't ticked
 * stays in the SOP above it; text before the first ticked heading is in none. Pure.
 */
export function sopSections(text: string, headings: SopHeading[], chosen: number[]): { index: number; text: string }[] {
  const starts = [...new Set(chosen)]
    .filter((i) => headings[i])
    .sort((a, b) => a - b)
    .map((i) => headings[i]!);
  return starts.map((h, k) => ({ index: h.index, text: text.slice(h.start, starts[k + 1]?.start ?? text.length).trimEnd() }));
}

/** Why the ticked SOPs can't be added, in the PM's words (empty = they can). The API and the screen both use it. Pure. */
export function sopChoiceProblems(headings: Pick<SopHeading, 'line' | 'chars' | 'bodyChars'>[], chosen: SopChoice[]): string[] {
  if (!headings.length) return [NO_SOPS_FOUND];
  if (headings.length > MAX_SOPS_PER_FILE) return [`This file has ${headings.length} SOP headings; one file can hold up to ${MAX_SOPS_PER_FILE}. Split it into smaller files.`];
  if (!chosen.length) return ['Tick at least one SOP to add.'];
  const out: string[] = [];
  const picked = new Set(chosen.map((c) => c.index));
  const ids = new Map<string, number>();
  for (const c of [...chosen].sort((a, b) => a.index - b.index)) {
    const h = headings[c.index];
    if (!h) {
      out.push('The file has changed since you chose it: choose it again.');
      continue;
    }
    const id = c.sopId.trim();
    const title = c.title.trim();
    const name = id || `The SOP on line ${h.line}`;
    if (!id) out.push(`The SOP on line ${h.line} needs an id.`);
    else if (!SOP_ID.test(id)) out.push(`“${id}” can’t be an SOP id: use capitals, digits and hyphens, starting with a letter, up to 40 characters (TRIAGE-01).`);
    if (!title) out.push(`${name} needs a title.`);
    else if (title.length > SOP_TITLE_MAX) out.push(`${name}: the title is longer than ${SOP_TITLE_MAX} characters.`);
    // Its text: its own, and that of each heading after it that isn't ticked.
    let body = h.bodyChars;
    for (let j = c.index + 1; j < headings.length && !picked.has(j); j++) body += headings[j]!.chars;
    if (!body) out.push(`${name} has no text under its heading: untick it, or add its text in the file.`);
    if (id) ids.set(id, (ids.get(id) ?? 0) + 1);
  }
  for (const [id, n] of ids) if (n > 1) out.push(`${n} SOPs have the id ${id}: give each its own id, or untick all but one.`);
  return out;
}
