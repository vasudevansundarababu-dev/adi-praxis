import type { BenchmarkSmeSignoff } from '@prisma/client';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { hasVerifiedCoverageSignoff, submittedCoverageSubject } from '../benchmark-v3/coverage-signoff';
import { requireUnarchived } from '../benchmark-v3/archive';
import { readDelegatedTaskEvidence } from '../benchmark-v3/delegated-task-signoff';
import { projectBindingOf } from '../benchmark-v3/project-review-binding';
import { StudioTaskSubmission } from '../benchmark-v3/task-draft';
import type { Db } from '../db';
import { AppError, notFound } from '../lib/errors';
import { runCandidateCommand } from '../platform/command';
import { ownTask } from './work';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Scope = z.enum(['procedure', 'coverage_attestation']);
const Sign = z.object({
  scope: Scope,
  bundle_sha256: Hash,
  submission_version: z.number().int().positive(),
  attest: z.literal(true),
}).strict();
const Read = z.object({
  bundle_sha256: Hash,
  scope: Scope,
  project_id: z.string().uuid().optional(),
  sha256: Hash.optional(),
}).strict();

function signoffIdentity(row: Pick<BenchmarkSmeSignoff, 'id' | 'bundleSha256' | 'scope' | 'signedAt'>) {
  return {
    signoff_id: row.id,
    bundle_sha256: row.bundleSha256,
    scope: row.scope,
    signer_role: 'SME',
    signed_at: row.signedAt.toISOString(),
  };
}

function checkedSignoff(row: BenchmarkSmeSignoff) {
  const response = signoffIdentity(row);
  if (jcsSha256(response) !== row.sha256) throw new AppError(409, 'SME_SIGNOFF_HASH_MISMATCH', 'The sign-off did not match its SHA-256.');
  return { ...response, sha256: row.sha256 };
}

export const smeSignoffRoutes: FastifyPluginAsyncZod<{ db: Db }> = async (app, { db }) => {
  app.post('/me/tasks/:id/signoffs', {
    config: { access: 'candidate' },
    schema: { tags: ['work'], params: z.object({ id: z.string().uuid() }), body: Sign },
  }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const taskId = req.params.id;
      const before = await ownTask(tx, taskId, actor.smeUserId);
      if (before.clientId !== actor.clientId) throw notFound('Task not found');
      await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${before.projectId}::uuid FOR UPDATE`;
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${taskId}::uuid AND client_id = ${actor.clientId}::uuid FOR UPDATE`;
      const task = await ownTask(tx, taskId, actor.smeUserId);
      requireUnarchived(task.project);
      const mode = await projectBindingOf(tx, task.projectId, actor.clientId);
      if (mode?.state === 'review_only' && !mode.smeUserIds.includes(actor.smeUserId)) {
        throw new AppError(403, 'SME_SCOPE_REQUIRED', 'Only the approved SME scope can sign this review-only submission.');
      }
      if (!['SUBMITTED', 'ACCEPTED'].includes(task.status)) {
        throw new AppError(409, 'SME_SIGNOFF_SUBMISSION_REQUIRED', 'Sign off on a submitted task procedure or coverage review.');
      }
      const pin = await tx.studioTemplateRelease.findUnique({ where: { templateId: task.project.templateId } });
      if (!pin || pin.bundleSha256 !== req.body.bundle_sha256) {
        throw new AppError(409, 'SME_SIGNOFF_BINDING_MISMATCH', 'The sign-off must reference the task’s current Studio bundle.');
      }
      const submission = await tx.taskSubmission.findFirst({
        where: { taskInstanceId: taskId, clientId: actor.clientId },
        orderBy: { version: 'desc' },
      });
      if (!submission || submission.version !== req.body.submission_version) {
        throw new AppError(409, 'SME_SIGNOFF_SUBMISSION_MISMATCH', 'Sign off on the latest immutable task submission.');
      }
      const output = StudioTaskSubmission.safeParse(submission.output);
      if (!output.success || output.data.bundle_sha256 !== pin.bundleSha256) {
        throw new AppError(409, 'SME_SIGNOFF_BINDING_MISMATCH', 'The submission was not pinned to this Studio bundle.');
      }
      const { authored } = output.data;
      const { scope } = req.body;
      const subject = scope === 'procedure'
        ? { type_sections: authored.type_sections, procedure_rows: authored.procedure_rows, human_reviews: authored.human_reviews }
        : submittedCoverageSubject(output.data);
      if (scope === 'coverage_attestation' && authored.coverage.length && !subject) {
        throw new AppError(409, 'SME_SIGNOFF_COVERAGE_UNVERIFIED', 'Submit the task with approved coverage from Studio before attesting.');
      }
      if (scope === 'procedure' ? !authored.procedure_rows.length : !authored.coverage.length) {
        throw new AppError(409, 'SME_SIGNOFF_SUBJECT_REQUIRED', 'The submitted scope has no data to attest.');
      }
      const prior = await tx.benchmarkSmeSignoff.findUnique({
        where: { submissionId_signerSmeUserId_scope: { submissionId: submission.id, signerSmeUserId: actor.smeUserId, scope } },
      });
      const subjectSha256 = jcsSha256(subject);
      if (prior && prior.subjectSha256 !== subjectSha256) {
        throw new AppError(409, 'SME_SIGNOFF_SUBJECT_MISMATCH', 'The existing sign-off is for different evidence.');
      }
      const identity = { id: randomUUID(), bundleSha256: pin.bundleSha256, scope, signedAt: new Date() };
      const record = prior ?? await tx.benchmarkSmeSignoff.create({
        data: {
          ...identity, sha256: jcsSha256(signoffIdentity(identity)), subjectSha256,
          projectId: task.projectId, taskId: task.id, clientId: actor.clientId,
          submissionId: submission.id, signerSmeUserId: actor.smeUserId,
        },
      });
      await audit({
        entityType: 'BenchmarkSmeSignoff', entityId: record.id,
        action: prior ? 'benchmark.sme_signoff_reused' : 'benchmark.sme_signed',
        after: { projectId: task.projectId, taskId, submissionId: submission.id, scope, sha256: record.sha256, subjectSha256: record.subjectSha256 },
      });
      return { status: prior ? 200 : 201, body: checkedSignoff(record) };
    });
    return reply;
  });

  app.get('/integrations/studio/signoffs', {
    config: { access: { roles: [], apiClient: 'ANVIL' } },
    schema: { tags: ['anvil'], querystring: Read },
  }, async (req, reply) => {
    const where = {
      clientId: req.apiClient!.clientId, bundleSha256: req.query.bundle_sha256, scope: req.query.scope,
      projectId: req.query.project_id, sha256: req.query.sha256,
    };
    const delegatedRows = await db.benchmarkDelegatedTaskEvidence.findMany({
      where: {
        clientId: where.clientId, bundleSha256: where.bundleSha256, projectId: where.projectId,
        ...(where.scope === 'procedure' ? { procedureSha256: where.sha256 } : { coverageSha256: where.sha256 }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: 2,
    });
    if (!where.projectId && !where.sha256) {
      const projects = await db.benchmarkSmeSignoff.findMany({ where, distinct: ['projectId'], select: { projectId: true }, take: 2 });
      if (new Set([...projects, ...delegatedRows].map((row) => row.projectId)).size > 1) {
        throw new AppError(409, 'SME_SIGNOFF_PROJECT_REQUIRED', 'Choose the Authoring project for this sign-off.');
      }
    }
    const rows = await db.benchmarkSmeSignoff.findMany({ where, orderBy: [{ signedAt: 'desc' }, { id: 'asc' }], ...(where.scope === 'procedure' ? { take: 1 } : {}) });
    let row: BenchmarkSmeSignoff | undefined = rows[0];
    if (where.scope === 'coverage_attestation') {
      const submissions = await db.taskSubmission.findMany({
        where: { clientId: where.clientId, id: { in: rows.map((entry) => entry.submissionId) } },
        select: { id: true, output: true },
      });
      const outputs = new Map(submissions.map((entry) => [entry.id, entry.output]));
      row = rows.find((entry) => hasVerifiedCoverageSignoff(entry, outputs.get(entry.submissionId)));
    }
    if (row) return reply.header('Cache-Control', 'no-store').header('x-signoff-sha256', row.sha256).send(checkedSignoff(row));
    for (const evidence of delegatedRows) {
      const [task, binding] = await Promise.all([
        db.taskInstance.findFirst({
          where: { id: evidence.taskId, projectId: evidence.projectId, clientId: where.clientId },
          select: { revision: true, output: true, project: { select: { status: true, template: { select: { status: true } } } } },
        }),
        projectBindingOf(db, evidence.projectId, where.clientId),
      ]);
      if (!task || binding?.state !== 'review_only' || binding.bundleSha256 !== evidence.bundleSha256 ||
          task.revision !== evidence.draftRevision || jcsSha256(task.output) !== jcsSha256(StudioTaskSubmission.parse(evidence.output).authored)) continue;
      requireUnarchived(task.project);
      const result = readDelegatedTaskEvidence(evidence);
      const selected = where.scope === 'procedure' ? result.procedure : result.coverage;
      return reply.header('Cache-Control', 'no-store').header('x-signoff-sha256', selected.sha256).send(selected);
    }
    throw notFound('SME sign-off not found');
  });
};
