import { appliesV2, taskProblemsV2, taskTitleV2, type TemplateProfileV2 } from '@praxis/shared';
import type { ApprovedTaskRecord, Template } from '@prisma/client';
import type { Db, Tx } from '../db';
import { jcsSha256 } from './jcs';
import { rlgymProjectId, type BuiltExport, type ExportTask, type NotSent } from './rlgym-export';
import { recordEnvelopes, type ContentPin } from '../content/envelopes';
import { taskContextV2 } from '../projects/task-context';

/**
 * E-021 §3.5 step 6 / E-022: the export of a project built from a v2 template (sections by kind). Each approved task goes
 * as three content envelopes (contracts-e022 §7–§9): the task the agent works from, its test cases with their hidden
 * keys and scripted outcomes (the grader only), and its rubric; plus every version it pins (library revision with rules
 * and SOPs, bank profile, environment and dataset). A task that no longer passes its checks against the project as it is
 * now (for example an SOP it links was withdrawn) is not sent, and the PM sees why. KYC keeps rlgym.project-export.v1.
 */
export const RLGYM_EXPORT_V2 = 'rlgym.project-export.v2' as const;

function pinsObject(pins: ContentPin[]) {
  const one = (t: string) => pins.find((p) => p.content_type === t);
  const lib = one('library_revision');
  const env = one('environment_spec');
  const ds = one('dataset_version');
  return {
    ...(lib ? { library_revision: { id: lib.id, version: Number(lib.version), sha256: lib.sha256 } } : {}),
    profiles: pins.filter((p) => p.content_type === 'profile').map((p) => ({ id: p.id, version: Number(p.version), sha256: p.sha256 })),
    ...(env ? { environment: { id: env.id, version: env.version } } : {}),
    ...(ds ? { dataset: { alias: ds.id, version: Number(ds.version) } } : {}),
  };
}

export async function buildRlGymExportV2(
  db: Db | Tx,
  p: { id: string; clientId: string; name: string; template: Template; templateId: string; testOnly?: boolean },
  records: ApprovedTaskRecord[],
  ref: { id: string; version: number; specSha256: string },
  form: TemplateProfileV2,
  opts: { exported: boolean },
): Promise<BuiltExport> {
  const ctx = { ...(await taskContextV2(db, p.clientId, { id: p.id, templateId: p.templateId }, form)), ready: true };
  const tasks: ExportTask[] = [];
  const notSent: NotSent[] = [];
  const wire: Record<string, unknown>[] = [];
  const studio = { studioKey: form.templateId, forgeTemplateId: p.template.lineageId, forgeVersion: p.template.version };
  for (const r of records) {
    const title = taskTitleV2(form, r.output) || r.taskInstanceId;
    if (!appliesV2(form, r.output)) {
      notSent.push({ recordId: r.id, taskId: r.taskInstanceId, title, code: 'NOT_THIS_FORM', message: `The task was written in another form; move the project to ${form.profileId} first.` });
      continue;
    }
    const problems = taskProblemsV2(form, r.output, ctx);
    if (problems.length) {
      notSent.push({ recordId: r.id, taskId: r.taskInstanceId, title, code: 'CHECKS_FAILED', message: problems.map((x) => `${x.section}: ${x.message}`).join(' · ') });
      continue;
    }
    const env = await recordEnvelopes(db, p.id, r, form, studio);
    const packageSha256 = jcsSha256({ task: env.task.sha256, task_cases: env.task_cases.sha256, rubric: env.rubric.sha256 });
    tasks.push({ recordId: r.id, taskId: r.taskInstanceId, title, revision: env.revision, packageSha256, correctsRevision: env.revision > 1 ? env.revision - 1 : null, smeBatchId: null, complexity: null, archetype: null, edgeCase: null, contentHash: r.contentHash });
    wire.push({ task: env.task, task_cases: env.task_cases, rubric: env.rubric, pins: pinsObject(env.pins) });
  }
  const template = { studio_key: form.templateId, rlgym_template_id: ref.id, rlgym_template_version: ref.version, spec_sha256: ref.specSha256, forge_template_id: p.template.lineageId, forge_version: p.template.version, profile_id: form.profileId };
  const project_config = { mode: p.template.agentMode === 'MULTI' ? 'multi_agent' : 'single_agent' };
  const reason = opts.exported ? `re-export of ${p.name}` : `first export of ${p.name}`;
  const projectId = rlgymProjectId(p.id);
  const test = p.testOnly ? { test_only: true as const } : {};
  const exportId = `exp-${jcsSha256({ project: projectId, name: p.name, template, project_config, reason, tasks: wire, ...test }).slice(0, 16)}`;
  const body: Record<string, unknown> = { schema_version: RLGYM_EXPORT_V2, project_id: projectId, project_name: p.name, ...test, template, project_config, export_id: exportId, reason, tasks: wire };
  const exportSha256 = jcsSha256(body);
  body.export_sha256 = exportSha256;
  return { body, exportSha256, exportId, reason, tasks, notSent };
}
