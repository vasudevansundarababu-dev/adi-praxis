import { caseClockLocal, caseScriptOverridesOf, caseScriptV2Problems, sectionValue, storedCaseKeysOf, taskSectionsOf, taskTimeZoneOf, templateToolIds, type CaseScriptOverride, type CaseScriptV2, type StoredCaseKeys, type TaskCase, type TaskContextV2, type TemplateProfileV2 } from '@praxis/shared';
import { Prisma } from '@prisma/client';
import { jcsSha256 } from '../anvil/jcs';
import type { Actor } from '../auth/actor';
import type { Db, Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { formV2Of } from '../projects/setup';
import { taskContextV2 } from '../projects/task-context';
import { KEYS_EDITABLE } from './case-keys';

/**
 * D-198 (owner answer 5(a), 3 Dec 2026: scripts have one source, and a PM may override one task). The PM's view of a
 * task's case scripts: for each case its fixture, its clock, the dataset's script and the task's override; the dataset
 * version's load state, which the PM can load again. A PM or Admin sets an override (a whole case-script v2 object,
 * checked like Studio's import and against the template's tools) or clears it, before the task is submitted; each change
 * is audited, and the agent then gets the override in place of the dataset's script.
 */

type Audit = (i: AuditInput) => Promise<void>;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

type Fixture = { datasetAlias: string; datasetVersion: number; caseId: string };

/** The task's cases a script belongs to: a job's from its keys, an authored task's from its output. */
function taskCasesOf(form: TemplateProfileV2, output: unknown, keys: StoredCaseKeys | null): { caseId: string; fixture: Fixture | null }[] {
  if (keys) return keys.rows.map((r) => ({ caseId: r.caseId, fixture: { datasetAlias: keys.dataset.alias, datasetVersion: keys.dataset.version, caseId: r.caseId } }));
  const sec = taskSectionsOf(form).find((s) => s.kind === 'cases');
  const cases = sec ? sectionValue(output, sec.key).cases : undefined;
  return (Array.isArray(cases) ? cases : [])
    .filter(isObj)
    .map((c) => c as unknown as TaskCase)
    .filter((c) => typeof c.caseId === 'string' && c.caseId.trim())
    .map((c) => ({ caseId: c.caseId, fixture: c.baseFixture && typeof c.baseFixture.caseId === 'string' ? c.baseFixture : null }));
}

const versionOf = (ctx: TaskContextV2, f: Fixture | null) => (f && ctx.dataset && f.datasetAlias === ctx.dataset.alias ? ctx.dataset.versions.find((v) => v.version === f.datasetVersion) : undefined);

async function taskFor(db: Db | Tx, actor: Actor, projectId: string, taskId: string) {
  const t = await db.taskInstance.findFirst({ where: { id: taskId, projectId, clientId: actor.clientId }, include: { project: { include: { template: true } } } });
  if (!t) throw notFound('Task not found');
  const form = t.taskType === 'AUTHORING' ? await formV2Of(db, t.project.template) : null;
  return { t, form: form && taskSectionsOf(form).some((s) => s.kind === 'cases') ? form : null };
}

/** The PM's and Admin's view of a task's case scripts (scripts are not keys: no answer is in them). */
export async function caseScriptsPanel(db: Db, actor: Actor, projectId: string, taskId: string) {
  const { t, form } = await taskFor(db, actor, projectId, taskId);
  if (!form) return { applies: false, canEdit: false, versions: [], cases: [] };
  const ctx = await taskContextV2(db, t.clientId, t.project, form);
  const cases = taskCasesOf(form, t.output, storedCaseKeysOf(t.caseKeys));
  const overrides = caseScriptOverridesOf(t.caseScriptOverrides);
  const timeZone = taskTimeZoneOf(form, t.output, ctx);
  const used = new Map<number, NonNullable<ReturnType<typeof versionOf>>>();
  const rows = cases.map((c) => {
    const v = versionOf(ctx, c.fixture);
    if (v?.caseScripts) used.set(v.version, v);
    const entry = v?.caseScripts?.state === 'loaded' && c.fixture ? v.caseScripts.cases?.[c.fixture.caseId] : undefined;
    const o = overrides[c.caseId];
    return {
      caseId: c.caseId,
      fixture: c.fixture,
      timeLayer: !!v?.caseScripts,
      clockNow: entry?.clockNow ?? null,
      clockLocal: entry?.clockNow && timeZone ? caseClockLocal(entry.clockNow, timeZone) : null,
      datasetScript: entry?.script ?? null,
      override: o ? { script: o.script, sha256: o.sha256, at: o.at, byId: o.byId } : null,
    };
  });
  const versions = [...used.values()].map((v) => ({ alias: ctx.dataset!.alias, version: v.version, state: v.caseScripts!.state, note: v.caseScripts!.note ?? null, checkedAt: v.caseScripts!.checkedAt ?? null, cases: Object.keys(v.caseScripts!.cases ?? {}).length }));
  return { applies: rows.some((r) => r.timeLayer), canEdit: KEYS_EDITABLE.includes(t.status), timeZone, versions, cases: rows.filter((r) => r.timeLayer) };
}

/** Sets a PM's or Admin's script for one case of the task (the same script again changes nothing). */
export async function setCaseScriptOverride(tx: Tx, actor: Actor, projectId: string, taskId: string, caseId: string, script: unknown, audit: Audit) {
  await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${taskId}::uuid FOR UPDATE`;
  const { t, form } = await taskFor(tx, actor, projectId, taskId);
  if (!form) throw new AppError(409, 'NOT_A_CASES_TEMPLATE', 'Case scripts apply only to a task whose template has a Cases section.');
  if (!KEYS_EDITABLE.includes(t.status)) throw new AppError(409, 'TASK_NOT_EDITABLE', `This task is ${t.status.toLowerCase().replace(/_/g, ' ')}; a case’s script changes only before it is submitted. Send it back first.`);
  const ctx = await taskContextV2(tx, t.clientId, t.project, form);
  const c = taskCasesOf(form, t.output, storedCaseKeysOf(t.caseKeys)).find((x) => x.caseId === caseId);
  if (!c) throw notFound(`This task has no case ${caseId}`);
  const v = versionOf(ctx, c.fixture);
  if (!v?.caseScripts) throw new AppError(409, 'NO_CASE_SCRIPTS', `${caseId}’s dataset version has no case scripts; its scripted responses are edited on the task as before.`);
  if (v.caseScripts.state !== 'loaded') throw new AppError(409, 'CASE_SCRIPTS_NOT_LOADED', `The case scripts of ${ctx.dataset!.alias} version ${v.version} haven’t loaded from Studio yet; load them first.`);
  const problems = caseScriptV2Problems(script, { strict: true, tools: templateToolIds(form), refused: new Set((form.authority ?? []).map((a) => a.operationId)) });
  if (problems.length) throw new AppError(422, 'CASE_SCRIPT_INVALID', `The script has ${problems.length} problem${problems.length === 1 ? '' : 's'}; nothing was changed.`, { problems: problems.slice(0, 50) });
  const sha256 = jcsSha256(script);
  const overrides = caseScriptOverridesOf(t.caseScriptOverrides);
  const prev = overrides[caseId];
  if (prev?.sha256 === sha256) {
    // The same script again changes nothing; the request is still recorded (every command is).
    await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.case_script_override_unchanged', after: { projectId, caseId, sha256 } });
    return { caseId, sha256, unchanged: true };
  }
  const next: Record<string, CaseScriptOverride> = { ...overrides, [caseId]: { script: script as CaseScriptV2, sha256, byId: actor.userId, at: new Date().toISOString() } };
  await tx.taskInstance.update({ where: { id: t.id }, data: { caseScriptOverrides: next as unknown as Prisma.InputJsonValue } });
  const datasetSha = c.fixture ? (v.caseScripts.cases?.[c.fixture.caseId]?.scriptSha256 ?? null) : null;
  await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.case_script_overridden', before: { caseId, sha256: prev?.sha256 ?? null, dataset: datasetSha }, after: { projectId, caseId, sha256 } });
  return { caseId, sha256, unchanged: false };
}

/** Clears a case's override: the agent gets the dataset's script again. */
export async function clearCaseScriptOverride(tx: Tx, actor: Actor, projectId: string, taskId: string, caseId: string, audit: Audit) {
  await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${taskId}::uuid FOR UPDATE`;
  const { t } = await taskFor(tx, actor, projectId, taskId);
  if (!KEYS_EDITABLE.includes(t.status)) throw new AppError(409, 'TASK_NOT_EDITABLE', `This task is ${t.status.toLowerCase().replace(/_/g, ' ')}; a case’s script changes only before it is submitted. Send it back first.`);
  const overrides = caseScriptOverridesOf(t.caseScriptOverrides);
  const prev = overrides[caseId];
  if (!prev) {
    await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.case_script_override_unchanged', after: { projectId, caseId, cleared: false } });
    return { caseId, cleared: false };
  }
  const { [caseId]: _gone, ...rest } = overrides;
  await tx.taskInstance.update({ where: { id: t.id }, data: { caseScriptOverrides: Object.keys(rest).length ? (rest as unknown as Prisma.InputJsonValue) : Prisma.DbNull } });
  await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.case_script_override_cleared', before: { caseId, sha256: prev.sha256 }, after: { projectId, caseId } });
  return { caseId, cleared: true };
}
