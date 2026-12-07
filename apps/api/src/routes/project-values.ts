import type { Prisma } from '@prisma/client';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { ProjectValueImport, projectValuesRequirements, projectValuesStatus, unmappedValues, type ProjectValuesRequirementsSource } from '../benchmark-v3/project-values';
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
  app.get('/projects/:projectId/setup/values', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: Project } }, async (req) => {
    const project = await loadProject(db, req.params.projectId, req.actor!);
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

  app.post('/projects/:projectId/setup/imports', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: Project, body: ProjectValueImport } }, async (req, reply) => {
    const { values, sources, proposed_by, task_run_id } = req.body;
    await runCommandPrepared(
      db,
      req,
      reply,
      async (actor) => {
        const project = await loadProject(db, req.params.projectId, actor);
        const release = project.template.studioRelease;
        if (!release) throw new AppError(409, 'NOT_A_STUDIO_PROJECT', 'Only Studio v3 projects accept value revisions.');
        const verified = await projectValuesRequirements(requirements, release.bundleSha256);
        return { templateId: project.templateId, verified };
      },
      async ({ tx, actor, audit }, { templateId, verified }) => {
        await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${req.params.projectId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
        const project = await policyProject(tx, actor, req.params.projectId);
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
          after: { projectId: project.id, revision: row.revision, sha256: row.sha256, requirementsSha256: row.requirementsSha256, unmapped, proposedBy: proposed_by, taskRunId: task_run_id },
        });
        return { status: 201, body: projectValuesStatus({ ...row, approval: null }) };
      },
    );
    return reply;
  });

  app.post('/projects/:projectId/setup/values/:revision/approve', {
    config: { access: ['ADMIN'] }, schema: { tags: ['projects'], params: Revision, body: z.object({}).strict() },
  }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const { projectId, revision } = req.params;
      await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${projectId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      const project = await policyProject(tx, actor, projectId);
      const row = await lastRevision(tx, actor.clientId, projectId);
      if (!row || row.revision !== revision || row.templateId !== project.templateId) {
        throw new AppError(409, 'VALUES_REVISION_STALE', 'Approve the latest proposed values revision for the project’s current template.');
      }
      if (row.unmapped.length) throw new AppError(409, 'VALUES_UNMAPPED', 'Map every required input before approving project values.', { unmapped: row.unmapped });
      if (jcsSha256(row.values) !== row.sha256) throw new AppError(409, 'VALUES_HASH_MISMATCH', 'The proposed values did not match their stored SHA-256.');
      const approval = row.approval ?? await tx.projectValuesApproval.create({
        data: { revisionId: row.id, clientId: actor.clientId, approvedById: actor.userId },
      });
      await audit({
        entityType: 'ProjectValuesRevision', entityId: row.id, action: row.approval ? 'project_values.approval_reused' : 'project_values.approved',
        after: { projectId, revision, sha256: row.sha256, approvedById: approval.approvedById },
      });
      return { status: 200, body: projectValuesStatus({ ...row, approval }) };
    });
    return reply;
  });
};
