import { templateRubric, type TemplateProfile } from '@praxis/shared';
import type { ApprovedTaskRecord, Prisma, Project, TaskInstance, Template } from '@prisma/client';
import { templateEnvironmentKey } from '../anvil/coverage-client';
import { jcs, jcsSha256 } from '../anvil/jcs';
import { jointParts } from '../anvil/joint-template';
import { rlgymTemplateRef } from '../anvil/rlgym-export';
import type { Db, Tx } from '../db';
import { AppError } from '../lib/errors';
import type { OutboxInput } from '../outbox/outbox';
import { snapshotTask } from '../policy/task-policy';
import { authoredContent, compileForSubmission, profileFor } from '../tasks/profile-output';
import { approvalExportBlocker, approvalIntegrity, checkOptions, revalidateTask } from '../tasks/revalidation';
import { authoringDefaultsFor } from '../tasks/rubric/authoring-defaults';
import { latestApprovedRecord } from '../tasks/send-back';
import type { StoredChecks } from '../tasks/submission';

/**
 * Move to the newer version (owner, 28 Nov 2026: "yes approved. Its a neccassry feature. This should be a Admin
 * function"; D-131). A submitted project's template version is frozen at submit, with one exception: an Admin may move
 * it to a newer published version of the SAME use case, so the approved rules, tasks and SME answers carry forward
 * without SME work. Same use case means: the same lineage, the same form fields (keys, types, required), the same rubric
 * criteria and the same environment family. Only help text, the form id, limits and Studio's version may differ.
 *
 * The move, in one audited transaction:
 * 1. the project's template id and version point at the successor;
 * 2. each approved task is carried forward word for word (title and sections; only the form reference names the
 *    successor's form), the SME keeps the authorship, and the task input records "carried from record X";
 * 3. the approval checks run on the successor (the submit checks, the RL Gym package built on the successor's execution
 *    with its limits, the stronger checks): any failure changes nothing;
 * 4. each task waits in the review queue as SUBMITTED. A person approves it, and only that writes the new record.
 * Rules, documents, rule approvals and the earlier approved records are not touched. Nothing copies an approval.
 */

export const CARRIED_FORWARD_SCHEMA = 'praxis.carried-forward.v1' as const;
type Audit = (a: { entityType: string; entityId: string; action: string; before?: unknown; after?: unknown }) => Promise<void>;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export interface TemplateVersionRef {
  templateId: string;
  version: number;
  profileId: string | null;
  publishedAt: string | null;
}
export interface MoveTask {
  taskId: string;
  title: string;
  recordId: string;
}
export interface MoveState {
  current: TemplateVersionRef;
  successor: TemplateVersionRef | null;
  canMove: boolean;
  /** Why the move is not offered (empty when it is). */
  reasons: string[];
  /** What differs between the versions and is allowed to (help text, form id, limits, Studio version). */
  differences: string[];
  /** The approved tasks the move carries forward. */
  tasks: MoveTask[];
  /** Tasks carried to the project's current version that still wait for a person's approval (after a move). */
  waiting: MoveTask[];
  rlgym: {
    current: { id: string; version: number; channel: string | null } | null;
    successor: { id: string; version: number; channel: string | null } | null;
  };
}

const ref = (t: Template): TemplateVersionRef => ({
  templateId: t.id,
  version: t.version,
  profileId: t.profileId,
  publishedAt: t.publishedAt?.toISOString() ?? null,
});
const formOf = (t: Template) => profileFor({ workflowName: t.workflowName, profileId: t.profileId });

/** Every field of a form as `S5.steps[].tool:select*` (key path, type, * when required), item fields included. */
export function formSignature(p: TemplateProfile): string[] {
  type F = {
    key: string;
    type: string;
    required?: boolean;
    itemFields?: F[];
    fields?: F[];
  };
  const out: string[] = [];
  const walk = (fields: F[] | undefined, path: string) => {
    for (const f of fields ?? []) {
      out.push(`${path}.${f.key}:${f.type}${f.required ? '*' : ''}`);
      walk(f.itemFields ?? f.fields, `${path}.${f.key}[]`);
    }
  };
  for (const s of p.sections as unknown as { key: string; fields?: F[] }[]) walk(s.fields, s.key);
  return out.sort();
}

/** The template's rubric criteria as RL Gym grades them: id, evaluator, and the default weight and critical flag. */
export function rubricSignature(t: Template, p: TemplateProfile | null = formOf(t)): string[] {
  if (!p) return [];
  const execution = jointParts(t)?.execution ?? null;
  const r = templateRubric(p, execution, authoringDefaultsFor(execution, p.profileId));
  return (r?.criteria ?? []).map((c) =>
    jcs({
      id: c.id,
      evaluator: c.evaluator ? { id: c.evaluator.id, version: c.evaluator.version } : null,
      weight: (c.defaults as { weight?: unknown } | null)?.weight ?? null,
      critical: (c.defaults as { critical?: unknown } | null)?.critical ?? null,
    }),
  );
}

/** `kyc-judgment-openenv@1` → `kyc-judgment-openenv`. */
export const environmentFamily = (t: Template): string | null => templateEnvironmentKey(t.anvilSpec)?.split('@')[0] ?? null;

/** What may differ between two same-use-case versions, in words (empty parts are left out). */
export function allowedDifferences(
  a: Template,
  b: Template,
  forms: { a: TemplateProfile | null; b: TemplateProfile | null } = {
    a: formOf(a),
    b: formOf(b),
  },
): string[] {
  const out: string[] = [];
  if (a.profileId !== b.profileId) out.push(`Form id: ${a.profileId ?? 'default'} → ${b.profileId ?? 'default'} (same fields)`);
  const pa = forms.a;
  const pb = forms.b;
  if (pa && pb) {
    type F = { key: string; help?: string; label?: string };
    const words = (p: TemplateProfile) => {
      const m = new Map<string, string>();
      for (const s of p.sections as unknown as {
        key: string;
        help?: string;
        title?: string;
        fields?: F[];
      }[]) {
        m.set(s.key, jcs({ help: s.help ?? null, title: s.title ?? null }));
        for (const f of s.fields ?? []) m.set(`${s.key}.${f.key}`, jcs({ help: f.help ?? null, label: f.label ?? null }));
      }
      return m;
    };
    const wa = words(pa);
    const wb = words(pb);
    const changed = [...wb.keys()].filter((k) => wa.get(k) !== wb.get(k));
    if (changed.length) out.push(`Help text or labels changed: ${changed.slice(0, 6).join(', ')}${changed.length > 6 ? ` and ${changed.length - 6} more` : ''}`);
  }
  const la = (jointParts(a)?.execution as { limits?: Record<string, unknown> } | null)?.limits ?? {};
  const lb = (jointParts(b)?.execution as { limits?: Record<string, unknown> } | null)?.limits ?? {};
  for (const k of new Set([...Object.keys(la), ...Object.keys(lb)]))
    if (jcs(la[k] ?? null) !== jcs(lb[k] ?? null)) out.push(`Limit ${k}: ${JSON.stringify(la[k] ?? null)} → ${JSON.stringify(lb[k] ?? null)}`);
  const sa = (a.anvilSpec as { requirement?: { studio_version?: unknown } } | null)?.requirement?.studio_version;
  const sb = (b.anvilSpec as { requirement?: { studio_version?: unknown } } | null)?.requirement?.studio_version;
  if (sa !== sb) out.push(`Studio version: ${String(sa ?? '—')} → ${String(sb ?? '—')}`);
  return out;
}

/** Why `b` is not the same use case as `a` (empty when it is). */
export function sameUseCaseProblems(
  a: Template,
  b: Template,
  forms: { a: TemplateProfile | null; b: TemplateProfile | null } = {
    a: formOf(a),
    b: formOf(b),
  },
): string[] {
  const out: string[] = [];
  if (a.lineageId !== b.lineageId) out.push('The newer version belongs to another template.');
  if (b.status !== 'PUBLISHED') out.push(`Version ${b.version} is not published.`);
  const pa = forms.a;
  const pb = forms.b;
  if (!pa || !pb) out.push(`The form of version ${pa ? b.version : a.version} is not available, so its fields can’t be compared.`);
  else {
    const fa = formSignature(pa);
    const fb = formSignature(pb);
    const gone = fa.filter((x) => !fb.includes(x));
    const added = fb.filter((x) => !fa.includes(x));
    if (gone.length || added.length)
      out.push(
        `The form’s fields differ (${[...gone.slice(0, 3).map((x) => `only in v${a.version}: ${x}`), ...added.slice(0, 3).map((x) => `only in v${b.version}: ${x}`)].join('; ')}${gone.length + added.length > 6 ? '; …' : ''}). Tasks would have to be re-authored.`,
      );
  }
  if (jcs(rubricSignature(a, pa)) !== jcs(rubricSignature(b, pb))) out.push('The rubric criteria differ (an id, its evaluator, weight or critical flag). Tasks would have to be re-reviewed.');
  const ea = environmentFamily(a);
  const eb = environmentFamily(b);
  if (ea !== eb) out.push(`The environment differs (${ea ?? 'none'} → ${eb ?? 'none'}): that is another use case.`);
  return out;
}

const WORKING = ['ASSIGNED', 'IN_PROGRESS', 'SUBMITTED', 'REWORK'] as const;
const titleOf = (output: unknown) => String((isObj(output) && isObj(output.header) ? output.header.title : '') || 'Untitled task');

/** What the Admin sees before moving: the successor, whether the move is offered, why not, and what it carries. */
export async function templateMoveState(tx: Db | Tx, project: Project & { template: Template }): Promise<MoveState> {
  const current = project.template;
  const successor = await tx.template.findFirst({
    where: {
      clientId: current.clientId,
      lineageId: current.lineageId,
      status: 'PUBLISHED',
      version: { gt: project.templateVersion },
    },
    orderBy: { version: 'desc' },
  });
  const reasons: string[] = [];
  if (project.status === 'DRAFT') reasons.push('This project is still a draft: choose the template version in Edit project instead.');
  if (project.status === 'CANCELLED') reasons.push('This project is cancelled.');
  if (!successor) reasons.push(`There is no newer published version of this template than version ${project.templateVersion}.`);
  else reasons.push(...sameUseCaseProblems(current, successor));
  const tasks = await tx.taskInstance.findMany({
    where: { projectId: project.id },
    select: { id: true, status: true, output: true, assignedToId: true, input: true },
    orderBy: { createdAt: 'asc' },
  });
  const working = tasks.filter((t) => (WORKING as readonly string[]).includes(t.status));
  if (working.length)
    reasons.push(
      `${working.length} task${working.length === 1 ? ' is' : 's are'} still being written or reviewed (${working
        .map((t) => titleOf(t.output))
        .slice(0, 3)
        .join(', ')}). Finish or return ${working.length === 1 ? 'it' : 'them'} first.`,
    );
  const carried: MoveTask[] = [];
  for (const t of tasks.filter((x) => x.status === 'ACCEPTED')) {
    const latest = await latestApprovedRecord(tx, t.id);
    if (!latest.ok) reasons.push(`${titleOf(t.output)}: ${latest.problem}`);
    else
      carried.push({
        taskId: t.id,
        title: titleOf(t.output),
        recordId: latest.record.id,
      });
  }
  const rl = async (t: Template | null) => {
    const r = t ? await rlgymTemplateRef(tx, t) : null;
    return r ? { id: r.id, version: r.version, channel: r.channel ?? null } : null;
  };
  return {
    current: ref(current),
    successor: successor ? ref(successor) : null,
    canMove: reasons.length === 0,
    reasons,
    differences: successor ? allowedDifferences(current, successor) : [],
    tasks: carried,
    waiting: tasks
      .filter((t) => t.status === 'SUBMITTED')
      .flatMap((t) => {
        const cf = (t.input as { carriedForward?: { toTemplate?: { templateId?: string }; fromRecordId?: string } } | null)?.carriedForward;
        return cf?.toTemplate?.templateId === current.id ? [{ taskId: t.id, title: titleOf(t.output), recordId: String(cf.fromRecordId ?? '') }] : [];
      }),
    rlgym: { current: await rl(current), successor: await rl(successor) },
  };
}

/** The carried output: the approved words exactly (title, sections), with the form reference naming the successor's form. */
export function carriedOutput(recordOutput: unknown, successorForm: TemplateProfile | null): Record<string, unknown> {
  const authored = structuredClone(authoredContent(recordOutput)) as Record<string, unknown>;
  if (successorForm && isObj(authored.profile))
    authored.profile = {
      ...authored.profile,
      id: successorForm.profileId,
      version: successorForm.version,
    };
  return authored;
}

/** The words the SME wrote, as compared before and after the carry (everything but the form reference). */
export const carriedWordsSha256 = (output: unknown) => {
  const { profile: _p, ...rest } = authoredContent(output) as Record<string, unknown>;
  void _p;
  return jcsSha256(rest);
};

type CarryTask = TaskInstance & { project: Project & { template: Template } };

export interface MoveResult {
  outcome: 'moved' | 'already_moved';
  projectId: string;
  from: { templateId: string; version: number };
  to: { templateId: string; version: number };
  tasks: {
    taskId: string;
    title: string;
    fromRecordId: string;
    version: number;
    wordsSha256: string;
  }[];
}

/**
 * The move (one transaction; the caller audits as the Admin). Refused, changing nothing, when the state says it is not
 * offered, when the page was opened on another successor, or when a carried task fails a check on the successor.
 */
export async function moveToSuccessor(
  tx: Tx,
  project: Project & { template: Template },
  args: {
    toTemplateId: string;
    actorUserId: string;
    audit: Audit;
    emit: (e: OutboxInput) => Promise<void>;
  },
): Promise<MoveResult> {
  if (project.templateId === args.toTemplateId) {
    const tasks = await tx.taskInstance.findMany({
      where: {
        projectId: project.id,
        input: {
          path: ['carriedForward', 'toTemplate', 'templateId'],
          equals: args.toTemplateId,
        },
      },
      select: { id: true, output: true, input: true },
    });
    const from = tasks
      .map(
        (t) =>
          (
            t.input as {
              carriedForward?: {
                fromTemplate?: { templateId: string; version: number };
              };
            }
          ).carriedForward?.fromTemplate,
      )
      .find(Boolean) ?? {
      templateId: project.templateId,
      version: project.templateVersion,
    };
    // Every command is audited; moving again changes nothing and says so.
    await args.audit({ entityType: 'Project', entityId: project.id, action: 'project.template_move_repeated', after: { templateId: project.templateId, templateVersion: project.templateVersion, changed: false } });
    return {
      outcome: 'already_moved',
      projectId: project.id,
      from,
      to: { templateId: project.templateId, version: project.templateVersion },
      tasks: tasks.map((t) => ({
        taskId: t.id,
        title: titleOf(t.output),
        fromRecordId: String((t.input as { carriedForward?: { fromRecordId?: string } }).carriedForward?.fromRecordId ?? ''),
        version: 0,
        wordsSha256: carriedWordsSha256(t.output),
      })),
    };
  }
  const state = await templateMoveState(tx, project);
  if (!state.canMove) throw new AppError(409, 'MOVE_NOT_OFFERED', `The project can’t move: ${state.reasons.join(' ')}`, { reasons: state.reasons });
  if (state.successor!.templateId !== args.toTemplateId)
    throw new AppError(409, 'SUCCESSOR_CHANGED', `The newest version is now version ${state.successor!.version}. Reload the page and check it before moving.`);
  const successor = await tx.template.findUniqueOrThrow({
    where: { id: args.toTemplateId },
  });
  const form = formOf(successor);
  const now = new Date();

  // Check every task on the successor first; nothing changes unless all of them pass.
  const prepared: {
    t: CarryTask;
    record: ApprovedTaskRecord;
    output: Record<string, unknown>;
    checks: StoredChecks;
    carriedForward: Record<string, unknown> & {
      wordsSha256: string;
      formReference: unknown;
    };
  }[] = [];
  const problems: string[] = [];
  for (const m of state.tasks) {
    const t = await tx.taskInstance.findUniqueOrThrow({
      where: { id: m.taskId },
      include: { project: { include: { template: true } } },
    });
    const record = await tx.approvedTaskRecord.findUniqueOrThrow({
      where: { id: m.recordId },
    });
    const authored = carriedOutput(record.output, form);
    const onSuccessor = {
      ...t,
      output: authored as Prisma.JsonValue,
      project: { ...t.project, template: successor },
    };
    const blocker = await approvalExportBlocker(tx, successor, t, authored);
    if (blocker) {
      problems.push(`${m.title}: ${blocker}`);
      continue;
    }
    const integrity = await approvalIntegrity(tx, onSuccessor);
    const rv = await revalidateTask(tx, onSuccessor, authored);
    const failing = [...rv.failing, ...integrity.authorChecks];
    if (integrity.stop || failing.length) {
      problems.push(...failing.map((c) => `${m.title}: ${c.section}: ${c.message}`), ...(integrity.stop ? [`${m.title}: ${integrity.stop}`] : []));
      continue;
    }
    const compiled = compileForSubmission(successor, authored, {
      taskId: t.id,
      revisionId: `${t.id}-r${t.revision + 1}`,
    });
    const output = (compiled?.output ?? authored) as Record<string, unknown>;
    const prev = (isObj(t.checks) ? t.checks : {}) as unknown as StoredChecks;
    // The author's own attestations (consent, declarations) are what the SME did at submission: kept as they were.
    const attestations = (prev.results ?? []).filter((c) => c.id.startsWith('authoring.') || c.id.startsWith('conversation.') || c.id.startsWith('suggestions.confirmed.'));
    const carriedForward = {
      schema: CARRIED_FORWARD_SCHEMA,
      fromRecordId: record.id,
      fromContentHash: record.contentHash,
      fromTemplate: {
        templateId: project.templateId,
        version: project.templateVersion,
        profileId: project.template.profileId,
      },
      toTemplate: {
        templateId: successor.id,
        version: successor.version,
        profileId: successor.profileId,
      },
      carried: ['header', 'sections'],
      formReference: {
        from: (authoredContent(record.output) as { profile?: unknown }).profile ?? null,
        to: (authored as { profile?: unknown }).profile ?? null,
      },
      wordsSha256: carriedWordsSha256(record.output),
      movedBy: args.actorUserId,
      movedAt: now.toISOString(),
      note: `Carried from record ${record.id} (version ${project.templateVersion} → ${successor.version}, same use case). The earlier approval is not extended: a person approves this revision.`,
    };
    const checks: StoredChecks = {
      ...prev,
      results: [...attestations, ...rv.checks.filter((c) => !attestations.some((a) => a.id === c.id))],
      ...(compiled ? { export: compiled.status } : {}),
      options: checkOptions(t.checks),
    } as StoredChecks;
    prepared.push({ t, record, output, checks, carriedForward });
  }
  if (problems.length)
    throw new AppError(
      422,
      'MOVE_FAILS_CHECKS',
      `Nothing was moved: ${problems.length} check${problems.length === 1 ? '' : 's'} fail${problems.length === 1 ? 's' : ''} on version ${successor.version}: ${problems.join(' · ')}`,
      { problems },
    );

  const { count } = await tx.project.updateMany({
    where: {
      id: project.id,
      templateId: project.templateId,
      templateVersion: project.templateVersion,
    },
    data: {
      templateId: successor.id,
      templateVersion: successor.version,
      updatedAt: now,
    },
  });
  if (!count) throw new AppError(409, 'STALE_PROJECT', 'The project changed while it was being moved. Reload and try again.');

  const moved: MoveResult['tasks'] = [];
  for (const { t, record, output, checks, carriedForward } of prepared) {
    // SME → Expert → PM: the carried task waits for the PM's approval (the Expert review stays with the earlier record).
    const reviewStage = project.reviewRoute === 'SME_EXPERT_PM' ? 'PM_APPROVAL' : null;
    const updated = await tx.taskInstance.updateMany({
      where: { id: t.id, status: 'ACCEPTED', revision: t.revision },
      data: {
        status: 'SUBMITTED',
        output: output as Prisma.InputJsonValue,
        input: {
          ...(t.input as Record<string, unknown>),
          carriedForward,
        } as Prisma.InputJsonValue,
        checks: checks as unknown as Prisma.InputJsonValue,
        revision: { increment: 1 },
        reviewStage,
      },
    });
    if (!updated.count) throw new AppError(409, 'STALE_REVISION', `${titleOf(t.output)} changed while the project was being moved. Reload and try again.`);
    if (t.slotId)
      await tx.coverageSlot.update({
        where: { id: t.slotId },
        data: { status: 'IN_PROGRESS' },
      });
    const policy = await snapshotTask(tx, {
      clientId: t.clientId,
      task: { id: t.id, projectId: t.projectId },
      actorId: args.actorUserId,
    });
    const last = await tx.taskSubmission.findFirst({
      where: { taskInstanceId: t.id },
      orderBy: { version: 'desc' },
    });
    const version = (last?.version ?? 0) + 1;
    await tx.taskSubmission.create({
      data: {
        clientId: t.clientId,
        taskInstanceId: t.id,
        version,
        output: output as Prisma.InputJsonValue,
        ...(record.coverageTags ? { coverageTags: record.coverageTags as Prisma.InputJsonValue } : {}),
        checks: checks as unknown as Prisma.InputJsonValue,
        policySnapshotId: policy?.snapshot.id ?? last?.policySnapshotId ?? null,
      },
    });
    await args.audit({
      entityType: 'TaskInstance',
      entityId: t.id,
      action: 'task.carried_forward',
      before: {
        status: 'ACCEPTED',
        revision: t.revision,
        recordId: record.id,
        templateVersion: project.templateVersion,
      },
      after: {
        status: 'SUBMITTED',
        revision: t.revision + 1,
        version,
        templateVersion: successor.version,
        recordKept: true,
        wordsSha256: carriedForward.wordsSha256,
        formReference: carriedForward.formReference,
      },
    });
    await args.emit({
      name: 'task.submitted',
      aggregateType: 'TaskInstance',
      aggregateId: t.id,
      payload: {
        taskId: t.id,
        projectId: t.projectId,
        version,
        flaggedDuplicate: false,
      },
    });
    moved.push({
      taskId: t.id,
      title: titleOf(output),
      fromRecordId: record.id,
      version,
      wordsSha256: carriedForward.wordsSha256,
    });
  }
  await args.audit({
    entityType: 'Project',
    entityId: project.id,
    action: 'project.template_moved',
    before: {
      templateId: project.templateId,
      templateVersion: project.templateVersion,
    },
    after: {
      templateId: successor.id,
      templateVersion: successor.version,
      sameUseCase: true,
      differences: state.differences,
      tasksCarried: moved.map((m) => ({
        taskId: m.taskId,
        fromRecordId: m.fromRecordId,
      })),
      rulesTouched: 0,
      approvalsCopied: 0,
    },
  });
  return {
    outcome: 'moved',
    projectId: project.id,
    from: { templateId: project.templateId, version: project.templateVersion },
    to: { templateId: successor.id, version: successor.version },
    tasks: moved,
  };
}
