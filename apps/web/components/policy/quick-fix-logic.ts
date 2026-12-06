import type { FixItem } from './fix-logic';

/**
 * Owner, 27 Nov 2026: "To fix anything I need to go back to Details page". Every blocker of "Correct, approve" has an
 * inline fix on the one-rule screen; none needs the full rule page. This maps each "To fix" item to its control (pure,
 * so a unit test can prove no blocker is left without one). The checks themselves are unchanged.
 */
export type InlineFix =
  | 'requirement' // write the requirement
  | 'type' // four buttons: obligation, prohibition, permission, definition
  | 'applies' // "It applies everywhere"
  | 'date' // a date, or the document's date
  | 'quote-add' // pick the exact words from the document and "Use for" the line
  | 'quote-fix' // remove a quote not found word for word, or fix its words
  | 'exceptions' // quote the exceptions, or "There are no exceptions"
  | 'condition' // "It always applies", or "Applies to…" with a fact and a value
  | 'library' // a dropdown (kind, issuer, evaluated for, process)
  | 'jurisdiction' // an ISO code, suggested from the document
  | 'change' // how it changes the version before
  | 'definition' // open the rule that defines the fact, on this screen
  | 'answer'; // the answer box (open question or the AI's question)

export function inlineFixFor(f: Pick<FixItem, 'field' | 'flag' | 'question' | 'quoteIndex' | 'target'>): InlineFix | null {
  if (f.question) return 'answer';
  if (f.quoteIndex !== undefined) return 'quote-fix';
  switch (f.field) {
    case 'requirement':
      return 'requirement';
    case 'type':
      return 'type';
    case 'applies':
      return 'applies';
    case 'effective':
      return 'date';
    case 'quotes':
      return f.target === 'exceptions' ? 'exceptions' : f.target ? 'quote-add' : null;
    case 'condition':
      return f.flag === 'definition_not_approved' ? 'definition' : 'condition';
    case 'kind':
    case 'issuer':
    case 'subject':
    case 'process':
      return 'library';
    case 'jurisdiction':
      return 'jurisdiction';
    case 'change':
      return 'change';
    default:
      return null;
  }
}

/** The facts a "definition not approved" message names ("This rule depends on us_person, …, whose definition …"). */
export const dependsOn = (message: string) => (/depends on ([^,]+(?:, [^,]+)*?), whose/.exec(message)?.[1] ?? '').split(/,\s*/).filter(Boolean);

/** Library values suggested from the rule's document (its jurisdiction and kind); the reviewer confirms with Save. */
export function suggestedLibrary(doc: { jurisdiction?: string | null; libraryKind?: string | null; title?: string } | null): { jurisdiction?: string; issuer?: string; kind?: string } {
  if (!doc) return {};
  const j = (doc.jurisdiction ?? '').trim().toUpperCase();
  const out: { jurisdiction?: string; issuer?: string; kind?: string } = {};
  if (/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(j)) out.jurisdiction = j;
  if (doc.libraryKind === 'bank_policy') Object.assign(out, { issuer: 'bank', kind: 'policy' });
  else if (doc.libraryKind === 'official_text') Object.assign(out, { issuer: j.includes('-') ? 'state' : 'federal', kind: 'regulation' });
  else if (/federal/i.test(doc.title ?? '')) Object.assign(out, { issuer: 'federal', kind: 'regulation', jurisdiction: out.jurisdiction ?? 'US' });
  return out;
}
