import { conditionProblems, derivedAsFact, isIsoJurisdiction, ISO_JURISDICTION, jurisdictionProblem, PolicyRuleBody, type DerivedFactDef } from '@praxis/shared';
import type { Db, Tx } from '../db';
import { RULE_CORRECTION_ORIGIN } from './library-publication';
import { normaliseJurisdiction } from './enrich';
import { projectFactCatalog } from './fact-catalog';
import { sourceLocation } from './anvil-project-policy';
import { sourcePassage } from './source-text';
import { textSha256 } from './text-hash';
import { inheritedEffectiveFrom } from './rules';
import { exportBacking, lineBacking, type Backing } from './backing';
import { librarySops } from './library-sops';
import { libraryRegulations, libraryTables } from './library-sections';
import { projectFormV2 } from '../projects/setup';

/**
 * KYC Judgment v1 A4 (owner, 25 Nov 2026; contract C1 policy-library.v1 at Studio 1ba841d): the project's policy library
 * as Studio's generator copies it and the RL Gym resolves it.
 * - Every approved rule of the project, distractors included, never filtered by the owner's mandatory marking. A rule
 *   whose latest version is excluded, or was unticked ("unapplied"), is left out; drafts never appear.
 * - Each rule carries its whole chain of approved (Reviewed) versions, oldest first, with Authoring's own version numbers
 *   (gaps allowed); an unapply/re-apply copy with the same content is collapsed into the version before it.
 * - Rule identity is (rule key, version, text_sha256); text_sha256 is the SHA-256 of the served text's UTF-8 bytes.
 * Never guessed: anything C1 requires that is missing is a problem, and the export is refused with the whole list.
 */
export { textSha256 };

const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
const LIBRARY_PARTS = ['kind', 'issuer', 'jurisdiction', 'subject', 'scope'] as const;

/** A document's jurisdiction as an ISO code (C1), or null when it can't be placed. */
export const isoJurisdiction = (j: string | null | undefined) => {
  const code = j && ISO_JURISDICTION.test(j) ? j : normaliseJurisdiction(j);
  // D-090: the code must be real ISO 3166, not only shaped like it ("US-A" is refused).
  return code && isIsoJurisdiction(code) ? code : null;
};

/** Reads a document version's text (from storage), for C1 `source_text`. */
export type LoadText = (dv: { textStorageKey: string }) => Promise<{ text: string }>;

type FixtureDraft = { versionId: string; contentHash: string; sourceSha256: string };
type FixtureReview = { approver: 'g3-r-fixture-admin'; at: Date; simulationEpoch?: string; rules: Map<string, FixtureDraft> };

/** A value the fact catalog does not list (`conditionProblems`' wording): a gap in the catalog, not a broken rule. */
export const VALUE_GAP = /is not a valid value for/;

export async function buildPolicyLibrary(
  tx: Db | Tx, clientId: string, projectId: string, deps: {
    loadText?: LoadText;
    fixtureReview?: FixtureReview;
    qualifyingDocumentVersionIds?: ReadonlySet<string>;
    pinnedSourceText?: ReadonlyMap<string, string>;
  } = {},
) {
  const texts = new Map<string, Promise<string | null>>();
  const docText = (dv: { id: string; textStorageKey: string }) => {
    if (!deps.loadText) return Promise.resolve(null);
    if (!texts.has(dv.id)) texts.set(dv.id, deps.loadText(dv).then((t) => t.text).catch(() => null));
    return texts.get(dv.id)!;
  };
  const problems: string[] = [];
  // Owner, 20 Dec 2026: what the Admin is told but that does not stop the export (a superseded version's value gap).
  const warnings: string[] = [];
  const catalog = await projectFactCatalog(tx, projectId);
  if (!catalog) problems.push('The project has no fact catalog, so the conditions can’t be checked.');
  const rules = await tx.policyRule.findMany({
    where: { clientId, projectId },
    orderBy: { ruleKey: 'asc' },
    include: { versions: { orderBy: { version: 'asc' }, include: { citations: { include: { documentVersion: { include: { document: true } } } } } } },
  });

  type Version = (typeof rules)[number]['versions'][number];
  const included: { rule: (typeof rules)[number]; chain: Version[] }[] = [];
  const fixture = deps.fixtureReview;
  if (fixture) for (const key of fixture.rules.keys()) {
    if (!rules.some((rule) => rule.ruleKey === key)) problems.push(`${key}: no rule found for the exact fixture draft.`);
  }
  for (const rule of rules) {
    const latest = rule.versions.at(-1);
    if (fixture) {
      const pin = fixture.rules.get(rule.ruleKey);
      if (!pin) continue;
      if (!latest || latest.state !== 'DRAFT' || latest.id !== pin.versionId || latest.contentHash !== pin.contentHash ||
        !latest.citations.some((citation) => citation.documentVersion.sha256 === pin.sourceSha256 && citation.role === 'supports' && citation.resolution === 'RESOLVED')) {
        problems.push(`${rule.ruleKey}: exact latest sourced draft version required for fixture review.`);
        continue;
      }
      included.push({ rule, chain: [{ ...latest, reviewedById: fixture.approver, reviewedAt: fixture.at }] });
      continue;
    }
    if (!latest || latest.state === 'EXCLUDED' || (latest.state !== 'REVIEWED' && latest.origin === 'unapplied')) continue;
    const chain: Version[] = [];
    for (const v of rule.versions.filter((x) => x.state === 'REVIEWED')) {
      if (v.origin === RULE_CORRECTION_ORIGIN || chain.at(-1)?.contentHash !== v.contentHash) chain.push(v);
    }
    if (chain.length) included.push({ rule, chain });
  }

  // Derived facts: the latest approved definition of each (C1 derived_facts); conditions are checked with them.
  const defined = new Map<string, { fact: DerivedFactDef; ruleKey: string; version: number }>();
  for (const { rule, chain } of included)
    for (const v of chain) {
      const d = PolicyRuleBody.parse(v.body).library?.defines;
      if (d) defined.set(d.id, { fact: d, ruleKey: rule.ruleKey, version: v.version });
    }
  for (const d of defined.values()) for (const p of conditionProblems(d.fact.definition, catalog, `${d.ruleKey} defines ${d.fact.id}`)) problems.push(p);
  const checkCatalog = catalog ? { ...catalog, facts: [...catalog.facts, ...[...defined.values()].filter((d) => !catalog.facts.some((f) => f.id === d.fact.id)).map((d) => derivedAsFact(d.fact))] } : null;

  const documents = new Map<string, Version['citations'][number]['documentVersion']>();
  const reviewers = [...new Set(included.flatMap(({ chain }) => chain.map((v) => v.reviewedById).filter((x): x is string => !!x && /^[0-9a-f-]{36}$/.test(x))))];
  const names = new Map((await tx.user.findMany({ where: { id: { in: reviewers } }, select: { id: true, name: true } })).map((u) => [u.id, u.name ?? 'Unknown']));
  let versionCount = 0;
  // D-175 (A2 §3): the regulations each version says it implements, checked against the revision's regulations below.
  const implemented: { at: string; regulationId: string }[] = [];
  const out = [];
  for (const { rule, chain } of included) {
    const latest = PolicyRuleBody.parse(chain.at(-1)!.body);
    const lib = latest.library ?? {};
    const missing = LIBRARY_PARTS.filter((k) => lib[k] === undefined);
    if (missing.length) problems.push(`${rule.ruleKey}: missing ${missing.join(', ')}.`);
    if (lib.jurisdiction !== undefined && jurisdictionProblem(lib.jurisdiction)) problems.push(`${rule.ruleKey}: ${jurisdictionProblem(lib.jurisdiction)}`);
    const versions = [];
    for (const [i, v] of chain.entries()) {
      versionCount++;
      const body = PolicyRuleBody.parse(v.body);
      const at = `${rule.ruleKey} v${v.version}`;
      const meta = body.library ?? {};
      if (meta.implementsRegulation) implemented.push({ at, regulationId: meta.implementsRegulation });
      const quoted = v.citations.find((c) => c.fieldPath === 'requirement' && c.resolution === 'RESOLVED' && c.role === 'supports') ?? v.citations.find((c) => c.fieldPath.startsWith('requirement') && c.resolution === 'RESOLVED');
      // Owner, 27 Nov 2026: each line's backing travels (document quote, or the expert with the date). A rule approved
      // with no words from the document still names its document; one with no document at all can't be placed.
      const backing = (v.backing as Backing | null) ?? lineBacking(v.citations, { by: v.reviewedById ?? '', byName: names.get(v.reviewedById ?? '') ?? 'Unknown', at: v.reviewedAt?.toISOString() ?? '' });
      const src = quoted ?? v.citations.find((c) => c.resolution === 'RESOLVED') ?? v.citations[0];
      const vb = exportBacking(backing, { exceptionsListed: PolicyRuleBody.parse(v.body).exceptions.kind === 'listed' });
      // A version backed by its document quote must carry that quote (v1.1, as in v1).
      if (vb?.kind === 'document_quote' && !quoted) problems.push(`${at}: backed by the document, but no quote for its text is found word for word.`);
      if (vb && vb.kind !== 'document_quote' && !vb.by) problems.push(`${at}: approved without a recorded approver, so its expert backing can't be stated.`);
      if (!src) problems.push(`${at}: no source document (add a quote, or choose the document it comes from).`);
      else documents.set(`${src.documentVersion.documentId}@${src.documentVersion.version}`, src.documentVersion);
      for (const citation of v.citations) {
        const dv = citation.documentVersion;
        if (citation.role === 'qualifies' && citation.resolution === 'RESOLVED' && deps.qualifyingDocumentVersionIds?.has(dv.id)) {
          documents.set(`${dv.documentId}@${dv.version}`, dv);
        }
      }
      if (body.condition === undefined) problems.push(`${at}: the condition is not set (set one, or null for "always within its process").`);
      else for (const p of conditionProblems(body.condition, checkCatalog, `${at} condition`)) {
        // Owner, 20 Dec 2026: the latest approved version is checked strictly. A value the catalog doesn't list in a
        // version a later approved version supersedes is a warning, as the import treats every value gap: the
        // version ships as it was approved (history is never rewritten) and the RL Gym reads the latest.
        if (i < chain.length - 1 && VALUE_GAP.test(p)) warnings.push(`${p} (superseded by version ${chain.at(-1)!.version})`);
        else problems.push(p);
      }
      let effective: Record<string, unknown>;
      if (meta.effectiveMode === 'scenario_only') {
        effective = { mode: 'scenario_only' };
        if (i === 0) problems.push(`${at}: the first version must be in force from a date, not scenario-only.`);
      } else {
        // D-090: the rule's own date wins; otherwise its document's (the same inheritance as the review queue).
        const from = body.effective.from ?? (day(src?.documentVersion.document.effectiveFrom) || inheritedEffectiveFrom(v.citations) || fixture?.simulationEpoch);
        if (!from) problems.push(`${at}: no date it is in force from (on the rule or its document).`);
        effective = { mode: 'from_date', from: from ?? '' };
      }
      if (i > 0 && !meta.change) problems.push(`${at}: say how it changes version ${chain[i - 1]!.version} (C1 change).`);
      if (!v.reviewedById || !v.reviewedAt) problems.push(`${at}: no approval recorded.`);
      const exceptions = body.exceptions.kind === 'listed' ? body.exceptions.items.map((e) => ({ text: e.statement })).filter((e) => e.text) : [];
      // C1 source_text (owner, 25 Nov 2026, spec §16): the verbatim passage with its context; which text the environment
      // serves (requirement or source text) is the environment's setting, so both travel.
      const pinned = quoted && deps.pinnedSourceText?.get(quoted.documentVersion.id);
      const full = quoted && !pinned ? await docText(quoted.documentVersion) : null;
      const sourceText = pinned || (quoted ? (full ? sourcePassage(full, quoted.quote, quoted.locator) : quoted.quote.trim()) : '');
      versions.push({
        version: v.version,
        ...(v.origin === RULE_CORRECTION_ORIGIN ? { correction: true } : {}),
        ...(i > 0 ? { supersedes: chain[i - 1]!.version, ...(meta.change ? { change: meta.change } : {}) } : {}),
        text: body.requirement,
        text_sha256: textSha256(body.requirement),
        requirement: body.requirement,
        // v1.1: a version an expert backs without words from the document has no source passage to serve.
        ...(sourceText ? { source_text: sourceText, source_text_sha256: textSha256(sourceText) } : {}),
        effect: meta.effect ?? 'obligation',
        condition: body.condition ?? null,
        ...(exceptions.length ? { exceptions } : {}),
        effective,
        // v1.1: without a document quote the source names its document only (an empty quote is refused).
        source: src ? { document_id: src.documentVersion.documentId, document_version: src.documentVersion.version, ...(quoted ? { locator: sourceLocation(quoted.documentVersion, quoted.locator), quote: quoted.quote } : {}) } : { document_id: '', document_version: 1 },
        // D-175 (A2 §3): the regulation of the project's regulations library this version implements.
        ...(meta.implementsRegulation ? { implements_regulation: { regulation_id: meta.implementsRegulation } } : {}),
        ...(vb ? { backing: vb } : {}),
        // 20 Dec 2026 (v1.4, as the RL Gym reads it): when a graded rule is met.
        ...(meta.requirementCheck ? { requirement_check: meta.requirementCheck } : {}),
        ...(meta.valueTable ? { value_table: meta.valueTable } : {}),
        approval: { state: 'approved', approval_id: v.id, approved_by: v.reviewedById ?? '', approved_at: v.reviewedAt?.toISOString() ?? '' },
      });
    }
    out.push({ rule_id: rule.ruleKey, title: latest.title, kind: lib.kind, issuer: lib.issuer, jurisdiction: lib.jurisdiction, subject: lib.subject, scope: lib.scope, versions });
  }

  const docs = [...documents.values()]
    .sort((a, b) => a.documentId.localeCompare(b.documentId) || a.version - b.version)
    .map((dv) => {
      const d = dv.document;
      const jurisdiction = isoJurisdiction(d.jurisdiction);
      if (!d.libraryKind) problems.push(`${d.title}: no document kind (official text or bank policy).`);
      if (!jurisdiction) problems.push(d.jurisdiction ? `${d.title}: jurisdiction "${d.jurisdiction}" is not an ISO code (for example US, US-CA).` : `${d.title}: no jurisdiction.`);
      const official = d.libraryKind === 'official_text';
      if (official && (!d.captureSourceUrl || !d.captureDownloadedOn)) problems.push(`${d.title}: an official text needs where and when it was downloaded.`);
      return {
        document_id: dv.documentId,
        document_version: dv.version,
        title: d.title,
        kind: d.libraryKind,
        jurisdiction,
        sha256: dv.sha256,
        ...(official && d.captureSourceUrl && d.captureDownloadedOn ? { capture: { source_url: d.captureSourceUrl, downloaded_on: day(d.captureDownloadedOn), sha256: dv.sha256 } } : {}),
        // Owner decision #113: the document's own effective date travels with the library (v1.4 only, below).
        ...(d.effectiveFrom ? { effective_from: day(d.effectiveFrom) } : {}),
      };
    });
  if (!out.length) problems.push('No approved rule to export yet.');

  // E-021: the project's approved SOPs ship in the same revision as the rules. Written only when there are any, so a
  // library without SOPs keeps format v1.1 and exactly the same bytes (KYC's published revisions cannot move).
  const sops = await librarySops(tx, clientId, projectId, docText, problems, isoJurisdiction);
  // D-175 (A2 §3, R2 (a)): a v2 template's regulations and tables. The format is v1.3 only when the revision carries one of
  // them or an implements_regulation, so UC2–UC4 stay on v1.2 and KYC on v1.1, byte for byte.
  const project = await tx.project.findUnique({ where: { id: projectId }, select: { id: true, templateId: true } });
  const form = project ? ((await projectFormV2(tx, project))?.form ?? null) : null;
  const regulations = await libraryRegulations(tx, clientId, projectId, form, docText, problems);
  const tables = await libraryTables(tx, clientId, projectId, form, problems);
  const known = new Set(regulations.map((g) => g.regulation_id));
  for (const x of implemented) if (!known.has(x.regulationId)) problems.push(`${x.at}: implements regulation ${x.regulationId}, which is not among the confirmed regulations.`);
  const v13 = regulations.length > 0 || tables.length > 0 || implemented.length > 0;
  // Use v1.4 only when a version carries a requirement check or value table.
  const v14 = out.some((r) => r.versions.some((v) => 'requirement_check' in v || 'value_table' in v));
  const content = {
    schema_version: v14 ? 'adi.utility.policy-library.v1.4' : v13 ? 'adi.utility.policy-library.v1.3' : sops.length ? 'adi.utility.policy-library.v1.2' : 'adi.utility.policy-library.v1.1',
    library_id: `project-${projectId}.library`,
    fact_catalog: catalog ? `${catalog.catalog_id}@${catalog.version}` : '',
    // A v1.1 to v1.3 library keeps exactly its bytes (published revisions cannot move): no document dates there.
    documents: v14 ? docs : docs.map(({ effective_from: _dated, ...doc }) => doc),
    derived_facts: [...defined.values()].sort((a, b) => a.fact.id.localeCompare(b.fact.id)).map((d) => ({ id: d.fact.id, type: d.fact.type, ...(d.fact.allowed_values ? { allowed_values: d.fact.allowed_values } : {}), definition: d.fact.definition, defined_by: { rule_id: d.ruleKey, version: d.version }, ...(d.fact.description ? { description: d.fact.description } : {}) })),
    rules: out,
    ...(sops.length ? { sops } : {}),
    ...(regulations.length ? { regulations } : {}),
    ...(tables.length ? { tables } : {}),
  };
  return { content, problems, warnings, counts: { rules: out.length, versions: versionCount, sops: sops.length, regulations: regulations.length, tables: tables.length } };
}
