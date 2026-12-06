import { PROJECT_POLICY_ID_PATTERN, REQUIREMENT_TYPES } from '@praxis/shared';

/**
 * D-163 (the UC2–UC4 rehearsal, 1 Dec 2026): the pure parts of "Add a rule by hand" (add-rule.tsx). They live outside the
 * "use client" module so the server-rendered Policy page can call them too.
 */
/** D-180: a typed key is the rule's id exactly as typed, so it must be a valid id. */
export const RULE_KEY_HINT = PROJECT_POLICY_ID_PATTERN;
export const REQUIREMENT_TYPE_LABEL: Record<(typeof REQUIREMENT_TYPES)[number], string> = {
  obligation: 'Obligation (must)',
  prohibition: 'Prohibition (must not)',
  permission: 'Permission (may)',
  definition: 'Definition',
  unknown: 'Not sure yet',
};

/** Each document's latest version, as the form lists them. Pure. */
export const latestVersions = (items: { id: string; title: string; versions: { id: string; version: number }[] }[]) =>
  items.flatMap((d) => (d.versions[0] ? [{ id: d.id, title: d.title, versionId: d.versions[0].id, version: d.versions[0].version }] : []));

/**
 * R-12 (rehearsal, after D-163): the document the form uses. The first document can arrive after the form was first
 * shown (pasted on the same visit), and a chosen one can disappear; then the first listed document is used, as the
 * select shows. Pure.
 */
export const chosenDocument = (chosen: string, documents: { versionId: string }[]) =>
  documents.some((d) => d.versionId === chosen) ? chosen : (documents[0]?.versionId ?? '');

export interface ManualRuleInput {
  documentVersionId: string;
  ruleKey: string;
  title: string;
  quote: string;
  requirementType: (typeof REQUIREMENT_TYPES)[number];
  always: boolean;
}

/** What is wrong with the form, in plain words (empty = it can be sent). Pure. */
export function manualRuleProblems(i: ManualRuleInput): string[] {
  const out: string[] = [];
  if (!i.documentVersionId) out.push('Choose the document the rule comes from.');
  if (i.ruleKey.trim() && !RULE_KEY_HINT.test(i.ruleKey.trim())) out.push('The rule key uses letters, digits, dots, hyphens and underscores only (up to 80), starting with a letter or a digit.');
  if (!i.title.trim()) out.push('Give the rule a title.');
  if (!i.quote.trim()) out.push('Paste the rule’s words from the document.');
  return out;
}

/**
 * The request for `POST /projects/{id}/policy/rules`. The rule's text is the quoted words, which are also its source
 * citation, so the server checks them against the document. "Applies always" is a universal scope with condition null;
 * otherwise both are left for the rule's page, and the rule starts in Needs definition (as an extracted candidate with no
 * scope does). Pure.
 */
export function manualRuleRequest(i: ManualRuleInput) {
  const quote = i.quote.trim();
  return {
    documentVersionId: i.documentVersionId,
    ruleKey: i.ruleKey.trim() || null,
    body: { title: i.title.trim(), requirement: quote, requirementType: i.requirementType, ...(i.always ? { applicability: { universal: true }, condition: null } : {}) },
    citations: [{ fieldPath: 'requirement', role: 'supports' as const, quote }],
  };
}
