import { createHash, randomUUID } from 'node:crypto';
import { currentFactMaps, factMapView, pickFactMap, publishedFactMaps, templateCaseKinds } from './fact-map';
import { publishedScreenPin } from '../benchmark-v3/v4-screen-store';
import type { Prisma } from '@prisma/client';
import {
  ClauseCondition, conditionProblems, derivedAsFact, DerivedFactDef, FactCatalog, LIBRARY_CHANGE_KINDS, PolicyRuleBody,
  RequirementCheck, RuleLibraryMeta, RuleValueTable, type RequirementCheck as Check,
} from '@praxis/shared';
import { jcs } from '../anvil/jcs';
import type { ObjectStorage } from '../candidate/storage';
import type { Db, Tx } from '../db';
import { AppError, conflict, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { assertApprovable } from './approval-route';
import { backingFor, blockingProblems } from './backing';
import { projectFactCatalog } from './fact-catalog';
import { contentHash, reviewProblems, ruleVersionFull } from './rules';
import { currentMarks, markWarnings, marksOf, marksOfDraftRules, mergeMarks, readMarksFile, type RuleMarks } from './rule-marks';

/**
 * 20 Dec 2026 (owner, 19 Dec: "rules belong to Authoring"): the Admin imports a bank's policy library file into a
 * project's library. Generic: nothing here names a bank, use case or template.
 *
 * Formats read (the same two the RL Gym reads, so neither side forks the contract):
 * - policy-library v1, v1.1, v1.2 or v1.3, with the companion requirements file keyed `rule_id@version`;
 * - policy-library v1.4, where a version may carry its own `requirement_check` or a case `value_table`.
 * (`requirement` is already the version's text in v1.1, which is why the check has its own name.)
 *
 * Every imported version arrives as a DRAFT. An approval in the file is kept in the import report as history only;
 * it never approves anything here. The Admin approves on Authoring's library screen (`approveImportedRules`).
 * The file must be whole: any condition, requirement or reference that does not check refuses the import, with the
 * full list, and nothing is written.
 */

export const IMPORT_FORMATS = [
  'adi.utility.policy-library.v1', 'adi.utility.policy-library.v1.1', 'adi.utility.policy-library.v1.2',
  'adi.utility.policy-library.v1.3', 'adi.utility.policy-library.v1.4',
] as const;
export const FORMAT_WITH_CHECKS = 'adi.utility.policy-library.v1.4';
export const IMPORT_ORIGIN = 'library_import';
/**
 * TASK-NB Phase E (owner, 24 Dec 2026): a draft revision file, as a rule notebook saves it, is read too. Authoring takes
 * its `import_payload` (a v1.4 library) and the owner's marks on its rules, and keeps who made it, when and its hash
 * in the import record. Nothing else in the file is read, and nothing in it approves anything (principle 12): every
 * version arrives as a draft, as with any library file.
 */
export const DRAFT_REVISION_FORMAT = 'adi.rule-studio.draft-revision.v1';

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const rejectUnknown = (row: Row, keys: string, at: string, problems: string[]) => {
  const allowed = new Set(keys.split(' '));
  for (const key of Object.keys(row)) if (!allowed.has(key)) problems.push(`${at}: unknown key "${key}".`);
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ImportInput { library: unknown; requirements?: unknown; factCatalog?: unknown; ruleMarks?: unknown }

interface PlannedVersion {
  version: number;
  body: PolicyRuleBody;
  quote: string;
  locator: string | null;
  sourceText: string | null;
  documentKey: string;
  check: Check | null;
  sourceApproval: Row | null;
}
interface PlannedRule { ruleId: string; versions: PlannedVersion[] }
interface PlannedDocument { key: string; id: string; version: number; title: string; kind: string; jurisdiction: string | null; sha256: string; capture: Row | null; effectiveFrom: string | null }

export interface ImportPlan {
  libraryId: string;
  schemaVersion: string;
  fileSha256: string;
  catalog: FactCatalog;
  catalogPin: string;
  documents: PlannedDocument[];
  rules: PlannedRule[];
  requirements: number;
  notes: string[];
  warnings: string[];
  /** The owner's marks that came with the file (D22), or null. */
  marks: RuleMarks | null;
  /** A draft revision's own record (who made it, when, its hash), when the file was one. */
  draftRevision: { author: string | null; madeAt: string | null; contentSha256: string | null; status: string | null } | null;
}

const fileSha = (v: unknown) => createHash('sha256').update(jcs(v), 'utf8').digest('hex');

/** Reads and checks the whole file. Throws 422 with every problem; nothing is written. Pure apart from the catalog read. */
export function planImport(input: ImportInput, projectCatalog: FactCatalog | null): ImportPlan {
  const problems: string[] = [];
  const notes: string[] = [];
  let lib = input.library;
  let draftRevision: ImportPlan['draftRevision'] = null;
  let draftMarks: RuleMarks | null = null;
  if (record(lib) && lib.schema === DRAFT_REVISION_FORMAT) {
    const payload = lib.import_payload;
    if (!record(payload) || payload.schema_version !== FORMAT_WITH_CHECKS) throw new AppError(422, 'DRAFT_REVISION_INVALID', `A draft revision carries its library as import_payload, in ${FORMAT_WITH_CHECKS}.`);
    draftRevision = { author: str(lib.author) || null, madeAt: str(lib.made_at) || null, contentSha256: /^[a-f0-9]{64}$/.test(str(lib.content_sha256)) ? str(lib.content_sha256) : null, status: str(lib.status).slice(0, 300) || null };
    draftMarks = marksOfDraftRules(Array.isArray(lib.rules) ? lib.rules : [], { by: draftRevision.author, on: draftRevision.madeAt, sha256: draftRevision.contentSha256 ?? fileSha(lib) });
    notes.push(`A draft revision${draftRevision.author ? ` by ${draftRevision.author}` : ''}${draftRevision.madeAt ? ` (${draftRevision.madeAt})` : ''}: its library is imported; every version is a draft until the Admin approves it here.`);
    lib = payload;
  }
  const marks = mergeMarks(draftMarks, input.ruleMarks !== undefined && input.ruleMarks !== null ? readMarksFile(input.ruleMarks) : null);
  if (!record(lib) || !Array.isArray(lib.rules)) throw new AppError(422, 'NOT_A_LIBRARY', 'This is not a policy library file: it has no rules.');
  const schemaVersion = str(lib.schema_version);
  if (!(IMPORT_FORMATS as readonly string[]).includes(schemaVersion)) {
    throw new AppError(422, 'UNKNOWN_FORMAT', `Unknown policy library format "${schemaVersion || 'none'}". Authoring reads ${IMPORT_FORMATS.join(', ')}.`);
  }
  const inline = schemaVersion === FORMAT_WITH_CHECKS;
  rejectUnknown(lib, 'schema_version library_id fact_catalog documents derived_facts rules export sops regulations tables', 'Library', problems);
  let companion: Row = {};
  if (inline && input.requirements) throw new AppError(422, 'COMPANION_NOT_ALLOWED', 'A v1.4 library carries its own requirement checks: send no requirements file.');
  if (!inline && input.requirements !== undefined && input.requirements !== null) {
    const r = record(input.requirements) && record(input.requirements.requirements) ? input.requirements.requirements : input.requirements;
    if (!record(r)) throw new AppError(422, 'REQUIREMENTS_INVALID', 'The requirements file must map "rule_id@version" to a requirement.');
    companion = r;
  }
  if (!inline && !Object.keys(companion).length) notes.push('No requirements file: every rule is imported without a requirement check, so none is graded until one is added.');

  // The fact catalog the conditions are written over: the one sent with the file, or the project's own.
  let catalog: FactCatalog | null = projectCatalog;
  if (input.factCatalog !== undefined && input.factCatalog !== null) {
    const parsed = FactCatalog.safeParse(input.factCatalog);
    if (!parsed.success) throw new AppError(422, 'FACT_CATALOG_INVALID', `The fact catalog does not check: ${parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}.`);
    catalog = parsed.data;
  }
  if (!catalog) throw new AppError(422, 'FACT_CATALOG_REQUIRED', 'Add the fact catalog the library is written over: the project has none yet.');
  const catalogPin = `${catalog.catalog_id}@${catalog.version}`;
  if (lib.fact_catalog !== undefined && lib.fact_catalog !== null && lib.fact_catalog !== catalogPin) {
    throw new AppError(422, 'FACT_CATALOG_MISMATCH', `The library is written over ${String(lib.fact_catalog)}, not ${catalogPin}.`);
  }

  // Derived facts: defined by a rule version; conditions may name them.
  const defines = new Map<string, DerivedFactDef>();
  const derived: DerivedFactDef[] = [];
  for (const [i, d] of (Array.isArray(lib.derived_facts) ? lib.derived_facts : []).entries()) {
    if (!record(d) || !record(d.defined_by)) { problems.push(`derived_facts[${i}]: no defined_by.`); continue; }
    rejectUnknown(d, 'id type definition allowed_values description defined_by', `derived_facts[${i}]`, problems);
    rejectUnknown(d.defined_by, 'rule_id version', `derived_facts[${i}].defined_by`, problems);
    const def = DerivedFactDef.safeParse({ id: d.id, type: d.type, definition: d.definition, ...(d.allowed_values ? { allowed_values: d.allowed_values } : {}), ...(d.description ? { description: d.description } : {}) });
    if (!def.success) { problems.push(`derived_facts[${i}] (${str(d.id)}): ${def.error.issues[0]?.message ?? 'does not check'}.`); continue; }
    for (const p of conditionProblems(def.data.definition, catalog, `derived fact ${def.data.id}`)) problems.push(p);
    defines.set(`${str(d.defined_by.rule_id)}@${String(d.defined_by.version)}`, def.data);
    derived.push(def.data);
  }
  const checkCatalog = { facts: [...catalog.facts, ...derived.filter((d) => !catalog!.facts.some((f) => f.id === d.id)).map(derivedAsFact)] };

  // Documents.
  const documents: PlannedDocument[] = [];
  for (const [i, d] of (Array.isArray(lib.documents) ? lib.documents : []).entries()) {
    if (!record(d) || !str(d.document_id) || typeof d.document_version !== 'number') { problems.push(`documents[${i}]: needs document_id and document_version.`); continue; }
    rejectUnknown(d, 'document_id document_version title kind jurisdiction sha256 capture effective_from', `documents[${i}]`, problems);
    if (d.effective_from !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(str(d.effective_from))) problems.push(`documents[${i}].effective_from: not a calendar date (YYYY-MM-DD).`);
    if (record(d.capture)) rejectUnknown(d.capture, 'source_url downloaded_on sha256', `documents[${i}].capture`, problems);
    documents.push({
      key: `${str(d.document_id)}@${d.document_version}`, id: str(d.document_id), version: d.document_version,
      title: str(d.title) || str(d.document_id), kind: str(d.kind), jurisdiction: str(d.jurisdiction) || null,
      sha256: /^[a-f0-9]{64}$/.test(str(d.sha256)) ? str(d.sha256) : '', capture: record(d.capture) ? d.capture : null,
      effectiveFrom: /^\d{4}-\d{2}-\d{2}$/.test(str(d.effective_from)) ? str(d.effective_from) : null,
    });
  }
  const docKeys = new Set(documents.map((d) => d.key));

  // Rules and versions.
  const rules: PlannedRule[] = [];
  const seenRules = new Set<string>();
  const used = new Set<string>();
  let requirements = 0;
  for (const [i, r] of (lib.rules as unknown[]).entries()) {
    if (!record(r) || !str(r.rule_id)) { problems.push(`rules[${i}]: no rule_id.`); continue; }
    const ruleId = str(r.rule_id);
    rejectUnknown(r, 'rule_id title kind issuer jurisdiction subject scope versions', ruleId, problems);
    if (ruleId.length > 80) problems.push(`${ruleId}: a rule id is at most 80 characters.`);
    if (seenRules.has(ruleId)) { problems.push(`${ruleId}: appears twice.`); continue; }
    seenRules.add(ruleId);
    const versions: PlannedVersion[] = [];
    let last = 0;
    for (const v of Array.isArray(r.versions) ? r.versions : []) {
      if (!record(v) || typeof v.version !== 'number' || !Number.isInteger(v.version) || v.version < 1) { problems.push(`${ruleId}: a version without a version number.`); continue; }
      const at = `${ruleId}@${v.version}`;
      rejectUnknown(v, 'version supersedes change text text_sha256 requirement source_text source_text_sha256 effect condition exceptions effective source implements_regulation backing requirement_check value_table approval', at, problems);
      if (v.version <= last) problems.push(`${at}: versions must go up.`);
      last = v.version;
      const condition = ClauseCondition.safeParse(v.condition ?? null);
      if (!condition.success) { problems.push(`${at}: the condition is not a clause-condition.v1 predicate.`); continue; }
      for (const p of conditionProblems(condition.data, checkCatalog, `${at} condition`)) problems.push(p);
      // The requirement check: inside the version (v1.4) or from the companion file.
      const rawCheck = inline ? v.requirement_check : companion[at];
      let check: Check | null = null;
      if (rawCheck !== undefined && rawCheck !== null) {
        // `critical` is kept only when true (owner, 20 Dec 2026: critical failures come from library rules).
        const c = record(rawCheck) ? Object.fromEntries(['kind', 'met', 'when', 'judged', 'critical'].filter((k) => rawCheck[k] !== undefined && rawCheck[k] !== null && !(k === 'critical' && rawCheck[k] === false)).map((k) => [k, rawCheck[k]])) : rawCheck;
        const parsed = RequirementCheck.safeParse(c);
        if (record(rawCheck)) rejectUnknown(rawCheck, 'kind met when judged critical', `${at}.requirement_check`, problems);
        if (!parsed.success) problems.push(`${at}: the requirement check does not check (${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}).`);
        else {
          check = parsed.data;
          if (check.met) for (const p of conditionProblems(check.met, checkCatalog, `${at} requirement met`)) problems.push(p);
          if (check.when) for (const p of conditionProblems(check.when, checkCatalog, `${at} requirement when`)) problems.push(p);
          requirements++;
          used.add(at);
        }
      }
      let valueTable: RuleValueTable | undefined;
      if ('value_table' in v) {
        const parsed = RuleValueTable.safeParse(v.value_table);
        if (!parsed.success) {
          for (const issue of parsed.error.issues) problems.push(`${at}.value_table.${issue.path.join('.')}: ${issue.message}`);
        } else {
          const table = parsed.data;
          valueTable = table;
          const fact = catalog.facts.find((f) => f.id === table.fact);
          if (!inline || (r.subject ?? 'case') !== 'case' || condition.data !== null || rawCheck != null) {
            problems.push(`${at}: use a v1.4 case value table with row conditions and no requirement check.`);
          }
          if (fact?.grading_source !== 'rule_result' || fact.type !== 'enum' || fact.availability !== 'case_data'
              || fact.cardinality === 'many' || !table.rows.every((row) => fact.allowed_values?.includes(row.value))) {
            problems.push(`${at}: each value-table row must return an allowed value of a single case-data rule_result enum.`);
          }
          for (const [index, row] of table.rows.entries()) {
            const rowProblems = conditionProblems(row.when ?? null, checkCatalog, `${at} value table row ${index + 1}`);
            problems.push(...rowProblems.map((problem) => problem.replace('is not a valid value for', 'is outside the allowed values for')));
          }
        }
      }
      const source = record(v.source) ? v.source : {};
      rejectUnknown(source, 'document_id document_version locator quote', `${at}.source`, problems);
      const documentKey = `${str(source.document_id)}@${String(source.document_version ?? '')}`;
      if (!docKeys.has(documentKey)) problems.push(`${at}: its source document ${documentKey} is not in the file's documents.`);
      const text = str(v.text) || str(v.requirement);
      if (!text.trim()) problems.push(`${at}: no text.`);
      const effective = record(v.effective) ? v.effective : {};
      rejectUnknown(effective, 'mode from', `${at}.effective`, problems);
      if (record(v.change)) rejectUnknown(v.change, 'kind summary', `${at}.change`, problems);
      if (record(v.implements_regulation)) rejectUnknown(v.implements_regulation, 'regulation_id', `${at}.implements_regulation`, problems);
      if (record(v.approval)) rejectUnknown(v.approval, 'state approval_id approved_by approved_at', `${at}.approval`, problems);
      if (record(v.backing)) rejectUnknown(v.backing, 'kind by at clarification', `${at}.backing`, problems);
      for (const exception of Array.isArray(v.exceptions) ? v.exceptions.filter(record) : []) {
        rejectUnknown(exception, 'text condition', `${at}.exceptions`, problems);
      }
      // A change kind Authoring does not know (a draft file's own marker, for example) is not a change kind: the version
      // comes in without one, and the export asks for it before the version can be published.
      const knownChange = record(v.change) && (LIBRARY_CHANGE_KINDS as readonly unknown[]).includes(v.change.kind);
      if (record(v.change) && !knownChange) notes.push(`${at}: its change kind "${str(v.change.kind).slice(0, 40)}" is not one Authoring knows (${LIBRARY_CHANGE_KINDS.join(', ')}), so it is imported without one${str(v.change.summary) ? ` (the file says: ${str(v.change.summary).slice(0, 300)})` : ''}. Say how it changes the version before it before publishing.`);
      const change = record(v.change) && knownChange ? { kind: v.change.kind, summary: v.change.summary } : undefined;
      const exceptions = Array.isArray(v.exceptions) ? v.exceptions.filter(record).map((e) => ({ statement: str(e.text), conditions: null })).filter((e) => e.statement) : [];
      const meta = RuleLibraryMeta.safeParse({
        kind: r.kind, issuer: r.issuer, jurisdiction: r.jurisdiction, subject: r.subject, scope: r.scope,
        effect: v.effect ?? 'obligation',
        ...(effective.mode === 'scenario_only' ? { effectiveMode: 'scenario_only' } : { effectiveMode: 'from_date' }),
        ...(change ? { change } : {}),
        ...(defines.get(at) ? { defines: defines.get(at) } : {}),
        ...(record(v.implements_regulation) && str(v.implements_regulation.regulation_id) ? { implementsRegulation: str(v.implements_regulation.regulation_id) } : {}),
        ...(check ? { requirementCheck: check } : {}),
        ...(valueTable ? { valueTable } : {}),
      });
      if (!meta.success) { problems.push(`${at}: library details do not check (${meta.error.issues.slice(0, 2).map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}).`); continue; }
      const body = PolicyRuleBody.safeParse({
        title: str(r.title) || ruleId,
        requirement: text,
        // The file has no requirement type: a version that defines a fact is a definition, every other an obligation
        // the Admin reads before approving (recorded in the import report).
        requirementType: defines.get(at) || valueTable ? 'definition' : 'obligation',
        // Where it applies is the condition (C1: scope is review metadata only).
        applicability: { universal: true },
        exceptions: exceptions.length ? { kind: 'listed', items: exceptions } : { kind: 'unknown', items: [] },
        // A scenario-only version has no start date: it is in force only when a scenario event publishes it (C1).
        effective: effective.mode === 'scenario_only'
          ? { from: null, conditionText: 'Scenario only: in force when a scenario event publishes it.' }
          : { from: /^\d{4}-\d{2}-\d{2}$/.test(str(effective.from)) ? str(effective.from) : null },
        condition: condition.data,
        library: meta.data,
      });
      if (!body.success) { problems.push(`${at}: ${body.error.issues.slice(0, 2).map((x) => `${x.path.join('.')} ${x.message}`).join('; ')}.`); continue; }
      versions.push({
        version: v.version, body: body.data, quote: str(source.quote), locator: str(source.locator) || null,
        sourceText: str(v.source_text) || null, documentKey, check, sourceApproval: record(v.approval) ? v.approval : null,
      });
    }
    if (!versions.length) { problems.push(`${ruleId}: no usable version.`); continue; }
    rules.push({ ruleId, versions });
  }
  for (const key of Object.keys(companion)) if (!used.has(key) && !problems.some((p) => p.startsWith(key))) problems.push(`${key}: the requirements file names a rule version that is not in the library.`);
  // A value the fact catalog does not list is a gap in the catalog, not a broken rule: the RL Gym reads the predicate
  // as written. It is kept, shown to the Admin as a warning, and left for the catalog's owner to fix (never changed here).
  const VALUE_GAP = /is not a valid value for/;
  const warnings = problems.filter((p) => VALUE_GAP.test(p));
  problems.splice(0, problems.length, ...problems.filter((p) => !VALUE_GAP.test(p)));
  if (warnings.length) notes.push(`${warnings.length} value${warnings.length === 1 ? ' is' : 's are'} not in the fact catalog's allowed values (the catalog needs them; the library export checks conditions against it): ${warnings.join(' ')}`);
  if (marks) {
    const inFile = new Set(rules.map((r) => r.ruleId));
    const named = [...new Set([...marks.universal, ...marks.guidance])];
    const elsewhere = named.filter((id) => !inFile.has(id)).length;
    notes.push(`The owner's marks came with the file: ${marks.universal.length} universal, ${marks.guidance.length} guidance${elsewhere ? ` (${elsewhere} name rules not in this file; they apply if the library has them)` : ''}.`);
    const latest = new Map(rules.map((r) => { const v = r.versions.at(-1)!; return [r.ruleId, { version: v.version, condition: v.body.condition ?? null, check: v.check }] as const; }));
    warnings.push(...markWarnings(marks, latest));
  }
  if (problems.length) {
    throw new AppError(422, 'LIBRARY_NOT_IMPORTABLE', `The library can't be imported: ${problems.length} problem${problems.length === 1 ? '' : 's'}. ${problems.slice(0, 5).join(' ')}`, { problems });
  }
  return {
    libraryId: str(lib.library_id) || 'library', schemaVersion,
    // The file as sent (a draft revision whole, with its marks), so the same file twice is recognised as the same.
    fileSha256: fileSha({ library: input.library, requirements: input.requirements ?? null, ...(input.ruleMarks ? { ruleMarks: input.ruleMarks } : {}) }),
    catalog, catalogPin, documents, rules, requirements, notes, warnings, marks, draftRevision,
  };
}

/** The text kept for an imported document version: the library's own passages (its quotes with their context). */
function documentText(plan: ImportPlan, key: string) {
  const passages = new Set<string>();
  for (const r of plan.rules) for (const v of r.versions) if (v.documentKey === key) {
    const passage = v.sourceText && v.quote && v.sourceText.includes(v.quote) ? v.sourceText : v.quote;
    if (passage.trim()) passages.add(passage.trim());
  }
  return [...passages].join('\n\n');
}

const LIBRARY_KIND = (kind: string) => (kind === 'official_text' || kind === 'bank_policy' ? kind : null);

/**
 * Writes the plan: documents, rules and DRAFT versions, the fact catalog when it is new, and the import record. A
 * rule version already in the project with the same content is left as it is (the same file twice changes nothing);
 * one with different content refuses the import.
 */
export async function applyImport(tx: Tx, storage: ObjectStorage, plan: ImportPlan, ctx: { clientId: string; projectId: string; actorId: string }, audit: (a: AuditInput) => Promise<void>) {
  const { clientId, projectId, actorId } = ctx;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-library-import:' + projectId}))`;
  const report = { created: { documents: 0, rules: 0, versions: 0 }, createdVersionIds: [] as string[], unchanged: { versions: 0 }, documentIds: {} as Record<string, string>, notes: [...plan.notes], warnings: plan.warnings, sourceApprovals: 0,
    // TASK-NB Phase E: the owner's marks and a draft revision's own record travel in the import's record (append-only).
    ...(plan.marks ? { marks: plan.marks } : {}), ...(plan.draftRevision ? { draftRevision: plan.draftRevision } : {}) };

  // The fact catalog: a new version when it differs from the project's latest.
  const current = await tx.projectFactCatalog.findFirst({ where: { projectId }, orderBy: { version: 'desc' } });
  if (!current || jcs(current.catalog) !== jcs(plan.catalog)) {
    await tx.projectFactCatalog.create({ data: { clientId, projectId, version: (current?.version ?? 0) + 1, catalog: plan.catalog as unknown as Prisma.InputJsonValue, createdById: actorId } });
    report.notes.push(`Fact catalog ${plan.catalogPin} stored for this project.`);
  }

  // Documents: kept with the library's own id where it is free, so exports name the same document.
  const versionIdOf = new Map<string, string>();
  for (const d of plan.documents) {
    const match: Prisma.PolicyDocumentWhereInput[] = [{ title: d.title, category: 'library_import' }];
    if (UUID.test(d.id)) match.push({ id: d.id });
    const existing = await tx.policyDocument.findFirst({ where: { clientId, projectId, OR: match } });
    const taken = !existing && UUID.test(d.id) && await tx.policyDocument.findUnique({ where: { id: d.id }, select: { id: true } });
    const doc = existing ?? await tx.policyDocument.create({ data: {
      ...(UUID.test(d.id) && !taken ? { id: d.id } : {}), clientId, projectId, title: d.title, category: 'library_import',
      jurisdiction: d.jurisdiction, libraryKind: LIBRARY_KIND(d.kind), createdById: actorId,
      captureSourceUrl: d.capture && str(d.capture.source_url) ? str(d.capture.source_url) : null,
      captureDownloadedOn: d.capture && /^\d{4}-\d{2}-\d{2}$/.test(str(d.capture.downloaded_on)) ? new Date(`${str(d.capture.downloaded_on)}T00:00:00Z`) : null,
      effectiveFrom: d.effectiveFrom ? new Date(`${d.effectiveFrom}T00:00:00Z`) : null,
    } });
    if (!existing) report.created.documents++;
    report.documentIds[d.key] = doc.id;
    const have = await tx.policyDocumentVersion.findFirst({ where: { documentId: doc.id, version: d.version } });
    if (have) { versionIdOf.set(d.key, have.id); continue; }
    const id = randomUUID();
    const text = documentText(plan, d.key);
    const storageKey = `policy/${clientId}/${projectId}/${id}/original`;
    const textStorageKey = `policy/${clientId}/${projectId}/${id}/text.json`;
    await storage.put(storageKey, Buffer.from(text, 'utf8'), 'text/plain');
    await storage.put(textStorageKey, Buffer.from(JSON.stringify({ text, pages: [text] })), 'application/json');
    await tx.policyDocumentVersion.create({ data: {
      id, clientId, projectId, documentId: doc.id, version: d.version, sha256: d.sha256 || createHash('sha256').update(text).digest('hex'),
      fileName: `${d.title.replace(/[^\w.\- ]+/g, '_').slice(0, 180) || 'document'}.library-passages.txt`, mediaType: 'text/plain', format: 'txt',
      sizeBytes: Buffer.byteLength(text), pageCount: 1, pageCountMethod: 'text_estimate', storageKey, textStorageKey, textChars: text.length,
      locatorGranularity: 'section', origin: 'LIBRARY_IMPORT', uploadedById: actorId,
    } });
    await tx.policyDocument.update({ where: { id: doc.id }, data: { latestVersion: Math.max(doc.latestVersion, d.version) } });
    versionIdOf.set(d.key, id);
  }

  // Rules and versions, written in batches (one file can hold hundreds of rules).
  const existing = new Map((await tx.policyRule.findMany({ where: { projectId, ruleKey: { in: plan.rules.map((r) => r.ruleId) } }, include: { versions: { select: { version: true, contentHash: true } } } })).map((r) => [r.ruleKey, r]));
  const newRules = plan.rules.filter((r) => !existing.has(r.ruleId)).map((r) => ({ id: randomUUID(), clientId, projectId, ruleKey: r.ruleId, sourceKey: r.ruleId, latestVersion: r.versions.at(-1)!.version }));
  if (newRules.length) await tx.policyRule.createMany({ data: newRules });
  report.created.rules = newRules.length;
  const ruleIdOf = new Map<string, string>([...[...existing.values()].map((r) => [r.ruleKey, r.id] as const), ...newRules.map((r) => [r.ruleKey, r.id] as const)]);
  const versionRows: Prisma.PolicyRuleVersionCreateManyInput[] = [];
  const citationRows: Prisma.PolicyCitationCreateManyInput[] = [];
  const raise: { id: string; latestVersion: number }[] = [];
  for (const r of plan.rules) {
    const have = existing.get(r.ruleId);
    for (const v of r.versions) {
      const documentVersionId = versionIdOf.get(v.documentKey)!;
      const citations = v.quote
        ? [{ documentVersionId, fieldPath: 'requirement', role: 'supports', quote: v.quote, locator: { kind: 'manual_reference', section: v.locator } }]
        // A version an expert backs without words from the document still names its document.
        : [{ documentVersionId, fieldPath: 'library.source', role: 'supports', quote: '', locator: { kind: 'manual_reference', section: v.locator } }];
      const hash = contentHash(v.body, citations);
      const same = have?.versions.find((x) => x.version === v.version);
      if (same) {
        if (same.contentHash !== hash) throw conflict(`${r.ruleId} version ${v.version} is already in this library with different content. Nothing was imported.`);
        report.unchanged.versions++;
        continue;
      }
      if (have?.versions.some((x) => x.version > v.version)) throw conflict(`${r.ruleId} already has a version after ${v.version} in this library. Nothing was imported.`);
      const id = randomUUID();
      versionRows.push({ id, clientId, ruleId: ruleIdOf.get(r.ruleId)!, version: v.version, state: 'DRAFT', body: v.body as unknown as Prisma.InputJsonValue, contentHash: hash, origin: IMPORT_ORIGIN, editedById: actorId });
      for (const c of citations) citationRows.push({ clientId, ruleVersionId: id, documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role, quote: c.quote, locator: c.locator as Prisma.InputJsonValue, resolution: 'RESOLVED' });
      if (v.sourceApproval?.state === 'approved') report.sourceApprovals++;
      report.created.versions++;
      report.createdVersionIds.push(id);
    }
    const top = Math.max(...r.versions.map((v) => v.version));
    if (have && top > have.latestVersion) raise.push({ id: have.id, latestVersion: top });
  }
  if (versionRows.length) await tx.policyRuleVersion.createMany({ data: versionRows });
  if (citationRows.length) await tx.policyCitation.createMany({ data: citationRows });
  for (const r of raise) await tx.policyRule.update({ where: { id: r.id }, data: { latestVersion: r.latestVersion } });
  if (report.sourceApprovals) report.notes.push(`${report.sourceApprovals} version${report.sourceApprovals === 1 ? ' was' : 's were'} approved in the file's own system. That history is kept here; in Authoring every imported version is a draft until the Admin approves it.`);
  const row = await tx.policyLibraryImport.create({ data: {
    clientId, projectId, libraryId: plan.libraryId, schemaVersion: plan.schemaVersion, fileSha256: plan.fileSha256, factCatalog: plan.catalogPin,
    rules: plan.rules.length, versions: plan.rules.reduce((n, r) => n + r.versions.length, 0), requirements: plan.requirements,
    documents: plan.documents.length, report: report as unknown as Prisma.InputJsonValue, createdById: actorId,
  } });
  await audit({ entityType: 'PolicyLibraryImport', entityId: row.id, action: 'policy.library_imported', after: {
    libraryId: plan.libraryId, schemaVersion: plan.schemaVersion, fileSha256: plan.fileSha256, rules: row.rules, versions: row.versions,
    requirements: row.requirements, created: report.created, unchanged: report.unchanged,
    ...(plan.marks ? { marks: { universal: plan.marks.universal.length, guidance: plan.marks.guidance.length, sources: plan.marks.sources.map((x) => x.sha256) } } : {}),
    ...(plan.draftRevision ? { draftRevision: plan.draftRevision } : {}),
  } });
  return { importId: row.id, libraryId: plan.libraryId, schemaVersion: plan.schemaVersion, rules: row.rules, versions: row.versions, requirements: row.requirements, documents: row.documents, report };
}

export async function importLibrary(tx: Tx, storage: ObjectStorage, input: ImportInput, ctx: { clientId: string; projectId: string; actorId: string }, audit: (a: AuditInput) => Promise<void>) {
  const plan = planImport(input, await projectFactCatalog(tx, ctx.projectId));
  return applyImport(tx, storage, plan, ctx, audit);
}

/**
 * The Admin's approval of imported rules, on Authoring's own screen: each rule's draft versions, oldest first, with the
 * same checks as Mark Reviewed (the definition, the evidence, the approval route's flags). A rule that cannot be
 * approved is reported with its reasons and left as a draft; the others are approved.
 */
export async function approveImportedRules(tx: Tx, input: { clientId: string; projectId: string; actorId: string; importId: string; versions: { versionId: string; version: number; contentHash: string }[] }, audit: (a: AuditInput) => Promise<void>) {
  const imp = await tx.policyLibraryImport.findFirst({ where: { id: input.importId, clientId: input.clientId, projectId: input.projectId } });
  if (!imp) throw notFound('That import is not in this library.');
  const fromImport = new Set(Array.isArray((imp.report as { createdVersionIds?: unknown })?.createdVersionIds) ? ((imp.report as { createdVersionIds: string[] }).createdVersionIds) : []);
  const approved: string[] = [];
  const refused: { ruleKey: string; reasons: string[] }[] = [];
  // One rule at a time: every shown version of a rule, oldest first, approved together or not at all.
  const byRule = new Map<string, { versionId: string; version: number; contentHash: string; ruleId: string; ruleKey: string }[]>();
  for (const shown of input.versions) {
    const v = await tx.policyRuleVersion.findFirst({ where: { id: shown.versionId, clientId: input.clientId, rule: { projectId: input.projectId } }, include: { rule: { select: { id: true, ruleKey: true } } } });
    if (!v) { refused.push({ ruleKey: shown.versionId, reasons: ['Not a version of this library.'] }); continue; }
    if (!fromImport.has(v.id)) { refused.push({ ruleKey: v.rule.ruleKey, reasons: [`Version ${v.version} did not come from this import.`] }); continue; }
    if (v.version !== shown.version || v.contentHash !== shown.contentHash) { refused.push({ ruleKey: v.rule.ruleKey, reasons: [`Version ${v.version} changed since it was shown. Read it again.`] }); continue; }
    if (v.state !== 'DRAFT') continue;
    byRule.set(v.rule.id, [...(byRule.get(v.rule.id) ?? []), { ...shown, ruleId: v.rule.id, ruleKey: v.rule.ruleKey }]);
  }
  for (const [ruleId, shown] of byRule) {
    const ruleKey = shown[0]!.ruleKey;
    await tx.$queryRaw`SELECT id FROM "PolicyRule" WHERE id = ${ruleId}::uuid FOR UPDATE`;
    try {
      await assertApprovable(tx, { clientId: input.clientId, projectId: input.projectId, ruleId, ruleKey });
    } catch (error) {
      refused.push({ ruleKey, reasons: [error instanceof Error ? error.message : 'Flagged.'] });
      continue;
    }
    const full = await Promise.all(shown.sort((x, y) => x.version - y.version).map((d) => ruleVersionFull(tx, input.clientId, d.versionId)));
    const reasons: string[] = [];
    for (const v of full) {
      if (v.contentHash !== shown.find((x) => x.versionId === v.id)!.contentHash) reasons.push(`v${v.version}: changed since it was shown.`);
      for (const p of blockingProblems(reviewProblems(v))) reasons.push(`v${v.version}: ${p}`);
    }
    if (reasons.length) { refused.push({ ruleKey, reasons }); continue; }
    for (const v of full) {
      const at = new Date();
      const backing = await backingFor(tx, { clientId: input.clientId, ruleId, actorId: input.actorId, at, citations: v.citations });
      await tx.policyRuleVersion.update({ where: { id: v.id }, data: { state: 'REVIEWED', reviewedById: input.actorId, reviewedAt: at, backing: backing as unknown as Prisma.InputJsonValue } });
      await audit({ entityType: 'PolicyRuleVersion', entityId: v.id, action: 'policy.rule_reviewed', after: { contentHash: v.contentHash, version: v.version, ruleKey, backing, via: 'library_screen', importId: input.importId } });
    }
    approved.push(ruleKey);
  }
  if (!approved.length) await audit({ entityType: 'PolicyLibraryImport', entityId: imp.id, action: 'policy.library_approval_refused', after: { refused } });
  return { approved, refused };
}

/** What the library screen shows: every rule, its latest version's state, condition, requirement check and source. */
export async function libraryView(db: Db | Tx, clientId: string, projectId: string) {
  const [rules, imports, exports] = await Promise.all([
    db.policyRule.findMany({ where: { clientId, projectId }, orderBy: { ruleKey: 'asc' }, include: { versions: { orderBy: { version: 'asc' }, include: { citations: { select: { quote: true, locator: true, documentVersion: { select: { document: { select: { title: true } } } } } } } } } }),
    db.policyLibraryImport.findMany({ where: { clientId, projectId }, orderBy: { createdAt: 'desc' }, take: 10 }),
    db.policyLibraryExport.findFirst({ where: { clientId, projectId }, orderBy: { revision: 'desc' }, select: { revision: true, exportId: true, bytesSha256: true, rules: true, createdAt: true, factMaps: true } }),
  ]);
  const maps = await currentFactMaps(db, projectId);
  const marks = await currentMarks(db, projectId);
  const shipped = publishedFactMaps(exports?.factMaps);
  // The projects whose confirmed Setup names this library, each with its template's case kinds and the map its export
  // takes from the latest revision (or why none).
  const briefs = await db.v4ProjectSetupBrief.findMany({ where: { confirmed: true, content: { path: ['library', 'projectId'], equals: projectId } }, orderBy: { revision: 'desc' }, select: { projectId: true, templateId: true } });
  const named = [...new Map(briefs.map((b) => [b.projectId, b])).values()];
  const projects = named.length ? await db.project.findMany({ where: { clientId, id: { in: named.map((b) => b.projectId) } }, select: { id: true, name: true, templateId: true } }) : [];
  const uses = await Promise.all(projects.map(async (p) => {
    // The same release the project's Benchmark tab exports (review of PR #170).
    const pin = await publishedScreenPin(db, p.templateId, clientId);
    const kinds = templateCaseKinds(pin?.handoff);
    const pick = exports ? pickFactMap(shipped, kinds, exports.revision) : { map: null, notice: null };
    return { projectId: p.id, projectName: p.name, template: pin ? `${pin.templateKey} · version ${pin.version}` : null, caseKinds: kinds, mapVersion: pick.map?.version ?? null, notice: pick.notice };
  }));
  // Which import made each draft (review of PR #163): the Admin approves the drafts of one import at a time.
  const madeBy = new Map<string, string>();
  for (const i of await db.policyLibraryImport.findMany({ where: { clientId, projectId }, select: { id: true, report: true } })) {
    const ids = (i.report as { createdVersionIds?: unknown })?.createdVersionIds;
    if (Array.isArray(ids)) for (const v of ids) madeBy.set(String(v), i.id);
  }
  const rows = rules.map((r) => {
    const latest = r.versions.at(-1)!;
    const body = PolicyRuleBody.parse(latest.body);
    const cite = latest.citations[0];
    return {
      id: r.id, versionId: latest.id, ruleKey: r.ruleKey, title: body.title, text: body.requirement, version: latest.version, versions: r.versions.length,
      state: latest.state, drafts: r.versions.filter((v) => v.state === 'DRAFT').length, contentHash: latest.contentHash,
      draftVersions: r.versions.filter((v) => v.state === 'DRAFT').map((v) => ({ versionId: v.id, version: v.version, contentHash: v.contentHash, importId: madeBy.get(v.id) ?? null })),
      kind: body.library?.kind ?? null, process: body.library?.scope?.process ?? null, condition: body.condition ?? null,
      requirementCheck: body.library?.requirementCheck ?? null,
      // TASK-NB Phase E: the owner's marks on the rule (universal, guidance), from the latest import that carried them.
      marks: marksOf(marks, r.ruleKey),
      source: cite ? { document: cite.documentVersion.document.title, quote: cite.quote, locator: (cite.locator as { section?: string | null })?.section ?? null } : null,
    };
  });
  return {
    rules: rows,
    counts: {
      rules: rows.length, approved: rows.filter((r) => r.state === 'REVIEWED').length, draft: rows.filter((r) => r.state === 'DRAFT').length,
      excluded: rows.filter((r) => r.state === 'EXCLUDED').length, graded: rows.filter((r) => r.requirementCheck).length, critical: rows.filter((r) => r.requirementCheck?.critical).length,
    },
    imports: imports.map((i) => ({ id: i.id, libraryId: i.libraryId, schemaVersion: i.schemaVersion, rules: i.rules, versions: i.versions, requirements: i.requirements, documents: i.documents, report: i.report, at: i.createdAt.toISOString() })),
    latestExport: exports ? { revision: exports.revision, exportId: exports.exportId, sha256: exports.bytesSha256, rules: exports.rules, at: exports.createdAt.toISOString() } : null,
    // 20 Dec 2026: the library's current fact maps (one per set of case kinds), whether the latest revision carries
    // each, and which map each project naming the library gets.
    factMaps: maps.map((m) => ({ ...factMapView(m), published: shipped.some((x) => x.sha256 === m.sha256) })),
    factMapUses: uses,
    marks: marks ? { universal: marks.universal.length, guidance: marks.guidance.length, sources: marks.sources } : null,
  };
}

/**
 * The libraries a project can name in Setup: every project of the client that holds an imported library, with its
 * library id and how many of its rules are approved. A library is named, never copied: its rules stay where they are.
 */
export async function librariesOf(db: Db | Tx, clientId: string) {
  const imports = await db.policyLibraryImport.findMany({ where: { clientId }, orderBy: { createdAt: 'desc' } });
  const latest = new Map<string, (typeof imports)[number]>();
  for (const i of imports) if (!latest.has(i.projectId)) latest.set(i.projectId, i);
  const out = [];
  for (const [projectId, i] of latest) {
    const [project, states, exp] = await Promise.all([
      db.project.findUnique({ where: { id: projectId }, select: { name: true } }),
      db.$queryRaw<{ state: string; n: bigint }[]>`
        SELECT v.state::text AS state, count(*)::bigint AS n FROM "PolicyRule" r
        JOIN LATERAL (SELECT state FROM "PolicyRuleVersion" WHERE rule_id = r.id ORDER BY version DESC LIMIT 1) v ON true
        WHERE r.project_id = ${projectId}::uuid GROUP BY v.state`,
      db.policyLibraryExport.findFirst({ where: { projectId }, orderBy: { revision: 'desc' }, select: { revision: true, bytesSha256: true } }),
    ]);
    const count = (s: string) => Number(states.find((x) => x.state === s)?.n ?? 0);
    out.push({
      projectId, projectName: project?.name ?? '', libraryId: i.libraryId, factCatalog: i.factCatalog,
      rules: states.reduce((n, x) => n + Number(x.n), 0), approved: count('REVIEWED'), draft: count('DRAFT') + count('NEEDS_DEFINITION'), excluded: count('EXCLUDED'),
      revision: exp?.revision ?? null, exportSha256: exp?.bytesSha256 ?? null,
    });
  }
  return out;
}
