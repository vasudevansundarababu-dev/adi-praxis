import { agentViewV2, sectionValue, taskSectionsOf, type DecisionPoint, type RubricContent, type SopLinks, type TaskCase, type TemplateProfileV2 } from '@praxis/shared';
import type { ApprovedTaskRecord } from '@prisma/client';
import { jcsSha256 } from '../anvil/jcs';
import type { Db, Tx } from '../db';
import { rlgymProjectId } from '../anvil/rlgym-export';

/**
 * E-022 content as data (contracts-e022 §0): every piece of content travels in one envelope with a JCS SHA-256 of its
 * body, its owner app, its approval and the exact versions it pins. Authoring owns library_revision, profile, task,
 * task_cases and rubric. The bodies are built only from immutable rows (the approved record, the form by id, versions
 * chosen by the approval time), so an envelope's hash never changes once issued.
 */
export const CONTENT_ENVELOPE = 'adi.content.v1' as const;
export type ContentType = 'library_revision' | 'profile' | 'task' | 'task_cases' | 'rubric';
export interface ContentPin {
  content_type: string;
  id: string;
  version: string;
  sha256?: string;
}
export interface ContentEnvelope {
  schema_version: typeof CONTENT_ENVELOPE;
  content_type: ContentType;
  id: string;
  version: string;
  sha256: string;
  owner_app: 'authoring';
  created_at: string;
  approval: { state: 'approved' | 'draft'; by_role: string; at: string } | null;
  pins: ContentPin[];
  body: Record<string, unknown>;
}

export function envelope(content_type: ContentType, id: string, version: number | string, body: Record<string, unknown>, created: Date, approval: ContentEnvelope['approval'], pins: ContentPin[] = []): ContentEnvelope {
  return { schema_version: CONTENT_ENVELOPE, content_type, id, version: String(version), sha256: jcsSha256(body), owner_app: 'authoring', created_at: created.toISOString(), approval, pins, body };
}

const snakeEvent = (e: TaskCase['expected']['events'][number]) => ({ operation_id: e.operationId, ...(e.argumentsMatch && Object.keys(e.argumentsMatch).length ? { arguments_match: e.argumentsMatch } : {}), result: e.result });

/** The three bodies of a v2 task: what the agent works from, the hidden cases with their keys, and the rubric. Pure. */
export function taskBodies(form: TemplateProfileV2, output: unknown, template: { studioKey: string; forgeTemplateId: string; forgeVersion: number }) {
  const view = agentViewV2(form, output);
  const sections = Object.fromEntries(view.sections.map((s) => [s.key, { title: s.title, kind: s.kind, content: s.content }]));
  const of = (kind: string) => taskSectionsOf(form).find((s) => s.kind === kind) ?? null;
  const links = of('sop') ? (sectionValue(output, of('sop')!.key) as SopLinks) : {};
  const procedure = of('procedure') ? sectionValue(output, of('procedure')!.key) : {};
  const facts = of('facts') ? sectionValue(output, of('facts')!.key) : {};
  const casesSec = of('cases') ? sectionValue(output, of('cases')!.key) : {};
  const rubricSec = (of('rubric') ? sectionValue(output, of('rubric')!.key) : {}) as Partial<RubricContent>;
  const task = {
    template: { id: template.studioKey, forge_template_id: template.forgeTemplateId, forge_version: template.forgeVersion, profile_id: form.profileId, profile_version: form.version },
    title: view.title,
    sections,
    ...(links.primary ? { primary_sop: links.primary } : {}),
    conditional_sops: links.conditional ?? [],
    decision_points: ((procedure.decisionPoints as DecisionPoint[] | undefined) ?? []).map((d) => ({ step: d.step, ...(d.ruleId ? { rule_id: d.ruleId } : {}), ...(d.sopId ? { sop_id: d.sopId } : {}), record: d.record ?? [] })),
    facts: Object.fromEntries(Object.entries(facts).filter(([k]) => k !== 'profileKey' && k !== 'profileVersion')),
    ...(typeof facts.profileKey === 'string' ? { profile: { key: facts.profileKey, version: facts.profileVersion ?? null } } : {}),
  };
  const task_cases = {
    cases: ((casesSec.cases as TaskCase[] | undefined) ?? []).map((c) => ({
      case_id: c.caseId,
      ...(c.baseFixture ? { case_ref: { dataset_alias: c.baseFixture.datasetAlias, dataset_version: c.baseFixture.datasetVersion, case_id: c.baseFixture.caseId } } : {}),
      change: c.change,
      ...(c.variant ? { variant: c.variant } : {}),
      ...(c.clock?.now ? { clock: { now: c.clock.now } } : {}),
      expected: {
        decision: c.expected.decision,
        evidence_ids: c.expected.evidenceIds ?? [],
        state: (c.expected.state ?? []).map((s) => ({ collection: s.collection, match: s.match, fields: s.fields })),
        events: (c.expected.events ?? []).map(snakeEvent),
        critical_controls: c.expected.criticalControls ?? [],
      },
      script: (c.script ?? []).map((s) => ({ operation_id: s.operationId, call_n: s.callN, returns: s.returns })),
    })),
  };
  const rubric = {
    criteria: (rubricSec.criteria ?? []).map((c) => ({ criterion_id: c.criterionId, text: c.text, points: c.points, award: c.award, grader: { kind: c.grader?.kind, ...(c.grader?.configRef ? { config_ref: c.grader.configRef } : {}) }, ...(c.anchors?.length ? { anchors: c.anchors } : {}) })),
    pass_mark: rubricSec.passMark ?? null,
    critical_failures: rubricSec.criticalFailures ?? [],
    declared_scale: form.declaredScale ?? null,
  };
  return { task, task_cases, rubric };
}

/** A record's revision: its place in its task's chain of approved records (1 for the first). */
export async function recordRevision(db: Db | Tx, r: Pick<ApprovedTaskRecord, 'taskInstanceId' | 'seq'>) {
  return db.approvedTaskRecord.count({ where: { taskInstanceId: r.taskInstanceId, seq: { lte: r.seq } } });
}

/**
 * The versions a task pins, chosen by its approval time: the newest library revision published before it, its bank
 * profile version (from its facts), and the environment and dataset binding confirmed before it.
 */
export async function recordPins(db: Db | Tx, projectId: string, r: Pick<ApprovedTaskRecord, 'reviewDecisionAt' | 'clientId'>, output: unknown, form: TemplateProfileV2): Promise<ContentPin[]> {
  const at = r.reviewDecisionAt;
  const pins: ContentPin[] = [];
  const rev = await db.policyLibraryExport.findFirst({ where: { clientId: r.clientId, projectId, createdAt: { lte: at } }, orderBy: { revision: 'desc' }, select: { revision: true, bytes: true, bytesSha256: true } });
  if (rev) {
    let id = `project-${projectId}.library`;
    try {
      id = (JSON.parse(rev.bytes) as { library_id?: string }).library_id ?? id;
    } catch {
      /* keep the default id */
    }
    pins.push({ content_type: 'library_revision', id, version: String(rev.revision), sha256: rev.bytesSha256 });
  }
  const factsKey = taskSectionsOf(form).find((s) => s.kind === 'facts')?.key;
  const facts = factsKey ? sectionValue(output, factsKey) : {};
  if (typeof facts.profileKey === 'string' && typeof facts.profileVersion === 'number') {
    const p = await db.projectProfile.findFirst({ where: { projectId, profileKey: facts.profileKey, version: facts.profileVersion }, select: { bodySha256: true } });
    if (p) pins.push({ content_type: 'profile', id: `${rlgymProjectId(projectId)}.${facts.profileKey}`, version: String(facts.profileVersion), sha256: p.bodySha256 });
  }
  const inputsKey = form.sections.find((s) => s.kind === 'inputs' && s.level === 'project')?.key;
  if (inputsKey) {
    const confirmed = await db.projectContentApproval.findMany({ where: { projectId, contentType: 'section', approvedAt: { lte: at } }, select: { contentId: true } });
    const binding = await db.projectSectionContent.findFirst({ where: { projectId, sectionKey: inputsKey, kind: 'inputs', id: { in: confirmed.map((c) => c.contentId) } }, orderBy: { version: 'desc' }, select: { content: true } });
    const b = binding?.content as { environment?: { id: string; version: string }; dataset?: { alias: string; version: number } } | undefined;
    if (b?.environment) pins.push({ content_type: 'environment_spec', id: b.environment.id, version: b.environment.version });
    if (b?.dataset) pins.push({ content_type: 'dataset_version', id: b.dataset.alias, version: String(b.dataset.version) });
  }
  return pins;
}

/** The task, task_cases and rubric envelopes of one approved v2 record. */
export async function recordEnvelopes(db: Db | Tx, projectId: string, r: ApprovedTaskRecord, form: TemplateProfileV2, template: { studioKey: string; forgeTemplateId: string; forgeVersion: number }) {
  const revision = await recordRevision(db, r);
  const bodies = taskBodies(form, r.output, template);
  const pins = await recordPins(db, projectId, r, r.output, form);
  const approver = await db.user.findUnique({ where: { id: r.reviewerId }, select: { roles: true } });
  const approval = { state: 'approved' as const, by_role: approver?.roles.includes('ADMIN') ? 'admin' : approver?.roles.includes('PM') ? 'pm' : 'reviewer', at: r.reviewDecisionAt.toISOString() };
  const task = envelope('task', r.taskInstanceId, revision, bodies.task, r.createdAt, approval, pins);
  const taskPin = { content_type: 'task', id: task.id, version: task.version, sha256: task.sha256 };
  return {
    revision,
    task,
    task_cases: envelope('task_cases', `${r.taskInstanceId}.cases`, revision, bodies.task_cases, r.createdAt, approval, [taskPin, ...pins.filter((p) => p.content_type === 'dataset_version')]),
    rubric: envelope('rubric', `${r.taskInstanceId}.rubric`, revision, bodies.rubric, r.createdAt, approval, [taskPin]),
    pins,
  };
}
