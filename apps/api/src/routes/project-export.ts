import type { ApprovedTaskRecord, Prisma, Template } from '@prisma/client';
import { anvilRunDto, exportEligibility, ProjectExportStateDto, TaskValidationResult, ValidateRequest, ValidationRunDto } from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ObjectStorage } from '../candidate/storage';
import type { Db, Tx } from '../db';
import { sha256 } from '../lib/crypto';
import { AppError, notFound } from '../lib/errors';
import { runCommand } from '../platform/command';
import { forgeSettings } from '../forge/settings';
import { validationItem, type AnvilRunRecord, type AnvilTaskValidator, type ValidationItem } from '../anvil/validator';
import { toRecordDto } from './dataset';
import { loadProject } from './projects';
import type { AuditInput } from '../platform/audit';
import { revalidateTask, reworkForValidation } from '../tasks/revalidation';
import type { TaskCheck } from '@praxis/shared';
import { taskCheckReport, type TaskCheckReport } from '../tasks/task-integrity';
import { mapRecordPolicies, policyIdMapFor, POLICY_ID_UNMAPPED } from '../anvil/policy-id-map';
import { rlgymTemplateRef } from '../anvil/rlgym-export';

const Params = z.object({ id: z.string().uuid() });
const ACCESS = ['ADMIN', 'PM'] as const;
const today = () => new Date().toISOString().slice(0, 10);
const titleOf = (r: ApprovedTaskRecord) => String((r.output as { header?: { title?: unknown } } | null)?.header?.title ?? '') || `Task ${r.taskInstanceId.slice(0, 8)}`;

/**
 * The project's approved tasks as they stand: a corrected record is replaced by its correction. D18: a task sent back
 * to Rework after approval keeps its earlier record (append-only) but is not exported until it is approved again, and
 * then only its latest record is.
 */
async function currentRecords(tx: Db | Tx, clientId: string, projectId: string) {
  const rows = await tx.approvedTaskRecord.findMany({ where: { clientId, projectId }, orderBy: { seq: 'asc' } });
  const superseded = new Set(rows.map((r) => r.supersedesId).filter(Boolean));
  const accepted = new Set((await tx.taskInstance.findMany({ where: { clientId, projectId, id: { in: [...new Set(rows.map((r) => r.taskInstanceId))] }, status: 'ACCEPTED' }, select: { id: true } })).map((t) => t.id));
  const latest = new Map<string, string>();
  for (const r of rows) if (!superseded.has(r.id)) latest.set(r.taskInstanceId, r.id);
  return rows.filter((r) => !superseded.has(r.id) && accepted.has(r.taskInstanceId) && latest.get(r.taskInstanceId) === r.id);
}

/**
 * D18: before an export, every approved task is re-checked (submit checks and export package checks) on its approved
 * content. A task that fails goes back to Rework; its approved record stays. Returns the tasks sent back.
 */
async function revalidateForExport(tx: Tx, actorId: string, records: ApprovedTaskRecord[], audit: (i: AuditInput) => Promise<void>) {
  const tasks = await tx.taskInstance.findMany({ where: { id: { in: records.map((r) => r.taskInstanceId) } }, include: { project: { include: { template: true } }, submissions: { orderBy: { version: 'desc' }, take: 1, select: { version: true } } } });
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const sent: { recordId: string; taskId: string; title: string; checks: TaskCheck[] }[] = [];
  for (const r of records) {
    const t = byId.get(r.taskInstanceId);
    if (!t || t.status !== 'ACCEPTED') continue;
    const rv = await revalidateTask(tx, t, r.output, r);
    if (!rv.failing.length) continue;
    await reworkForValidation(tx, t, { trigger: 'export', actorId, byUser: true, version: t.submissions[0]?.version ?? 1, checks: rv.checks, failing: rv.failing, recordId: r.id }, audit);
    sent.push({ recordId: r.id, taskId: t.id, title: titleOf(r), checks: rv.failing });
  }
  return sent;
}

/**
 * MVP1 new flow (owner, 15 Nov 2026): the project's tasks are its coverage slots; a slot is approved when it has a
 * current approved record or an ACCEPTED task. A rejected task does not count: its slot still needs an approved task.
 */
async function allTasks(tx: Db | Tx, clientId: string, projectId: string, records: ApprovedTaskRecord[]) {
  const slots = await tx.coverageSlot.findMany({ where: { clientId, projectId }, select: { id: true } });
  const accepted = await tx.taskInstance.findMany({ where: { clientId, projectId, status: 'ACCEPTED', slotId: { not: null } }, select: { slotId: true } });
  const approved = new Set([...records.map((r) => r.slotId), ...accepted.map((t) => t.slotId)]);
  return { totalTasks: slots.length, approvedTasks: slots.filter((s) => approved.has(s.id)).length };
}

async function eligibility(tx: Db | Tx, clientId: string, p: { id: string; status: string; distinctTarget: number | null; endDate: Date | null; template: { studioRelease: unknown } }) {
  if (p.template.studioRelease) return { records: [], canValidate: false, canExport: false, reason: 'Use Studio validation and the RL Gym pull on the Benchmark tab.' };
  const records = await currentRecords(tx, clientId, p.id);
  const newFlow = (await forgeSettings(tx, clientId)).newFlow;
  return { records, ...exportEligibility({ status: p.status, approvedTasks: records.length, distinctTarget: p.distinctTarget, endDate: p.endDate?.toISOString().slice(0, 10) ?? null, today: today(), ...(newFlow ? { allTasks: await allTasks(tx, clientId, p.id, records) } : {}) }) };
}

const counts = (results: TaskValidationResult[]) => ({ valid: results.filter((r) => r.status === 'valid').length, needsFix: results.filter((r) => r.status === 'needs_fix').length, notValidated: results.filter((r) => r.status === 'not_validated').length });

function runDto(r: { id: string; projectId: string; kind: string; validator: string; validatorVersion: string; results: unknown; requestedById: string; createdAt: Date; fileKey: string | null; anvil?: unknown }): ValidationRunDto {
  const results = z.array(TaskValidationResult).parse(r.results);
  return { id: r.id, projectId: r.projectId, kind: r.kind as 'VALIDATE' | 'EXPORT', validator: r.validator, validatorVersion: r.validatorVersion, results, counts: counts(results), requestedById: r.requestedById, createdAt: r.createdAt.toISOString(), downloadPath: r.fileKey ? `/projects/${r.projectId}/exports/${r.id}/download` : null, anvil: anvilRunDto(r.anvil) };
}

/** Validates the records (and, on export, lets Anvil resolve them); a validator failure marks them not validated. */
async function validate(tx: Db | Tx, validator: AnvilTaskValidator, records: ApprovedTaskRecord[], projectId: string, resolve = false): Promise<{ items: ValidationItem[]; results: TaskValidationResult[]; anvil?: AnvilRunRecord; zips?: Map<number, Buffer>; reports: Map<string, TaskCheckReport> }> {
  const tasks = await tx.taskInstance.findMany({ where: { id: { in: records.map((r) => r.taskInstanceId) } }, select: { id: true, checks: true } });
  const blockers = new Map(tasks.map((t) => [t.id, ((t.checks as { export?: { blockers?: { code: string; path: string; message: string }[] } } | null)?.export?.blockers ?? [])]));
  const templates = new Map((await tx.template.findMany({ where: { id: { in: [...new Set(records.map((r) => r.templateId))] } } })).map((t) => [t.id, t]));
  const items = records.map((r) => validationItem(r, titleOf(r), blockers.get(r.taskInstanceId) ?? [], templates.get(r.templateId)));
  let out: { items: ValidationItem[]; results: TaskValidationResult[]; anvil?: AnvilRunRecord; zips?: Map<number, Buffer> };
  try {
    if (validator.run) out = { items, ...(await validator.run(items, { projectId, templates }, { resolve })) };
    else out = { items, results: await validator.validate(items, { projectId, templates }) };
  } catch (e) {
    const message = `The validator did not answer: ${e instanceof Error ? e.message : String(e)}`;
    out = { items, results: items.map((i) => ({ recordId: i.record.id, taskId: i.taskId, title: i.title, status: 'not_validated' as const, issues: [{ code: 'VALIDATOR_UNAVAILABLE', path: null, message, owner: 'rlgym' as const, retryHelps: true, severity: 'blocking' as const }] })) };
  }
  // E-007 phase 2: ADI Forge's own checks on each approved record (the frozen snapshot), added to the validator's verdict.
  const reports = await recordReports(tx, records);
  // D-056: S4 citations the environment would not find by policy.read (no reviewed mapping): flagged, never blocking.
  const unmapped = await unmappedPolicies(tx, records, templates);
  out.results = out.results.map((r) => {
    const rep = reports.get(r.recordId);
    const ids = unmapped.get(r.recordId) ?? [];
    if (!rep?.problems.length && !ids.length) return r;
    const issues = [...r.issues, ...(rep?.problems ?? []).map((p) => ({ code: p.code, path: p.field, message: p.message, section: p.section, owner: p.owner, retryHelps: p.retryHelps, severity: p.severity })), ...ids.map((u) => ({ code: POLICY_ID_UNMAPPED, path: `S4 policy ${u.ruleId.slice(0, 8)}`, message: u.message, section: 'S4', owner: 'authoring' as const, retryHelps: false, severity: 'warning' as const }))];
    const status = r.status === 'valid' && rep?.status === 'fail' ? ('needs_fix' as const) : r.status;
    return { ...r, status, issues };
  });
  return { ...out, reports };
}

/** D-056: per record, the S4 citations with no reviewed mapping to the environment's policy ids for its Studio release. */
async function unmappedPolicies(tx: Db | Tx, records: ApprovedTaskRecord[], templates: Map<string, Template>) {
  const refs = new Map<string, { id: string; version: number } | null>();
  for (const [id, t] of templates) refs.set(id, await rlgymTemplateRef(tx, t));
  return new Map(records.map((r) => [r.id, mapRecordPolicies(r, policyIdMapFor(refs.get(r.templateId) ?? null)).unmapped]));
}

/** The task check report of each approved record, on the record's own content. */
export async function recordReports(tx: Db | Tx, records: ApprovedTaskRecord[]): Promise<Map<string, TaskCheckReport>> {
  const tasks = await tx.taskInstance.findMany({ where: { id: { in: records.map((r) => r.taskInstanceId) } }, include: { project: { include: { template: true } } } });
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const out = new Map<string, TaskCheckReport>();
  for (const r of records) {
    const t = byId.get(r.taskInstanceId);
    if (!t || t.taskType !== 'AUTHORING') continue;
    // The record is checked against its own template version; a project moved to another version is reported as stale.
    const template = (await tx.template.findUnique({ where: { id: r.templateId } })) ?? t.project.template;
    out.set(r.id, await taskCheckReport(tx, { id: t.id, clientId: t.clientId, input: r.input, benchmark: t.benchmark, project: { templateId: t.project.templateId, template } }, r.output, r));
  }
  return out;
}

/**
 * Project export with Anvil validation (owner, 12 Nov 2026). The owning PM or an Admin validates one or more approved
 * tasks at any time, and exports every approved task once the project is complete (required tasks approved, marked complete or
 * its end date reached). With the MVP1 new flow on, export opens only when every task of the project is approved. Each run is kept append-only with the validator's verdict per task.
 */
export const projectExportRoutes: FastifyPluginAsyncZod<{ db: Db; storage: ObjectStorage; validator: AnvilTaskValidator }> = async (app, { db, storage, validator }) => {
  app.get('/projects/:id/export', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Params, response: { 200: ProjectExportStateDto } } }, async (req) => {
    const p = await loadProject(db, req.params.id, req.actor!);
    const e = await eligibility(db, req.actor!.clientId, p);
    const runs = await db.projectValidationRun.findMany({ where: { projectId: p.id, clientId: req.actor!.clientId }, orderBy: { createdAt: 'desc' }, take: 10 });
    return {
      canValidate: e.canValidate,
      canExport: e.canExport,
      reason: e.reason,
      validator: { name: validator.name, version: validator.version, isAnvil: validator.name === 'anvil' },
      tasks: e.records.map((r) => ({ recordId: r.id, taskId: r.taskInstanceId, title: titleOf(r), approvedAt: r.reviewDecisionAt.toISOString() })),
      runs: runs.map(runDto),
    };
  });

  app.post('/projects/:id/validate', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Params, body: ValidateRequest, response: { 201: ValidationRunDto } } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await loadProject(tx, req.params.id, actor);
      const e = await eligibility(tx, actor.clientId, p);
      if (!e.canValidate) throw new AppError(409, 'NOT_VALIDATABLE', e.reason ?? 'Nothing to validate.');
      const records = e.records.filter((r) => req.body.recordIds.includes(r.id));
      if (records.length !== req.body.recordIds.length) throw notFound('Approved task not found in this project');
      const { results, anvil } = await validate(tx, validator, records, p.id);
      const run = await tx.projectValidationRun.create({ data: { clientId: actor.clientId, projectId: p.id, kind: 'VALIDATE', validator: validator.name, validatorVersion: validator.version, recordIds: records.map((r) => r.id), results, ...(anvil ? { anvil: anvil as unknown as Prisma.InputJsonValue } : {}), requestedById: actor.userId } });
      await audit({ entityType: 'Project', entityId: p.id, action: 'project.validated', after: { runId: run.id, validator: validator.name, ...counts(results), ...(anvil ? { anvilBatchId: anvil.batchId, packages: anvil.parts.map((x) => x.packageSha256) } : {}) } });
      return { status: 201, body: runDto(run) };
    });
    return reply;
  });

  app.post('/projects/:id/exports', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Params, body: z.object({}).strict(), response: { 201: ValidationRunDto } } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await loadProject(tx, req.params.id, actor);
      const e = await eligibility(tx, actor.clientId, p);
      if (!e.canExport) throw new AppError(409, 'NOT_EXPORTABLE', e.reason ?? 'The project cannot be exported yet.');
      // D18: re-check every approved task first; any that fail go back to Rework and nothing is exported.
      const sent = await revalidateForExport(tx, actor.userId, e.records, audit);
      if (sent.length) {
        await audit({ entityType: 'Project', entityId: p.id, action: 'project.export_blocked', after: { reworked: sent.map((x) => ({ taskId: x.taskId, recordId: x.recordId, failingChecks: x.checks.map((c) => c.id) })) } });
        const problems = sent.flatMap((x) => x.checks.map((c) => `${x.title} · ${c.section}: ${c.message}`));
        return { status: 422, body: { error: 'EXPORT_BLOCKED_REWORK', message: `Export blocked: ${sent.length} approved task${sent.length === 1 ? '' : 's'} now fail${sent.length === 1 ? 's' : ''} validation and went back to the author for rework. Export again once ${sent.length === 1 ? 'it is' : 'they are'} approved.`, details: { tasks: sent, problems } } as unknown as ValidationRunDto };
      }
      const { items, results, anvil, zips } = await validate(tx, validator, e.records, p.id, true);
      const byRecord = new Map(results.map((r) => [r.recordId, r]));
      // One line per approved task: the dataset record, its Anvil export envelope (when it has one) and the verdict.
      const file = items.map((i) => JSON.stringify({ record: toRecordDto(i.record), exportContract: i.exportContract, anvilExport: i.envelope, validation: byRecord.get(i.record.id) ?? null })).join('\n') + '\n';
      const id = crypto.randomUUID();
      const key = `exports/${actor.clientId}/${p.id}/${id}.ndjson`;
      await storage.put(key, Buffer.from(file, 'utf8'), 'application/x-ndjson');
      // The generic packages sent to Anvil are kept with the run (private storage, same access as the export file).
      const kept = anvil ? { ...anvil, parts: await Promise.all(anvil.parts.map(async (part) => {
        const zip = zips?.get(part.partIndex);
        if (!zip) return part;
        const zipKey = `exports/${actor.clientId}/${p.id}/${id}-anvil-p${part.partIndex}.zip`;
        await storage.put(zipKey, zip, 'application/zip');
        return { ...part, zipKey };
      })) } : null;
      const run = await tx.projectValidationRun.create({ data: { id, clientId: actor.clientId, projectId: p.id, kind: 'EXPORT', validator: validator.name, validatorVersion: validator.version, recordIds: items.map((i) => i.record.id), results, fileKey: key, fileSha256: sha256(file), ...(kept ? { anvil: kept as unknown as Prisma.InputJsonValue } : {}), requestedById: actor.userId } });
      await audit({ entityType: 'Project', entityId: p.id, action: 'project.exported', after: { runId: run.id, tasks: items.length, validator: validator.name, fileSha256: run.fileSha256, ...counts(results), ...(kept ? { anvilBatchId: kept.batchId, packages: kept.parts.map((x) => ({ sha256: x.packageSha256, resolve: x.resolve?.status ?? null })) } : {}) } });
      return { status: 201, body: runDto(run) };
    });
    return reply;
  });

  // E-007 phase 2: the task check report as JSON (the same checks Validate, approval and Export run).
  app.get('/projects/:id/tasks/:taskId/check-report', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Params.extend({ taskId: z.string().uuid() }) } }, async (req) => {
    const p = await loadProject(db, req.params.id, req.actor!);
    const t = await db.taskInstance.findFirst({ where: { id: req.params.taskId, projectId: p.id, clientId: req.actor!.clientId }, include: { project: { include: { template: true } } } });
    if (!t) throw notFound('Task not found');
    const record = (await currentRecords(db, req.actor!.clientId, p.id)).find((r) => r.taskInstanceId === t.id) ?? null;
    if (record) return (await recordReports(db, [record])).get(record.id) ?? null;
    return taskCheckReport(db, { id: t.id, clientId: t.clientId, input: t.input, benchmark: t.benchmark, project: { templateId: t.project.templateId, template: t.project.template } }, t.output);
  });

  app.get('/projects/:id/exports/:runId/download', { config: { access: ACCESS }, schema: { tags: ['projects'], params: Params.extend({ runId: z.string().uuid() }) } }, async (req, reply) => {
    const p = await loadProject(db, req.params.id, req.actor!);
    const run = await db.projectValidationRun.findFirst({ where: { id: req.params.runId, projectId: p.id, clientId: req.actor!.clientId, kind: 'EXPORT' } });
    if (!run?.fileKey) throw notFound('Export not found');
    const body = await storage.get(run.fileKey);
    if (sha256(body.toString('utf8')) !== run.fileSha256) throw new AppError(409, 'EXPORT_INTEGRITY', 'The stored export does not match its recorded hash.');
    return reply.header('content-type', 'application/x-ndjson').header('content-disposition', `attachment; filename="praxis-project-${p.id}-export-${run.id}.ndjson"`).header('x-praxis-export-sha256', run.fileSha256!).send(body);
  });
};
