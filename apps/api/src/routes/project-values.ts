import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { delegatedApprovalProof, delegatedPilotProjectPin } from '../auth/delegated-pilot';
import { validateDelegatedPilotProject } from '../benchmark-v3/delegated-pilot-project';
import { projectBindingOf } from '../benchmark-v3/project-review-binding';
import { jcsSha256 } from '../anvil/jcs';
import { PROJECT_VALUES_APPROVAL_SCOPE, PROJECT_VALUES_IMPORT_SCOPE, ProjectValueImport, projectValuesRequirements, projectValuesStatus, requirePublishedScopeValues, unmappedValues, type ProjectValuesRequirementsSource } from '../benchmark-v3/project-values';
import type { Db, Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import { runCommand, runCommandPrepared } from '../platform/command';
import { POLICY_ACCESS, policyProject } from '../policy/access';
import { loadProject } from './projects';

const Project = z.object({ projectId: z.string().uuid() });
const Revision = Project.extend({ revision: z.coerce.number().int().positive() });
const lastRevision = (db: Db | Tx, clientId: string, projectId: string) => db.projectValuesRevision.findFirst({
  where: { clientId, projectId },
  orderBy: { revision: 'desc' },
  include: { approval: true },
});

export const projectValueRoutes: FastifyPluginAsyncZod<{ db: Db; requirements?: ProjectValuesRequirementsSource }> = async (app, { db, requirements }) => {
  app.get('/projects/:projectId/setup/values', { config: { access: POLICY_ACCESS, delegatedPilot: 'GET /projects/:projectId/setup/values' }, schema: { tags: ['projects'], params: Project } }, async (req) => {
    const project = await loadProject(db, req.params.projectId, req.actor!);
    if (req.pilotGrant) await validateDelegatedPilotProject(db, req.pilotGrant.config, req.actor!, project);
    if (!project.template.studioRelease) throw notFound('Project values not found');
    const values = await lastRevision(db, project.clientId, project.id);
    const pinned = values?.templateId === project.templateId ? values : null;
    return { ...projectValuesStatus(pinned), values: pinned?.values ?? null, sources: pinned?.sources ?? [] };
  });

  app.get('/projects/:projectId/setup/value-requirements', {
    config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: Project },
  }, async (req) => {
    const project = await loadProject(db, req.params.projectId, req.actor!);
    const release = project.template.studioRelease;
    if (!release) throw notFound('Project values not found');
    return projectValuesRequirements(requirements, release.bundleSha256);
  });

  app.post('/projects/:projectId/setup/imports', { config: { access: POLICY_ACCESS, delegatedPilot: 'POST /projects/:projectId/setup/imports' }, schema: { tags: ['projects'], params: Project, body: ProjectValueImport } }, async (req, reply) => {
    const { values, sources, proposed_by, task_run_id } = req.body;
    const pilot = req.pilotGrant;
    const provenance = pilot ? delegatedApprovalProof(pilot.proof, PROJECT_VALUES_IMPORT_SCOPE) : undefined;
    const requestSha256 = pilot ? jcsSha256(req.body) : null;
    const scopedValues = values.pilot_scope || values.pilot_periodic_review;
    const scopeRefused = () => new AppError(403, 'DELEGATED_PILOT_REFUSED', 'Pilot scope values require the exact delegated source-pinned review project.');
    const checkImport = async (db: Db | Tx, actor: NonNullable<typeof req.actor>, project: { id: string; templateId: string; clientId: string }) => {
      if (!pilot && scopedValues) throw scopeRefused();
      if (!pilot) return;
      const release = await validateDelegatedPilotProject(db, pilot.config, actor, project);
      const pin = delegatedPilotProjectPin(pilot.config, { projectId: project.id, family: release.templateKey, bundleSha256: release.bundleSha256 });
      if (!sources.length || !pin?.values_import_sha256 || pin.values_import_sha256 !== requestSha256) {
        throw new AppError(403, 'DELEGATED_PILOT_REFUSED', 'The grant does not cover this source-pinned Values proposal.');
      }
      if (scopedValues) {
        if (values.pilot_periodic_review && release.templateKey !== 'kyc-k3') throw scopeRefused();
        const [binding, target] = await Promise.all([
          projectBindingOf(db, project.id, actor.clientId),
          db.project.findFirst({ where: { id: project.id, clientId: actor.clientId }, select: { testOnly: true } }),
        ]);
        if (pin.stage !== 'review_only' || binding?.state !== 'review_only' || !target || target.testOnly) {
          throw scopeRefused();
        }
      }
    };
    await runCommandPrepared(
      db,
      req,
      reply,
      async (actor) => {
        const project = await loadProject(db, req.params.projectId, actor);
        await checkImport(db, actor, project);
        const release = project.template.studioRelease;
        if (!release) throw new AppError(409, 'NOT_A_STUDIO_PROJECT', 'Only Studio v3 projects accept value revisions.');
        const verified = await projectValuesRequirements(requirements, release.bundleSha256);
        return { templateId: project.templateId, verified };
      },
      async ({ tx, actor, audit }, { templateId, verified }) => {
        await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${req.params.projectId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
        const project = await policyProject(tx, actor, req.params.projectId);
        await checkImport(tx, actor, project);
        if (project.templateId !== templateId) throw new AppError(409, 'PROJECT_REBOUND', 'The project moved to another Studio version. Reload its value requirements.');
        const latest = await lastRevision(tx, actor.clientId, project.id);
        const unmapped = unmappedValues(values, verified.requirements);
        const row = await tx.projectValuesRevision.create({
          data: {
            clientId: actor.clientId, projectId: project.id, templateId, revision: (latest?.revision ?? 0) + 1,
            sha256: jcsSha256(values), requirementsSha256: verified.requirements_sha256,
            values: values as Prisma.InputJsonObject, sources: sources as Prisma.InputJsonArray,
            proposerId: actor.userId, proposedBy: proposed_by, taskRunId: task_run_id, unmapped,
          },
        });
        await audit({
          entityType: 'ProjectValuesRevision', entityId: row.id, action: 'project_values.proposed',
          after: { projectId: project.id, revision: row.revision, sha256: row.sha256, requirementsSha256: row.requirementsSha256, unmapped, proposedBy: proposed_by, taskRunId: task_run_id, ...(provenance ? { approval_provenance: provenance, import_sha256: requestSha256, bundle_sha256: verified.bundle_sha256 } : {}) },
        });
        return { status: 201, body: { ...projectValuesStatus({ ...row, approval: null }), ...(provenance ? { approval_provenance: provenance } : {}) } };
      },
    );
    return reply;
  });

  app.post('/projects/:projectId/setup/values/:revision/approve', {
    config: { access: ['ADMIN'], delegatedPilot: 'POST /projects/:projectId/setup/values/:revision/approve' }, schema: { tags: ['projects'], params: Revision, body: z.object({}).strict() },
  }, async (req, reply) => {
    const pilot = req.pilotGrant;
    const { projectId, revision } = req.params;
    const requirementsPin = pilot ? await (async () => {
      const actor = req.actor!;
      const project = await policyProject(db, actor, projectId);
      const release = await validateDelegatedPilotProject(db, pilot.config, actor, project);
      return projectValuesRequirements(requirements, release.bundleSha256);
    })() : null;
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${projectId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      const project = await policyProject(tx, actor, projectId);
      const row = await lastRevision(tx, actor.clientId, projectId);
      if (!row || row.revision !== revision || row.templateId !== project.templateId) {
        throw new AppError(409, 'VALUES_REVISION_STALE', 'Approve the latest proposed values revision for the project’s current template.');
      }
      if (row.unmapped.length) throw new AppError(409, 'VALUES_UNMAPPED', 'Map every required input before approving project values.', { unmapped: row.unmapped });
      if (jcsSha256(row.values) !== row.sha256) throw new AppError(409, 'VALUES_HASH_MISMATCH', 'The proposed values did not match their stored SHA-256.');
      await requirePublishedScopeValues(tx, row);
      const provenance = pilot ? delegatedApprovalProof(pilot.proof, PROJECT_VALUES_APPROVAL_SCOPE) : undefined;
      if (pilot && requirementsPin) {
        const release = await validateDelegatedPilotProject(tx, pilot.config, actor, project);
        if (release.bundleSha256 !== requirementsPin.bundle_sha256 || row.requirementsSha256 !== requirementsPin.requirements_sha256) {
          throw new AppError(409, 'VALUES_REQUIREMENTS_MISMATCH', 'The proposed values reference different Studio requirements.');
        }
      }
      const approval = row.approval ?? await tx.projectValuesApproval.create({
        data: {
          revisionId: row.id, clientId: actor.clientId, approvedById: actor.userId,
          ...(provenance ? { approvalProvenance: provenance } : {}),
        },
      });
      await audit({
        entityType: 'ProjectValuesRevision', entityId: row.id, action: row.approval ? 'project_values.approval_reused' : 'project_values.approved',
        after: { projectId, revision, sha256: row.sha256, approvedById: approval.approvedById,
          ...(provenance ? { approval_provenance: provenance, bundle_sha256: requirementsPin?.bundle_sha256 } : {}) },
      });
      return { status: 200, body: projectValuesStatus({ ...row, approval }) };
    });
    return reply;
  });
};
