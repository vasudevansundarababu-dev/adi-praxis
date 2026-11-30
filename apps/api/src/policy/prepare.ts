import { PolicyRuleBody } from '@praxis/shared';
import type { PolicyDocumentVersion } from '@prisma/client';
import { checkPackageFor, type CheckPackage } from './rule-check';
import { projectFactCatalog } from './fact-catalog';
import type { Db, Tx } from '../db';
import type { AuditInput } from '../platform/audit';
import { findDocumentWords } from './document-words';
import { normaliseJurisdiction } from './enrich';
import { resolveCitation } from './extraction/normalise';
import { editRule, type CitationEdit } from './rules';
import { storeSuggestion } from './suggestions';
import { clarifiedLines } from './backing';
import { definedFacts } from './fact-catalog';
import { checkRule, type Fixed } from './rule-check';
import { derivedAsFact } from '@praxis/shared';

/**
 * Owner, 27 Nov 2026: before the expert clicks "✓ Correct, approve", the system does what it can for every line, so
 * the expert never edits text to match the document:
 * - attaches the document's real words to a line that has none (found by findDocumentWords; stored exactly as the
 *   document has them, and kept only if the quote check finds them word for word);
 * - replaces a stored quote that isn't in the document with the document's own words when they can be found (else the
 *   screen offers "Remove this quote");
 * - "always applies" where no condition was set, and "applies everywhere" where nothing says where;
 * - library details defaulted from the document (kind, issuer, jurisdiction) and the process when the environment has one.
 * One ordinary rule edit by the system (audited, every check runs again); a person still approves.
 */
export const PREPARE_ACTOR = 'system:prepare';

export interface PrepDoc {
  versionId: string;
  text: string;
  pages: string[];
  format: string;
  document: { libraryKind: string | null; jurisdiction: string | null; title: string; effectiveFrom?: string | null };
}
type Cite = { documentVersionId: string; fieldPath: string; role: string; quote: string; resolution: string; section: string | null };

const pathLike = (q: string) => !/\s/.test(q.trim());
const FIELD_PATH = /^rules\.\d+\.[A-Za-z_.]+$/;
const resolves = (doc: PrepDoc, quote: string) => resolveCitation({ fieldPath: 'requirement', role: 'supports', quote, page: null, chunkId: null, lineStart: null, lineEnd: null, confidence: null }, doc).resolution === 'RESOLVED';

/** The document's own words for `line`, searching the rule's documents first, then the project's. */
function wordsFor(line: string | null | undefined, docs: readonly PrepDoc[]): { doc: PrepDoc; quote: string } | null {
  if (!line?.trim()) return null;
  for (const doc of docs) {
    const sources = doc.format === 'pdf' && doc.pages.length ? doc.pages : [doc.text];
    for (const t of sources) {
      const m = findDocumentWords(t, line);
      if (m && resolves(doc, m.quote)) return { doc, quote: m.quote };
    }
  }
  return null;
}

/** Library defaults from a document (the same as the screen's suggestion). */
export function libraryDefaults(doc: PrepDoc['document'] | null): { kind?: string; issuer?: string; jurisdiction?: string } {
  if (!doc) return {};
  const j = normaliseJurisdiction(doc.jurisdiction) ?? null;
  const out: { kind?: string; issuer?: string; jurisdiction?: string } = j ? { jurisdiction: j } : {};
  if (doc.libraryKind === 'bank_policy') Object.assign(out, { issuer: 'bank', kind: 'policy' });
  else if (doc.libraryKind === 'official_text') Object.assign(out, { issuer: j?.includes('-') ? 'state' : 'federal', kind: 'regulation' });
  return out;
}

/** What the system would change on one rule (pure). */
export function planPrepare(bodyIn: PolicyRuleBody, citations: readonly Cite[], docs: readonly PrepDoc[], opts: { process?: string | null; approvedBefore?: PolicyRuleBody | null; clarified?: readonly string[] } = {}): { body: PolicyRuleBody; citations: CitationEdit[]; changes: string[] } {
  let body = bodyIn;
  const changes: string[] = [];
  const cited = new Set(citations.map((c) => c.documentVersionId));
  const ordered = [...docs.filter((d) => cited.has(d.versionId)), ...docs.filter((d) => !cited.has(d.versionId))];
  const out: CitationEdit[] = citations.map((c) => ({ documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role as CitationEdit['role'], quote: c.quote, section: c.section }));
  const ok = (prefix: string) => citations.some((c) => c.resolution === 'RESOLVED' && c.fieldPath.startsWith(prefix));

  // 1. A stored quote that isn't in the document: the document's own words, when they can be found.
  const drop = new Set<number>();
  const replaced: string[] = [];
  citations.forEach((c, i) => {
    if (c.resolution === 'RESOLVED') return;
    // "rules.9.requirement": a field path the extraction left in place of a quote. It is not words at all: removed.
    if (FIELD_PATH.test(c.quote.trim())) {
      drop.add(i);
      changes.push(`quote ${i + 1}: removed (a field path, not words from the document)`);
      return;
    }
    const doc = docs.find((d) => d.versionId === c.documentVersionId);
    if (!doc || pathLike(c.quote)) return;
    const plain = c.quote.replace(/[*_`]+/g, '').trim();
    const found = plain !== c.quote.trim() && plain.length >= 8 && resolves(doc, plain) ? { quote: plain } : wordsFor(c.quote, [doc]);
    if (found) {
      out[i] = { ...out[i]!, quote: found.quote };
      replaced.push(c.fieldPath);
      changes.push(`quote ${i + 1}: the document's own words`);
    }
  });
  const fixed = (prefix: string) => ok(prefix) || replaced.some((f) => f.startsWith(prefix));
  const add = (fieldPath: string, role: CitationEdit['role'], line: string | null | undefined, label: string) => {
    const f = wordsFor(line, ordered);
    if (!f) return;
    out.push({ documentVersionId: f.doc.versionId, fieldPath, role, quote: f.quote, section: null });
    changes.push(label);
  };
  for (const i of [...drop].sort((a, b) => b - a)) out.splice(i, 1);
  // 2. Lines with no words from the document.
  if (!fixed('requirement')) add('requirement', 'supports', body.requirement, 'requires: words from the document');
  if (body.applicability.conditionText && !fixed('applicability') && !fixed('condition')) add('applicability.conditionText', 'qualifies', body.applicability.conditionText, 'applies: words from the document');
  if (body.exceptions.kind === 'listed' && !fixed('exceptions')) for (const e of body.exceptions.items) add('exceptions', 'exception', e.statement, 'exceptions: words from the document');
  // 3. When and where it applies.
  if (body.condition === undefined) {
    body = { ...body, condition: null };
    changes.push('always applies');
  }
  // Owner, 27 Nov 2026 (R-ACCENT-AND-TRANSLITERATION-ACCEPTANCE): a rule that always applies (condition null) with
  // "when" words no quote backs is shown as "always applies": the rule is made to say the same (applies everywhere, the
  // unbacked words cleared), so the screen and the check agree.
  const appliesQuoted = fixed('applicability') || fixed('condition') || out.some((c) => c.fieldPath.startsWith('applicability'));
  // Never the expert's own words: a line they clarified stays as they said it.
  if (body.condition === null && body.applicability.conditionText && !appliesQuoted && !opts.clarified?.includes('applies')) {
    body = { ...body, applicability: { ...body.applicability, universal: true, conditionText: null } };
    changes.push('always applies: the unquoted "when" words cleared');
  }
  const a = body.applicability;
  if (!a.universal && a.actors.length + a.actions.length + a.channels.length + a.entities.length + a.locales.length + a.jurisdictions.length === 0 && !a.conditionText) {
    body = { ...body, applicability: { ...a, universal: true } };
    changes.push('applies everywhere');
  }
  // 4. Library details from the document; the process when the environment has only one.
  const doc = ordered[0]?.document ?? null;
  const lib = { ...(body.library ?? {}) } as Record<string, unknown>;
  const defaults = libraryDefaults(doc);
  for (const k of ['kind', 'issuer', 'jurisdiction'] as const) {
    if (lib[k] === undefined && defaults[k]) {
      lib[k] = defaults[k];
      changes.push(`${k}: ${defaults[k]} (from the document)`);
    }
  }
  const scope = (lib.scope ?? {}) as Record<string, unknown>;
  if (!scope.process && opts.process) {
    lib.scope = { ...scope, process: opts.process };
    changes.push(`process: ${opts.process}`);
  }
  // A new version of an approved rule whose requirement and condition are unchanged (only its words from the document or
  // details were updated): it clarifies the version before. Anything else stays the expert's choice.
  const prev = opts.approvedBefore;
  if (prev && !lib.change && prev.requirement.trim() === body.requirement.trim() && JSON.stringify(prev.condition ?? null) === JSON.stringify(body.condition ?? null)) {
    lib.change = { kind: 'clarifies', summary: 'Same requirement and condition; the words from the document and the details were updated.' };
    changes.push('how it changes: clarifies (same requirement and condition)');
  }
  if (changes.some((c) => /from the document\)|process:|how it changes/.test(c))) body = { ...body, library: lib as PolicyRuleBody['library'] };
  return { body, citations: out, changes };
}

/** The process the environment binds, when it binds exactly one (KYC Judgment: account_opening). */
export function boundProcess(anvilSpec: unknown): string | null {
  const o = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  if (!o(anvilSpec)) return null;
  const exec = o(anvilSpec.execution) ? anvilSpec.execution : {};
  const b = [o(anvilSpec.policies) ? anvilSpec.policies.policy_bindings : undefined, o(exec.policies) ? exec.policies.policy_bindings : undefined, exec.policy_bindings].find(o);
  const f = o(b) && Array.isArray(b.facts) ? b.facts.filter(o).find((x) => x.fact === 'process') : undefined;
  const values = f && Array.isArray(f.allowed_values) ? f.allowed_values : [];
  return values.length === 1 && typeof values[0] === 'string' ? values[0] : null;
}

/** The latest version of each of the project's documents, with its text, for the search. */
export async function projectDocs(tx: Db | Tx, projectId: string, loadText: (v: PolicyDocumentVersion) => Promise<{ text: string; pages: string[] }>): Promise<PrepDoc[]> {
  const versions = await tx.policyDocumentVersion.findMany({ where: { projectId }, orderBy: [{ documentId: 'asc' }, { version: 'desc' }], include: { document: true } });
  const latest = versions.filter((v, i) => versions.findIndex((x) => x.documentId === v.documentId) === i);
  const out: PrepDoc[] = [];
  for (const v of latest) {
    const t = await loadText(v).catch(() => null);
    if (t) out.push({ versionId: v.id, text: t.text, pages: t.pages, format: v.format, document: { libraryKind: v.document.libraryKind, jurisdiction: v.document.jurisdiction, title: v.document.title, effectiveFrom: v.document.effectiveFrom ? v.document.effectiveFrom.toISOString().slice(0, 10) : null } });
  }
  return out;
}

/** Prepares one draft (an ordinary edit by the system, audited). Returns what changed; nothing when nothing could. */
export async function prepareRule(
  tx: Tx,
  deps: { loadText: (v: PolicyDocumentVersion) => Promise<{ text: string; pages: string[] }>; docs?: PrepDoc[]; process?: string | null },
  input: { clientId: string; projectId: string; ruleId: string; expectedContentHash?: string; dryRun?: boolean },
  audit: (a: AuditInput) => Promise<void>,
) {
  const cur = await tx.policyRuleVersion.findFirst({ where: { ruleId: input.ruleId, clientId: input.clientId, rule: { projectId: input.projectId } }, orderBy: { version: 'desc' }, include: { citations: true, rule: { select: { ruleKey: true } } } });
  if (!cur || (cur.state !== 'DRAFT' && cur.state !== 'NEEDS_DEFINITION')) return { changed: false, changes: [] as string[], contentHash: cur?.contentHash ?? null, checkFixes: [] as Fixed[] };
  if (input.expectedContentHash && cur.contentHash !== input.expectedContentHash) return { changed: false, changes: [] as string[], contentHash: cur.contentHash, checkFixes: [] as Fixed[] };
  const docs = deps.docs ?? (await projectDocs(tx, input.projectId, deps.loadText));
  const process = deps.process !== undefined ? deps.process : boundProcess((await tx.project.findUnique({ where: { id: input.projectId }, select: { template: { select: { anvilSpec: true } } } }))?.template?.anvilSpec ?? null);
  const cites = cur.citations.map((c) => ({ documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role, quote: c.quote, resolution: c.resolution, section: (c.locator as { section?: string | null } | null)?.section ?? null }));
  const before = await tx.policyRuleVersion.findFirst({ where: { ruleId: input.ruleId, state: 'REVIEWED', id: { not: cur.id } }, orderBy: { version: 'desc' }, select: { body: true } });
  const clarified = (await clarifiedLines(tx, input.clientId, input.ruleId)).map((c) => c.line);
  const planned = planPrepare(PolicyRuleBody.parse(cur.body), cites, docs, { process, approvedBefore: before ? PolicyRuleBody.parse(before.body) : null, clarified });
  // E-012 §3.4: Studio's rule check; its mechanical fixes are part of the same system edit, shown in plain words.
  const check = await ruleCheckFor(tx, input.projectId, cur.rule.ruleKey, planned.body, cites, docs, !!before);
  const checkFixes: Fixed[] = check.fixed;
  const plan = { ...planned, body: check.body, changes: [...planned.changes, ...checkFixes.map((f) => `check: ${f.words}`)] };
  if (!plan.changes.length || input.dryRun) return { changed: false, changes: plan.changes, contentHash: cur.contentHash, checkFixes };
  const v = await editRule(tx, { loadText: deps.loadText }, { clientId: input.clientId, projectId: input.projectId, ruleId: input.ruleId, actorId: PREPARE_ACTOR, expectedContentHash: cur.contentHash, body: plan.body, citations: plan.citations }, (a) => audit({ ...a, after: { ...(a.after as object), preparedBy: 'system', changes: plan.changes, checkFixes, ruleKey: cur.rule.ruleKey } }));
  // The AI's suggestions on this rule (its understood lines, open questions, exclusion suggestions) describe the same
  // rule: the system's edit only attached words and defaults, so they carry over to the prepared version (new rows; the
  // old ones stay). Without this an open question would silently disappear.
  if (v.contentHash !== cur.contentHash) {
    const rows = await tx.policyRuleSuggestion.findMany({ where: { ruleVersionId: cur.id, contentHash: cur.contentHash }, orderBy: { createdAt: 'asc' } });
    for (const u of rows) await storeSuggestion(tx, { clientId: u.clientId, projectId: u.projectId, ruleId: u.ruleId, ruleVersionId: v.id, contentHash: v.contentHash, source: u.source as never, model: u.model, promptVersion: u.promptVersion, content: u.content as Record<string, unknown>, problems: Array.isArray(u.problems) ? (u.problems as string[]) : [], createdById: u.createdById });
  }
  // Every system pass is on the record, even when its edit came to the same content.
  if (v.contentHash === cur.contentHash) await audit({ entityType: 'PolicyRuleVersion', entityId: cur.id, action: 'policy.rule_prepared_no_change', after: { preparedBy: 'system', changes: plan.changes, checkFixes, ruleKey: cur.rule.ruleKey } });
  return { changed: v.contentHash !== cur.contentHash, changes: plan.changes, contentHash: v.contentHash, checkFixes };
}

/** The rule check (E-012 §3.4) for one rule body, with the documents its quotes come from and the project's derived facts. */
export async function ruleCheckFor(tx: Db | Tx, projectId: string, ruleKey: string, body: PolicyRuleBody, cites: readonly { documentVersionId: string }[], docs: readonly PrepDoc[], hasApprovedBefore: boolean, defined?: Awaited<ReturnType<typeof definedFacts>>, pkg?: CheckPackage | null) {
  const cited = [...new Set(cites.map((c) => c.documentVersionId))];
  const documents = cited.flatMap((id) => {
    const d = docs.find((x) => x.versionId === id);
    return d ? [{ versionId: d.versionId, title: d.document.title, effectiveFrom: d.document.effectiveFrom ?? null, text: d.text }] : [];
  });
  const derived = (defined ?? (await definedFacts(tx, projectId))).filter((d) => d.ruleKey !== ruleKey).map((d) => derivedAsFact(d.fact));
  // D-144: the package for this project's own fact catalog (never another dataset's codes).
  const used = pkg !== undefined ? pkg : checkPackageFor(await projectFactCatalog(tx, projectId));
  return checkRule({ ruleKey, body, documents, derived, hasApprovedBefore }, used);
}
