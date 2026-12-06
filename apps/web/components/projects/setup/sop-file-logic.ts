import { SOP_ID, sopChoiceProblems, type SopChoice, type SopHeading } from '@praxis/shared';

/**
 * D-186 (A2; 2 Dec 2026): the SOP upload's pure logic, shared by its screen and its tests. One file may hold several
 * SOPs: the API lists the headings found; the PM ticks the SOPs to add and can change each id and title. The same
 * checks as the API decide what the Add button says when it is disabled.
 */
export interface SopFileHeading extends SopHeading {
  /** The heading's title, else the SOP's title in the library, else the design's (for an id alone). */
  suggestedTitle: string;
  /** The SOP with this id in the library (its newest version), if any. */
  current: { version: number; title: string } | null;
  /** The design run that listed this SOP as "Text needed", if any. */
  listedByDesign: string | null;
}
export interface SopFilePlan {
  fileName: string;
  sha256: string;
  format: string;
  preambleChars: number;
  headings: SopFileHeading[];
}
export interface SopRow {
  ticked: boolean;
  sopId: string;
  title: string;
}
export interface SopAdded {
  sopId: string;
  version: number;
  created: boolean;
}

/** Every SOP found starts ticked, with the id and title the file (or the library, or the design) gives it. */
export const initialRows = (plan: SopFilePlan): SopRow[] => plan.headings.map((h) => ({ ticked: true, sopId: h.sopId, title: h.suggestedTitle }));

export const choicesOf = (rows: SopRow[]): SopChoice[] => rows.flatMap((r, index) => (r.ticked ? [{ index, sopId: r.sopId.trim(), title: r.title.trim() }] : []));

/** The Add button's words, and every reason it is disabled (empty = it isn't). */
export function sopFileAction(plan: SopFilePlan, rows: SopRow[]): { label: string; count: number; problems: string[] } {
  const chosen = choicesOf(rows);
  const count = chosen.length;
  return { label: count ? `Add ${count} SOP${count === 1 ? '' : 's'}` : 'Add SOPs', count, problems: sopChoiceProblems(plan.headings, chosen) };
}

/** What a heading is to the library, or what happens to its text when it isn't ticked. */
export function rowNote(plan: SopFilePlan, rows: SopRow[], i: number): string {
  const h = plan.headings[i]!;
  const r = rows[i]!;
  if (!r.ticked) {
    const above = rows.slice(0, i).map((x, j) => ({ x, j })).filter(({ x }) => x.ticked).pop();
    return above ? `Not added on its own: its text stays in ${above.x.sopId.trim() || `the SOP on line ${plan.headings[above.j]!.line}`}.` : 'Not added: it comes before the first ticked SOP.';
  }
  const id = r.sopId.trim();
  if (id !== h.sopId) return `The file calls it ${h.sopId}.`;
  if (h.current) return `Next version of ${id} (now version ${h.current.version}).`;
  if (h.listedByDesign) return `New SOP, listed by design run ${h.listedByDesign}.`;
  return 'New SOP.';
}

/** Why the single upload (a file or pasted text) is disabled (null = it isn't). */
export function singleSopProblem(s: { mode: 'file' | 'text'; sopId: string; title: string; hasFile: boolean; text: string }): string | null {
  const id = s.sopId.trim();
  if (!id && !s.title.trim()) return 'Enter the SOP’s id and title.';
  if (!id) return 'Enter the SOP id.';
  if (!SOP_ID.test(id)) return `“${id}” can’t be an SOP id: use capitals, digits and hyphens, starting with a letter, up to 40 characters (TRIAGE-01).`;
  if (!s.title.trim()) return 'Enter the title.';
  if (s.mode === 'file' && !s.hasFile) return 'Choose the SOP file.';
  if (s.mode === 'text' && !s.text.trim()) return 'Paste the SOP’s text.';
  return null;
}

const join = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** What adding the file's SOPs did, in one line. */
export function addedMessage(added: SopAdded[]): string {
  const made = added.filter((a) => a.created).map((a) => `${a.sopId} (version ${a.version})`);
  const same = added.filter((a) => !a.created).map((a) => `${a.sopId} already has the same text as version ${a.version}`);
  return [made.length ? `Added ${join(made)}. Review and approve each.` : '', same.length ? `${join(same)}.` : ''].filter(Boolean).join(' ');
}
