import { createHash } from 'node:crypto';
import { appliesV2, emptyTaskOutputV2, parseCaseKeys, runCaseCount, storedCaseKeysOf, taskProblemsV2, taskSectionsOf, withJobCases, type JobCasesView, type StoredCaseKeys, type TemplateProfileV2, type V2CheckOptions } from '@praxis/shared';
import type { Prisma } from '@prisma/client';
import type { Actor } from '../auth/actor';
import type { Db, Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { formV2Of } from '../projects/setup';
import { taskContextV2 } from '../projects/task-context';

/**
 * D-194 (owner, 2 Dec 2026: "a task is the job and the cases are the queue"). An Admin loads a job task's case keys
 * (keys-grader.json: the rule-computed answers, one row per case). They are stored on the task, server-side, and the
 * server builds the task's Cases list from them wherever the task is checked or approved; the SME's screen and the agent
 * never get them, and they never go to Studio.
 */

type Audit = (i: AuditInput) => Promise<void>;

/** Keys load onto a task that is not yet submitted (send a submitted one back first). */
export const KEYS_EDITABLE = ['CREATED', 'ASSIGNED', 'IN_PROGRESS', 'REWORK'];
/** Problems listed back to the Admin at most (the count says how many more). */
const MAX_LISTED = 50;

/** The task's case keys, read by id (null: not a job task). */
export async function caseKeysOf(db: Db | Tx, taskId: string): Promise<StoredCaseKeys | null> {
  const row = await db.taskInstance.findUnique({ where: { id: taskId }, select: { caseKeys: true } });
  return storedCaseKeysOf(row?.caseKeys);
}

/** How the server checks a task: a job's output with its cases in it, and the job's check options. */
export function jobView<T>(form: TemplateProfileV2, output: T, keys: StoredCaseKeys | null): { output: T; opts: V2CheckOptions } {
  return keys ? { output: withJobCases(form, output, keys), opts: { job: { count: keys.rows.length } } } : { output, opts: {} };
}

/** What the SME's screen learns of a job: how many cases the agent runs, never a value. Null for a task with a fixed case. */
export const jobCasesView = (keys: StoredCaseKeys | null): JobCasesView | null => (keys ? { count: runCaseCount(keys) } : null);

/** The PM's and Admin's summary of a task's keys (no row values): the file, the dataset, the counts. */
export function caseKeysSummary(keys: StoredCaseKeys | null) {
  if (!keys) return null;
  const decisions: Record<string, number> = {};
  for (const r of keys.rows) decisions[r.decision] = (decisions[r.decision] ?? 0) + 1;
  return { fileName: keys.fileName, sha256: keys.sha256, loadedAt: keys.loadedAt, loadedById: keys.loadedById, dataset: keys.dataset, count: keys.rows.length, samples: keys.rows.filter((r) => r.sample).length, held: keys.rows.length - runCaseCount(keys), decisions };
}

const refuse = (message: string, problems: string[]) => new AppError(422, 'CASE_KEYS_INVALID', message, { problems: problems.slice(0, MAX_LISTED), more: Math.max(0, problems.length - MAX_LISTED) });

/**
 * Loads a keys file onto a job task (Admin only; the route says so). Nothing is half-loaded: every row must be a case of
 * the project's dataset (its bound version, the bank's when the project has one confirmed profile) with a decision the
 * template allows, critical controls of the rubric, and the outputs its criterion checks compare (the same checks the
 * task's approval runs). The same file again changes nothing; a new file replaces the keys.
 */
export async function loadCaseKeys(tx: Tx, actor: Actor, projectId: string, taskId: string, body: { fileName: string; content: string }, audit: Audit) {
  await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${taskId}::uuid FOR UPDATE`;
  const t = await tx.taskInstance.findFirst({ where: { id: taskId, projectId, clientId: actor.clientId }, include: { project: { include: { template: true } } } });
  if (!t) throw notFound('Task not found');
  const form = t.taskType === 'AUTHORING' ? await formV2Of(tx, t.project.template) : null;
  const casesKey = form ? taskSectionsOf(form).find((s) => s.kind === 'cases')?.key : undefined;
  if (!form || !casesKey) throw new AppError(409, 'NOT_A_JOB_TEMPLATE', 'Case keys load only onto a task whose template has a Cases section (sections by kind).');
  if (!KEYS_EDITABLE.includes(t.status)) throw new AppError(409, 'TASK_NOT_EDITABLE', `This task is ${t.status.toLowerCase().replace(/_/g, ' ')}; case keys load only before it is submitted. Send it back first.`);
  const sha = createHash('sha256').update(body.content, 'utf8').digest('hex');
  const prev = storedCaseKeysOf(t.caseKeys);
  if (prev?.sha256 === sha) {
    await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.case_keys_unchanged', after: { projectId, fileName: body.fileName, sha256: sha, cases: prev.rows.length } });
    return { ...caseKeysSummary(prev)!, unchanged: true, extraFields: [] as string[] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(body.content);
  } catch {
    throw refuse('The file is not JSON; nothing was loaded.', ['The file is not JSON.']);
  }
  const parsed = parseCaseKeys(raw);
  if (parsed.problems.length) throw refuse(`The keys file has ${parsed.problems.length} problem${parsed.problems.length === 1 ? '' : 's'}; nothing was loaded.`, parsed.problems);
  const ctx = await taskContextV2(tx, t.clientId, t.project, form);
  if (!ctx.dataset) throw new AppError(409, 'NO_DATASET', 'The project has no dataset bound yet. Bind it in Setup, then load the case keys.');
  const keys: StoredCaseKeys = { version: 1, fileName: body.fileName, sha256: sha, loadedAt: new Date().toISOString(), loadedById: actor.userId, dataset: { alias: ctx.dataset.alias, version: ctx.dataset.version }, rows: parsed.rows };
  const problems: string[] = [];
  // The bank's cases only, when the project has one confirmed profile (the card and the fixture picker say the same).
  const bound = ctx.dataset.versions.find((v) => v.version === ctx.dataset!.version);
  const entity = ctx.profiles.length === 1 ? ctx.profiles[0]!.entity : null;
  if (bound && entity) for (const r of keys.rows) if (bound.caseEntities[r.caseId] && bound.caseEntities[r.caseId] !== entity) problems.push(`${r.caseId}: the case belongs to ${bound.caseEntities[r.caseId]}, but the project’s bank is ${entity}.`);
  // The checks the task's approval runs on its cases (fixture in the dataset, fingerprint, decision, controls, outputs).
  const base = appliesV2(form, t.output) ? t.output : emptyTaskOutputV2(form);
  for (const p of taskProblemsV2(form, withJobCases(form, base, keys), ctx, { stage: 'approval' })) if (p.section === casesKey) problems.push(p.message);
  if (problems.length) throw refuse(`${problems.length} case key problem${problems.length === 1 ? '' : 's'}; nothing was loaded.`, problems);
  await tx.taskInstance.update({ where: { id: t.id }, data: { caseKeys: keys as unknown as Prisma.InputJsonValue } });
  const summary = caseKeysSummary(keys)!;
  await audit({
    entityType: 'TaskInstance',
    entityId: t.id,
    action: 'task.case_keys_loaded',
    ...(prev ? { before: { fileName: prev.fileName, sha256: prev.sha256, cases: prev.rows.length } } : {}),
    after: { projectId, fileName: keys.fileName, sha256: sha, cases: summary.count, samples: summary.samples, held: summary.held, dataset: keys.dataset, extraFields: parsed.extraFields },
  });
  return { ...summary, unchanged: false, extraFields: parsed.extraFields };
}
