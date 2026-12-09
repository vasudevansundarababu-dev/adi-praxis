import { createHash } from 'node:crypto';
import type { ApprovedTaskRecord, Project, StudioTemplateRelease, TaskSubmission, Template } from '@prisma/client';
import { z } from 'zod';
import { jcsSha256 } from '../anvil/jcs';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';
import { publishedLibrary } from '../policy/library-publication';
import { anvilReadiness } from '../routes/anvil-templates';
import { hasVerifiedCoverageSignoff, signoffIdentity } from './coverage-signoff';
import { StudioCoverageApproval } from './approved-task';
import { projectBindingOf } from './project-review-binding';
import { StudioTaskSubmission } from './task-draft';

type ExportProject = Project & { template: Template & { studioRelease: StudioTemplateRelease | null } };
const notExportable = (message: string) => new AppError(409, 'NOT_EXPORTABLE', message);

type ExactSmeSignoff = { submission: TaskSubmission; smeUserId: string };

async function v3ExportPins(db: Db | Tx, project: ExportProject, exact?: ExactSmeSignoff) {
  const release = project.template.studioRelease;
  if (!release) throw notExportable('The project does not have a Studio v3 release.');
  const mode = await projectBindingOf(db, project.id, project.clientId);
  if (mode?.state === 'review_only' || (mode && mode.bundleSha256 !== release.bundleSha256)) {
    throw notExportable('The project is restricted to SME review until Studio qualifies the signed bundle.');
  }
  if (['DRAFT', 'ARCHIVED', 'CANCELLED'].includes(project.status)) throw notExportable('The project is not active.');
  const qualified = await anvilReadiness(db, project.template);
  if (!qualified.anvilReady || qualified.versionHash !== release.templateSha256) {
    throw notExportable('The project’s exact Studio bundle needs a current qualification.');
  }
  const values = await db.projectValuesRevision.findFirst({
    where: { clientId: project.clientId, projectId: project.id, templateId: release.templateId },
    orderBy: { revision: 'desc' }, include: { approval: true },
  });
  if (!values?.approval || values.unmapped.length || jcsSha256(values.values) !== values.sha256) {
    throw notExportable('Approve complete project values for the current bundle.');
  }
  const policy = await db.policyLibraryExport.findFirst({
    where: { ...publishedLibrary, clientId: project.clientId, projectId: project.id }, orderBy: { revision: 'desc' },
  });
  if (!policy) throw notExportable('Publish the project’s policy library.');
  const policyError = () => notExportable('The published policy library did not match its project, revision and hash.');
  if (createHash('sha256').update(policy.bytes, 'utf8').digest('hex') !== policy.bytesSha256) throw policyError();
  let published: unknown;
  try {
    published = JSON.parse(policy.bytes);
  } catch {
    throw policyError();
  }
  const policyContent = z.object({
    export: z.object({ project_id: z.string().uuid(), library_revision: z.number().int().positive() }),
  }).safeParse(published).data;
  if (policyContent?.export.project_id !== project.id || policyContent.export.library_revision !== policy.revision) throw policyError();
  const signed = await db.benchmarkSmeSignoff.findMany({
    where: {
      clientId: project.clientId, projectId: project.id, bundleSha256: release.bundleSha256,
      ...(exact ? { taskId: exact.submission.taskInstanceId, submissionId: exact.submission.id, signerSmeUserId: exact.smeUserId } : {}),
    },
    orderBy: [{ signedAt: 'desc' }, { id: 'asc' }],
    select: { id: true, scope: true, sha256: true, bundleSha256: true, signedAt: true, signerSmeUserId: true, subjectSha256: true, submissionId: true },
  });
  const allowed = (row: (typeof signed)[number]) => !mode?.smeUserIds.length || mode.smeUserIds.includes(row.signerSmeUserId);
  const exactAuthored = exact && StudioTaskSubmission.safeParse(exact.submission.output).data?.authored;
  const procedure = signed.find((row) => row.scope === 'procedure' && allowed(row) && (!exact || (exactAuthored?.procedure_rows.length &&
    row.subjectSha256 === jcsSha256({
      type_sections: exactAuthored.type_sections, procedure_rows: exactAuthored.procedure_rows, human_reviews: exactAuthored.human_reviews,
    }))));
  const candidates = signed.filter((row) => row.scope === 'coverage_attestation' && allowed(row));
  const submissions = await db.taskSubmission.findMany({
    where: { clientId: project.clientId, id: { in: candidates.map((row) => row.submissionId) } }, select: { id: true, output: true },
  });
  const outputBySubmission = new Map(submissions.map((row) => [row.id, row.output]));
  const coverage = candidates.find((row) => hasVerifiedCoverageSignoff(row, outputBySubmission.get(row.submissionId)));
  if (!procedure || !coverage) throw notExportable('The exact bundle needs SME procedure sign-off and coverage attestation.');
  const sme_signoffs = [procedure, coverage].map((signoff) => {
    const { id, sha256, scope } = signoff;
    const identity = signoffIdentity(signoff);
    if (jcsSha256(identity) !== sha256) throw notExportable('An SME sign-off did not match its published hash.');
    return { signoff_id: id, scope, sha256 };
  });
  return {
    project_id: project.id,
    template: { key: release.templateKey, version: release.templateVersion, bundle_sha256: release.bundleSha256 },
    values: { revision: values.revision, sha256: values.sha256 },
    policy_library: { revision: policy.revision, sha256: policy.bytesSha256 },
    sme_signoffs,
  };
}

export async function prepareV3ProjectExport(db: Db | Tx, project: ExportProject, records: ApprovedTaskRecord[], exact?: ExactSmeSignoff) {
  const pins = await v3ExportPins(db, project, exact);
  if (!records.length) throw notExportable('Approve at least one task on the current Studio release.');
  const tasks = [];
  for (const record of records) {
    const authored = StudioTaskSubmission.safeParse(record.output).data;
    if (record.templateId !== project.templateId || authored?.bundle_sha256 !== pins.template.bundle_sha256 || !authored.coverage_rows_sha256) {
      throw notExportable(`Task ${record.taskInstanceId} does not have a current approved Studio submission.`);
    }
    const coverage = await db.benchmarkCoverageApproval.findUnique({ where: { recordId_clientId: { recordId: record.id, clientId: project.clientId } } });
    const frozen = StudioCoverageApproval.safeParse(coverage?.content).data;
    if (!coverage || !frozen || jcsSha256(coverage.content) !== coverage.sha256 ||
      frozen.coverage_rows_sha256 !== authored.coverage_rows_sha256 || frozen.project_id !== project.id || frozen.task_id !== record.taskInstanceId || frozen.bundle_sha256 !== pins.template.bundle_sha256) {
      throw notExportable(`Task ${record.taskInstanceId} does not have approved coverage and a verified dataset hash.`);
    }
    const versions = await db.taskSubmission.findMany({
      where: { clientId: project.clientId, taskInstanceId: record.taskInstanceId, version: { lte: frozen.submission_version } },
      orderBy: { version: 'asc' },
      select: { version: true, output: true },
    });
    const current = versions.at(-1);
    if (current?.version !== frozen.submission_version || jcsSha256(current.output) !== jcsSha256(record.output)) {
      throw notExportable(`Task ${record.taskInstanceId} revision does not match its coverage approval.`);
    }
    tasks.push({
      task_id: record.taskInstanceId,
      revision: current.version,
      revision_chain: versions.map((row) => ({ revision: row.version, sha256: jcsSha256(row.output) })),
      approved_record_id: record.id,
      coverage_approval_id: coverage.recordId,
      coverage_approval_sha256: coverage.sha256,
      coverage_rows: frozen.coverage_rows,
      dataset: frozen.dataset,
      authored: authored.authored,
    });
  }
  return { schema_version: 'adi.forge.project-export.v3', ...pins, tasks };
}

/** A project with delegated history stages its single human submission into its own Gym binding. */
export async function prepareHumanSuccessorExport(db: Db | Tx, project: ExportProject, records: ApprovedTaskRecord[]) {
  const [record] = records;
  if (!record || records.length !== 1) {
    throw notExportable('Prepare the human export for one accepted task with both SME sign-offs.');
  }
  const [coverage, candidate] = await Promise.all([
    db.benchmarkCoverageApproval.findUnique({ where: { recordId_clientId: { recordId: record.id, clientId: project.clientId } } }),
    db.candidate.findFirst({ where: { id: record.candidateId, clientId: project.clientId }, select: { smeUserId: true } }),
  ]);
  const frozen = StudioCoverageApproval.safeParse(coverage?.content).data;
  const submission = frozen && await db.taskSubmission.findFirst({
    where: { clientId: project.clientId, taskInstanceId: record.taskInstanceId, version: frozen.submission_version },
  });
  if (!submission || !candidate) throw notExportable('The accepted task needs its exact SME submission and approved coverage.');
  const body = await prepareV3ProjectExport(db, project, records, { submission, smeUserId: candidate.smeUserId });

  // Gym's owner-task binding uses UUIDv5 with the Authoring project as its namespace.
  const id = createHash('sha1')
    .update(Buffer.from(project.id.replaceAll('-', ''), 'hex'))
    .update(`owner-submission:${submission.id}`, 'utf8')
    .digest().subarray(0, 16);
  id[6] = (id[6]! & 0x0f) | 0x50;
  id[8] = (id[8]! & 0x3f) | 0x80;
  return { body, gymProjectId: `prj_${id.toString('hex')}` };
}
