import { createHash } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import type { Actor } from '../auth/actor';
import { delegatedApprovalProof, delegatedPilotProjectPin, type DelegatedPilotContext } from '../auth/delegated-pilot';
import { validateDelegatedPilotProject } from '../benchmark-v3/delegated-pilot-project';
import { projectBindingOf } from '../benchmark-v3/project-review-binding';
import type { MalwareScanner, ObjectStorage } from '../candidate/storage';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';
import { runCommandPrepared } from '../platform/command';
import { policyProject } from '../policy/access';
import { MAX_POLICY_BYTES, readPolicyDocument, type ReadPolicyDocument } from '../policy/document-reader';
import { addDocumentVersion, loadVersionText } from '../policy/documents';
import { K1_PILOT_WORKBOOK, K1_WORKBOOK_TEXT_NAME, normalizePilotWorkbook, workbookMismatch, workbookSourceStorageKey } from '../policy/k1-pilot-workbook';
import { POLICY_SOURCE_INTAKE_SCOPE, POLICY_WORKBOOK_INTAKE_SCOPE, readPilotSourceReceipt } from '../policy/pilot-source-intake-receipt';
import { A203_CA_CUTMA } from '../policy/a203-public-defaults';
import { CaliforniaPilotExcerpt, pilotCaliforniaExcerptMatches, pilotSourcePageLimit } from '../policy/pilot-publication-manifest';
import { textSha256 } from '../policy/text-hash';

const encodedLimit = Math.ceil(MAX_POLICY_BYTES / 3) * 4;
const body = z.object({
  intake_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  file_base64: z.string().min(4).max(encodedLimit).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();
const params = z.object({ projectId: z.string().uuid() });
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const refused = () => new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The grant does not cover this exact policy source intake.');

async function reviewScope(tx: Db | Tx, actor: Actor, pilot: DelegatedPilotContext, projectId: string) {
  if (!pilot.config.targets.some((target) => target.project_id === projectId && target.stage === 'review_only')) throw refused();
  const project = await policyProject(tx, actor, projectId);
  const release = await validateDelegatedPilotProject(tx, pilot.config, actor, project);
  const [binding, target] = await Promise.all([
    projectBindingOf(tx, projectId, actor.clientId),
    tx.project.findFirst({ where: { id: projectId, clientId: actor.clientId }, select: { testOnly: true } }),
  ]);
  const pin = delegatedPilotProjectPin(pilot.config, { projectId, family: release.templateKey, bundleSha256: release.bundleSha256 });
  if (pin?.stage !== 'review_only' || binding?.state !== 'review_only' || !target || target.testOnly) throw refused();
  return { release, pin };
}

export const pilotPolicySourceIntakeRoutes: FastifyPluginAsyncZod<{
  db: Db; storage: ObjectStorage; scanner: MalwareScanner; maxPages: number;
}> = async (app, deps) => {
  const { db, storage } = deps;
  app.get('/projects/:projectId/policy/pilot-source-intakes/:sha256', {
    config: { access: ['ADMIN'], delegatedPilot: 'GET /projects/:projectId/policy/pilot-source-intakes/:sha256' },
    schema: { tags: ['policy'], params: params.extend({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }) },
  }, async (req) => {
    const pilot = req.pilotGrant;
    if (!pilot) throw refused();
    const actor = req.actor!;
    const { projectId, sha256 } = req.params;
    const { release, pin } = await reviewScope(db, actor, pilot, projectId);
    const workbook = release.templateKey === 'kyc-k1' && pin.policy_workbook_sha256 === sha256;
    const source = pin.policy_source_intakes?.find((candidate) => jcsSha256(candidate) === sha256);
    if (!workbook && !source) throw refused();
    const textSha = workbook ? K1_PILOT_WORKBOOK.text_sha256 : source!.text_sha256;
    const rawSha = workbook ? K1_PILOT_WORKBOOK.raw_sha256 : source!.raw_sha256;
    const receipt = await readPilotSourceReceipt(db, {
      actorId: actor.userId, clientId: actor.clientId, delegatedBy: pilot.config.owner_id, projectId,
      bundleSha256: release.bundleSha256, family: release.templateKey,
    }, workbook ? { workbook_source_sha256: rawSha, text_sha256: textSha } : {
      source_intake_sha256: sha256, raw_sha256: rawSha, text_sha256: textSha,
    });
    const version = await db.policyDocumentVersion.findFirst({ where: {
      id: receipt.document_version_id, projectId, clientId: actor.clientId, document: { archivedAt: null },
    } });
    const mismatch = () => new AppError(409, 'POLICY_SOURCE_INTAKE_PIN_MISMATCH', 'The verified native source intake bytes no longer match.');
    if (!version || version.sha256 !== (workbook ? textSha : rawSha)) throw mismatch();
    const rawKey = workbook ? workbookSourceStorageKey(actor.clientId, projectId, version.id) : version.storageKey;
    const stored = await Promise.all([storage.get(rawKey), loadVersionText(storage, version)]).catch(() => null);
    if (!stored || digest(stored[0]) !== rawSha || textSha256(stored[1].text) !== textSha) throw mismatch();
    return {
      ...receipt, project_id: projectId, bundle_sha256: release.bundleSha256, document_id: version.documentId,
      ...(workbook ? { original_sha256: rawSha, derivative_sha256: textSha } :
        { intake_sha256: sha256, raw_sha256: rawSha, text_sha256: textSha, document_version: version.version }),
    };
  });

  app.post('/projects/:projectId/policy/pilot-source-intakes', {
    bodyLimit: encodedLimit + 8192,
    config: { access: ['ADMIN'], delegatedPilot: 'POST /projects/:projectId/policy/pilot-source-intakes' },
    schema: { tags: ['policy'], params, body: body.extend({ california_excerpt: CaliforniaPilotExcerpt.optional() }) },
  }, async (req, reply) => {
    const unmatched = () => new AppError(409, 'POLICY_SOURCE_INTAKE_MISMATCH', 'The document did not match the pinned source bytes, format or readback.');
    const pilot = req.pilotGrant;
    if (!pilot) throw refused();
    const actor = req.actor!;
    const { projectId } = req.params;
    const { intake_sha256, file_base64, california_excerpt } = req.body;
    const scope = async (tx: Db | Tx) => {
      const { release, pin } = await reviewScope(tx, actor, pilot, projectId);
      const source = pin.policy_source_intakes?.find((item) => jcsSha256(item) === intake_sha256);
      if (!source) throw refused();
      return { release, source };
    };
    const { release, source } = await scope(db);
    const bytes = Buffer.from(file_base64, 'base64');
    if (bytes.length > MAX_POLICY_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', 'The file is larger than 10 MB.');
    if (bytes.toString('base64') !== file_base64 || digest(bytes) !== source.raw_sha256) throw unmatched();
    const provenance = delegatedApprovalProof(pilot.proof, POLICY_SOURCE_INTAKE_SCOPE);
    const authority = source.public_authority;
    let excerptRead: ReadPolicyDocument | undefined;
    let source_capture: object | undefined;
    if (authority?.section === A203_CA_CUTMA || california_excerpt) {
      if (!california_excerpt || !pilotCaliforniaExcerptMatches(authority?.section, source, release.templateKey, california_excerpt)) throw unmatched();
      const normalizedBytes = Buffer.from(california_excerpt.text_base64, 'base64');
      const text = normalizedBytes.toString('utf8');
      if (normalizedBytes.toString('base64') !== california_excerpt.text_base64 || textSha256(text) !== source.text_sha256) throw unmatched();
      const { first_page, last_page, publisher_pages } = california_excerpt;
      source_capture = { method: 'verified_poppler_excerpt', publisher_pages, first_page, last_page };
      excerptRead = { text, pages: [], pageCount: publisher_pages, pageCountMethod: 'pdf_pages', locatorGranularity: 'section',
        format: 'pdf', mediaType: 'application/pdf' };
    }
    const libraryKind = authority ? 'official_text' : 'bank_policy';
    const evidence = {
      project_id: projectId, bundle_sha256: release.bundleSha256, family: release.templateKey, intake_sha256,
      raw_sha256: source.raw_sha256, text_sha256: source.text_sha256, source_class: source.source_class,
      approval_provenance: provenance,
      ...(authority ? { public_authority: authority } : {}),
      ...(source_capture ? { source_capture } : {}),
    };
    await runCommandPrepared(db, req, reply, async () => {
      const maxPages = pilotSourcePageLimit(authority?.section, source, release.templateKey, deps.maxPages);
      const read = excerptRead ?? await readPolicyDocument(bytes, source.file_name, maxPages);
      if (read.format !== source.format || textSha256(read.text) !== source.text_sha256) throw unmatched();
      return read;
    }, async ({ tx, audit }, read) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      const current = await scope(tx);
      if (current.release.bundleSha256 !== release.bundleSha256) throw refused();
      const prior = await tx.auditEvent.findFirst({ where: {
        clientId: actor.clientId, action: 'policy.pilot_source_ingested',
        AND: [{ after: { path: ['project_id'], equals: projectId } }, { after: { path: ['intake_sha256'], equals: intake_sha256 } }],
      }, select: { entityId: true } });
      let versionId = prior?.entityId;
      if (!versionId) {
        const inserted = await addDocumentVersion(tx, deps, {
          clientId: actor.clientId, projectId, actorId: actor.userId, fileName: source.file_name, buf: bytes, origin: 'UPLOAD', read,
          meta: { title: source.title, jurisdiction: source.jurisdiction, effectiveFrom: source.effective_from },
        }, (event) => audit({ ...event, after: { ...event.after as object, ...evidence } }));
        await tx.policyDocument.update({ where: { id: inserted.document.id }, data: {
          libraryKind, captureSourceUrl: authority?.url, captureDownloadedOn: authority ? new Date(authority.retrieved_on) : undefined,
        } });
        versionId = inserted.version.id;
      }
      const v = await tx.policyDocumentVersion.findFirst({
        where: { id: versionId, projectId, clientId: actor.clientId, document: { archivedAt: null, libraryKind,
          title: source.title, jurisdiction: source.jurisdiction, captureSourceUrl: authority?.url ?? null,
        } },
        include: { document: { select: { effectiveFrom: true, captureDownloadedOn: true } } },
      });
      if (!v || v.sha256 !== source.raw_sha256 || v.format !== source.format ||
          v.document.effectiveFrom?.toISOString().slice(0, 10) !== source.effective_from ||
          v.document.captureDownloadedOn?.toISOString().slice(0, 10) !== authority?.retrieved_on) throw unmatched();
      const files = await Promise.all([storage.get(v.storageKey), loadVersionText(storage, v)]).catch(() => null);
      if (!files || digest(files[0]) !== source.raw_sha256 || textSha256(files[1].text) !== source.text_sha256) throw unmatched();
      const receipt = { ...evidence, document_id: v.documentId, document_version_id: v.id, document_version: v.version, format: v.format, created: !prior };
      await audit({ entityType: 'PolicyDocumentVersion', entityId: v.id, action: prior ? 'policy.pilot_source_reused' : 'policy.pilot_source_ingested', after: receipt });
      return { status: prior ? 200 : 201, body: receipt };
    });
    return reply;
  });

  app.post('/projects/:projectId/policy/pilot-workbook-intakes', {
    bodyLimit: encodedLimit + 512,
    config: { access: ['ADMIN'], delegatedPilot: 'POST /projects/:projectId/policy/pilot-workbook-intakes' },
    schema: { tags: ['policy'], params, body: body.omit({ intake_sha256: true }) },
  }, async (req, reply) => {
    const pilot = req.pilotGrant;
    if (!pilot) throw refused();
    const actor = req.actor!;
    const { projectId } = req.params;
    const scope = async (tx: Db | Tx) => {
      const { release, pin } = await reviewScope(tx, actor, pilot, projectId);
      if (release.templateKey !== 'kyc-k1' || pin.policy_workbook_sha256 !== K1_PILOT_WORKBOOK.raw_sha256) throw refused();
      return release.bundleSha256;
    };
    const bundle = await scope(db);
    const raw = Buffer.from(req.body.file_base64, 'base64');
    if (raw.toString('base64') !== req.body.file_base64 || digest(raw) !== K1_PILOT_WORKBOOK.raw_sha256) throw workbookMismatch();
    const originalMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const provenance = delegatedApprovalProof(pilot.proof, POLICY_WORKBOOK_INTAKE_SCOPE);
    await runCommandPrepared(db, req, reply, async () => {
      const normalized = await normalizePilotWorkbook(raw, deps.maxPages);
      return normalized;
    }, async ({ tx, audit }, { read, cells }) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      if (await scope(tx) !== bundle) throw refused();
      const receipt = { project_id: projectId, bundle_sha256: bundle, original_sha256: K1_PILOT_WORKBOOK.raw_sha256,
        derivative_sha256: K1_PILOT_WORKBOOK.text_sha256, cells, approval_provenance: provenance,
      };
      const prior = await tx.auditEvent.findFirst({ where: {
        clientId: actor.clientId, action: 'policy.pilot_workbook_normalized',
        AND: [{ after: { path: ['project_id'], equals: projectId } }, { after: { path: ['bundle_sha256'], equals: bundle } }],
      }, select: { entityId: true } });
      let versionId = prior?.entityId;
      if (!versionId) {
        if (await deps.scanner.scan(raw) !== 'CLEAN') throw new AppError(422, 'FILE_REJECTED', 'The file did not pass the malware scan.');
        const inserted = await addDocumentVersion(tx, deps, {
          clientId: actor.clientId, projectId, actorId: actor.userId, fileName: K1_WORKBOOK_TEXT_NAME,
          buf: Buffer.from(read.text), origin: 'UPLOAD', read, meta: { title: 'K1 judged workbook verified excerpt', jurisdiction: 'US' },
        }, (event) => audit({ ...event, after: { ...event.after as object, ...receipt } }));
        await tx.policyDocument.update({ where: { id: inserted.document.id }, data: { libraryKind: 'bank_policy' } });
        versionId = inserted.version.id;
        await storage.put(workbookSourceStorageKey(actor.clientId, projectId, versionId), raw, originalMime);
      }
      const verified = await tx.policyDocumentVersion.findFirst({ where: {
        id: versionId, projectId, clientId: actor.clientId, document: { archivedAt: null, libraryKind: 'bank_policy' },
      } });
      if (!verified || verified.sha256 !== K1_PILOT_WORKBOOK.text_sha256) throw workbookMismatch();
      const files = await Promise.all([storage.get(workbookSourceStorageKey(actor.clientId, projectId, verified.id)),
        storage.get(verified.storageKey), loadVersionText(storage, verified),
      ]).catch(() => null);
      if (!files || digest(files[0]) !== K1_PILOT_WORKBOOK.raw_sha256 || digest(files[1]) !== K1_PILOT_WORKBOOK.text_sha256 ||
          textSha256(files[2].text) !== K1_PILOT_WORKBOOK.text_sha256) throw workbookMismatch();
      const result = { ...receipt, document_id: verified.documentId, document_version_id: verified.id, created: !prior };
      await audit({ entityType: 'PolicyDocumentVersion', entityId: verified.id, action: prior ? 'policy.pilot_workbook_reused' : 'policy.pilot_workbook_normalized', after: result });
      return { status: prior ? 200 : 201, body: result };
    });
    return reply;
  });
};
