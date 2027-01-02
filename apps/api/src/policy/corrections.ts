import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import type { RlGymClient } from '../anvil/rlgym-client';
import type { Actor } from '../auth/actor';
import type { ObjectStorage } from '../candidate/storage';
import type { Db, Tx } from '../db';
import { AppError, conflict, forbidden } from '../lib/errors';
import { writeAudit, type AuditInput } from '../platform/audit';
import { projectWorkspace } from '../projects/export-target';
import { publishLibrary } from '../routes/policy-library';
import { policyProject } from './access';
import { backingFor } from './backing';
import { loadVersionText } from './documents';
import { projectFactCatalog } from './fact-catalog';
import { currentFactMaps } from './fact-map';
import { importFactMapFile } from './fact-map-v3';
import { FORMAT_WITH_CHECKS, planImport } from './library-import';
import { RULE_CORRECTION_ORIGIN, requireNoPendingCorrection } from './library-publication';
import { contentHash } from './rules';
import { LIBRARY_CHANGE_KINDS } from '@praxis/shared';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const record = z.record(z.string(), z.unknown());
const positive = z.number().int().positive();
const count = z.number().int().nonnegative();
// A rule's result on a case: a status, or the value a value table gives (for example a rating). #113.
const status = z.string().trim().min(1).max(80);
const key = z.string().min(1).max(80);
/**
 * Owner decision #113 (2 Jan 2027, restating 31 Dec): a rule is a bank service. Any change to a published rule (its
 * values, conditions, thresholds, text or effective date) is published once, here, by the signed-in Admin, and reaches
 * grading with no task update, approval or re-export. Only a new rule key goes through the task. "Correction" is the
 * earlier name of the same set (#184); the notebook now marks it "Rule change".
 */
export const NEW_RULE = (ruleId: string) => `${ruleId} is a new rule. A new rule the agent must follow goes through the task.`;
export const correctionBundle = z.object({
  schema: z.literal('adi.rule-correction.draft'),
  marked: z.enum(['Rule change', 'Correction']),
  library_id: z.string().min(1),
  owner_words: z.string().nullable().optional(),
  rules: z.array(z.object({
    rule_id: key,
    supersedes: positive,
    version: z.object({ version: positive, supersedes: positive, change: z.object({
      kind: z.enum(LIBRARY_CHANGE_KINDS), summary: z.string().trim().min(1),
    }).passthrough() }).passthrough(),
  }).strict()).min(1).max(500),
  evidence: z.object({
    rlgym_head: z.string().regex(/^[a-f0-9]{7,64}$/),
    bank_cases: positive,
    files: z.array(digest).min(1),
    // How many value combinations and examples the notebook tried: 0 when there were too many to try (#113).
    rules: z.record(key, z.object({ logic: count, examples: count, cases: positive }).strict()),
  }).strict(),
  // What the notebook found would change on the bank's cases, shown to the owner before he publishes. Kept with the
  // receipt; the RL Gym recomputes the answer key itself. A confirmation is an older (#184) notebook's record.
  changed_results: z.record(key, z.object({
    confirmed: z.object({
      by: z.string().min(1), words: z.string().min(1).refine((words) => !!words.trim()),
      at: z.string().datetime({ offset: true }), changes_sha256: digest,
    }).strict().optional(),
    tried: positive, applied_before: count, applied_now: count,
    cases: z.array(z.object({ case: z.string().min(1), before: status, after: status }).strict()).min(1),
  }).strict()),
  fact_catalog: record.optional(), fact_map: record.optional(), sha256: digest,
}).strict();
type Bundle = z.infer<typeof correctionBundle>;
type JsonRecord = Record<string, unknown>;
const json = (value: unknown) => value as Prisma.InputJsonValue;
const invalid = (message: string) => new AppError(422, 'CORRECTION_REFUSED', message);

export function validateEvidence(bundle: Bundle, name: string) {
  const ids = new Set(bundle.rules.map((row) => row.rule_id));
  const checks = Object.keys(bundle.evidence.rules);
  if (ids.size !== bundle.rules.length || checks.length !== ids.size || checks.some((id) => !ids.has(id))) {
    throw invalid('Each corrected rule must appear exactly once and have notebook check evidence.');
  }
  for (const [id, changes] of Object.entries(bundle.changed_results)) {
    if (!ids.has(id)) throw invalid(`${id}: changed results for a rule that is not in the set.`);
    if (changes.confirmed && changes.confirmed.by !== name) {
      throw invalid(`${id}: confirmation must name the signed-in Admin.`);
    }
    const uniqueCases = new Set(changes.cases.map((item) => item.case));
    const changeInApplied = changes.cases.reduce((total, item) => total +
      Number(item.after !== 'not_applicable') - Number(item.before !== 'not_applicable'), 0);
    if (uniqueCases.size !== changes.cases.length || changes.cases.some((item) => item.before === item.after) ||
        changes.tried !== bundle.evidence.rules[id]!.cases || changes.tried < uniqueCases.size ||
        changes.applied_before > changes.tried || changes.applied_now > changes.tried ||
        changes.applied_now - changes.applied_before !== changeInApplied) {
      throw invalid(`${id}: the changed results and confirmation counts disagree.`);
    }
  }
}

async function lock(tx: Tx, projectId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-library:' + projectId}))`;
}

async function stageRules(tx: Tx, actor: Actor, projectId: string, bundle: Bundle, previous: JsonRecord, at: Date) {
  const importBinding = await tx.policyLibraryImport.findFirst({
    where: { projectId, clientId: actor.clientId, libraryId: bundle.library_id },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const aliases = (importBinding?.report as { documentIds?: Record<string, string> } | null)?.documentIds ?? {};
  const rules = previous.rules as (JsonRecord & { rule_id: string; versions: JsonRecord[] })[];
  const planned = bundle.rules.map((entry) => {
    const rule = rules.find((item) => item.rule_id === entry.rule_id);
    if (!rule) throw invalid(NEW_RULE(entry.rule_id));
    const before = rule.versions.at(-1);
    if (!before || before.version !== entry.supersedes ||
        entry.version.version !== entry.supersedes + 1 || entry.version.supersedes !== entry.supersedes) {
      throw conflict(`${entry.rule_id}: the correction must replace the current published version.`);
    }
    const original = before.source as JsonRecord | undefined;
    const proposed = entry.version.source as JsonRecord | undefined;
    const sourceKey = proposed && `${proposed.document_id}@${proposed.document_version}`;
    if (!original || !proposed || (original.document_id !== proposed.document_id &&
        original.document_id !== (sourceKey && aliases[sourceKey])) ||
        original.document_version !== proposed.document_version) {
      throw invalid(`${entry.rule_id}: a rule change keeps its source document version; a new document version goes through the task.`);
    }
    if ((previous.derived_facts as { defined_by?: { rule_id?: string } }[] | undefined)?.some(
      (fact) => fact.defined_by?.rule_id === entry.rule_id,
    )) throw invalid(`${entry.rule_id}: a definition change requires the task path.`);
    return { ...rule, versions: [{ ...entry.version, source: { ...proposed, document_id: original.document_id } }] };
  });
  const storedCatalog = await projectFactCatalog(tx, projectId);
  const first = bundle.fact_catalog;
  const catalogRef = first ? `${first.catalog_id}@${first.version}` : previous.fact_catalog;
  const plan = planImport({
    library: { ...previous, fact_catalog: catalogRef, rules: planned },
    factCatalog: first,
  }, storedCatalog);
  if (plan.warnings.length) throw invalid(plan.warnings[0]!);
  if (first && jcsSha256(plan.catalog) !== jcsSha256(storedCatalog)) {
    if (storedCatalog && (plan.catalog.catalog_id !== storedCatalog.catalog_id ||
        plan.catalog.version <= storedCatalog.version)) throw invalid('Publish the next version of the same fact catalog.');
    const prior = await tx.projectFactCatalog.findFirst({ where: { projectId }, orderBy: { version: 'desc' } });
    await tx.projectFactCatalog.create({ data: {
      clientId: actor.clientId, projectId, version: (prior?.version ?? 0) + 1,
      catalog: json(plan.catalog), createdById: actor.userId,
    } });
  }
  for (const rule of plan.rules.sort((left, right) => left.ruleId.localeCompare(right.ruleId))) {
    const held = await tx.policyRule.findUnique({
      where: { projectId_ruleKey: { projectId, ruleKey: rule.ruleId } },
      include: { versions: { orderBy: { version: 'desc' }, take: 1, include: { citations: true } } },
    });
    if (!held) throw conflict(`${rule.ruleId}: the current library rule is missing.`);
    await tx.$queryRaw`SELECT id FROM "PolicyRule" WHERE id = ${held.id}::uuid FOR UPDATE`;
    const latest = held.versions[0], next = rule.versions[0]!;
    if (!latest || latest.state !== 'REVIEWED' || latest.version !== next.version - 1) {
      throw conflict(`${rule.ruleId}: a different rule version is already present.`);
    }
    const citations = latest.citations.map(({ documentVersionId, fieldPath, role, quote, locator, resolution }) =>
      ({ documentVersionId, fieldPath, role, quote, locator: json(locator), resolution }));
    const backing = await backingFor(tx, { clientId: actor.clientId, ruleId: held.id, actorId: actor.userId, at, citations });
    const version = await tx.policyRuleVersion.create({ data: {
      clientId: actor.clientId, ruleId: held.id, version: next.version, origin: RULE_CORRECTION_ORIGIN,
      body: json(next.body), contentHash: contentHash(next.body, citations), editedById: actor.userId,
      citations: { create: citations.map((value) => ({ ...value, clientId: actor.clientId })) },
    } });
    await tx.policyRuleVersion.update({ where: { id: version.id }, data: {
      state: 'REVIEWED', reviewedById: actor.userId, reviewedAt: at, backing: json(backing),
    } });
    await tx.policyRule.update({ where: { id: held.id }, data: { latestVersion: next.version } });
  }
  return plan.catalog;
}

class PeerRefused extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export async function publishCorrection(db: Db, storage: ObjectStorage, peer: RlGymClient | null,
  actor: Actor, projectId: string, bundle: Bundle) {
  if (!actor.roles.includes('ADMIN')) throw forbidden();
  await policyProject(db, actor, projectId);
  const name = actor.name ?? (await db.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true } })).name;
  if (!name?.trim()) throw forbidden('Your Admin session needs a display name.');
  validateEvidence(bundle, name);
  const id = { projectId_sha256: { projectId, sha256: bundle.sha256 } };
  const marked = Object.keys(bundle.changed_results).length ? 'rule change, results changed' : 'rule change';
  const person = { id: actor.userId, name, role: 'ADMIN' };
  const auditFor = (tx: Tx) => (event: AuditInput) => writeAudit(tx, {
    clientId: actor.clientId, actorType: 'USER', actorId: actor.userId, actorName: name, actorRole: 'ADMIN',
  }, event);
  const resultFor = (value: Prisma.JsonValue) => {
    const body = value as JsonRecord;
    return { status: body.state === 'published' ? 200 : body.state === 'refused' ? 422 : 503, body };
  };
  const receipt = await db.$transaction(async (tx) => {
    await lock(tx, projectId);
    const previous = await tx.policyRuleCorrection.findUnique({ where: id });
    if (previous) {
      if (previous.actorId !== actor.userId && (previous.receipt as JsonRecord).state === 'pending') throw forbidden();
      return previous;
    }
    if (!peer) throw new AppError(503, 'RL_GYM_UNAVAILABLE', 'Configure the Authoring to RL Gym link.');
    await requireNoPendingCorrection(tx, projectId, bundle.sha256);
    const latest = await tx.policyLibraryExport.findFirst({
      where: { clientId: actor.clientId, projectId }, orderBy: { revision: 'desc' },
    });
    const publishedId = latest && (JSON.parse(latest.bytes) as JsonRecord).library_id;
    const alias = publishedId !== bundle.library_id && await tx.policyLibraryImport.findFirst({
      where: { projectId, clientId: actor.clientId, libraryId: bundle.library_id },
      select: { id: true },
    });
    if (!latest || (publishedId !== bundle.library_id && !alias)) {
      throw conflict('This library is not the current published library for the project.');
    }
    return tx.policyRuleCorrection.create({ data: {
      projectId, sha256: bundle.sha256, clientId: actor.clientId, actorId: actor.userId, actorName: name,
      sourceRevision: latest.revision, receipt: json({ state: 'pending', sha256: bundle.sha256, marked }),
    } });
  });
  if ((receipt.receipt as JsonRecord).state !== 'pending') return resultFor(receipt.receipt);
  if (!peer) return resultFor(receipt.receipt);
  const at = receipt.requestedAt;
  try {
    return await db.$transaction(async (tx) => {
      await lock(tx, projectId);
      const held = await tx.policyRuleCorrection.findUniqueOrThrow({ where: id });
      if ((held.receipt as JsonRecord).state !== 'pending') return resultFor(held.receipt);
      const p = await policyProject(tx, actor, projectId);
      const prior = await tx.policyLibraryExport.findUniqueOrThrow({
        where: { projectId_revision: { projectId, revision: held.sourceRevision } },
      });
      const previous = JSON.parse(prior.bytes) as JsonRecord;
      if (previous.schema_version !== FORMAT_WITH_CHECKS) throw invalid('Publish a v1.4 rule library first.');
      const audit = auditFor(tx);
      const workspace = peer.workspaceFor(await projectWorkspace(tx, projectId));
      const arrived = await tx.benchmarkV3Export.findFirst({
        where: { clientId: actor.clientId, projectId, workspace, body: { path: ['schema_version'], equals: 'adi.forge.project-export.v4' } },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      if (!arrived) throw conflict('The project has no RL Gym export.');
      const arrivedLibrary = (arrived.body as { rule_library?: { fact_map?: { sha256: string } } }).rule_library;
      const mapsBefore = await currentFactMaps(tx, projectId);
      const arrivedMapHash = arrivedLibrary?.fact_map?.sha256;
      const arrivedMap = arrivedMapHash && await tx.policyFactMap.findFirst({
        where: { projectId, sha256: arrivedMapHash }, orderBy: { version: 'desc' },
      });
      const selected = mapsBefore.find((map) => map.sha256 === arrivedLibrary?.fact_map?.sha256)
        ?? (arrivedMap ? mapsBefore.find((map) => jcsSha256([...map.caseKinds].sort()) ===
            jcsSha256([...arrivedMap.caseKinds].sort())) : undefined)
        ?? (mapsBefore.length === 1 ? mapsBefore[0] : undefined);
      const catalog = await stageRules(tx, actor, projectId, bundle, previous, at);
      let map: unknown;
      if (bundle.fact_map) {
        if (!selected) throw conflict('The arrived export does not identify a fact map for the correction.');
        await importFactMapFile(tx, { clientId: actor.clientId, projectId, actorId: actor.userId, map: bundle.fact_map, catalog }, audit);
        const mapsAfter = await currentFactMaps(tx, projectId);
        const chosen = mapsAfter.find((m) => jcsSha256([...m.caseKinds].sort()) === jcsSha256([...selected.caseKinds].sort()));
        if (!chosen || mapsAfter.some((m) => m.id !== chosen.id && !mapsBefore.some((before) => before.id === m.id))) {
          throw invalid('A correction must supply only the fact map that serves the arrived project.');
        }
        map = chosen.map;
      }
      const publication = await publishLibrary(tx, actor, p, (version) => loadVersionText(storage, version), audit, bundle.sha256);
      const library = publication.body.library as {
        export: JsonRecord; rules: { rule_id: string; versions: JsonRecord[] }[]; documents?: JsonRecord[];
      };
      const originals = new Map((previous.rules as typeof library.rules).map((r) => [r.rule_id, r.versions.map((v) => v.version)]));
      const changes = new Map(bundle.rules.map((r) => [r.rule_id, r.version.version]));
      if (originals.size !== library.rules.length || library.rules.some((r) => {
        const before = originals.get(r.rule_id);
        const added = changes.get(r.rule_id);
        return !before || jcsSha256(r.versions.map((v) => v.version)) !== jcsSha256(added ? [...before, added] : before);
      })) throw conflict('Another library change must be published through the task.');
      const delivery = await peer.pushRuleCorrection(projectId, workspace, bundle.sha256, {
        schema: 'adi.authoring.rule-correction.v1', bundle, marked,
        library_id: previous.library_id,
        published_by: person, published_at: at.toISOString(),
        source_revision: held.sourceRevision, project_export_sha256: arrived.sha256,
        library_export: library.export, ...(map ? { fact_map: map } : {}),
        // Each document as the published revision gives it, with its own effective date (#113).
        ...(library.documents ? { documents: library.documents } : {}),
        published_versions: Object.fromEntries(library.rules.filter((rule) => changes.has(rule.rule_id))
          .map((rule) => [rule.rule_id, rule.versions.at(-1)])),
      });
      if (!delivery.ok) {
        if (delivery.kind === 'rejected') throw new PeerRefused(delivery.code, delivery.message);
        throw new AppError(503, 'CORRECTION_PENDING', `Retry this correction set. ${delivery.message}`);
      }
      if (delivery.data.state !== 'published' || delivery.data.sha256 !== bundle.sha256 ||
          !Array.isArray(delivery.data.suite_versions) || !delivery.data.suite_versions.length) {
        throw new AppError(503, 'CORRECTION_PENDING', 'RL Gym returned no verified correction receipt. Retry this set.');
      }
      const body = { state: 'published', sha256: bundle.sha256, marked, published_by: person,
        published_at: at.toISOString(), library_revision: publication.body.revision,
        rules: bundle.rules.map((rule) => ({ rule: rule.rule_id, version: rule.version.version })),
        owner_words: bundle.owner_words ?? null, evidence: bundle.evidence,
        changed_results: bundle.changed_results, rlgym: delivery.data };
      await tx.policyRuleCorrection.update({ where: id, data: { receipt: json(body) } });
      await audit({ entityType: 'PolicyRuleCorrection', entityId: bundle.sha256, action: 'policy.rule_correction_published', after: body });
      return { status: 201, body };
    }, { timeout: 150_000, maxWait: 10_000 });
  } catch (error) {
    if (!(error instanceof PeerRefused) && (!(error instanceof AppError) || error.statusCode >= 500)) throw error;
    return db.$transaction(async (tx) => {
      await lock(tx, projectId);
      const held = await tx.policyRuleCorrection.findUniqueOrThrow({ where: id });
      if ((held.receipt as JsonRecord).state !== 'pending') return resultFor(held.receipt);
      const body = { state: 'refused', sha256: bundle.sha256, marked, requested_by: person,
        requested_at: at.toISOString(), code: error.code, reason: error.message };
      await tx.policyRuleCorrection.update({ where: id, data: { receipt: json(body) } });
      await auditFor(tx)({ entityType: 'PolicyRuleCorrection', entityId: bundle.sha256, action: 'policy.rule_correction_refused', after: body });
      return resultFor(json(body) as Prisma.JsonValue);
    });
  }
}
