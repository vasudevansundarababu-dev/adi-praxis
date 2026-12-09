import type { BenchmarkV3Export } from '@prisma/client';
import { normEmail } from '@praxis/shared';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import { isDelegatedPilotAccount, type PilotGrantConfig } from '../auth/delegated-pilot';
import { baseOf, recordContent, recordHash } from '../dataset/approved-records';
import type { Db } from '../db';
import { AppError, notFound } from '../lib/errors';
import { contentHash } from '../tasks/stage-review';
import { StudioCoverageApproval } from './approved-task';
import { signoffIdentity, submittedCoverageSubject } from './coverage-signoff';
import { DatasetRef } from './project-dataset-binding';
import { StudioTaskDraft, StudioTaskSubmission } from './task-draft';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);
const Id = z.string().uuid();
const Version = z.number().int().positive();
const SignoffScope = z.enum(['procedure', 'coverage_attestation']);
const ExportBody = z.object({
  schema_version: z.literal('adi.forge.project-export.v3'),
  project_id: Id,
  template: z.object({ bundle_sha256: Hash }),
  sme_signoffs: z.array(z.object({ signoff_id: Id, scope: SignoffScope, sha256: Hash })).length(2),
  tasks: z.array(z.object({
    task_id: Id,
    revision: Version,
    revision_chain: z.array(z.object({ revision: Version, sha256: Hash })).min(1),
    approved_record_id: Id,
    coverage_approval_id: Id,
    coverage_approval_sha256: Hash,
    coverage_rows: z.array(z.string().min(1)).min(1),
    dataset: DatasetRef,
    authored: StudioTaskDraft,
  })),
});

const unverifiable = () => new AppError(409, 'HUMAN_EXPORT_UNVERIFIED', 'The saved export could not be verified against an exact human-authored and independently approved submission.');

export async function verifyHumanExportTask(
  db: Db,
  saved: BenchmarkV3Export,
  taskId: string,
  pilotGrant: PilotGrantConfig | null,
) {
  const body = ExportBody.safeParse(saved.body).data;
  if (!body || body.project_id !== saved.projectId || jcsSha256(saved.body) !== saved.sha256) throw unverifiable();
  const tasks = body.tasks.filter((task) => task.task_id === taskId);
  if (!tasks.length) throw notFound('Task not found in export');
  const task = tasks[0]!;
  if (tasks.length !== 1 || task.coverage_approval_id !== task.approved_record_id ||
    new Set(body.sme_signoffs.map(({ scope }) => scope)).size !== 2) throw unverifiable();

  const { clientId, projectId } = saved;
  const bundleSha256 = body.template.bundle_sha256;
  const [project, submission, record, coverage, signoffs] = await Promise.all([
    db.project.findFirst({ where: { id: projectId, clientId, testOnly: false }, select: { templateId: true } }),
    db.taskSubmission.findFirst({ where: { clientId, taskInstanceId: taskId, version: task.revision } }),
    db.approvedTaskRecord.findFirst({ where: { id: task.approved_record_id, clientId, projectId, taskInstanceId: taskId } }),
    db.benchmarkCoverageApproval.findUnique({ where: { recordId_clientId: { recordId: task.approved_record_id, clientId } } }),
    db.benchmarkSmeSignoff.findMany({ where: {
      clientId, projectId, taskId, bundleSha256, id: { in: body.sme_signoffs.map(({ signoff_id }) => signoff_id) },
    } }),
  ]);
  if (!submission) throw unverifiable();
  const output = StudioTaskSubmission.safeParse(submission.output).data;
  const latest = task.revision_chain.at(-1);
  const submissionSha256 = jcsSha256(submission.output);
  if (!output?.coverage_rows_sha256 || output.bundle_sha256 !== bundleSha256 ||
    latest?.revision !== submission.version || latest.sha256 !== submissionSha256 ||
    jcsSha256(task.authored) !== jcsSha256(output.authored) ||
    !project || !record || record.templateId !== project.templateId || jcsSha256(record.output) !== submissionSha256 ||
    recordHash(recordContent(baseOf(record)), record.prevHash) !== record.contentHash) throw unverifiable();

  const frozen = StudioCoverageApproval.safeParse(coverage?.content).data;
  if (!coverage || !frozen || coverage.sha256 !== task.coverage_approval_sha256 || jcsSha256(coverage.content) !== coverage.sha256 ||
    frozen.project_id !== projectId || frozen.task_id !== taskId || frozen.bundle_sha256 !== bundleSha256 ||
    frozen.submission_version !== submission.version || frozen.coverage_rows_sha256 !== output.coverage_rows_sha256 ||
    jcsSha256(frozen.coverage_rows) !== jcsSha256(task.coverage_rows) ||
    jcsSha256(frozen.coverage_rows) !== jcsSha256([...new Set(output.authored.coverage)].sort()) ||
    jcsSha256(frozen.dataset) !== jcsSha256(task.dataset)) throw unverifiable();

  const [author, reviewer, acceptance, review] = await Promise.all([
    db.candidate.findFirst({ where: { id: record.candidateId, clientId }, select: {
      smeUserId: true, smeUser: { select: { clientId: true, contactEmail: true } },
    } }),
    db.user.findFirst({ where: { id: record.reviewerId, clientId }, select: { id: true, name: true, email: true } }),
    db.auditEvent.findFirst({ where: {
      clientId, entityType: 'TaskInstance', entityId: taskId, action: 'task.accepted',
      actorType: 'USER', actorId: record.reviewerId,
      AND: [
        { after: { path: ['recordId'], equals: record.id } },
        { after: { path: ['via'], equals: 'tasks_tab' } },
        { after: { path: ['version'], equals: submission.version } },
      ],
    } }),
    db.taskReview.findFirst({ where: {
      clientId, taskInstanceId: taskId, reviewerId: record.reviewerId, submissionVersion: submission.version,
      decision: 'ACCEPT', contentHash: contentHash(submission.output),
    }, orderBy: { createdAt: 'desc' } }),
  ]);
  if (!author?.smeUser.contactEmail || author.smeUser.clientId !== clientId || !reviewer || !acceptance || !review ||
    normEmail(author.smeUser.contactEmail) === normEmail(reviewer.email) ||
    isDelegatedPilotAccount({ userId: reviewer.id, name: reviewer.name }, pilotGrant)) throw unverifiable();

  const { type_sections, procedure_rows, human_reviews } = output.authored;
  const coverageSubject = submittedCoverageSubject(output);
  if (!procedure_rows.length || !coverageSubject) throw unverifiable();
  const subjects = {
    procedure: jcsSha256({ type_sections, procedure_rows, human_reviews }),
    coverage_attestation: jcsSha256(coverageSubject),
  };
  const verified = body.sme_signoffs.map((pin) => {
    const row = signoffs.find(({ id }) => id === pin.signoff_id);
    if (!row || row.scope !== pin.scope || row.sha256 !== pin.sha256 || row.submissionId !== submission.id ||
      row.signerSmeUserId !== author.smeUserId || row.subjectSha256 !== subjects[pin.scope]) throw unverifiable();
    const identity = signoffIdentity(row);
    if (jcsSha256(identity) !== pin.sha256) throw unverifiable();
    const { bundle_sha256: _bundle, ...publicIdentity } = identity;
    return { ...publicIdentity, sha256: row.sha256, subject_sha256: row.subjectSha256 };
  });

  return {
    schema_version: 'adi.forge.human-task-export-verification.v1',
    export_sha256: saved.sha256,
    project_id: projectId,
    task_id: taskId,
    bundle_sha256: bundleSha256,
    submission_id: submission.id,
    submission_version: submission.version,
    submission_sha256: submissionSha256,
    approved_record_id: record.id,
    approval_review_id: review.id,
    coverage_approval_sha256: coverage.sha256,
    coverage_rows_sha256: frozen.coverage_rows_sha256,
    sme_signoffs: verified,
  };
}
