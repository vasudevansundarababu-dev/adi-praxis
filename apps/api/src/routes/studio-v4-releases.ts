import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { STUDIO_FIT_STATUS, STUDIO_RELEASE_INTAKE, STUDIO_RELEASE_RECEIPT } from '../auth/studio-release-peer';
import { isHandoff, isReceipt } from '../benchmark-v3/v4-release-contract';
import type { Db } from '../db';
import { AppError, conflict, forbidden, notFound } from '../lib/errors';
import { runStudioReleaseCommand } from '../platform/command';

const environment = z.object({
  id: z.string().uuid(), key: z.string(), version: z.number().int().positive(),
  model_ref: z.string(), catalog_version: z.number().int().positive(),
});
export const studioFitStatus = z.object({
  seq: z.number().int().safe().positive(),
  release_digest: z.string().regex(/^[a-f0-9]{64}$/),
  fitted: z.array(z.object({
    environment, fit: z.record(z.string(), z.unknown()), outcomes: z.record(z.string(), z.number()),
    covered: z.boolean(), frozen: z.boolean(), retired: z.boolean().optional(),
    tool_requests: z.array(z.object({ tool: z.string(), field: z.string() })),
  })),
  later_covered: z.array(environment),
  retired: z.boolean().optional(),
}).strict();

export const studioV4ReleaseRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.post(STUDIO_RELEASE_INTAKE, {
    config: { access: 'studioReleasePeer' },
    // The handoff includes the saved Studio upload plus its compiled rule projection.
    bodyLimit: 64 * 1024 * 1024,
    schema: { body: z.record(z.string(), z.unknown()) },
  }, async (req, reply) => {
    const handoff = req.body;
    if (!isHandoff(handoff)) throw new AppError(422, 'SCHEMA_INVALID', 'The Studio handoff is invalid.');
    await runStudioReleaseCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const { clientId, tenantId: studioTenant } = actor;
      if (handoff.release.tenant !== studioTenant) throw forbidden();
      const { key: templateKey, version } = handoff.template;
      const { id: releaseId } = handoff.release;
      const scope = { clientId, studioTenant };
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`studio-v4:${clientId}:${studioTenant}:${templateKey}`}))`;
      const existing = await tx.studioV4Release.findFirst({
        where: { ...scope, OR: [{ releaseId }, { templateKey, version }] },
      });
      if (existing && (existing.releaseId !== releaseId || existing.digest !== handoff.digest)) {
        throw conflict('This Studio release or template version already has a different handoff.');
      }
      if (existing) {
        await audit({ entityType: 'Template', entityId: existing.templateId, action: 'template.studio_v4_redelivered' });
        return { status: 200, body: { template_version_id: existing.templateId } };
      }
      const previous = await tx.studioV4Release.findFirst({
        where: { ...scope, templateKey }, select: { template: { select: { lineageId: true } } },
      });
      const domain = await tx.domain.upsert({
        where: { clientId_name: { clientId, name: 'Benchmark v3' } },
        update: {},
        create: { clientId, name: 'Benchmark v3' },
      });
      const draft = await tx.template.create({
        data: {
          clientId, domainId: domain.id, lineageId: previous?.template.lineageId ?? randomUUID(),
          version, workflowName: handoff.compiled.template.template.title, taskModes: ['AUTHORING'],
          skills: [], status: 'DRAFT',
        },
      });
      await tx.studioV4Release.create({
        data: {
          ...scope, releaseId, templateKey, version, templateId: draft.id, digest: handoff.digest,
          handoff: handoff as Prisma.InputJsonValue,
        },
      });
      await audit({
        entityType: 'Template', entityId: draft.id, action: 'template.studio_v4_received',
        after: { releaseId, digest: handoff.digest, status: 'DRAFT' },
      });
      return { status: 201, body: { template_version_id: draft.id } };
    });
    return reply;
  });

  app.post(STUDIO_FIT_STATUS, {
    config: { access: 'studioReleasePeer' },
    schema: { params: z.object({ id: z.string().uuid() }), body: studioFitStatus },
  }, async (req, reply) => {
    const body = req.body;
    await runStudioReleaseCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const mapping = await tx.studioV4Release.findFirst({
        where: { clientId: actor.clientId, studioTenant: actor.tenantId, releaseId: req.params.id },
        include: { publication: true },
      });
      if (!mapping?.publication) throw notFound('Published Studio release not found.');
      if (mapping.digest !== body.release_digest) throw conflict('Fit status belongs to a different release.');
      const sha256 = jcsSha256(body);
      const key = { templateId: mapping.templateId, seq: BigInt(body.seq) };
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`studio-fit:${mapping.templateId}`}))`;
      const previous = await tx.studioV4FitStatus.findUnique({ where: { templateId_seq: key } });
      if (previous && previous.sha256 !== sha256) throw conflict('Studio already sent different fit data at this sequence.');
      if (!previous) await tx.studioV4FitStatus.create({
        data: { ...key, sha256, fitted: body.fitted as Prisma.InputJsonArray, laterCovered: body.later_covered, retired: body.retired },
      });
      await audit({
        entityType: 'Template', entityId: mapping.templateId, action: 'template.studio_fit_received',
        after: { sha256, seq: body.seq, ...(body.retired === undefined ? {} : { retired: body.retired }) },
      });
      return { status: previous ? 200 : 201, body: { sha256 } };
    });
    return reply;
  });

  app.get(STUDIO_RELEASE_RECEIPT, {
    config: { access: 'studioReleasePeer' },
    schema: { params: z.object({ id: z.string().min(1) }), querystring: z.object({ template_version_id: z.string().uuid() }) },
  }, async (req, reply) => {
    const { clientId, tenantId: studioTenant } = req.studioReleasePeer!;
    const mapping = await db.studioV4Release.findFirst({
      where: { clientId, studioTenant, releaseId: req.params.id, templateId: req.query.template_version_id },
      include: { publication: true },
    });
    if (!mapping) throw notFound('Studio release not found');
    if (!mapping.publication) return reply.status(204).send();
    if (!isHandoff(mapping.handoff) || !isReceipt(mapping.publication.receipt, mapping.handoff) ||
        mapping.publication.receipt.authoring.template_version_id !== mapping.templateId) {
      throw conflict('The recorded publication does not match the Studio release.');
    }
    return reply.send(mapping.publication.receipt);
  });
};
