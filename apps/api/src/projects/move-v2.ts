import { appliesV2, type ProfileSectionV2, type TemplateProfileV2 } from '@praxis/shared';
import type { Prisma } from '@prisma/client';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { formV2Of } from './setup';

/**
 * E-021 §3.5 "Move to the newer version" (per project, PM or Admin): a project on a v2 template moves to the newer
 * published version of the same template, and content moves by section key and kind:
 * - a section with the same key and kind keeps its content and confirmations (checked again if its fields changed);
 * - a new section starts empty (project level: readiness waits for it; task level: Submit waits for it);
 * - a removed section's content is kept read-only in each draft's history (`output.retired`); approved records and
 *   exports never change.
 * No code is needed for a new template or a changed layout; only a genuinely new kind is code.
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
  task: { unchanged: 'Carried into every draft task', changed: 'Carried into every draft task; drafts are checked again', new: 'Starts empty in every draft task; Submit waits for it', removed: 'Kept read-only in each draft’s history; approved tasks keep theirs' },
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

const DRAFT_STATUSES = ['CREATED', 'ASSIGNED', 'IN_PROGRESS', 'REWORK'] as const;

/** The newer published version of the project's template that has a v2 form, and what moving to it would do. */
export async function moveStateV2(db: Db | Tx, project: { id: string; clientId: string; templateId: string }) {
  const current = await db.template.findUniqueOrThrow({ where: { id: project.templateId } });
  const from = await formV2Of(db, current);
  if (!from) return null;
  const candidates = await db.template.findMany({ where: { clientId: project.clientId, lineageId: current.lineageId, status: 'PUBLISHED', version: { gt: current.version } }, orderBy: { version: 'desc' } });
  let successor: (typeof candidates)[number] | null = null;
  let to: TemplateProfileV2 | null = null;
  for (const c of candidates) {
    const f = await formV2Of(db, c);
    if (f) {
      successor = c;
      to = f;
      break;
    }
  }
  const tasks = await db.taskInstance.groupBy({ by: ['status'], where: { projectId: project.id }, _count: true });
  const count = (statuses: readonly string[]) => tasks.filter((t) => statuses.includes(t.status)).reduce((n, t) => n + t._count, 0);
  const inReview = count(['SUBMITTED']);
  return {
    current: { templateId: current.id, version: current.version, profileId: from.profileId, name: current.workflowName },
    successor: successor && to ? { templateId: successor.id, version: successor.version, profileId: to.profileId, publishedAt: successor.publishedAt?.toISOString() ?? null } : null,
    changes: successor && to ? compareForms(from, to) : [],
    drafts: count(DRAFT_STATUSES),
    approved: count(['ACCEPTED']),
    blocking: inReview ? [`${inReview} task${inReview === 1 ? ' is' : 's are'} waiting for review; finish the reviews first, so no task is reviewed against a form it wasn’t written in.`] : [],
  };
}

/** A draft's output carried into the new form by section key and kind. Pure. */
export function carryOutput(from: TemplateProfileV2, to: TemplateProfileV2, output: Record<string, unknown>): Record<string, unknown> {
  const sections = (output.sections ?? {}) as Record<string, Record<string, unknown>>;
  const retired = { ...((output.retired ?? {}) as Record<string, unknown>) };
  const next: Record<string, Record<string, unknown>> = {};
  for (const s of to.sections.filter((x) => x.level === 'task')) {
    const old = from.sections.find((x) => same(x, s));
    next[s.key] = old && sections[s.key] ? sections[s.key]! : {};
  }
  for (const s of from.sections.filter((x) => x.level === 'task')) if (!to.sections.some((x) => same(x, s)) && sections[s.key] && Object.keys(sections[s.key]!).length) retired[s.key] = { fromProfile: from.profileId, fromVersion: from.version, title: s.title, kind: s.kind, content: sections[s.key] };
  return { ...output, profile: { id: to.profileId, version: to.version, model: 'v2' }, sections: next, ...(Object.keys(retired).length ? { retired } : {}) };
}

export async function moveProjectV2(tx: Tx, project: { id: string; clientId: string; templateId: string }, toTemplateId: string, audit: (a: AuditInput) => Promise<void>) {
  const state = await moveStateV2(tx, project);
  if (!state) throw new AppError(409, 'NOT_A_SECTIONS_TEMPLATE', 'This project’s template has the fixed S1–S8 form; use the Admin’s move on the Dashboard.');
  if (!state.successor || state.successor.templateId !== toTemplateId) throw new AppError(409, 'NO_NEWER_VERSION', 'That is not the newer published version of this project’s template.');
  if (state.blocking.length) throw new AppError(409, 'MOVE_BLOCKED', state.blocking.join(' '));
  const fromT = await tx.template.findUniqueOrThrow({ where: { id: project.templateId } });
  const toT = await tx.template.findUniqueOrThrow({ where: { id: toTemplateId } });
  const from = (await formV2Of(tx, fromT))!;
  const to = (await formV2Of(tx, toT))!;
  await tx.project.update({ where: { id: project.id }, data: { templateId: toT.id, templateVersion: toT.version } });
  const drafts = await tx.taskInstance.findMany({ where: { projectId: project.id, status: { in: [...DRAFT_STATUSES] } }, select: { id: true, output: true } });
  let carried = 0;
  for (const t of drafts) {
    if (!appliesV2(from, t.output)) continue;
    await tx.taskInstance.update({ where: { id: t.id }, data: { output: carryOutput(from, to, t.output as Record<string, unknown>) as Prisma.InputJsonValue, revision: { increment: 1 } } });
    carried++;
  }
  await audit({ entityType: 'Project', entityId: project.id, action: 'project.template_moved', before: { templateId: fromT.id, version: fromT.version, profileId: from.profileId }, after: { templateId: toT.id, version: toT.version, profileId: to.profileId, draftsCarried: carried, changes: state.changes.filter((c) => c.change !== 'unchanged').map((c) => `${c.level}:${c.key}:${c.change}`) } });
  return { ...state, carried };
}
