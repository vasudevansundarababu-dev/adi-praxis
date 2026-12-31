import { publishedScreenPin } from '../benchmark-v3/v4-screen-store';
import { createHash } from 'node:crypto';
import { jurisdictionProblem } from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcs, jcsSha256 } from '../anvil/jcs';
import { delegatedApprovalProof, delegatedPilotProjectPin, readDelegatedApprovalProof } from '../auth/delegated-pilot';
import { validateDelegatedPilotProject } from '../benchmark-v3/delegated-pilot-project';
import { DELEGATED_POLICY_SCOPE } from '../benchmark-v3/delegated-review-reference';
import { projectBindingOf } from '../benchmark-v3/project-review-binding';
import { POLICY_FACT_CATALOG_SCOPE } from '../benchmark-v3/policy-fact-catalog';
import { projectValuesRequirements, projectValuesStatus, requirePublishedScopeValues, verifyPilotProjectScope, type ProjectValuesRequirementsSource } from '../benchmark-v3/project-values';
import { PilotPolicyPublicationRef } from '../policy/pilot-publication-manifest';
import { buildPilotSourcePublication } from '../policy/pilot-source-publication';
import type { Db, Tx } from '../db';
import type { Actor } from '../auth/actor';
import type { AuditInput } from '../platform/audit';
import { AppError, notFound } from '../lib/errors';
import { runCommand, runCommandPrepared } from '../platform/command';
import { POLICY_ACCESS, policyProject } from '../policy/access';
import { buildPolicyLibrary, isoJurisdiction } from '../policy/library-export';
import { publishedLibrary, requireNoPendingCorrection } from '../policy/library-publication';
import { diffWords, revisionDiff } from '../policy/library-revisions';
import { loadVersionText } from '../policy/documents';
import { currentFactMaps, factMapsKey, mapsOffCatalog, publishedFactMaps } from '../policy/fact-map';
import { projectFactCatalog } from '../policy/fact-catalog';
import { currentMarks, markWarnings } from '../policy/rule-marks';
import type { ObjectStorage } from '../candidate/storage';

/**
 * KYC Judgment v1 A4 (owner, 25 Nov 2026; contract C1 policy-library.v1): a policy document's library details (kind,
 * ISO jurisdiction, and where and when an official text was downloaded), and the policy library export. An export is
 * kept with its exact bytes; the same library returns the stored export, a changed one is the next revision.
 */
const ProjectParams = z.object({ projectId: z.string().uuid() });
const SourceLink = z.object({
  source_project_id: z.string().uuid(),
  revision: z.number().int().positive(),
  export_sha256: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
const SourceLibrary = z.object({
  schema_version: z.enum([
    'adi.utility.policy-library.v1.1', 'adi.utility.policy-library.v1.2', 'adi.utility.policy-library.v1.3', 'adi.utility.policy-library.v1.4',
  ]),
  library_id: z.string(),
  export: z.object({ project_id: z.string().uuid(), library_revision: z.number().int().positive() }),
  rules: z.array(z.object({ rule_id: z.string().min(1) }).passthrough()).min(1),
}).passthrough();
const DocumentLibrary = z
  .object({
    kind: z.enum(['official_text', 'bank_policy']),
    jurisdiction: z.string().trim().min(1).max(100).optional(),
    captureSourceUrl: z.string().trim().url().regex(/^https?:\/\//).max(2000).optional(),
    captureDownloadedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    /** D-090: the date the document is in force from; rules without their own date take it. null clears it; absent keeps it. */
    effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  })
  .strict();

/** A calendar date that exists (2026-02-30 does not), as a UTC midnight. */
function calendarDay(s: string): Date | null {
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : d;
}

export const policyLibraryRoutes: FastifyPluginAsyncZod<{ db: Db; storage: ObjectStorage; requirements?: ProjectValuesRequirementsSource }> = async (app, { db, storage, requirements }) => {
  const loadText = (v: { textStorageKey: string }) => loadVersionText(storage, v);
  app.put('/projects/:projectId/policy/documents/:documentId/library', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params: ProjectParams.extend({ documentId: z.string().uuid() }), body: DocumentLibrary } }, async (req, reply) => {
    await runCommand<unknown>(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      const doc = await tx.policyDocument.findFirst({ where: { id: req.params.documentId, projectId: p.id, clientId: actor.clientId } });
      if (!doc) throw notFound('Document not found');
      const b = req.body;
      if (b.kind === 'official_text' && (!b.captureSourceUrl || !b.captureDownloadedOn)) throw new AppError(422, 'CAPTURE_REQUIRED', 'An official text needs where it was downloaded from (http or https) and the date it was downloaded.');
      const jurisdiction = b.jurisdiction === undefined ? doc.jurisdiction : isoJurisdiction(b.jurisdiction);
      if (b.jurisdiction !== undefined && !jurisdiction) throw new AppError(422, 'JURISDICTION_NOT_ISO', `${jurisdictionProblem(b.jurisdiction.trim().toUpperCase()) ?? `"${b.jurisdiction}" is not a jurisdiction the library can use.`} Use an ISO code such as US or US-CA.`);
      const captureDay = b.kind === 'official_text' ? calendarDay(b.captureDownloadedOn!) : null;
      if (b.kind === 'official_text' && !captureDay) throw new AppError(422, 'DATE_INVALID', `${b.captureDownloadedOn} is not a calendar date.`);
      const effectiveDay = b.effectiveFrom ? calendarDay(b.effectiveFrom) : null;
      if (b.effectiveFrom && !effectiveDay) throw new AppError(422, 'DATE_INVALID', `${b.effectiveFrom} is not a calendar date.`);
      const effectiveFrom = b.effectiveFrom === undefined ? doc.effectiveFrom : effectiveDay;
      const data = { libraryKind: b.kind, jurisdiction, captureSourceUrl: b.kind === 'official_text' ? b.captureSourceUrl! : null, captureDownloadedOn: captureDay, effectiveFrom };
      await tx.policyDocument.update({ where: { id: doc.id }, data });
      const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
      await audit({ entityType: 'PolicyDocument', entityId: doc.id, action: 'policy.document_library_set', before: { kind: doc.libraryKind, jurisdiction: doc.jurisdiction, captureSourceUrl: doc.captureSourceUrl, effectiveFrom: day(doc.effectiveFrom) }, after: { kind: data.libraryKind, jurisdiction: data.jurisdiction, captureSourceUrl: data.captureSourceUrl, captureDownloadedOn: b.captureDownloadedOn ?? null, effectiveFrom: day(effectiveFrom) } });
      return { status: 200, body: { kind: data.libraryKind, jurisdiction: data.jurisdiction, captureSourceUrl: data.captureSourceUrl, captureDownloadedOn: day(captureDay), effectiveFrom: day(effectiveFrom) } };
    });
    return reply;
  });

  app.post('/projects/:projectId/policy/library-exports', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params: ProjectParams, body: z.object({}).strict() } }, async (req, reply) => {
    await runCommand<unknown>(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      if (await publishedScreenPin(tx, p.templateId, p.clientId)) throw new AppError(409, 'CONFLICT', 'Confirm the library from Project Setup.');
      return publishLibrary(tx, actor, p, loadText, audit);
    });
    return reply;
  });

  app.post('/projects/:projectId/policy/library-exports/source-link', {
    config: { access: ['ADMIN'], delegatedPilot: 'POST /projects/:projectId/policy/library-exports/source-link' },
    schema: { tags: ['policy'], params: ProjectParams, body: SourceLink },
  }, async (req, reply) => {
    await runCommand<unknown>(db, req, reply, async ({ tx, actor, audit }) => {
      const pilot = req.pilotGrant;
      const target = await policyProject(tx, actor, req.params.projectId);
      const sourcePin = req.body;
      if (target.id === sourcePin.source_project_id) {
        throw new AppError(422, 'POLICY_SOURCE_TARGET_SAME', 'Choose a different source project.');
      }
      await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${target.id}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      const binding = await projectBindingOf(tx, target.id, actor.clientId);
      const provenance = pilot ? delegatedApprovalProof(pilot.proof, DELEGATED_POLICY_SCOPE) : undefined;
      const reviewOnly = binding?.state === 'review_only' && binding.templateId === target.templateId;
      let bundleSha256 = binding?.bundleSha256;
      if (pilot) {
        const release = await validateDelegatedPilotProject(tx, pilot.config, actor, target);
        bundleSha256 = release.bundleSha256;
        const pin = delegatedPilotProjectPin(pilot.config, { projectId: target.id, family: release.templateKey, bundleSha256 });
        if (reviewOnly) {
          if (release.templateKey === 'kyc-k1') {
            throw new AppError(409, 'POLICY_K1_FRESH_SOURCE_REQUIRED', 'Publish a fresh K1 policy from the exact owner sources.');
          }
          if (!pin?.source_policy || jcsSha256(pin.source_policy) !== jcsSha256(sourcePin)) {
            throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The grant does not cover this published source policy.');
          }
        } else {
          const reference = await tx.benchmarkDelegatedReviewReference.findFirst({
            where: { clientId: actor.clientId, projectId: target.id, bundleSha256, reviewProjectId: sourcePin.source_project_id },
          });
          const sourcePolicy = z.object({
            policy_library: z.object({ revision: z.number().int().positive(), sha256: z.string() }),
          }).safeParse(reference?.body).data?.policy_library;
          if (pin?.stage !== 'ordinary' || !reference || jcsSha256(reference.body) !== reference.sha256 ||
              sourcePolicy?.revision !== sourcePin.revision || sourcePolicy.sha256 !== sourcePin.export_sha256) {
            throw new AppError(409, 'DELEGATED_REVIEW_POLICY_REQUIRED', 'Publish only the ordinary project’s exact referenced review policy.');
          }
        }
      } else if (!reviewOnly) {
        throw new AppError(409, 'POLICY_SOURCE_REVIEW_ONLY_REQUIRED', 'Bind the target project for SME review first.');
      }
      if (pilot) {
        const sourceProject = await tx.project.findFirst({
          where: { id: sourcePin.source_project_id, clientId: actor.clientId }, select: { testOnly: true },
        });
        if (!sourceProject) throw notFound('Published source project not found');
        if (sourceProject.testOnly) throw new AppError(409, 'POLICY_TEST_SOURCE_REFUSED', 'A test policy cannot supply ordinary delegated publication.');
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-library:' + target.id}))`;
      const source = await tx.policyLibraryExport.findFirst({
        where: { ...publishedLibrary, projectId: sourcePin.source_project_id, clientId: actor.clientId, revision: sourcePin.revision },
      });
      if (!source) throw notFound('Published source library not found');
      const sourceError = () => new AppError(409, 'POLICY_SOURCE_PIN_MISMATCH', 'The source library does not match the selected project, revision and SHA-256.');
      if (createHash('sha256').update(source.bytes, 'utf8').digest('hex') !== sourcePin.export_sha256 ||
          source.bytesSha256 !== sourcePin.export_sha256) throw sourceError();
      let raw: unknown;
      try {
        raw = JSON.parse(source.bytes);
      } catch {
        throw sourceError();
      }
      const parsed = SourceLibrary.safeParse(raw);
      if (!parsed.success || jcs(raw) !== source.bytes || parsed.data.export.project_id !== source.projectId ||
          parsed.data.export.library_revision !== source.revision) throw sourceError();

      const { export: _sourceExport, ...sourceContent } = parsed.data;
      const content = { ...sourceContent, library_id: `project-${target.id}.library` };
      const contentSha256 = jcsSha256(content);
      const latest = await tx.policyLibraryExport.findFirst({ where: { clientId: actor.clientId, projectId: target.id }, orderBy: { revision: 'desc' } });
      const revision = (latest?.revision ?? 0) + 1;
      const exportId = `plx-${contentSha256.slice(0, 16)}-r${revision}`;
      const library = { ...content, export: { export_id: exportId, project_id: target.id, library_revision: revision, exported_at: new Date().toISOString(), exported_by: actor.userId } };
      const bytes = jcs(library);
      const sha256 = createHash('sha256').update(bytes, 'utf8').digest('hex');
      const row = await tx.policyLibraryExport.create({
        data: { clientId: actor.clientId, projectId: target.id, revision, exportId, contentSha256, bytes, bytesSha256: sha256,
          rules: source.rules, versions: source.versions, createdById: actor.userId, publishedRole: provenance ? 'ADMIN' : 'DRAFT',
          ...(provenance ? { approvalProvenance: provenance } : {}),
        },
      });
      const body = {
        revision, export_id: exportId, sha256, derived_from: sourcePin, rules: row.rules, versions: row.versions, state: provenance ? 'published' : 'draft',
        ...(provenance ? { approval_provenance: provenance } : {}),
      };
      await audit({ entityType: 'PolicyLibraryExport', entityId: row.id, action: provenance ? 'policy.library_source_published' : 'policy.library_source_linked', after: {
        ...body, target_project_id: target.id, bundle_sha256: bundleSha256,
      } });
      return { status: 201, body };
    });
    return reply;
  });

  app.post('/projects/:projectId/policy/library-exports/pilot-source-publications', {
    config: { access: ['ADMIN'], delegatedPilot: 'POST /projects/:projectId/policy/library-exports/pilot-source-publications' },
    schema: { tags: ['policy'], params: ProjectParams, body: PilotPolicyPublicationRef },
  }, async (req, reply) => {
    const pilot = req.pilotGrant;
    if (!pilot) throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'A scoped delegated pilot session is required.');
    const { projectId } = req.params;
    const { manifest_sha256 } = req.body;
    const actor = req.actor!;
    await runCommandPrepared(db, req, reply, async () => {
      const project = await policyProject(db, actor, projectId);
      const release = await validateDelegatedPilotProject(db, pilot.config, actor, project);
      const pin = delegatedPilotProjectPin(pilot.config, { projectId, family: release.templateKey, bundleSha256: release.bundleSha256 });
      const manifest = pin?.policy_publication;
      if (pin?.stage !== 'review_only' || !manifest || manifest.project_id !== projectId ||
          manifest.family !== release.templateKey || manifest.bundle_sha256 !== release.bundleSha256 ||
          jcsSha256(manifest) !== manifest_sha256 ||
          (pin.source_policy && (!manifest.base || jcsSha256(pin.source_policy) !== jcsSha256(manifest.base)))) {
        throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The grant does not cover this exact source policy manifest.');
      }
      const verified = await projectValuesRequirements(requirements, release.bundleSha256);
      if (verified.requirements_sha256 !== manifest.requirements_sha256) {
        throw new AppError(409, 'POLICY_SOURCE_REQUIREMENTS_CHANGED', 'The same-bundle clause requirements did not match the policy manifest.');
      }
      if (!pin.policy_fact_catalog) throw new AppError(409, 'POLICY_FACT_CATALOG_UNBOUND', 'Bind the exact Studio fact catalog before policy publication.');
      return { manifest, clauseIds: verified.requirements.clause_ids, catalogPin: pin.policy_fact_catalog, valuesImportSha: pin.values_import_sha256 };
    }, async ({ tx, audit }, { manifest, clauseIds, catalogPin, valuesImportSha }) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      const project = await policyProject(tx, actor, projectId);
      const release = await validateDelegatedPilotProject(tx, pilot.config, actor, project);
      const [mode, projectKind] = await Promise.all([
        projectBindingOf(tx, projectId, actor.clientId),
        tx.project.findFirst({ where: { id: projectId, clientId: actor.clientId }, select: { testOnly: true } }),
      ]);
      if (mode?.state !== 'review_only' || !projectKind || projectKind.testOnly || release.bundleSha256 !== manifest.bundle_sha256) {
        throw new AppError(409, 'POLICY_SOURCE_REVIEW_ONLY_REQUIRED', 'Use the exact review-only project for first policy publication.');
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-library:' + projectId}))`;
      if (await tx.policyLibraryExport.count({ where: { clientId: actor.clientId, projectId } })) {
        throw new AppError(409, 'POLICY_SOURCE_ALREADY_PUBLISHED', 'Use the existing immutable policy receipt for this review project.');
      }
      const catalog = await tx.projectFactCatalog.findFirst({ where: { clientId: actor.clientId, projectId }, orderBy: { version: 'desc' } });
      const catalogSha = catalog && jcsSha256(catalog.catalog);
      const bound = catalog && await tx.auditEvent.findFirst({ where: {
        clientId: actor.clientId, actorId: actor.userId, entityType: 'ProjectFactCatalog', entityId: catalog.id,
        action: { in: ['policy.fact_catalog_saved', 'policy.fact_catalog_unchanged'] },
        AND: [
          { after: { path: ['catalog_sha256'], equals: catalogSha! } },
          { after: { path: ['projection_sha256'], equals: catalogPin.projection_sha256 } },
          { after: { path: ['bundle_sha256'], equals: release.bundleSha256 } },
          { after: { path: ['approval_provenance', 'scope'], equals: POLICY_FACT_CATALOG_SCOPE } },
          ...(catalogPin.derived_from ? [{ after: { path: ['derived_from'], equals: catalogPin.derived_from } }] : []),
        ],
      }, select: { id: true } });
      if (!bound || !catalogSha) throw new AppError(409, 'POLICY_FACT_CATALOG_UNBOUND', 'Bind the exact Studio fact catalog before policy publication.');
      const approval_provenance = delegatedApprovalProof(pilot.proof, DELEGATED_POLICY_SCOPE);
      const { content, rules, versions, sourcePins } = await buildPilotSourcePublication(tx, storage, actor, manifest, clauseIds, catalogPin.derived_from, (event) => audit({
        ...event, after: { ...event.after as object, approval_provenance, manifest_sha256 },
      }), {
        delegatedBy: pilot.config.owner_id,
        verifyProjectScope: ({ revision, sha256 }) => verifyPilotProjectScope(tx, {
          clientId: actor.clientId, projectId, templateId: project.templateId, bundleSha: release.bundleSha256,
          requirementsSha: manifest.requirements_sha256, actorId: actor.userId, ownerId: pilot.config.owner_id,
          grantImportSha: valuesImportSha, revision, sha256,
        }),
      });
      const contentSha256 = jcsSha256(content);
      const revision = 1;
      const exportId = `plx-${contentSha256.slice(0, 16)}-r${revision}`;
      const bytes = jcs({ ...content, export: {
        export_id: exportId, project_id: projectId, library_revision: revision, exported_at: new Date().toISOString(), exported_by: actor.userId,
      } });
      const sha256 = createHash('sha256').update(bytes, 'utf8').digest('hex');
      const row = await tx.policyLibraryExport.create({ data: {
        clientId: actor.clientId, projectId, revision, exportId, contentSha256, bytes, bytesSha256: sha256, rules, versions,
        createdById: actor.userId, publishedRole: 'ADMIN', approvalProvenance: approval_provenance,
      } });
      const publicDefaults = manifest.rules.flatMap((rule) => rule.public_default ? [{
        rule_id: rule.rule_id, raw_sha256: rule.raw_sha256, ...rule.public_default,
      }] : []);
      const body = { revision, export_id: exportId, sha256, rules, versions, manifest_sha256, approval_provenance,
        catalog_sha256: catalogSha, projection_sha256: catalogPin.projection_sha256,
        ...(catalogPin.derived_from ? { catalog_derived_from: catalogPin.derived_from } : {}),
        ...(publicDefaults.length ? { public_defaults: publicDefaults } : {}),
        state: 'published', ...(manifest.base ? { derived_from: manifest.base } : {}),
      };
      await audit({ entityType: 'PolicyLibraryExport', entityId: row.id, action: 'policy.pilot_source_published', after: {
        ...body, project_id: projectId, bundle_sha256: manifest.bundle_sha256, requirements_sha256: manifest.requirements_sha256,
        source_pins: sourcePins,
      } });
      return { status: 201, body };
    });
    return reply;
  });

  // E-012 §3.1: the library revisions, newest first: number, date, who published it, the file's SHA-256, the rule count,
  // and what changed from the revision before it.
  app.get('/projects/:projectId/policy/library-exports', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params: ProjectParams } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const rows = await db.policyLibraryExport.findMany({ where: { ...publishedLibrary, projectId: p.id }, orderBy: { revision: 'asc' }, select: { revision: true, exportId: true, bytesSha256: true, rules: true, versions: true, createdById: true, createdAt: true, bytes: true, approvalProvenance: true } });
    const names = new Map((await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.createdById))] } }, select: { id: true, name: true, email: true } })).map((u) => [u.id, u.name ?? u.email]));
    let prev: Parameters<typeof revisionDiff>[0] = null;
    const items = rows.map((r) => {
      const lib = JSON.parse(r.bytes) as Parameters<typeof revisionDiff>[1];
      const diff = prev ? revisionDiff(prev, lib) : null;
      prev = lib;
      const provenance = readDelegatedApprovalProof(r.approvalProvenance, DELEGATED_POLICY_SCOPE);
      return { revision: r.revision, exportId: r.exportId, sha256: r.bytesSha256, rules: r.rules, versions: r.versions, exportedBy: r.createdById, byName: provenance?.reason ?? names.get(r.createdById) ?? null, at: r.createdAt.toISOString(), diff, diffWords: diffWords(diff), ...(provenance ? { approval_provenance: provenance } : {}) };
    });
    return { items: items.reverse() };
  });

  /** The export's exact bytes (what Studio checks in), with their SHA-256 in a header. */
  app.get('/projects/:projectId/policy/library-exports/:revision', { config: { access: POLICY_ACCESS, delegatedPilot: 'GET /projects/:projectId/policy/library-exports/:revision' }, schema: { tags: ['policy'], params: ProjectParams.extend({ revision: z.coerce.number().int().min(1) }) } }, async (req, reply) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    if (req.pilotGrant) await validateDelegatedPilotProject(db, req.pilotGrant.config, req.actor!, p);
    const row = await db.policyLibraryExport.findFirst({ where: {
      projectId: p.id, revision: req.params.revision, ...(req.pilotGrant ? publishedLibrary : {}),
    } });
    if (!row) throw notFound('Export not found');
    return reply
      .header('content-type', 'application/json')
      .header('content-disposition', `attachment; filename="policy-library-${p.id}-r${row.revision}.json"`)
      .header('x-policy-library-sha256', row.bytesSha256)
      .send(row.bytes);
  });

  // E-012 §3.1 (owner, 28 Nov 2026): Studio pulls a library revision by number, the same way it pulls approved tasks (the
  // ANVIL key, scoped to the key's client). The reply is the stored bytes, byte for byte, with their SHA-256 in a header,
  // so Studio checks the hash on arrival. Read only: nothing is written or audited as a state change.
  const STUDIO = { roles: [] as const, apiClient: 'ANVIL' as const };
  const studioProject = async (clientId: string | undefined, projectId: string) => {
    if (!clientId) throw new AppError(401, 'UNAUTHENTICATED', 'A Studio key is required.');
    if (!/^[0-9a-f-]{36}$/.test(projectId)) throw notFound('Policy library not found');
    const p = await db.project.findFirst({ where: { id: projectId, clientId }, select: { id: true, template: { select: { studioRelease: { select: { templateId: true } } } } } });
    if (!p) throw notFound('Policy library not found');
    return p;
  };
  const QualificationLibraryQuery = z.object({ project_id: z.string().uuid() }).strict();
  const QualificationDigest = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict();
  const PublishedLibraryIdentity = z.object({
    export: z.object({ project_id: z.string().uuid(), library_revision: z.number().int().positive() }),
    rules: z.array(z.object({ rule_id: z.string().min(1) })),
  });
  async function qualifiedLibrary(clientId: string | undefined, projectId: string, sha256?: string) {
    const project = await studioProject(clientId, projectId);
    const row = await db.policyLibraryExport.findFirst({
      where: { ...publishedLibrary, clientId, projectId: project.id, bytesSha256: sha256 },
      orderBy: { revision: 'desc' },
    });
    if (!row) throw notFound('Published policy library not found');
    const hash = createHash('sha256').update(row.bytes, 'utf8').digest('hex');
    if (hash !== row.bytesSha256) throw new AppError(409, 'POLICY_LIBRARY_HASH_MISMATCH', 'The published policy library bytes did not match their SHA-256.');
    const library = PublishedLibraryIdentity.safeParse(JSON.parse(row.bytes) as unknown);
    if (!library.success || library.data.export.project_id !== project.id || library.data.export.library_revision !== row.revision) {
      throw new AppError(409, 'POLICY_LIBRARY_BINDING_MISMATCH', 'The published policy library does not match its project and revision.');
    }
    const clauseIds = [...new Set(library.data.rules.map((rule) => rule.rule_id))].sort();
    return { row, clauseIds };
  }

  app.get('/integrations/studio/policy-library', {
    config: { access: STUDIO }, schema: { tags: ['anvil'], querystring: QualificationLibraryQuery },
  }, async (req, reply) => {
    const { row, clauseIds } = await qualifiedLibrary(req.apiClient?.clientId, req.query.project_id);
    return reply.header('Cache-Control', 'no-store').send({ library_version: row.revision, sha256: row.bytesSha256, clause_ids: clauseIds });
  });

  app.get('/integrations/studio/policy-library/:sha256', {
    config: { access: STUDIO }, schema: { tags: ['anvil'], params: QualificationDigest, querystring: QualificationLibraryQuery },
  }, async (req, reply) => {
    const { row } = await qualifiedLibrary(req.apiClient?.clientId, req.query.project_id, req.params.sha256);
    return reply.header('Cache-Control', 'no-store').header('X-ADI-Content-SHA256', row.bytesSha256).type('application/json').send(row.bytes);
  });

  app.get('/integrations/studio/policy-libraries/:projectId/revisions', { config: { access: STUDIO }, schema: { tags: ['anvil'], params: z.object({ projectId: z.string() }) } }, async (req, reply) => {
    const p = await studioProject(req.apiClient?.clientId, req.params.projectId);
    if (p.template.studioRelease) {
      const rows = await db.projectValuesRevision.findMany({
        where: { projectId: p.id, clientId: req.apiClient!.clientId },
        orderBy: { revision: 'asc' },
        include: { approval: true },
      });
      return reply.header('Cache-Control', 'no-store').send({ project_id: p.id, revisions: rows.map(projectValuesStatus) });
    }
    const rows = await db.policyLibraryExport.findMany({ where: { ...publishedLibrary, projectId: p.id }, orderBy: { revision: 'asc' }, select: { revision: true, exportId: true, bytesSha256: true, rules: true, versions: true, createdAt: true } });
    return reply.header('Cache-Control', 'no-store').send({ schema_version: 'adi.forge.policy-library-revisions.v1', project_id: p.id, revisions: rows.map((r) => ({ revision: r.revision, export_id: r.exportId, sha256: r.bytesSha256, rules: r.rules, versions: r.versions, published_at: r.createdAt.toISOString() })) });
  });
  app.get('/integrations/studio/policy-libraries/:projectId/revisions/:revision', { config: { access: STUDIO }, schema: { tags: ['anvil'], params: z.object({ projectId: z.string(), revision: z.coerce.number().int() }) } }, async (req, reply) => {
    const p = await studioProject(req.apiClient?.clientId, req.params.projectId);
    if (req.params.revision < 1) throw notFound('Library revision not found');
    if (p.template.studioRelease) {
      const row = await db.projectValuesRevision.findFirst({
        where: { projectId: p.id, clientId: req.apiClient!.clientId, revision: req.params.revision },
        include: { approval: true, release: { select: { bundleSha256: true } } },
      });
      if (!row) throw notFound('Library revision not found');
      const summary = projectValuesStatus(row);
      if (!row.approval) return reply.header('Cache-Control', 'no-store').send(summary);
      if (jcsSha256(row.values) !== row.sha256) throw new AppError(409, 'VALUES_HASH_MISMATCH', 'The approved project values did not match their SHA-256.');
      await requirePublishedScopeValues(db, row);
      return reply.header('Cache-Control', 'no-store').header('x-policy-library-sha256', row.sha256).send({
        ...summary, project_id: p.id, bundle_sha256: row.release.bundleSha256, values: row.values,
      });
    }
    const row = await db.policyLibraryExport.findFirst({ where: { ...publishedLibrary, projectId: p.id, revision: req.params.revision } });
    if (!row) throw notFound('Library revision not found');
    // adi.authoring.library-revision.v1 (agreed with Studio, 29 Nov 2026). The stored bytes are the library's JCS form, so
    // library_sha256 (the JCS SHA-256 of `library`) is the stored file's SHA-256, the one the revisions list shows.
    const body = { schema_version: 'adi.authoring.library-revision.v1', project_id: p.id, revision: row.revision, revision_id: row.exportId, library_sha256: row.bytesSha256, published_by: row.createdById, published_at: row.createdAt.toISOString(), library: JSON.parse(row.bytes) as unknown };
    return reply.header('Content-Type', 'application/json').header('Cache-Control', 'no-store').header('x-policy-library-sha256', row.bytesSha256).send(body);
  });
};

/**
 * Publishes the project's policy library as its next revision (or returns the stored one when nothing changed). Shared
 * by the library export and, since 20 Dec 2026, the library screen where the Admin approves imported rules.
 */
export async function publishLibrary(tx: Tx, actor: Actor, p: { id: string }, loadText: (v: { textStorageKey: string }) => Promise<{ text: string }>, audit: (a: AuditInput) => Promise<void>, correctionDigest?: string) {
  // One export at a time per project, so two requests can't take the same revision.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-library:' + p.id}))`;
  await requireNoPendingCorrection(tx, p.id, correctionDigest);
  const built = await buildPolicyLibrary(tx, actor.clientId, p.id, { loadText });
  // TASK-NB Phase E (D22): what the owner's marks say against the revision's latest versions, as warnings. The
  // revision is never changed by a mark: a rule version ships as it was approved.
  const marks = await currentMarks(tx, p.id);
  if (marks) built.warnings.push(...markWarnings(marks, new Map(built.content.rules.map((r) => {
    const v = r.versions.at(-1)! as { version: number; condition: unknown; requirement_check?: { when?: unknown } };
    return [r.rule_id, { version: v.version, condition: v.condition, check: v.requirement_check ?? null }] as const;
  }))));
  if (built.problems.length) throw new AppError(422, 'LIBRARY_NOT_EXPORTABLE', `The policy library can't be exported yet: ${built.problems.length} problem${built.problems.length === 1 ? '' : 's'}. ${built.problems.slice(0, 5).join(' ')}`, { problems: built.problems });
  const contentSha256 = jcsSha256(built.content);
  const latest = await tx.policyLibraryExport.findFirst({ where: { projectId: p.id }, orderBy: { revision: 'desc' } });
  // 20 Dec 2026: the library's current fact maps (one per set of case kinds) travel with the revision; a new map alone
  // makes a new revision.
  const current = await currentFactMaps(tx, p.id);
  // The catalog the build is written over (the project's stored catalog, as buildPolicyLibrary reads it): every map
  // published with the revision must have been made for it.
  const off = mapsOffCatalog(current, await projectFactCatalog(tx, p.id));
  if (off.length) throw new AppError(422, 'FACT_MAP_OFF_CATALOG', off.join(' '), { problems: off });
  const maps = current.map((m) => ({ id: m.id, version: m.version, sha256: m.sha256, caseKinds: m.caseKinds }));
  if (latest && (latest.publishedRole === null || ['ADMIN', 'PM'].includes(latest.publishedRole)) && latest.contentSha256 === contentSha256 && factMapsKey(publishedFactMaps(latest.factMaps)) === factMapsKey(maps)) {
    await audit({ entityType: 'PolicyLibraryExport', entityId: latest.id, action: 'policy.library_export_unchanged', after: { revision: latest.revision } });
    return { status: 200, body: { revision: latest.revision, exportId: latest.exportId, sha256: latest.bytesSha256, unchanged: true, rules: latest.rules, versions: latest.versions, warnings: built.warnings, library: JSON.parse(latest.bytes) as unknown } };
  }
  const revision = (latest?.revision ?? 0) + 1;
  const exportId = `plx-${contentSha256.slice(0, 16)}-r${revision}`;
  const library = { ...built.content, export: { export_id: exportId, project_id: p.id, library_revision: revision, exported_at: new Date().toISOString(), exported_by: actor.userId } };
  const bytes = jcs(library);
  const sha256 = createHash('sha256').update(Buffer.from(bytes, 'utf8')).digest('hex');
  const row = await tx.policyLibraryExport.create({ data: { clientId: actor.clientId, projectId: p.id, revision, exportId, contentSha256, bytes, bytesSha256: sha256, rules: built.counts.rules, versions: built.counts.versions, createdById: actor.userId, publishedRole: actor.roles.includes('ADMIN') ? 'ADMIN' : 'PM', factMaps: maps.length ? maps : undefined } });
  await audit({ entityType: 'PolicyLibraryExport', entityId: row.id, action: 'policy.library_exported', after: { revision, exportId, sha256, rules: built.counts.rules, versions: built.counts.versions, warnings: built.warnings.length, factMaps: maps.map((m) => ({ version: m.version, sha256: m.sha256, caseKinds: m.caseKinds })) } });
  return { status: 201, body: { revision, exportId, sha256, unchanged: false, rules: built.counts.rules, versions: built.counts.versions, warnings: built.warnings, library: JSON.parse(bytes) as unknown } };
}
