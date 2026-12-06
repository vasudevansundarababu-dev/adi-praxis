import { caseKeyOutputFields, controlCriterion, jobKeyOutputsOf, keyOutputFields, keyOutputsOf, keyPartsOf, sectionValue, taskBodySectionsV2, taskSectionsOf, taskTitleV2, templateControlOf, templateCriterionCheckOf, type CaseScenario, type CriticalFailure, type DecisionPoint, type RubricContent, type ProjectSectionView, type SopLinks, type TaskCase, type TaskPinsV2, type TemplateProfileV2 } from '@praxis/shared';
import type { ApprovedTaskRecord, Prisma } from '@prisma/client';
import type { BenchmarkDiagnostic, BenchmarkSkillTags } from '@praxis/shared';
import { AppError } from '../lib/errors';
import { jcsSha256 } from '../anvil/jcs';
import { rlgymProjectId } from '../anvil/project-ids';
import type { Db, Tx } from '../db';
import { datasetVersions, projectSectionsNow } from '../projects/task-context';

/**
 * E-022 content as data (contracts-e022 §0, agreed with Studio and the RL Gym on 30 Nov 2026): every piece of content
 * travels in one envelope: its schema, id, version, the JCS SHA-256 of its body, its owner app, its approval and the exact
 * versions it pins. Authoring owns library_revision, profile, task, task_cases and rubric.
 * A template-driven task's three envelopes are issued once, at approval (`issueTaskEnvelopes`), from the approved record
 * and the pins written into it, and stored (`ContentEnvelope`). Export and the content API serve the stored envelopes:
 * nothing is recomputed, so an envelope's hash never changes once issued.
 */
export const CONTENT_ENVELOPE = 'adi.content.v1' as const;
export type ContentType = 'library_revision' | 'profile' | 'task' | 'task_cases' | 'rubric';
/**
 * Each content type's agreed body major (contracts-e022 §5–9): `library_revision` v2 (E-012, adds SOPs); `profile`, `task`,
 * `task_cases` and `rubric` v1. D-165 (the UC2–UC4 rehearsal): every type was labelled v1, so the RL Gym, which reads
 * library_revision v2 only, refused the first TEST export. The label isn't part of the body, so no hash changes.
 */
export const BODY_MAJOR: Readonly<Record<ContentType, number>> = { library_revision: 2, profile: 1, task: 1, task_cases: 1, rubric: 1 };
export const bodySchemaOf = (type: ContentType) => `urn:adi-labs:content:${type}:v${BODY_MAJOR[type]}`;
export interface ContentPin {
  content_type: string;
  id: string;
  version: string;
  sha256?: string;
}
export interface ContentEnvelope {
  schema_version: typeof CONTENT_ENVELOPE;
  content_type: ContentType;
  body_schema: string;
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
  return { schema_version: CONTENT_ENVELOPE, content_type, body_schema: bodySchemaOf(content_type), id, version: String(version), sha256: jcsSha256(body), owner_app: 'authoring', created_at: created.toISOString(), approval, pins, body };
}

/**
 * The declared scale as the RL Gym compares it with the pinned template's (snake case; equal on both sides). A control's
 * check (contracts-e022 addendum A1) goes as the template gives it: nothing inside it is renamed.
 */
export function declaredScaleBody(form: TemplateProfileV2) {
  const d = form.declaredScale;
  if (!d) return null;
  return { kind: d.kind, ...(d.criteria !== undefined ? { criteria: d.criteria } : {}), ...(d.pointsEach !== undefined ? { points_each: d.pointsEach } : {}), total: d.total, pass_mark: d.passMark, critical_failures: d.criticalFailures.map((c) => ({ id: c.id, text: c.text, ...(c.check ? { check: c.check } : {}) })) };
}

/** The task's pins as envelope pins (contracts-e022 §0.1). */
export function pinList(projectId: string, pins: TaskPinsV2): ContentPin[] {
  return [
    ...(pins.libraryRevision ? [{ content_type: 'library_revision', id: pins.libraryRevision.id, version: String(pins.libraryRevision.revision), sha256: pins.libraryRevision.sha256 }] : []),
    ...(pins.profile ? [{ content_type: 'profile', id: `${rlgymProjectId(projectId)}.${pins.profile.key}`, version: String(pins.profile.version), sha256: pins.profile.sha256 }] : []),
    ...(pins.environment ? [{ content_type: 'environment_spec', id: pins.environment.id, version: pins.environment.version }] : []),
    ...(pins.dataset ? [{ content_type: 'dataset_version', id: pins.dataset.alias, version: String(pins.dataset.version) }] : []),
  ];
}

type RubricReporting = {
  diagnostics?: readonly BenchmarkDiagnostic[];
  skillTags?: BenchmarkSkillTags;
};

export function rubricWithReporting<T extends {
  criteria: { criterion_id: string }[];
  critical_failures: { id: string }[];
}>(rubric: T, { diagnostics = [], skillTags = {} }: RubricReporting) {
  const skillFor = (id: string) => Object.hasOwn(skillTags, id) ? { skill: skillTags[id] } : {};
  return {
    ...rubric,
    criteria: rubric.criteria.map((row) => ({ ...row, ...skillFor(row.criterion_id) })),
    critical_failures: rubric.critical_failures.map((row) => ({ ...row, ...skillFor(row.id) })),
    ...(diagnostics.length ? { diagnostic_checks: diagnostics.map((row) => ({ ...row, ...skillFor(row.id) })) } : {}),
  };
}

/**
 * The three bodies of a v2 task (contracts-e022 §7–§9 as agreed with the RL Gym). Pure.
 * - task: the template reference, the title, `sections` (task-level, declared agent-visible fields only), the SOP links,
 *   the decision points, the profile and `project_sections` (the project's own settings the agent sees, confirmed at
 *   approval; absent when there are none). No case, key or rubric.
 * - task_cases: per case the base fixture with its envelope's SHA-256, the change, the clock, the hidden expected
 *   outcome and the scripted responses. The engine gets the script and clock; the grader gets `expected`.
 * - rubric: criteria in the declared scale, the pass mark in points, the critical failures with their detectors (a
 *   template control's check as the template gives it, A1).
 */
export function taskBodies(form: TemplateProfileV2, output: unknown, template: { studioKey: string; forgeTemplateId: string; forgeVersion: number }, caseHash: (alias: string, version: number, caseId: string) => string | null, projectSections: readonly ProjectSectionView[] = [], caseScenario: (alias: string, version: number, caseId: string) => CaseScenario | null | undefined = () => undefined, reporting: RubricReporting = {}) {
  const of = (kind: string) => taskSectionsOf(form).find((s) => s.kind === kind) ?? null;
  const links = (of('sop') ? sectionValue(output, of('sop')!.key) : {}) as SopLinks;
  const procedure = of('procedure') ? sectionValue(output, of('procedure')!.key) : {};
  const facts = of('facts') ? sectionValue(output, of('facts')!.key) : {};
  const casesSec = of('cases') ? sectionValue(output, of('cases')!.key) : {};
  const rubricSec = (of('rubric') ? sectionValue(output, of('rubric')!.key) : {}) as Partial<RubricContent>;
  // D-160: a case's critical controls go as {id, text}, the text being the rubric's (the template's own when the rubric
  // does not repeat it), so the RL Gym can join them to the rubric's controls.
  const controlText = (id: string) => (rubricSec.criticalFailures ?? []).find((f) => f.id === id)?.text ?? form.declaredScale?.criticalFailures.find((f) => f.id === id)?.text ?? '';
  const task = {
    template: { id: template.studioKey, forge_template_id: template.forgeTemplateId, forge_version: template.forgeVersion, profile_id: form.profileId, profile_version: form.version },
    title: taskTitleV2(form, output),
    sections: taskBodySectionsV2(form, output),
    ...(links.primary ? { primary_sop: links.primary } : {}),
    conditional_sops: links.conditional ?? [],
    decision_points: ((procedure.decisionPoints as DecisionPoint[] | undefined) ?? []).map((d) => ({ step: d.step, ...(d.ruleId ? { rule_id: d.ruleId } : {}), ...(d.sopId ? { sop_id: d.sopId } : {}), record: d.record ?? [] })),
    ...(typeof facts.profileKey === 'string' && typeof facts.profileVersion === 'number' ? { profile: { key: facts.profileKey, version: facts.profileVersion } } : {}),
    ...(projectSections.length ? { project_sections: projectSections.map((p) => ({ key: p.key, title: p.title, kind: p.kind, version: p.version, values: p.values })) } : {}),
  };
  // D-191 (C1 trigger checks, a contracts-e022 §8 addition): the output values the template's criterion checks compare.
  const keyFields = keyOutputFields(form);
  // D-194: a job case held for the time layer (needs_time_layer) stays in the approved record; this run doesn't get it.
  const sent = ((casesSec.cases as TaskCase[] | undefined) ?? []).filter((c) => !c.expected.job?.held);
  const task_cases = {
    cases: sent.map((c) => {
      const f = c.baseFixture;
      // D-193: a by_id list in the order of the case's scenario checks.
      const fields = f && keyFields.length ? caseKeyOutputFields(keyFields, caseScenario(f.datasetAlias, f.datasetVersion, f.caseId)) : keyFields;
      // D-194: a job case's key sends every output-contract field it gives, nulls included; an authored case the compared ones.
      const outputs = c.expected.job ? jobKeyOutputsOf(fields, form, c.expected.outputs) : keyOutputsOf(fields, c.expected.outputs);
      const sha = f ? caseHash(f.datasetAlias, f.datasetVersion, f.caseId) : null;
      return {
        case_id: c.caseId,
        ...(f ? { case_ref: { dataset_alias: f.datasetAlias, dataset_version: f.datasetVersion, case_id: f.caseId, ...(sha ? { sha256: sha } : {}) } } : {}),
        change: c.change,
        ...(c.variant ? { variant: c.variant } : {}),
        ...(c.clock?.now ? { clock: { now: c.clock.now } } : {}),
        expected: {
          ...(c.expected.decision ? { decision: c.expected.decision } : {}),
          evidence_ids: c.expected.evidenceIds ?? [],
          state: (c.expected.state ?? []).map((s) => ({ collection: s.collection, match: s.match, fields: s.fields })),
          events: (c.expected.events ?? []).map((e) => ({ operation_id: e.operationId, ...(e.argumentsMatch && Object.keys(e.argumentsMatch).length ? { arguments_match: e.argumentsMatch } : {}), ...(e.result && Object.keys(e.result).length ? { result: e.result } : {}) })),
          critical_controls: (c.expected.criticalControls ?? []).map((id) => ({ id, text: controlText(id) })),
          // The rules and SOPs that apply (the rules_cited grader); [] means none does, and is sent as such.
          ...(Array.isArray(c.expected.rules) ? { rules: c.expected.rules } : {}),
          // Output-contract fields only, by name (the RL Gym refuses any other key): the compared ones, and a job key's others.
          ...(outputs ? { outputs } : {}),
          // D-198: the key parts the RL Gym's graders read, verbatim from the keys row (its one build, rlgym-onebuild §5):
          // E-032's expected_search (C2's searched_before_gap reads it by default), outputs_allowed (allowed_from_key),
          // h05_answer (UC2 CF7's `when`) and phases. A row's other fields stay with the record: the import refuses a part
          // no grader reads. Never a script: the case's script goes beside `expected`.
          ...keyPartsOf(c.expected.job?.extra),
        },
        // D-198 (Studio v6, the time layer): a case's v2 script (Studio's, or the PM's override) exactly as recorded, every
        // member as given; else the v1 list.
        script: c.caseScript ? c.caseScript.script : (c.script ?? []).map((s) => ({ operation_id: s.operationId, call_n: s.callN, returns: s.returns })),
      };
    }),
  };
  const rubric = rubricWithReporting({
    // D-191: a criterion the template checks itself is graded by that check under `<kind>-<id in lower case>`
    // (C1: {kind: field_match, criterion: field_match-c1}); the check stays on the template and is not copied here.
    criteria: (rubricSec.criteria ?? []).map((c) => {
      const checked = templateCriterionCheckOf(form.declaredScale, c.criterionId)?.check;
      return { criterion_id: c.criterionId, text: c.text, points: c.points, award: c.award, ...(c.award === 'anchored' && c.anchors?.length ? { anchors: c.anchors.map((a) => ({ points: a.points, description: a.description })) } : {}), grader: checked ? { kind: checked.kind, criterion: controlCriterion(checked.kind, c.criterionId) } : { kind: c.grader.kind } };
    }),
    pass_mark: rubricSec.passMark ?? null,
    // contracts-e022 addendum A1 §4: a template control that carries its check goes with that check verbatim (JCS-identical
    // to the pinned template's), graded by its kind under the criterion `<kind>-<id in lower case>`; the RL Gym admits the
    // binding only when they match. Any other control is graded as the author chose.
    critical_failures: ((rubricSec.criticalFailures ?? []) as CriticalFailure[]).map((f) => {
      const check = templateControlOf(form.declaredScale, f.id)?.check;
      return check ? { id: f.id, text: f.text, grader: { kind: check.kind, criterion: controlCriterion(check.kind, f.id) }, check } : { id: f.id, text: f.text, grader: { kind: f.grader.kind } };
    }),
    declared_scale: declaredScaleBody(form),
  }, reporting);
  return { task, task_cases, rubric };
}

const contentIds = (taskId: string) => ({ task: taskId, task_cases: `${taskId}.cases`, rubric: `${taskId}.rubric` }) as const;

/**
 * Issues the three envelopes of an approved v2 record (at approval, inside its transaction) and stores them. The
 * version is the record's place in its task's chain of approved records.
 */
export async function issueTaskEnvelopes(tx: Tx, record: ApprovedTaskRecord, form: TemplateProfileV2, template: { studioKey: string; forgeTemplateId: string; forgeVersion: number }, reporting: RubricReporting = {}) {
  const pins = (record.output as { pins?: TaskPinsV2 }).pins;
  if (!pins) throw new AppError(409, 'NOT_PINNED', 'A task built from a template with sections by kind is approved through its review, which pins the versions it was checked against.');
  const version = await tx.approvedTaskRecord.count({ where: { taskInstanceId: record.taskInstanceId, seq: { lte: record.seq } } });
  const hashes = new Map<string, Awaited<ReturnType<typeof datasetVersions>>>();
  const cases = ((record.output as { sections?: Record<string, { cases?: TaskCase[] }> }).sections ?? {})[taskSectionsOf(form).find((s) => s.kind === 'cases')?.key ?? '']?.cases ?? [];
  for (const alias of new Set(cases.map((c) => c.baseFixture?.datasetAlias).filter((x): x is string => !!x))) hashes.set(alias, await datasetVersions(tx, record.clientId, alias));
  const caseHash = (alias: string, v: number, caseId: string) => hashes.get(alias)?.find((x) => x.version === v)?.caseHashes[caseId] ?? null;
  const caseScenario = (alias: string, v: number, caseId: string) => {
    const dv = hashes.get(alias)?.find((x) => x.version === v);
    return dv ? (dv.caseScenarios?.[caseId] ?? null) : undefined;
  };
  // The project's own settings the agent sees, as confirmed at this approval (contracts-e022 §7).
  const bodies = taskBodies(form, record.output, template, caseHash, await projectSectionsNow(tx, record.clientId, record.projectId, form), caseScenario, reporting);
  const approver = await tx.user.findUnique({ where: { id: record.reviewerId }, select: { roles: true } });
  const approval = { state: 'approved' as const, by_role: approver?.roles.includes('ADMIN') ? 'admin' : approver?.roles.includes('PM') ? 'pm' : 'reviewer', at: record.reviewDecisionAt.toISOString() };
  const ids = contentIds(record.taskInstanceId);
  const pinned = pinList(record.projectId, pins);
  const task = envelope('task', ids.task, version, bodies.task, record.createdAt, approval, pinned);
  const taskPin = { content_type: 'task', id: task.id, version: task.version, sha256: task.sha256 };
  const caseVersions = [...new Set(cases.filter((c) => c.baseFixture).map((c) => `${c.baseFixture!.datasetAlias}@${c.baseFixture!.datasetVersion}`))].map((x) => {
    const [alias, v] = x.split('@');
    return { content_type: 'dataset_version', id: alias!, version: v! };
  });
  const out = {
    task,
    task_cases: envelope('task_cases', ids.task_cases, version, bodies.task_cases, record.createdAt, approval, [taskPin, ...caseVersions]),
    rubric: envelope('rubric', ids.rubric, version, bodies.rubric, record.createdAt, approval, [taskPin]),
  };
  for (const e of [out.task, out.task_cases, out.rubric])
    await tx.contentEnvelope.create({ data: { clientId: record.clientId, projectId: record.projectId, recordId: record.id, contentType: e.content_type, contentId: e.id, version, sha256: e.sha256, envelope: e as unknown as Prisma.InputJsonValue } });
  return { ...out, version, pins };
}

/** The stored envelopes of one approved record (task, task_cases, rubric), or null when it has none. */
export async function recordEnvelopes(db: Db | Tx, recordId: string) {
  const rows = await db.contentEnvelope.findMany({ where: { recordId } });
  const one = (t: string) => rows.find((r) => r.contentType === t)?.envelope as unknown as ContentEnvelope | undefined;
  const task = one('task');
  const cases = one('task_cases');
  const rubric = one('rubric');
  return task && cases && rubric ? { task, task_cases: cases, rubric, version: Number(task.version) } : null;
}
