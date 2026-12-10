import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcs, jcsSha256 } from '../anvil/jcs';
import type { StudioClient } from '../anvil/studio-client';
import { delegatedApprovalProof } from '../auth/delegated-pilot';
import { validateDelegatedPilotProject } from '../benchmark-v3/delegated-pilot-project';
import {
  AttachDelegatedReview, buildDelegatedReviewReference, delegatedReviewScope, qualifiedDelegatedReview, verifiedDelegatedReview,
  delegatedReviewForProject, verifiedTargetPolicy,
} from '../benchmark-v3/delegated-review-reference';
import type { Db } from '../db';
import { AppError, notFound } from '../lib/errors';
import { runCommandPrepared } from '../platform/command';

export const delegatedReviewReferenceRoutes: FastifyPluginAsyncZod<{ db: Db; studio: StudioClient | null }> = async (app, { db, studio }) => {
  app.post('/projects/:id/delegated-review-reference', {
    config: { access: ['ADMIN'], delegatedPilot: 'POST /projects/:id/delegated-review-reference' },
    schema: { tags: ['projects'], params: z.object({ id: z.string().uuid() }), body: AttachDelegatedReview },
  }, async (req, reply) => {
    const pilot = req.pilotGrant;
    if (!pilot) throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'A scoped delegated pilot session is required.');
    const actor = req.actor!;
    const projectId = req.params.id;
    const pin = req.body;
    await runCommandPrepared(db, req, reply, async () => {
      const scope = await delegatedReviewScope(db, actor.clientId, projectId, pin);
      await validateDelegatedPilotProject(db, pilot.config, actor, scope.source);
      await validateDelegatedPilotProject(db, pilot.config, actor, scope.target);
      return qualifiedDelegatedReview(studio, pin, scope);
    }, async ({ tx, audit }, proof) => {
      const ids = [projectId, pin.review_project_id].sort();
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id IN (${ids[0]}::uuid, ${ids[1]}::uuid) AND client_id = ${actor.clientId}::uuid ORDER BY id FOR UPDATE`;
      const scope = await delegatedReviewScope(tx, actor.clientId, projectId, pin);
      await validateDelegatedPilotProject(tx, pilot.config, actor, scope.source);
      await validateDelegatedPilotProject(tx, pilot.config, actor, scope.target);
      const { body, sha256 } = await buildDelegatedReviewReference(tx, scope, proof);
      const prior = await tx.benchmarkDelegatedReviewReference.findFirst({ where: { clientId: actor.clientId, projectId } });
      if (prior && (prior.sha256 !== sha256 || jcsSha256(prior.body) !== sha256)) {
        throw new AppError(409, 'DELEGATED_REVIEW_REFERENCE_FROZEN', 'This project already has a different delegated review reference.');
      }
      const reference = prior ?? await tx.benchmarkDelegatedReviewReference.create({ data: {
        clientId: actor.clientId, projectId, reviewProjectId: pin.review_project_id, evidenceId: pin.evidence_id,
        bundleSha256: pin.bundle_sha256, releaseSha256: pin.release_sha256, sha256, body,
      } });
      await audit({
        entityType: 'BenchmarkDelegatedReviewReference', entityId: reference.id,
        action: prior ? 'benchmark.delegated_review_reference_reused' : 'benchmark.delegated_review_reference_attached',
        after: { projectId, ...pin, sha256, approval_provenance: delegatedApprovalProof(pilot.proof, 'authoring.review_reference.attach') },
      });
      return { status: prior ? 200 : 201, body: { project_id: projectId, sha256 } };
    });
    return reply;
  });

  app.post('/projects/:id/activate-benchmark', {
    config: { access: ['ADMIN'], delegatedPilot: 'POST /projects/:id/activate-benchmark' },
    schema: {
      tags: ['projects'], params: z.object({ id: z.string().uuid() }),
      body: z.object({ reference_sha256: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
    },
  }, async (req, reply) => {
    const pilot = req.pilotGrant;
    if (!pilot) throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'A scoped delegated pilot session is required.');
    const actor = req.actor!;
    const projectId = req.params.id;
    await runCommandPrepared(db, req, reply, async () => {
      const prepared = await delegatedReviewForProject(db, studio, actor.clientId, projectId);
      await validateDelegatedPilotProject(db, pilot.config, actor, prepared.scope.target);
      if (prepared.row.sha256 !== req.body.reference_sha256) {
        throw new AppError(409, 'DELEGATED_REVIEW_PIN_MISMATCH', 'Select the exact attached delegated review reference.');
      }
      return prepared;
    }, async ({ tx, audit }, prepared) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id IN (${projectId}::uuid, ${prepared.pin.review_project_id}::uuid) AND client_id = ${actor.clientId}::uuid ORDER BY id FOR UPDATE`;
      const scope = await delegatedReviewScope(tx, actor.clientId, projectId, prepared.pin);
      await validateDelegatedPilotProject(tx, pilot.config, actor, scope.source);
      await validateDelegatedPilotProject(tx, pilot.config, actor, scope.target);
      if (!['DRAFT', 'ACTIVE'].includes(scope.target.status) || scope.target.testOnly ||
          scope.target.jobDescriptionId || scope.target.reviewerJobDescriptionId || scope.target.startDate || scope.target.endDate ||
          await tx.projectDemographicFilter.count({ where: { projectId } })) {
        throw new AppError(409, 'BENCHMARK_ACTIVATION_UNAVAILABLE', 'Only an ordinary benchmark project without staffing data can activate through this path.');
      }
      const review = await verifiedDelegatedReview(tx, prepared.row, scope, prepared.proof);
      const targetPolicy = await verifiedTargetPolicy(tx, scope, review);
      const provenance = delegatedApprovalProof(pilot.proof, 'authoring.benchmark_project.activate');
      if (scope.target.status === 'DRAFT') {
        await tx.project.update({ where: { id: projectId }, data: { status: 'ACTIVE' } });
        await audit({
          entityType: 'Project', entityId: projectId, action: 'project.benchmark_activated', before: { status: 'DRAFT' },
          after: {
            status: 'ACTIVE', reference_sha256: review.sha256, release_sha256: review.body.release_sha256,
            bundle_sha256: review.body.template.bundle_sha256, policy_library: targetPolicy, approval_provenance: provenance,
          },
        });
      }
      return { status: 200, body: { project_id: projectId, status: 'ACTIVE', reference_sha256: review.sha256, approval_provenance: provenance } };
    });
    return reply;
  });

  app.get('/integrations/rl-gym/delegated-review-references/:sha256', {
    config: { access: { roles: [], apiClient: 'ANVIL' } },
    schema: { tags: ['anvil'], params: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }) },
  }, async (req, reply) => {
    const clientId = req.apiClient!.clientId;
    const row = await db.benchmarkDelegatedReviewReference.findFirst({ where: { clientId, sha256: req.params.sha256 } });
    if (!row) throw notFound('Delegated review reference not found');
    const pin = {
      review_project_id: row.reviewProjectId, evidence_id: row.evidenceId, bundle_sha256: row.bundleSha256, release_sha256: row.releaseSha256,
    };
    const scope = await delegatedReviewScope(db, clientId, row.projectId, pin);
    const proof = await qualifiedDelegatedReview(studio, pin, scope);
    const rebuilt = await verifiedDelegatedReview(db, row, scope, proof);
    return reply.header('Cache-Control', 'no-store').header('X-ADI-Content-SHA256', row.sha256).type('application/json').send(jcs(rebuilt.body));
  });
};
