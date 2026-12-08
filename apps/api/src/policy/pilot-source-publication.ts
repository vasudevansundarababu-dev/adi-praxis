import { CandidateRule } from '@praxis/shared';
import { A203_CA_CUTMA, a203PublicDefaultMatches, isA203Default } from './a203-public-defaults';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { jcs, jcsSha256 } from '../anvil/jcs';
import type { Actor } from '../auth/actor';
import { archivedPolicyFactCatalog, type PolicyFactCatalogLineage } from '../benchmark-v3/policy-fact-catalog';
import type { ObjectStorage } from '../candidate/storage';
import type { Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { assertApprovable } from './approval-route';
import { loadVersionText } from './documents';
import { buildPolicyLibrary } from './library-export';
import { publishedLibrary } from './library-publication';
import { K1_PILOT_WORKBOOK, normalizePilotWorkbook, workbookMismatch, workbookSourceStorageKey } from './k1-pilot-workbook';
import { SAR_FILING_DEFAULT_TEXT, SIGNATURE_DEFAULT_TEXT, pilotPublicSourceAllowsFamily, sarSourcePins, type PilotPolicyPublication, type PilotPublicAuthority } from './pilot-publication-manifest';
import { readPilotSourceReceipt } from './pilot-source-intake-receipt';
import { createRuleFromCandidate, editRule, markReviewed, type CitationEdit } from './rules';
import { textSha256 } from './text-hash';

const SourceLibrary = z.object({
  schema_version: z.enum(['adi.utility.policy-library.v1.1', 'adi.utility.policy-library.v1.2', 'adi.utility.policy-library.v1.3']),
  library_id: z.string(),
  fact_catalog: z.string(),
  export: z.object({ project_id: z.string().uuid(), library_revision: z.number().int().positive() }),
  rules: z.array(z.object({ rule_id: z.string(), versions: z.array(z.unknown()) }).passthrough()),
  documents: z.array(z.object({ document_id: z.string(), document_version: z.number() }).passthrough()),
  derived_facts: z.array(z.object({ id: z.string() }).passthrough()),
}).passthrough();

type Built = Awaited<ReturnType<typeof buildPolicyLibrary>>;
type Library = z.infer<typeof SourceLibrary>;

async function loadBase(tx: Tx, clientId: string, pin: NonNullable<PilotPolicyPublication['base']>) {
  const project = await tx.project.findFirst({ where: { clientId, id: pin.source_project_id }, select: { testOnly: true } });
  if (!project) throw notFound('Published policy source project not found');
  if (project.testOnly) throw new AppError(409, 'POLICY_TEST_SOURCE_REFUSED', 'A test policy cannot supply ordinary delegated publication.');
  const saved = await tx.policyLibraryExport.findFirst({
    where: { ...publishedLibrary, clientId, projectId: pin.source_project_id, revision: pin.revision },
  });
  if (!saved) throw notFound('Published source library not found');
  const badSource = () => new AppError(409, 'POLICY_SOURCE_PIN_MISMATCH', 'The published source policy did not match the pinned project, revision and SHA-256.');
  if (saved.bytesSha256 !== pin.export_sha256 || textSha256(saved.bytes) !== pin.export_sha256) throw badSource();
  let raw: unknown;
  try {
    raw = JSON.parse(saved.bytes) as unknown;
  } catch {
    throw badSource();
  }
  const decoded = SourceLibrary.safeParse(raw);
  if (!decoded.success || jcs(raw) !== saved.bytes ||
      decoded.data.export.project_id !== pin.source_project_id || decoded.data.export.library_revision !== pin.revision) {
    throw badSource();
  }
  return decoded.data;
}

function combinePinned<K extends { [key: string]: unknown }>(base: K[], additions: K[], key: (item: K) => string) {
  const merged = new Map(base.map((item) => [key(item), item]));
  for (const item of additions) {
    const id = key(item);
    const prior = merged.get(id);
    if (prior && jcsSha256(prior) !== jcsSha256(item)) {
      throw new AppError(409, 'POLICY_SOURCE_CONFLICT', 'The new revision conflicts with an existing source document or fact.');
    }
    merged.set(id, item);
  }
  return [...merged.values()];
}

const UnconditionalVersion = z.object({ condition: z.null() }).passthrough();
const publicMismatch = () => new AppError(409, 'POLICY_PUBLIC_SOURCE_MISMATCH', 'Use the exact scoped official source and leave its assessment pending SME confirmation.');
const workbookRuleLocators = new Map([
  ['K1-TEEN-AGE-AS-OF-PRODUCT-DATE', ["'Analyst steps'!L306", "'Analyst steps'!L308"]],
  ['K1-TEEN-ADULT-AUTHORITY', ["'Common steps'!H30", "'Open questions'!E4"]],
]);

type PublicDefault = NonNullable<PilotPolicyPublication['rules'][number]['public_default']>;
type SourcePin = {
  document_version_id?: string;
  source_intake_sha256?: string;
  workbook_source_sha256?: string;
  raw_sha256: string;
  text_sha256: string;
};

async function resolveSourceVersion(tx: Tx, actor: Actor, manifest: PilotPolicyPublication, delegatedBy: string, source: SourcePin) {
  if (source.document_version_id) return source.document_version_id;
  const pin = source.source_intake_sha256
    ? { source_intake_sha256: source.source_intake_sha256, raw_sha256: source.raw_sha256, text_sha256: source.text_sha256 }
    : manifest.family === 'kyc-k1' && source.workbook_source_sha256 === K1_PILOT_WORKBOOK.raw_sha256
      ? { workbook_source_sha256: source.workbook_source_sha256, text_sha256: source.text_sha256 }
      : null;
  if (!pin) throw new AppError(409, 'POLICY_SOURCE_INTAKE_PIN_MISMATCH', 'The exact same-bundle native policy source intake could not be resolved.');
  return (await readPilotSourceReceipt(tx, {
    clientId: actor.clientId, actorId: actor.userId, delegatedBy, projectId: manifest.project_id,
    bundleSha256: manifest.bundle_sha256, family: manifest.family,
  }, pin)).document_version_id;
}

async function requirePublicIntake(tx: Tx, actor: Actor, bundleSha: string, versionId: string, authority: Pick<PilotPublicAuthority, 'label' | 'url' | 'section' | 'retrieved_on'>, doc: {
  libraryKind: string | null; jurisdiction: string | null; captureSourceUrl: string | null; captureDownloadedOn: Date | null;
}) {
  if (doc.libraryKind !== 'official_text' || doc.jurisdiction !== (authority.section === A203_CA_CUTMA ? 'US-CA' : 'US') || doc.captureSourceUrl !== authority.url ||
      doc.captureDownloadedOn?.toISOString().slice(0, 10) !== authority.retrieved_on) throw publicMismatch();
  const intake = await tx.auditEvent.findFirst({ where: {
    clientId: actor.clientId, actorId: actor.userId, entityId: versionId, action: 'policy.pilot_source_ingested',
    AND: [{ after: { path: ['bundle_sha256'], equals: bundleSha } }, { after: { path: ['public_authority'], equals: authority } }],
  }, select: { id: true } });
  if (!intake) throw publicMismatch();
}

function supplementLibrary(base: Library, addition: Built['content'], newCatalogAllowed: boolean) {
  const { export: _baseEnvelope, ...original } = base;
  if ((!newCatalogAllowed && original.fact_catalog !== addition.fact_catalog) || addition.sops || addition.regulations || addition.tables) {
    throw new AppError(409, 'POLICY_SOURCE_CATALOG_MISMATCH', 'The supplement needs the exact original fact catalog and extension sections.');
  }
  const rules = [...original.rules, ...addition.rules].sort((first, second) => first.rule_id.localeCompare(second.rule_id));
  return {
    ...original,
    library_id: addition.library_id,
    fact_catalog: addition.fact_catalog,
    rules,
    documents: combinePinned(original.documents, addition.documents, (entry) => `${entry.document_id}@${entry.document_version}`),
    derived_facts: combinePinned(original.derived_facts, addition.derived_facts, (entry) => entry.id),
  };
}

export async function buildPilotSourcePublication(
  tx: Tx,
  storage: ObjectStorage,
  actor: Actor,
  manifest: PilotPolicyPublication,
  requiredClauseIds: readonly string[],
  lineage: PolicyFactCatalogLineage | undefined,
  audit: (input: AuditInput) => Promise<void>,
  scope: {
    delegatedBy: string;
    verifyProjectScope: (pin: Extract<PublicDefault, { owner_gap_ref: 'PIL-FR-01' }>['project_values']) => Promise<void>;
  },
) {
  if (manifest.family === 'kyc-k1' && manifest.base) {
    throw new AppError(409, 'POLICY_K1_FRESH_SOURCE_REQUIRED', 'Publish a fresh K1 policy from the exact owner sources.');
  }
  if (manifest.base?.source_project_id === manifest.project_id) {
    throw new AppError(409, 'POLICY_SOURCE_TARGET_SAME', 'Choose a different source project.');
  }
  const base = manifest.base ? await loadBase(tx, actor.clientId, manifest.base) : null;
  let newCatalogAllowed = false;
  if (manifest.family === 'aml-uc1' && base) {
    if (!lineage || lineage.source_project_id !== manifest.base?.source_project_id ||
        `${lineage.catalog_id}@${lineage.version}` !== base.fact_catalog || base.derived_facts.length ||
        base.rules.some((rule) => rule.versions.some((version) => !UnconditionalVersion.safeParse(version).success))) {
      throw new AppError(409, 'POLICY_SOURCE_CATALOG_MISMATCH', 'The UC1 source policy needs its exact empty archived catalog and unconditional base rules.');
    }
    const original = await archivedPolicyFactCatalog(tx, actor.clientId, lineage);
    if (original.facts.length) throw new AppError(409, 'POLICY_SOURCE_CATALOG_MISMATCH', 'The UC1 source catalog is not empty.');
    newCatalogAllowed = true;
  }
  const baseRuleIds = new Set(base?.rules.map((rule) => rule.rule_id));
  const additions = new Set(manifest.rules.map((rule) => rule.rule_id));
  const ruleExists = (key: string) => baseRuleIds.has(key) || additions.has(key);
  const required = new Set(requiredClauseIds);
  if (manifest.blocking_gaps.length || !required.size || required.size !== Object.keys(manifest.clauses).length ||
      [...required].some((id) => !ruleExists(manifest.clauses[id] ?? '')) ||
      [...additions].some((id) => baseRuleIds.has(id))) {
    throw new AppError(409, 'POLICY_SOURCE_RULES_INCOMPLETE', 'Resolve each required clause and preserve the base rule set before publishing.');
  }
  if (await tx.policyRule.count({ where: { clientId: actor.clientId, projectId: manifest.project_id } })) {
    throw new AppError(409, 'POLICY_SOURCE_TARGET_NOT_EMPTY', 'This first-publication path needs an empty native rule set.');
  }
  const rules = await Promise.all(manifest.rules.map(async (rule) => {
    const document_version_id = await resolveSourceVersion(tx, actor, manifest, scope.delegatedBy, rule);
    const fallback = rule.public_default;
    if (fallback?.owner_gap_ref !== 'PIL-FR-01') return { ...rule, document_version_id };
    const narrativeId = await resolveSourceVersion(tx, actor, manifest, scope.delegatedBy, fallback.narrative_source);
    return { ...rule, document_version_id, public_default: {
      ...fallback, narrative_source: { ...fallback.narrative_source, document_version_id: narrativeId },
    } };
  }));
  const versionIds = [...new Set(rules.flatMap((rule) => {
    const fallback = rule.public_default;
    return fallback?.owner_gap_ref === 'PIL-FR-01' ?
      [rule.document_version_id, fallback.narrative_source.document_version_id!] : [rule.document_version_id];
  }))];
  const docs = await tx.policyDocumentVersion.findMany({
    where: { id: { in: versionIds }, clientId: actor.clientId, projectId: manifest.project_id, document: { archivedAt: null, projectId: manifest.project_id, clientId: actor.clientId } },
    include: { document: { select: { libraryKind: true, captureSourceUrl: true, captureDownloadedOn: true, jurisdiction: true } } },
  });
  const nativeSources = await Promise.all(docs.map(async (documentVersion) => {
    const raw = await storage.get(documentVersion.storageKey).catch(() => null);
    const read = await loadVersionText(storage, documentVersion).catch(() => null);
    if (!raw || !read || createHash('sha256').update(raw).digest('hex') !== documentVersion.sha256) {
      throw new AppError(409, 'POLICY_OWNER_SOURCE_MISMATCH', 'The native source bytes did not match the recorded document version.');
    }
    return { documentVersion, read };
  }));
  const sources = new Map(nativeSources.map((item) => [item.documentVersion.id, item]));
  const sourceCitations = new Map<string, CitationEdit[]>();
  const qualifyingDocumentVersionIds = new Set<string>();
  const pinnedSourceText = new Map<string, string>();
  for (const rule of rules) {
    const source = sources.get(rule.document_version_id);
    const fallback = rule.public_default;
    const ownerMismatch = () => new AppError(409, 'POLICY_OWNER_SOURCE_MISMATCH', 'The exact rule text and citation must match the native owner document.');
    if (!source || source.documentVersion.sha256 !== rule.raw_sha256 || textSha256(source.read.text) !== rule.text_sha256 ||
        source.read.text.indexOf(rule.quote) !== rule.start_char || rule.body.uncertainty.length) throw fallback ? publicMismatch() : ownerMismatch();
    const doc = source.documentVersion.document;
    if (rule.raw_sha256 === K1_PILOT_WORKBOOK.text_sha256 || rule.workbook_source_sha256) {
      const locators = workbookRuleLocators.get(rule.rule_id);
      if (fallback || manifest.family !== 'kyc-k1' || !locators || locators[0] !== rule.locator ||
          rule.workbook_source_sha256 !== K1_PILOT_WORKBOOK.raw_sha256 || rule.raw_sha256 !== K1_PILOT_WORKBOOK.text_sha256) throw workbookMismatch();
      const receipt = await tx.auditEvent.findFirst({ where: {
        clientId: actor.clientId, actorId: actor.userId, entityId: rule.document_version_id, action: 'policy.pilot_workbook_normalized',
        AND: [{ after: { path: ['bundle_sha256'], equals: manifest.bundle_sha256 } },
          { after: { path: ['original_sha256'], equals: K1_PILOT_WORKBOOK.raw_sha256 } },
          { after: { path: ['derivative_sha256'], equals: K1_PILOT_WORKBOOK.text_sha256 } }],
      }, select: { id: true } });
      const original = await storage.get(workbookSourceStorageKey(actor.clientId, manifest.project_id, rule.document_version_id)).catch(() => null);
      if (!receipt || !original) throw workbookMismatch();
      const workbook = await normalizePilotWorkbook(original, 20);
      const cites = locators.map((locator, index): CitationEdit => {
        const cell = workbook.cells.find((candidate) => candidate.locator === locator);
        if (!cell) throw workbookMismatch();
        const quote = workbook.read.text.slice(cell.start_char, cell.end_char);
        if (index === 0 && (cell.start_char !== rule.start_char || quote !== rule.quote)) throw workbookMismatch();
        return { documentVersionId: rule.document_version_id, fieldPath: 'requirement', role: index === 0 ? 'supports' : 'qualifies', quote, section: locator };
      });
      sourceCitations.set(rule.rule_id, cites);
    }
    if (!fallback) {
      if (doc.libraryKind === 'official_text' || rule.body.requirement !== rule.quote) throw ownerMismatch();
      continue;
    }
    const { clause_id, label, section, url, retrieved_on } = fallback;
    const authority = { label, section, url, retrieved_on };
    if (isA203Default(fallback)) {
      if (!a203PublicDefaultMatches(manifest.family, rule) || manifest.clauses[clause_id] !== rule.rule_id ||
          Object.values(manifest.clauses).filter((id) => id === rule.rule_id).length !== 1) throw publicMismatch();
      await requirePublicIntake(tx, actor, manifest.bundle_sha256, rule.document_version_id, authority, doc);
      await scope.verifyProjectScope(fallback.project_values);
      qualifyingDocumentVersionIds.add(rule.document_version_id);
      pinnedSourceText.set(rule.document_version_id, rule.quote);
      continue;
    }
    const signature = fallback.owner_gap_ref === 'K1-APPLICATION-SIGNATURE-DATE';
    const sar = fallback.owner_gap_ref === 'PIL-FR-01';
    const requirement = sar ? SAR_FILING_DEFAULT_TEXT : signature ? SIGNATURE_DEFAULT_TEXT : rule.quote;
    if (!pilotPublicSourceAllowsFamily(section, manifest.family) || manifest.clauses[clause_id] !== rule.rule_id ||
        Object.values(manifest.clauses).filter((id) => id === rule.rule_id).length !== 1 ||
        rule.locator !== authority.section ||
        !rule.body.title.endsWith(` (${authority.label})`) || rule.body.requirement !== `${requirement} (${authority.label})` ||
        rule.body.library?.kind !== 'regulation' || rule.body.library.issuer !== 'federal' ||
        rule.body.library.jurisdiction !== 'US') throw publicMismatch();
    await requirePublicIntake(tx, actor, manifest.bundle_sha256, rule.document_version_id, authority, doc);
    if (sar) {
      const filing = sarSourcePins[fallback.section];
      const passage = source.read.text.slice(filing.passage.start_char, filing.passage.end_char).trim();
      const { narrative_source: narrative } = fallback;
      const narrativeId = narrative.document_version_id!;
      const supporting = sources.get(narrativeId);
      if (rule.rule_id !== 'PIL-FR-01' || rule.body.applicability.actions.length !== 1 ||
          rule.body.applicability.actions[0] !== 'send_filing_review' ||
          rule.body.condition !== null ||
          rule.raw_sha256 !== filing.raw_sha256 || rule.text_sha256 !== filing.text_sha256 ||
          rule.start_char !== filing.start_char || textSha256(rule.quote) !== filing.quote_sha256 || !supporting ||
          textSha256(passage) !== filing.passage.sha256 ||
          supporting.documentVersion.sha256 !== narrative.raw_sha256 || textSha256(supporting.read.text) !== narrative.text_sha256 ||
          supporting.read.text.indexOf(narrative.quote) !== narrative.start_char ||
          textSha256(narrative.quote) !== sarSourcePins[narrative.section].quote_sha256) throw publicMismatch();
      await scope.verifyProjectScope(fallback.project_values);
      const guidanceAuthority = { label: narrative.label, section: narrative.section, url: narrative.url, retrieved_on: narrative.retrieved_on };
      await requirePublicIntake(tx, actor, manifest.bundle_sha256, narrativeId, guidanceAuthority, supporting.documentVersion.document);
      qualifyingDocumentVersionIds.add(narrativeId);
      pinnedSourceText.set(rule.document_version_id, passage);
      sourceCitations.set(rule.rule_id, [
        { documentVersionId: rule.document_version_id, fieldPath: 'requirement', role: 'supports', quote: rule.quote, section: rule.locator },
        { documentVersionId: narrativeId, fieldPath: 'requirement', role: 'qualifies', quote: narrative.quote, section: narrative.section },
      ]);
      continue;
    }
    const applicabilityFact = signature ? fallback.requires_signature_fact_id : fallback.covered_report_fact_id;
    const condition = rule.body.condition;
    if (!condition || !('fact' in condition) || condition.fact !== applicabilityFact ||
        condition.op !== 'eq' || condition.value !== true) throw publicMismatch();
  }

  for (const rule of rules) {
    const source = sources.get(rule.document_version_id)!;
    const candidate = CandidateRule.parse({ ...rule.body, ruleKey: rule.rule_id,
      citations: [{ fieldPath: 'requirement', role: 'supports', quote: rule.quote }] });
    const created = await createRuleFromCandidate(tx, {
      clientId: actor.clientId, projectId: manifest.project_id, documentVersion: source.documentVersion,
      doc: { ...source.read, format: source.documentVersion.format }, candidate,
      origin: rule.public_default ? 'delegated_public_default' : 'delegated_owner_source', editedById: actor.userId, ruleKey: rule.rule_id, keyAsGiven: true,
    });
    if (created.version.state !== 'DRAFT') {
      throw new AppError(409, 'POLICY_OWNER_SOURCE_UNRESOLVED', 'The native citation did not resolve to a reviewable source clause.');
    }
    const citations = sourceCitations.get(rule.rule_id);
    const version = citations ? await editRule(tx, { loadText: (documentVersion) => loadVersionText(storage, documentVersion) }, {
      clientId: actor.clientId, projectId: manifest.project_id, ruleId: created.rule.id, actorId: actor.userId,
      expectedContentHash: created.version.contentHash, body: rule.body, citations,
    }, audit) : created.version;
    await assertApprovable(tx, { clientId: actor.clientId, projectId: manifest.project_id, ruleId: created.rule.id, ruleKey: rule.rule_id });
    await markReviewed(tx, {
      clientId: actor.clientId, projectId: manifest.project_id, ruleVersionId: version.id,
      actorId: actor.userId, expectedContentHash: version.contentHash,
    }, (event) => audit({ ...event, after: {
      ...event.after as object, source_raw_sha256: rule.raw_sha256, source_text_sha256: rule.text_sha256, source_clause: rule.locator, source_start_char: rule.start_char,
      ...(rule.public_default ? { public_default: rule.public_default } : {}),
      ...(citations && rule.workbook_source_sha256 ? {
        workbook_source_sha256: rule.workbook_source_sha256, workbook_cells: citations.map((cell) => cell.section),
      } : {}),
    } }));
  }
  const built = await buildPolicyLibrary(tx, actor.clientId, manifest.project_id, {
    loadText: (version) => loadVersionText(storage, version), qualifyingDocumentVersionIds, pinnedSourceText,
  });
  if (built.problems.length) {
    throw new AppError(422, 'LIBRARY_NOT_EXPORTABLE', 'The exact source policy did not pass the standard library checks.', { problems: built.problems });
  }
  const content = base ? supplementLibrary(base, built.content, newCatalogAllowed) : built.content;
  return {
    content, rules: content.rules.length, versions: content.rules.reduce((count, rule) => count + rule.versions.length, 0),
    sourcePins: rules.map((rule) => ({
      rule_id: rule.rule_id, document_version_id: rule.document_version_id, raw_sha256: rule.raw_sha256,
      text_sha256: rule.text_sha256, locator: rule.locator, start_char: rule.start_char,
      ...(rule.source_intake_sha256 ? { source_intake_sha256: rule.source_intake_sha256 } : {}),
      ...(rule.workbook_source_sha256 ? { workbook_source_sha256: rule.workbook_source_sha256 } : {}),
      ...(rule.public_default?.owner_gap_ref === 'PIL-FR-01' ? {
        qualifying_document_version_id: rule.public_default.narrative_source.document_version_id,
      } : {}),
    })),
  };
}
