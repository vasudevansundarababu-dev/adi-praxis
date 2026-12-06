import { conditionProblems, derivedAsFact } from '@praxis/shared';
import { conditionCatalog, derivedFactProblems } from './fact-catalog';
import type { Prisma, PolicyDocumentVersion } from '@prisma/client';
import { PolicyRuleBody, PROJECT_POLICY_ID_PATTERN, isOpenClarification, type CandidateCitation, type CandidateRule } from '@praxis/shared';
import type { Db, Tx } from '../db';
import { sha256, stableStringify } from '../lib/crypto';
import { AppError, conflict, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { needsDefinition, resolveCitation } from './extraction/normalise';
import { prepareAnnotation, recordRevision, type AnnotationSave } from './annotations';
import { backingFor, blockingProblems, isBackable } from './backing';

export const contentHash = (body: PolicyRuleBody, citations: Array<{ documentVersionId: string; fieldPath: string; quote: string }>) =>
  sha256(stableStringify({ body, citations: citations.map((c) => [c.documentVersionId, c.fieldPath, c.quote]).sort() }));

/** D-180: the longest title part of a key made from a title, so `R-`, the title and a `-NN` suffix stay within an 80-character id. */
export const TITLE_KEY_MAX = 72;

/**
 * D-180 (design D-201): a key made from a rule's title. The title's words in capitals joined by hyphens, cut only
 * between words (never in the middle of one, as the old 40-character cut did) when it is longer than TITLE_KEY_MAX.
 * Pure.
 */
export function titleSlug(title: string) {
  const s = title.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (s.length <= TITLE_KEY_MAX) return s || 'RULE';
  const at = s.slice(0, TITLE_KEY_MAX + 1).lastIndexOf('-');
  return at > 0 ? s.slice(0, at) : s.slice(0, TITLE_KEY_MAX);
}

/** The key itself when it is free in the project, otherwise the key with -2, -3, … (the first free one). */
export async function freeKey(tx: Tx, projectId: string, base: string) {
  let key = base;
  for (let i = 2; await tx.policyRule.findUnique({ where: { projectId_ruleKey: { projectId, ruleKey: key } } }); i++) key = `${base}-${i}`;
  return key;
}

/** A key made by Authoring (from a title, or proposed without an id of its own): it starts with R-. */
const uniqueKey = (tx: Tx, projectId: string, wanted: string) => freeKey(tx, projectId, wanted.startsWith('R-') ? wanted : `R-${wanted}`);

/** Why a given rule key can't be a rule's id (null = it can). Pure. */
export function ruleKeyProblem(key: string): string | null {
  return PROJECT_POLICY_ID_PATTERN.test(key) ? null : `“${key}” can’t be a rule id: use letters, digits, dots, underscores and hyphens, up to 80 characters, starting with a letter or a digit.`;
}

/**
 * D-180 (the owner's "Yes, change Authoring", 2 Dec 2026): a key given as the rule's id (typed by hand, a design row's
 * id, a numbered paragraph) is the id the agent gets, exactly as given: no R- prefix, no suffix. A key already used in
 * the project is refused, so two rules never share the id the PM chose. D-185: a numbered paragraph extracted again
 * (`taken: 'next'`) takes the next free id instead (-2, -3, …), since nobody chose it and nothing existing is rewritten.
 */
async function exactKey(tx: Tx, projectId: string, key: string, taken: 'refuse' | 'next' = 'refuse') {
  const problem = ruleKeyProblem(key);
  if (problem) throw new AppError(422, 'INVALID_RULE_KEY', problem);
  if (taken === 'next') return freeKey(tx, projectId, key);
  if (await tx.policyRule.findUnique({ where: { projectId_ruleKey: { projectId, ruleKey: key } } })) throw conflict(`A rule with the id ${key} is already in this project. Open that rule to change it, or give this one another id.`);
  return key;
}

/**
 * Stores one extracted or manual candidate as a new rule with a first version in DRAFT or NEEDS_DEFINITION (never
 * Reviewed). Citations are resolved against the exact document version; unresolved quotes keep the rule in Needs
 * definition (S1 R02, S2 §9).
 */
export async function createRuleFromCandidate(
  tx: Tx,
  input: {
    clientId: string;
    projectId: string;
    documentVersion: PolicyDocumentVersion;
    doc: { text: string; pages: string[]; format: string };
    candidate: CandidateRule;
    origin: string;
    editedById: string;
    extractionJobId?: string | null;
    ruleKey?: string | null;
    /** D-180: the given key is the rule's id exactly as given (refused when invalid or already used). */
    keyAsGiven?: boolean;
    /** D-185: with keyAsGiven, a key already used is refused (the default) or replaced by the next free one ('next'). */
    keyTaken?: 'refuse' | 'next';
    state?: 'DRAFT' | 'NEEDS_DEFINITION';
    annotationSave?: AnnotationSave;
  },
) {
  const { citations: raw, ruleKey: proposedKey, ...rest } = input.candidate;
  const parsed = PolicyRuleBody.parse(rest);
  if (parsed.library || parsed.condition) await libraryChecks(tx, input.projectId, null, parsed);
  const resolved = raw.map((c: CandidateCitation) => ({ c, r: resolveCitation(c, input.doc) }));
  const given = (input.ruleKey ?? proposedKey)?.trim() || null;
  const key = given && input.keyAsGiven ? await exactKey(tx, input.projectId, given, input.keyTaken) : await uniqueKey(tx, input.projectId, given ?? titleSlug(parsed.title));
  const rule = await tx.policyRule.create({ data: { clientId: input.clientId, projectId: input.projectId, ruleKey: key, sourceKey: given } });
  const prepared = await prepareAnnotation(tx, rule.id, undefined, parsed);
  const body = prepared.body;
  const citations = resolved.map(({ c, r }) => ({ documentVersionId: input.documentVersion.id, fieldPath: c.fieldPath, quote: r.quote }));
  const unresolved = resolved.length === 0 || !resolved.some(({ c, r }) => c.fieldPath === 'requirement' && r.resolution === 'RESOLVED');
  const state = input.state ?? (needsDefinition(input.candidate) || unresolved ? 'NEEDS_DEFINITION' : 'DRAFT');
  const version = await tx.policyRuleVersion.create({
    data: { clientId: input.clientId, ruleId: rule.id, version: 1, state, body: body as unknown as Prisma.InputJsonValue, contentHash: contentHash(body, citations), extractionJobId: input.extractionJobId ?? null, origin: input.origin, editedById: input.editedById },
  });
  if (prepared.changed) await recordRevision(tx, { clientId: input.clientId, ruleId: rule.id, ruleVersionId: version.id, annotation: body.annotation!, adopted: true, save: input.annotationSave ?? { source: 'AUTHOR_EDIT', editedById: input.editedById } });
  for (const { c, r } of resolved) {
    await tx.policyCitation.create({
      data: { clientId: input.clientId, ruleVersionId: version.id, documentVersionId: input.documentVersion.id, fieldPath: c.fieldPath, role: c.role, quote: r.quote, locator: r.locator as unknown as Prisma.InputJsonValue, resolution: r.resolution, providerRaw: { page: c.page, chunkId: c.chunkId, lineStart: c.lineStart, lineEnd: c.lineEnd, confidence: c.confidence } as Prisma.InputJsonValue },
    });
  }
  return { rule, version };
}

export async function ruleVersionFull(tx: Db | Tx, clientId: string, id: string) {
  const v = await tx.policyRuleVersion.findFirst({ where: { id, clientId }, include: { rule: true, citations: { include: { documentVersion: { include: { document: true } } } } } });
  if (!v) throw notFound('Rule version not found');
  return v;
}

/** The current version of each rule in a project: the latest version (draft, needs definition, reviewed or excluded). */
export async function currentVersions(tx: Db | Tx, clientId: string, projectId: string) {
  const rules = await tx.policyRule.findMany({ where: { clientId, projectId }, orderBy: { ruleKey: 'asc' }, include: { versions: { orderBy: { version: 'desc' }, take: 1, include: { citations: { include: { documentVersion: { include: { document: true } } } } } } } });
  return rules.filter((r) => r.versions[0]).map((r) => ({ rule: r, version: r.versions[0]! }));
}

export interface CitationEdit {
  documentVersionId: string;
  fieldPath: string;
  role: 'supports' | 'qualifies' | 'exception' | 'conflict';
  quote: string;
  section?: string | null;
}

/**
 * Edits a rule (S1 R03–R09). A DRAFT/NEEDS_DEFINITION version is edited in place; a REVIEWED or EXCLUDED version is
 * never changed: a new draft version is created. Stale edits (expectedContentHash mismatch) are rejected (409).
 */
/**
 * E-002 and KYC Judgment v1 A1: a rule's condition is checked against the project's fact catalog plus the derived facts
 * its rules define; a derived-fact definition may name catalog facts only and its id must be the project's only one.
 */
async function libraryChecks(tx: Tx, projectId: string, ruleId: string | null, body: PolicyRuleBody) {
  const defines = body.library?.defines;
  if (defines) {
    const problems = await derivedFactProblems(tx, projectId, ruleId, defines);
    if (problems.length) throw new AppError(422, 'DEFINITION_INVALID', `The derived fact cannot be saved: ${problems.join(' ')}`, { problems });
  }
  if (body.condition !== undefined && body.condition !== null) {
    const catalog = await conditionCatalog(tx, projectId);
    const own = defines && catalog && !catalog.facts.some((f) => f.id === defines.id) ? { ...catalog, facts: [...catalog.facts, derivedAsFact(defines)] } : catalog;
    const problems = conditionProblems(body.condition, own);
    if (problems.length) throw new AppError(422, 'CONDITION_INVALID', `The condition cannot be saved: ${problems.join(' ')}`, { problems });
  }
}

export async function editRule(
  tx: Tx,
  deps: { loadText: (v: PolicyDocumentVersion) => Promise<{ text: string; pages: string[] }> },
  input: { clientId: string; projectId: string; ruleId: string; actorId: string; expectedContentHash: string; body: PolicyRuleBody; citations?: CitationEdit[]; annotationSave?: AnnotationSave },
  audit: (a: AuditInput) => Promise<void>,
) {
  const rule = await tx.policyRule.findFirst({ where: { id: input.ruleId, clientId: input.clientId, projectId: input.projectId }, include: { versions: { orderBy: { version: 'desc' }, take: 1, include: { citations: true } } } });
  if (!rule?.versions[0]) throw notFound('Rule not found');
  await tx.$queryRaw`SELECT id FROM "PolicyRule" WHERE id = ${rule.id}::uuid FOR UPDATE`;
  const cur = rule.versions[0];
  if (cur.contentHash !== input.expectedContentHash) throw conflict('This rule changed since you opened it. Reload to see the latest version.');
  // An annotation edit gets the next annotation version; an unchanged one keeps its version; a body sent without one
  // (an older client) keeps the current annotation: annotations are never dropped by omission.
  const prepared = await prepareAnnotation(tx, rule.id, PolicyRuleBody.parse(cur.body).annotation, PolicyRuleBody.parse(input.body));
  let body = prepared.body;
  // E-002: a condition is kept when an edit omits it (like annotations), and checked against the project's fact catalog.
  const curParsed = PolicyRuleBody.parse(cur.body);
  if (body.condition === undefined && curParsed.condition !== undefined) body = { ...body, condition: curParsed.condition };
  // KYC Judgment v1 A1: the library metadata is kept the same way when an edit omits it.
  if (body.library === undefined && curParsed.library !== undefined) body = { ...body, library: curParsed.library };
  await libraryChecks(tx, input.projectId, rule.id, body);

  const citationInputs = input.citations ?? cur.citations.map((c) => ({ documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role as CitationEdit['role'], quote: c.quote, section: (c.locator as { section?: string | null })?.section ?? null }));
  const resolved = [];
  for (const c of citationInputs) {
    const dv = await tx.policyDocumentVersion.findFirst({ where: { id: c.documentVersionId, projectId: input.projectId, clientId: input.clientId } });
    if (!dv) throw new AppError(400, 'BAD_CITATION', 'A citation points to a document version outside this project.');
    const r = resolveCitation({ fieldPath: c.fieldPath, role: c.role, quote: c.quote, page: null, chunkId: null, lineStart: null, lineEnd: null, confidence: null }, { ...(await deps.loadText(dv)), format: dv.format });
    if (c.section) r.locator.section = c.section;
    resolved.push({ c, r });
  }
  const hash = contentHash(body, resolved.map(({ c, r }) => ({ documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, quote: r.quote })));
  if (hash === cur.contentHash) return cur;

  let version;
  if (cur.state === 'REVIEWED' || cur.state === 'EXCLUDED') {
    version = await tx.policyRuleVersion.create({ data: { clientId: input.clientId, ruleId: rule.id, version: cur.version + 1, state: 'DRAFT', body: body as unknown as Prisma.InputJsonValue, contentHash: hash, origin: 'edit', editedById: input.actorId } });
    await tx.policyRule.update({ where: { id: rule.id }, data: { latestVersion: cur.version + 1 } });
  } else {
    await tx.policyCitation.deleteMany({ where: { ruleVersionId: cur.id } });
    version = await tx.policyRuleVersion.update({ where: { id: cur.id }, data: { body: body as unknown as Prisma.InputJsonValue, contentHash: hash, editedById: input.actorId, state: 'DRAFT' } });
  }
  for (const { c, r } of resolved) {
    await tx.policyCitation.create({ data: { clientId: input.clientId, ruleVersionId: version.id, documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role, quote: r.quote, locator: r.locator as unknown as Prisma.InputJsonValue, resolution: r.resolution, confirmedById: input.actorId } });
  }
  const save = input.annotationSave ?? { source: 'AUTHOR_EDIT' as const, editedById: input.actorId };
  if (prepared.changed) await recordRevision(tx, { clientId: input.clientId, ruleId: rule.id, ruleVersionId: version.id, annotation: body.annotation!, adopted: true, save });
  await audit({
    entityType: 'PolicyRuleVersion',
    entityId: version.id,
    action: 'policy.rule_edited',
    before: { contentHash: cur.contentHash, version: cur.version, state: cur.state },
    after: { contentHash: hash, version: version.version, ...(prepared.changed ? { annotationVersion: body.annotation!.version, annotationSource: save.source } : {}) },
  });
  return version;
}

/** Citations as loaded with their document (for the document's in-force date). */
type DatedCitation = { fieldPath: string; resolution: string; documentVersion?: { document?: { effectiveFrom: Date | null } | null } | null };

/**
 * The in-force date a rule without its own date takes from its document (D-090, owner 26 Nov 2026): the document of
 * its resolved requirement quote, else of any quoted document. The rule's own date always wins over this.
 */
export function inheritedEffectiveFrom(citations: readonly DatedCitation[]): string | null {
  const dateOf = (c: DatedCitation | undefined) => c?.documentVersion?.document?.effectiveFrom ?? null;
  const pick = citations.find((c) => c.fieldPath.startsWith('requirement') && c.resolution === 'RESOLVED' && dateOf(c)) ?? citations.find((c) => dateOf(c));
  const d = dateOf(pick);
  return d ? d.toISOString().slice(0, 10) : null;
}

/**
 * Gaps in the rule's definition (the fields an evaluator needs). Empty = fully defined. A rule without its own effective
 * scope is in force from its document's date when the caller passes that date (`inheritedFrom`, D-090).
 */
export function definitionProblems(body: unknown, opts: { inheritedFrom?: string | null } = {}): string[] {
  const b = PolicyRuleBody.parse(body);
  const p: string[] = [];
  const a = b.applicability;
  if (!b.requirement.trim()) p.push('Add the requirement.');
  // An unresolved rule openly marked "needs clarification" may be applied and published, flagged (owner, A5).
  if (b.requirementType === 'unknown' && !isOpenClarification(b.annotation)) p.push('Choose whether this is an obligation, prohibition, permission or definition.');
  if (!a.universal && a.actors.length + a.actions.length + a.channels.length + a.entities.length + a.locales.length + a.jurisdictions.length === 0 && !a.conditionText) p.push('Define where the rule applies, or mark it as applying everywhere.');
  if (!b.effective.from && !b.effective.to && !b.effective.conditionText && !opts.inheritedFrom) p.push('Set the effective scope (a date, or "always" in the condition).');
  return p;
}

/** Evidence gaps: claims not linked to a quote found word for word in the source document. Empty = verified. */
export function evidenceProblems(v: { body: unknown; citations: Array<{ fieldPath: string; resolution: string; quote?: string }> }): string[] {
  const b = PolicyRuleBody.parse(v.body);
  const p: string[] = [];
  const ok = (path: string) => v.citations.some((c) => c.resolution === 'RESOLVED' && (c.fieldPath === path || c.fieldPath.startsWith(`${path}.`)));
  if (!ok('requirement')) p.push('Link the requirement to a quote found in the source document.');
  if (b.applicability.conditionText && !ok('applicability')) p.push('Link the applicability condition to a source quote.');
  if (b.exceptions.kind === 'listed' && !ok('exceptions')) p.push('Link the listed exceptions to a source quote.');
  // Owner, 27 Nov 2026 ("Yes, tighten the quote check"): every quote on a rule must be found word for word, even when
  // another quote backs the same field. Stricter only: new approvals; approved versions stay as they are.
  v.citations.forEach((c, i) => {
    if (c.resolution !== 'RESOLVED') {
      const words = (c as { quote?: string }).quote?.trim() ?? '';
      p.push(`Quote ${i + 1}${words ? ` (“${words.length > 40 ? `${words.slice(0, 40)}…` : words}”)` : ''} isn't in the document word for word: remove it.`);
    }
  });
  return p;
}

/** Reasons a version cannot be marked Reviewed through Mark Reviewed (S1 R10, PRD PR-R02/R04). Empty = reviewable. */
export function reviewProblems(v: { body: unknown; citations: DatedCitation[] }): string[] {
  return [...definitionProblems(v.body, { inheritedFrom: inheritedEffectiveFrom(v.citations) }), ...evidenceProblems(v)];
}

/**
 * Marks the current version Reviewed (PM/ADMIN; D-R1: the editor may review). Stale decisions are rejected. `required`
 * is accepted from older clients and ignored: the annotation's mandatory marking replaced it (15 Nov 2026).
 */
export async function markReviewed(tx: Tx, input: { clientId: string; projectId: string; ruleVersionId: string; actorId: string; expectedContentHash: string; required?: boolean }, audit: (a: AuditInput) => Promise<void>) {
  const v = await ruleVersionFull(tx, input.clientId, input.ruleVersionId);
  if (v.rule.projectId !== input.projectId) throw notFound('Rule version not found');
  await tx.$queryRaw`SELECT id FROM "PolicyRuleVersion" WHERE id = ${v.id}::uuid FOR UPDATE`;
  if (v.contentHash !== input.expectedContentHash) throw conflict('This rule changed since you opened it. Reload and review the latest content.');
  if (v.state === 'REVIEWED') return v;
  if (v.state === 'EXCLUDED') throw conflict('An excluded rule cannot be reviewed. Edit it to create a new draft first.');
  const latest = await tx.policyRuleVersion.findFirst({ where: { ruleId: v.ruleId }, orderBy: { version: 'desc' }, select: { id: true } });
  if (latest?.id !== v.id) throw conflict('A newer version of this rule exists. Review the latest version.');
  // Owner, 27 Nov 2026: a line with no words from the document is backed by the expert's approval (recorded per line).
  const problems = blockingProblems(reviewProblems(v));
  if (problems.length) throw new AppError(422, 'NOT_REVIEWABLE', `This rule is not ready to review: ${problems.join(' ')}`);
  const at = new Date();
  const backing = await backingFor(tx, { clientId: input.clientId, ruleId: v.ruleId, actorId: input.actorId, at, citations: v.citations });
  const out = await tx.policyRuleVersion.update({ where: { id: v.id }, data: { state: 'REVIEWED', reviewedById: input.actorId, reviewedAt: at, backing: backing as unknown as Prisma.InputJsonValue } });
  await audit({ entityType: 'PolicyRuleVersion', entityId: v.id, action: 'policy.rule_reviewed', after: { contentHash: v.contentHash, version: v.version, ruleKey: v.rule.ruleKey, backing } });
  return out;
}

export async function markExcluded(tx: Tx, input: { clientId: string; projectId: string; ruleVersionId: string; actorId: string; expectedContentHash: string; reason: string; aiSuggestion?: { model: string; at: string; reason: string } | null }, audit: (a: AuditInput) => Promise<void>) {
  const v = await ruleVersionFull(tx, input.clientId, input.ruleVersionId);
  if (v.rule.projectId !== input.projectId) throw notFound('Rule version not found');
  if (v.contentHash !== input.expectedContentHash) throw conflict('This rule changed since you opened it. Reload first.');
  if (v.state === 'REVIEWED') throw conflict('A reviewed rule cannot be excluded directly. Edit it to create a new draft, then exclude that.');
  if (v.state === 'EXCLUDED') return v;
  if (!input.reason.trim()) throw new AppError(422, 'REASON_REQUIRED', 'Give a reason for excluding this rule.');
  const out = await tx.policyRuleVersion.update({ where: { id: v.id }, data: { state: 'EXCLUDED', excludeReason: input.reason.trim(), reviewedById: input.actorId, reviewedAt: new Date() } });
  // Owner, 27 Nov 2026: when the AI suggested it, both are kept: the suggestion (model, time, reason) and the person's decision.
  await audit({ entityType: 'PolicyRuleVersion', entityId: v.id, action: 'policy.rule_excluded', after: { reason: input.reason.trim(), ruleKey: v.rule.ruleKey, decidedBy: 'person', ...(input.aiSuggestion ? { suggestedByAi: input.aiSuggestion } : {}) } });
  return out;
}

/**
 * D-094: brings an excluded rule back for review. The excluded version stays as it is (with its reason, in the
 * history); its content is copied into a new draft, which goes back to the review queue. Recorded; deletes nothing.
 */
export async function restoreExcluded(tx: Tx, input: { clientId: string; projectId: string; ruleId: string; actorId: string; expectedContentHash: string; reason: string }, audit: (a: AuditInput) => Promise<void>) {
  const rule = await tx.policyRule.findFirst({ where: { id: input.ruleId, clientId: input.clientId, projectId: input.projectId }, select: { id: true } });
  if (!rule) throw notFound('Rule not found');
  await tx.$queryRaw`SELECT id FROM "PolicyRule" WHERE id = ${rule.id}::uuid FOR UPDATE`;
  const latest = await tx.policyRuleVersion.findFirstOrThrow({ where: { ruleId: rule.id }, orderBy: { version: 'desc' }, select: { id: true } });
  const v = await ruleVersionFull(tx, input.clientId, latest.id);
  if (v.contentHash !== input.expectedContentHash) throw conflict('This rule changed since you opened it. Reload first.');
  if (v.state !== 'EXCLUDED') return { version: v, changed: false };
  if (!input.reason.trim()) throw new AppError(422, 'REASON_REQUIRED', 'Say why this rule comes back for review.');
  const out = await copyVersion(tx, v, 'DRAFT', input.actorId, 'restored');
  await audit({ entityType: 'PolicyRuleVersion', entityId: out.id, action: 'policy.rule_restored', before: { versionId: v.id, version: v.version, state: v.state, excludeReason: v.excludeReason }, after: { version: out.version, state: out.state, ruleKey: v.rule.ruleKey, reason: input.reason.trim() } });
  return { version: out, changed: true };
}

type Audit = (a: AuditInput) => Promise<void>;

/** Copies a version (body and citations) into a new version of the same rule, in the given state. */
async function copyVersion(tx: Tx, v: Awaited<ReturnType<typeof ruleVersionFull>>, state: 'DRAFT' | 'NEEDS_DEFINITION', actorId: string, origin: string) {
  const next = v.rule.latestVersion + 1;
  const out = await tx.policyRuleVersion.create({ data: { clientId: v.clientId, ruleId: v.ruleId, version: next, state, body: v.body as Prisma.InputJsonValue, contentHash: v.contentHash, origin, editedById: actorId } });
  await tx.policyRule.update({ where: { id: v.ruleId }, data: { latestVersion: next } });
  for (const c of v.citations) {
    await tx.policyCitation.create({ data: { clientId: c.clientId, ruleVersionId: out.id, documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role, quote: c.quote, locator: c.locator as Prisma.InputJsonValue, resolution: c.resolution, confirmedById: c.confirmedById } });
  }
  return out;
}

/**
 * "Apply to project" (PRD PR-M04, owner 14 Nov 2026): a PM or Admin ticking the box IS the review. Ticked means the
 * rule's current version is Reviewed. Unticking a Reviewed rule never touches that version (immutable): it makes a new
 * draft version with the same content. Idempotent: asking for the state the rule is already in changes nothing.
 * Unverified evidence needs the PM's explicit confirmation (PR-M05); a rule without requirement text cannot be applied.
 */
export async function setApplied(
  tx: Tx,
  input: { clientId: string; projectId: string; ruleId: string; actorId: string; roles: string[]; applied: boolean; expectedContentHash: string; acceptUnverifiedEvidence?: boolean; required?: boolean },
  audit: Audit,
) {
  const rule = await tx.policyRule.findFirst({ where: { id: input.ruleId, clientId: input.clientId, projectId: input.projectId }, select: { id: true } });
  if (!rule) throw notFound('Rule not found');
  await tx.$queryRaw`SELECT id FROM "PolicyRule" WHERE id = ${rule.id}::uuid FOR UPDATE`;
  const latest = await tx.policyRuleVersion.findFirstOrThrow({ where: { ruleId: rule.id }, orderBy: { version: 'desc' }, select: { id: true } });
  const v = await ruleVersionFull(tx, input.clientId, latest.id);
  if (v.contentHash !== input.expectedContentHash) throw conflict('This rule changed since you opened it. Reload to see the latest version.');
  const isApplied = v.state === 'REVIEWED';
  if (isApplied === input.applied) return { version: v, changed: false, warnings: [] as string[] };

  if (!input.applied) {
    const out = await copyVersion(tx, v, 'DRAFT', input.actorId, 'unapplied');
    await audit({ entityType: 'PolicyRuleVersion', entityId: out.id, action: 'policy.rule_unapplied', before: { versionId: v.id, version: v.version, state: v.state }, after: { version: out.version, state: out.state, ruleKey: v.rule.ruleKey, roles: input.roles } });
    return { version: out, changed: true, warnings: [] };
  }

  const definition = definitionProblems(v.body, { inheritedFrom: inheritedEffectiveFrom(v.citations) });
  if (!PolicyRuleBody.parse(v.body).requirement.trim()) throw new AppError(422, 'NOT_DEFINED', 'Add the requirement before applying this rule.');
  const evidence = evidenceProblems(v);
  // Owner, 27 Nov 2026: a missing quote is backed by the expert (recorded); a stored quote not in the document still asks.
  if (evidence.some((e) => !isBackable(e)) && !input.acceptUnverifiedEvidence) throw new AppError(422, 'EVIDENCE_UNVERIFIED', `The source evidence is not verified: ${evidence.join(' ')} Check the source, then confirm to apply anyway.`);
  const target = v.state === 'EXCLUDED' ? await copyVersion(tx, v, 'DRAFT', input.actorId, 'reapplied') : v;
  const appliedAt = new Date();
  const backing = await backingFor(tx, { clientId: input.clientId, ruleId: rule.id, actorId: input.actorId, at: appliedAt, citations: v.citations });
  const out = await tx.policyRuleVersion.update({ where: { id: target.id }, data: { state: 'REVIEWED', reviewedById: input.actorId, reviewedAt: appliedAt, backing: backing as unknown as Prisma.InputJsonValue } });
  const warnings = [...definition, ...evidence.filter((e) => !isBackable(e))];
  await audit({
    entityType: 'PolicyRuleVersion',
    entityId: out.id,
    action: 'policy.rule_applied',
    before: { state: v.state },
    after: { state: 'REVIEWED', version: out.version, contentHash: out.contentHash, ruleKey: v.rule.ruleKey, roles: input.roles, evidence: v.citations.map((c) => ({ fieldPath: c.fieldPath, resolution: c.resolution })), unverifiedEvidenceAccepted: evidence.length > 0, warnings },
  });
  return { version: out, changed: true, warnings };
}

