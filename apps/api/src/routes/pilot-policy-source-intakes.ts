import { createHash } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { delegatedApprovalProof, delegatedPilotProjectPin } from '../auth/delegated-pilot';
import { validateDelegatedPilotProject } from '../benchmark-v3/delegated-pilot-project';
import { projectBindingOf } from '../benchmark-v3/project-review-binding';
import type { MalwareScanner, ObjectStorage } from '../candidate/storage';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';
import { runCommandPrepared } from '../platform/command';
import { policyProject } from '../policy/access';
import { MAX_POLICY_BYTES, readPolicyDocument } from '../policy/document-reader';
import { addDocumentVersion, loadVersionText } from '../policy/documents';
import { textSha256 } from '../policy/text-hash';

const encodedLimit = Math.ceil(MAX_POLICY_BYTES / 3) * 4;
const body = z.object({
  intake_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  file_base64: z.string().min(4).max(encodedLimit).regex(/^[A-Za-z0-9+/]+={0,2}$/),
}).strict();
const params = z.object({ projectId: z.string().uuid() });
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export const pilotPolicySourceIntakeRoutes: FastifyPluginAsyncZod<{
  db: Db; storage: ObjectStorage; scanner: MalwareScanner; maxPages: number;
}> = async (app, deps) => {
  const { db, storage } = deps;
  app.post('/projects/:projectId/policy/pilot-source-intakes', {
    bodyLimit: encodedLimit + 512,
    config: { access: ['ADMIN'], delegatedPilot: 'POST /projects/:projectId/policy/pilot-source-intakes' },
    schema: { tags: ['policy'], params, body },
  }, async (req, reply) => {
    const refused = () => new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The grant does not cover this exact policy source intake.');
    const unmatched = () => new AppError(409, 'POLICY_SOURCE_INTAKE_MISMATCH', 'The document did not match the pinned source bytes, format or readback.');
    const pilot = req.pilotGrant;
    if (!pilot) throw refused();
    const actor = req.actor!;
    const { projectId } = req.params;
    const { intake_sha256, file_base64 } = req.body;
    const scope = async (tx: Db | Tx) => {
      if (!pilot.config.targets.some((target) => target.project_id === projectId && target.stage === 'review_only')) throw refused();
      const project = await policyProject(tx, actor, projectId);
      const release = await validateDelegatedPilotProject(tx, pilot.config, actor, project);
      const [binding, target] = await Promise.all([
        projectBindingOf(tx, projectId, actor.clientId),
        tx.project.findFirst({ where: { id: projectId, clientId: actor.clientId }, select: { testOnly: true } }),
      ]);
      const pin = delegatedPilotProjectPin(pilot.config, { projectId, family: release.templateKey, bundleSha256: release.bundleSha256 });
      const source = pin?.policy_source_intakes?.find((item) => jcsSha256(item) === intake_sha256);
      if (pin?.stage !== 'review_only' || binding?.state !== 'review_only' || !target || target.testOnly || !source) throw refused();
      return { release, source };
    };
    const { release, source } = await scope(db);
    const bytes = Buffer.from(file_base64, 'base64');
    if (bytes.length > MAX_POLICY_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', 'The file is larger than 10 MB.');
    if (bytes.toString('base64') !== file_base64 || digest(bytes) !== source.raw_sha256) throw unmatched();
    const provenance = delegatedApprovalProof(pilot.proof, 'authoring.policy_source.intake');
    const authority = source.public_authority;
    const libraryKind = authority ? 'official_text' : 'bank_policy';
    const evidence = {
      project_id: projectId, bundle_sha256: release.bundleSha256, family: release.templateKey, intake_sha256,
      raw_sha256: source.raw_sha256, text_sha256: source.text_sha256, source_class: source.source_class,
      approval_provenance: provenance,
      ...(authority ? { public_authority: authority } : {}),
    };
    await runCommandPrepared(db, req, reply, async () => {
      const read = await readPolicyDocument(bytes, source.file_name, deps.maxPages);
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
};
