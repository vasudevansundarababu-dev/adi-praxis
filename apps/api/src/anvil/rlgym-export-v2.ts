import { appliesV2, CaseDiagnosticReferences, taskProblemsV2, taskTitleV2, type TaskPinsV2, type TemplateProfileV2 } from '@praxis/shared';
import type { ApprovedTaskRecord, Template } from '@prisma/client';
import type { Db, Tx } from '../db';
import { jcsSha256 } from './jcs';
import { rlgymProjectId } from './project-ids';
import type { BuiltExport, ExportTask, NotSent } from './rlgym-export';
import { blockedPilot, preparePilot, type PilotPreparation, type TrustedPilotEvidence } from './pilot-export';
import { recordEnvelopes } from '../content/envelopes';
import { taskContextV2 } from '../projects/task-context';
import { OWNER_LABEL, taskCheckReport } from '../tasks/task-integrity';

/**
 * E-021 §3.5 step 6 / E-022 (`rlgym.project-export.v2`, confirmed by the RL Gym on 30 Nov 2026): the export of a project
 * built from a template whose form declares sections by kind.
 * - Each approved task goes as the three envelopes issued at its approval (task, task_cases, rubric), unchanged, with the
 *   versions it pinned then. Nothing is recomputed, so each part's hash is the one the content API serves.
 * - Before sending, the task is checked again against its own pins (the frozen check report, as for KYC); a failing task
 *   is not sent and the PM sees why and who fixes it. A newer library revision whose SOPs or rules the task no longer
 *   matches is a warning (the task stays correct against what it pinned).
 * KYC keeps `rlgym.project-export.v1` unchanged.
 */
export const RLGYM_EXPORT_V2 = 'rlgym.project-export.v2' as const;

function pinsObject(projectId: string, pins: TaskPinsV2) {
  return {
    ...(pins.libraryRevision ? { library_revision: { id: pins.libraryRevision.id, version: pins.libraryRevision.revision, sha256: pins.libraryRevision.sha256 } } : {}),
    profiles: pins.profile ? [{ id: `${rlgymProjectId(projectId)}.${pins.profile.key}`, version: pins.profile.version, sha256: pins.profile.sha256 }] : [],
    ...(pins.environment ? { environment: { id: pins.environment.id, version: pins.environment.version } } : {}),
    ...(pins.dataset ? { dataset: { alias: pins.dataset.alias, version: pins.dataset.version } } : {}),
  };
}

export async function buildRlGymExportV2(
  db: Db | Tx,
  p: { id: string; clientId: string; name: string; template: Template; templateId: string; testOnly?: boolean },
  records: ApprovedTaskRecord[],
  ref: { id: string; version: number; specSha256: string },
  form: TemplateProfileV2,
  /** `held`: a task waiting for the Studio item it needs (a sent new-case-kind need) is not sent, as in v1. */
  opts: { exported: boolean; held?: Map<string, string>; pilotEvidence?: TrustedPilotEvidence },
): Promise<BuiltExport> {
  const now = await taskContextV2(db, p.clientId, { id: p.id, templateId: p.templateId }, form);
  const tasks: ExportTask[] = [];
  const notSent: NotSent[] = [];
  const wire: Record<string, unknown>[] = [];
  const evidence = opts.pilotEvidence;
  let pilotPreparation: PilotPreparation | undefined = evidence && blockedPilot('The pilot task is not in this approved export.');
  let pilotProtocol: ReturnType<typeof import('@praxis/shared').buildBenchmarkProtocol> | undefined;
  for (const r of records) {
    const title = taskTitleV2(form, r.output) || r.taskInstanceId;
    const skip = (code: string, message: string) => notSent.push({ recordId: r.id, taskId: r.taskInstanceId, title, code, message });
    const waiting = opts.held?.get(r.taskInstanceId);
    if (waiting) {
      skip('WAITING_FOR_NEW_CASE_KIND', `Waiting for new case kind ${waiting}. Move the project to the template version that has it.`);
      continue;
    }
    if (!appliesV2(form, r.output)) {
      skip('NOT_THIS_FORM', `The task was approved in another version of the form; approve its revision on ${form.profileId} first.`);
      continue;
    }
    const pins = (r.output as { pins?: TaskPinsV2 }).pins;
    const env = await recordEnvelopes(db, r.id);
    if (!pins || !env) {
      skip('NOT_ISSUED', 'This approved record has no pinned versions or content; approve the task again.');
      continue;
    }
    // The frozen checks, against the versions the task pinned (taskCheckReport runs the kind checks for this form).
    const report = await taskCheckReport(db, { id: r.taskInstanceId, clientId: p.clientId, input: r.input, project: { templateId: p.templateId, template: p.template } }, r.output, r);
    const failing = report.problems.filter((x) => x.severity === 'blocking');
    if (failing.length) {
      notSent.push({ recordId: r.id, taskId: r.taskInstanceId, title, code: 'CHECKS_FAILED', message: failing.map((x) => `${x.section}: ${x.message} (to fix: ${OWNER_LABEL[x.owner]})`).join(' · '), problems: failing });
      continue;
    }
    const saved = await db.benchmarkCoverageApproval.findUnique({
      where: { recordId: r.id, clientId: p.clientId },
      select: { content: true, sha256: true, diagnosticReferences: true },
    });
    const refs = CaseDiagnosticReferences.safeParse(saved?.diagnosticReferences ?? {});
    if (!refs.success) {
      skip('INVALID_DIAGNOSTIC_REFERENCES', 'This approved task has invalid protected diagnostic references.');
      continue;
    }
    // A newer library revision the task was not written against: still correct against its pins, reported as a warning.
    const warnings: string[] = [];
    if (now.libraryRevision && pins.libraryRevision && now.libraryRevision.revision > pins.libraryRevision.revision) {
      const drift = taskProblemsV2(form, r.output, { ...now, ready: true }, { stage: 'approval' }).filter((x) => x.section !== 'project' && /SOP|rule/i.test(x.message));
      warnings.push(drift.length ? `LIBRARY_DRIFT: library revision ${now.libraryRevision.revision} is newer than the task's ${pins.libraryRevision.revision}, and the task no longer matches it (${drift.map((d) => d.message).join('; ')})` : `LIBRARY_NEWER: library revision ${now.libraryRevision.revision} is newer than the task's ${pins.libraryRevision.revision}`);
    }
    const packageSha256 = jcsSha256({ task: env.task.sha256, task_cases: env.task_cases.sha256, rubric: env.rubric.sha256 });
    tasks.push({ recordId: r.id, taskId: r.taskInstanceId, title, revision: env.version, packageSha256, correctsRevision: env.version > 1 ? env.version - 1 : null, smeBatchId: null, complexity: null, archetype: null, edgeCase: null, contentHash: r.contentHash, snapshotSha256: report.snapshotSha256, checkReportSha256: jcsSha256(report), ...(warnings.length ? { warnings } : {}) });
    if (evidence?.task_id === r.taskInstanceId) {
      const manifest = pins.dataset ? await db.studioDatasetVersion.findUnique({
        where: { clientId_alias_version: { clientId: p.clientId, alias: pins.dataset.alias, version: pins.dataset.version } },
        select: { sha256: true },
      }) : null;
      const pilot = preparePilot(evidence, {
        recordId: r.id, taskId: r.taskInstanceId, revision: env.version,
        environmentVersion: pins.environment ? `${pins.environment.id}@${pins.environment.version}` : null,
        dataset: pins.dataset, datasetManifestSha256: manifest?.sha256 ?? null, cases: env.task_cases.body.cases,
      }, saved);
      if ('status' in pilot) pilotPreparation = pilot;
      else { pilotProtocol = pilot; pilotPreparation = undefined; }
    }
    // The content API issues these immutable envelopes to multiple services. Only the authenticated Gym transfer carries
    // the protected sidecar, and its full-body digest covers the sidecar and the exact task revision together.
    wire.push({ task: env.task, task_cases: env.task_cases, rubric: env.rubric, pins: pinsObject(p.id, pins),
      ...(Object.keys(refs.data).length ? { diagnostic_references: refs.data } : {}),
    });
  }
  // The activation the RL Gym finds (id and version from its qualification receipt, as in v1) and its spec hash.
  const template = { id: ref.id, version: ref.version, spec_sha256: ref.specSha256, forge_template_id: p.template.lineageId, forge_version: p.template.version, profile_id: form.profileId };
  const project_config = { mode: p.template.agentMode === 'MULTI' ? 'multi_agent' : 'single_agent' };
  const reason = opts.exported ? `re-export of ${p.name}` : `first export of ${p.name}`;
  const projectId = rlgymProjectId(p.id);
  const test = p.testOnly ? { test_only: true as const } : {};
  const pilot = pilotProtocol ? { pilot_protocol: pilotProtocol } : {};
  const exportId = `exp-${jcsSha256({ project: projectId, name: p.name, template, project_config, reason, tasks: wire.map((entry, index) => {
    if (!Object.hasOwn(entry, 'diagnostic_references')) return entry;
    const { diagnostic_references: _private, ...envelopes } = entry;
    return { ...envelopes, approved_record_id: tasks[index]!.recordId };
  }), ...pilot, ...test }).slice(0, 16)}`;
  const body: Record<string, unknown> = { schema_version: RLGYM_EXPORT_V2, project_id: projectId, project_name: p.name, ...test, template, project_config, export_id: exportId, reason, tasks: wire, ...pilot };
  // The shared rule: the JCS SHA-256 of the body without export_sha256.
  const exportSha256 = jcsSha256(body);
  body.export_sha256 = exportSha256;
  return { body, exportSha256, exportId, reason, tasks, notSent, pilotPreparation };
}
