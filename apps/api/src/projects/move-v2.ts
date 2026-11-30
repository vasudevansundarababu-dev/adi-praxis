import { appliesV2, taskProblemsV2, taskTitleV2, type ProfileSectionV2, type TemplateProfileV2 } from '@praxis/shared';
import type { Prisma } from '@prisma/client';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { latestApprovedRecord, sendBackApproved } from '../tasks/send-back';
import { formV2Of } from './setup';
import { taskContextV2 } from './task-context';

/**
 * E-021 §3.5 "Move to the newer version" (per project, PM or Admin): a project on a v2 template moves to the newer
 * published version of the same template, and content moves by section key and kind:
 * - a section with the same key and kind keeps its content (checked again if its fields changed);
 * - a new section starts empty (project level: readiness waits for it; task level: Submit waits for it);
 * - a removed section's content is kept read-only in the task's history (`output.retired`).
 * Tasks:
 * - drafts are carried into the new form;
 * - an approved task is carried into the new form and goes back for approval (a person approves the carried revision;
 *   an earlier approval is never extended), or, when it can't pass the new version's checks without its author, it goes
 *   back to its author with the reasons. Its approved record is kept either way; exports never change.
 * The move waits while tasks are in review. No code is needed for a new template or a changed layout.
 */
export type SectionChangeKind = 'unchanged' | 'changed' | 'new' | 'removed';
export interface SectionChange {
  key: string;
  title: string;
  kind: string;
  level: string;
  change: SectionChangeKind;
  effect: string;
}

const signature = (s: ProfileSectionV2) => JSON.stringify(s.fields.map((f) => [f.key, f.type, f.required ?? false, (f.options ?? []).map((o) => o.value)]));
const same = (a: ProfileSectionV2, b: ProfileSectionV2) => a.key === b.key && a.kind === b.kind && a.level === b.level;

const EFFECT: Record<string, Record<SectionChangeKind, string>> = {
  project: { unchanged: 'Content and confirmations carried forward', changed: 'Content carried forward and checked again against the new fields', new: 'Starts empty; project readiness waits for it', removed: 'Kept read-only in the history' },
  task: { unchanged: 'Carried into every task', changed: 'Carried into every task; checked again', new: 'Starts empty in every task; Submit waits for it', removed: 'Kept read-only in each task’s history' },
  template: { unchanged: 'Set by the designer', changed: 'Set by the designer (changed)', new: 'Set by the designer (new)', removed: 'No longer in the template' },
};

/** What changes between two versions of a v2 form, section by section. Pure. */
export function compareForms(from: TemplateProfileV2, to: TemplateProfileV2): SectionChange[] {
  const out: SectionChange[] = [];
  for (const s of to.sections) {
    const old = from.sections.find((x) => same(x, s));
    const change: SectionChangeKind = !old ? 'new' : signature(old) === signature(s) ? 'unchanged' : 'changed';
    out.push({ key: s.key, title: s.title, kind: s.kind, level: s.level, change, effect: EFFECT[s.level]![change] });
  }
  for (const s of from.sections) if (!to.sections.some((x) => same(x, s))) out.push({ key: s.key, title: s.title, kind: s.kind, level: s.level, change: 'removed', effect: EFFECT[s.level]!.removed });
  return out;
}

/** A task's output carried into the new form by section key and kind (its pins dropped: they belong to an approval). Pure. */
export function carryOutput(from: TemplateProfileV2, to: TemplateProfileV2, output: Record<string, unknown>): Record<string, unknown> {
  const { pins: _pins, ...rest } = output;
  void _pins;
  const sections = (rest.sections ?? {}) as Record<string, Record<string, unknown>>;
  const retired = { ...((rest.retired ?? {}) as Record<string, unknown>) };
  const next: Record<string, Record<string, unknown>> = {};
  for (const s of to.sections.filter((x) => x.level === 'task')) {
    const old = from.sections.find((x) => same(x, s));
    next[s.key] = old && sections[s.key] ? sections[s.key]! : {};
  }
  for (const s of from.sections.filter((x) => x.level === 'task')) if (!to.sections.some((x) => same(x, s)) && sections[s.key] && Object.keys(sections[s.key]!).length) retired[s.key] = { fromProfile: from.profileId, fromVersion: from.version, title: s.title, kind: s.kind, content: sections[s.key] };
  return { ...rest, profile: { id: to.profileId, version: to.version, model: 'v2' }, sections: next, ...(Object.keys(retired).length ? { retired } : {}) };
}

const DRAFT_STATUSES = ['CREATED', 'ASSIGNED', 'IN_PROGRESS', 'REWORK'] as const;

async function successorOf(db: Db | Tx, project: { clientId: string; templateId: string }) {
  const current = await db.template.findUniqueOrThrow({ where: { id: project.templateId } });
  const from = await formV2Of(db, current);
  if (!from) return null;
  const candidates = await db.template.findMany({ where: { clientId: project.clientId, lineageId: current.lineageId, status: 'PUBLISHED', version: { gt: current.version } }, orderBy: { version: 'desc' } });
  for (const c of candidates) {
    const to = await formV2Of(db, c);
    if (to) return { current, from, successor: c, to };
  }
  return { current, from, successor: null, to: null };
}

/** What happens to each approved task: back for approval, or back to its author (with the reasons). */
async function approvedPlan(db: Db | Tx, project: { id: string; clientId: string }, from: TemplateProfileV2, to: TemplateProfileV2, toTemplateId: string) {
  const tasks = await db.taskInstance.findMany({ where: { projectId: project.id, status: 'ACCEPTED' }, select: { id: true, clientId: true, status: true, revision: true, slotId: true, input: true, checks: true } });
  const ctx = { ...(await taskContextV2(db, project.clientId, { id: project.id, templateId: toTemplateId }, to)), ready: true };
  const plan: { taskId: string; title: string; recordId: string; outcome: 'resubmitted' | 'sent_back' | 'kept'; problems: string[]; carried: Record<string, unknown> | null; task: (typeof tasks)[number] }[] = [];
  for (const t of tasks) {
    const latest = await latestApprovedRecord(db, t.id);
    if (!latest.ok) continue;
    const output = latest.record.output as Record<string, unknown>;
    const title = taskTitleV2(from, output) || t.id;
    if (!appliesV2(from, output)) {
      plan.push({ taskId: t.id, title, recordId: latest.record.id, outcome: 'kept', problems: ['Written in an earlier form; it stays as it is.'], carried: null, task: t });
      continue;
    }
    const carried = carryOutput(from, to, output);
    const problems = taskProblemsV2(to, carried, ctx, { stage: 'approval' }).filter((p) => p.owner === 'author').map((p) => `${p.section}: ${p.message}`);
    plan.push({ taskId: t.id, title, recordId: latest.record.id, outcome: problems.length ? 'sent_back' : 'resubmitted', problems, carried, task: t });
  }
  return plan;
}

/** The newer published version of the project's template that has a v2 form, and what moving to it would do. */
export async function moveStateV2(db: Db | Tx, project: { id: string; clientId: string; templateId: string }) {
  const s = await successorOf(db, project);
  if (!s) return null;
  const counts = await db.taskInstance.groupBy({ by: ['status'], where: { projectId: project.id }, _count: true });
  const count = (statuses: readonly string[]) => counts.filter((t) => statuses.includes(t.status)).reduce((n, t) => n + t._count, 0);
  const inReview = count(['SUBMITTED']);
  const plan = s.successor && s.to ? await approvedPlan(db, project, s.from, s.to, s.successor.id) : [];
  return {
    current: { templateId: s.current.id, version: s.current.version, profileId: s.from.profileId, name: s.current.workflowName },
    successor: s.successor && s.to ? { templateId: s.successor.id, version: s.successor.version, profileId: s.to.profileId, publishedAt: s.successor.publishedAt?.toISOString() ?? null } : null,
    changes: s.to ? compareForms(s.from, s.to) : [],
    drafts: count(DRAFT_STATUSES),
    approved: plan.map((p) => ({ taskId: p.taskId, title: p.title, outcome: p.outcome, problems: p.problems })),
    blocking: inReview ? [`${inReview} task${inReview === 1 ? ' is' : 's are'} waiting for review; finish the reviews first, so no task is reviewed against a form it wasn’t written in.`] : [],
  };
}

export async function moveProjectV2(tx: Tx, project: { id: string; clientId: string; templateId: string; reviewRoute?: string }, toTemplateId: string, actorId: string, audit: (a: AuditInput) => Promise<void>) {
  const state = await moveStateV2(tx, project);
  if (!state) throw new AppError(409, 'NOT_A_SECTIONS_TEMPLATE', 'This project’s template has the fixed S1–S8 form; use the Admin’s move on the Dashboard.');
  if (!state.successor || state.successor.templateId !== toTemplateId) throw new AppError(409, 'NO_NEWER_VERSION', 'That is not the newer published version of this project’s template.');
  if (state.blocking.length) throw new AppError(409, 'MOVE_BLOCKED', state.blocking.join(' '));
  const fromT = await tx.template.findUniqueOrThrow({ where: { id: project.templateId } });
  const toT = await tx.template.findUniqueOrThrow({ where: { id: toTemplateId } });
  const from = (await formV2Of(tx, fromT))!;
  const to = (await formV2Of(tx, toT))!;
  const plan = await approvedPlan(tx, project, from, to, toT.id);
  const reviewRoute = (await tx.project.findUniqueOrThrow({ where: { id: project.id }, select: { reviewRoute: true } })).reviewRoute;

  const { count } = await tx.project.updateMany({ where: { id: project.id, templateId: fromT.id }, data: { templateId: toT.id, templateVersion: toT.version } });
  if (!count) throw new AppError(409, 'STALE_PROJECT', 'The project changed while it was being moved. Reload and try again.');

  // Drafts: carried into the new form; an open editor reloads (the revision moves on).
  const drafts = await tx.taskInstance.findMany({ where: { projectId: project.id, status: { in: [...DRAFT_STATUSES] } }, select: { id: true, output: true, revision: true } });
  let carried = 0;
  for (const t of drafts) {
    if (!appliesV2(from, t.output)) continue;
    // Only at the revision read here: an author's save in between is never overwritten (the move stops instead).
    const { count: moved } = await tx.taskInstance.updateMany({ where: { id: t.id, revision: t.revision, status: { in: [...DRAFT_STATUSES] } }, data: { output: carryOutput(from, to, t.output as Record<string, unknown>) as Prisma.InputJsonValue, revision: { increment: 1 } } });
    if (!moved) throw new AppError(409, 'STALE_REVISION', 'A task changed while the project was being moved (its author saved). Reload and move again; nothing was moved.');
    await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.carried_to_new_version', before: { revision: t.revision, profileId: from.profileId }, after: { revision: t.revision + 1, profileId: to.profileId, toTemplateId: toT.id, toVersion: toT.version } });
    carried++;
  }

  // Approved tasks: back for approval (a person approves the carried revision), or back to the author with the reasons.
  const now = new Date();
  let resubmitted = 0;
  let sentBack = 0;
  for (const p of plan) {
    if (p.outcome === 'kept' || !p.carried) continue;
    const t = p.task;
    const carriedForward = { schema: 'praxis.carried-forward.v2', fromRecordId: p.recordId, fromTemplate: { templateId: fromT.id, version: fromT.version, profileId: from.profileId }, toTemplate: { templateId: toT.id, version: toT.version, profileId: to.profileId }, movedBy: actorId, movedAt: now.toISOString(), note: 'Carried by section key and kind. The earlier approval is not extended: a person approves this revision.' };
    if (p.outcome === 'sent_back') {
      const updated = await tx.taskInstance.updateMany({ where: { id: t.id, status: 'ACCEPTED', revision: t.revision }, data: { output: p.carried as Prisma.InputJsonValue, input: { ...(t.input as Record<string, unknown>), carriedForward } as Prisma.InputJsonValue, revision: { increment: 1 } } });
      if (!updated.count) throw new AppError(409, 'STALE_REVISION', `${p.title} changed while the project was being moved. Reload and try again.`);
      await sendBackApproved(tx, { ...t, revision: t.revision + 1 }, { actorId, notes: `Version ${toT.version} of the template needs more in this task: ${p.problems.join(' · ')}`, source: 'template_move', audit, auditExtra: { toTemplateId: toT.id, toVersion: toT.version } });
      sentBack++;
      continue;
    }
    const updated = await tx.taskInstance.updateMany({ where: { id: t.id, status: 'ACCEPTED', revision: t.revision }, data: { status: 'SUBMITTED', output: p.carried as Prisma.InputJsonValue, input: { ...(t.input as Record<string, unknown>), carriedForward } as Prisma.InputJsonValue, revision: { increment: 1 }, reviewStage: reviewRoute === 'SME_EXPERT_PM' ? 'PM_APPROVAL' : null } });
    if (!updated.count) throw new AppError(409, 'STALE_REVISION', `${p.title} changed while the project was being moved. Reload and try again.`);
    if (t.slotId) await tx.coverageSlot.update({ where: { id: t.slotId }, data: { status: 'IN_PROGRESS' } });
    const last = await tx.taskSubmission.findFirst({ where: { taskInstanceId: t.id }, orderBy: { version: 'desc' } });
    await tx.taskSubmission.create({ data: { clientId: t.clientId, taskInstanceId: t.id, version: (last?.version ?? 0) + 1, output: p.carried as Prisma.InputJsonValue, checks: (t.checks ?? {}) as Prisma.InputJsonValue, ...(last?.policySnapshotId ? { policySnapshotId: last.policySnapshotId } : {}) } });
    await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.carried_forward', before: { status: 'ACCEPTED', recordId: p.recordId }, after: { status: 'SUBMITTED', toTemplateId: toT.id, toVersion: toT.version } });
    resubmitted++;
  }
  await audit({ entityType: 'Project', entityId: project.id, action: 'project.template_moved', before: { templateId: fromT.id, version: fromT.version, profileId: from.profileId }, after: { templateId: toT.id, version: toT.version, profileId: to.profileId, draftsCarried: carried, approvedResubmitted: resubmitted, approvedSentBack: sentBack, changes: state.changes.filter((c) => c.change !== 'unchanged').map((c) => `${c.level}:${c.key}:${c.change}`) } });
  return { ...state, carried, resubmitted, sentBack };
}
