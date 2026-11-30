import { InputsBinding, RubricDefaults, sectionOf, taskProblemsV2, type TaskCheck, type TaskContextV2, type TemplateProfileV2 } from '@praxis/shared';
import type { Db, Tx } from '../db';
import { setupState } from './setup';

/**
 * E-021 §3.5 step 4: what a project offers its tasks to link to, read from its setup: the newest published library
 * revision (its approved SOPs and rules), the confirmed bank profiles, the bound dataset (and the fixture ids Studio sent
 * for it), the confirmed rubric defaults and the project's readiness.
 */
export async function taskContextV2(db: Db | Tx, clientId: string, project: { id: string; templateId: string }, form: TemplateProfileV2): Promise<TaskContextV2> {
  const [rev, profiles, approvals, contents] = await Promise.all([
    db.policyLibraryExport.findFirst({ where: { clientId, projectId: project.id }, orderBy: { revision: 'desc' }, select: { revision: true, exportId: true, bytesSha256: true, bytes: true } }),
    db.projectProfile.findMany({ where: { clientId, projectId: project.id }, orderBy: [{ profileKey: 'asc' }, { version: 'desc' }], select: { id: true, profileKey: true, version: true, body: true } }),
    db.projectContentApproval.findMany({ where: { clientId, projectId: project.id }, select: { contentType: true, contentId: true } }),
    db.projectSectionContent.findMany({ where: { clientId, projectId: project.id }, orderBy: [{ sectionKey: 'asc' }, { version: 'desc' }], select: { id: true, sectionKey: true, kind: true, version: true, content: true } }),
  ]);
  const approved = new Set(approvals.map((a) => `${a.contentType}:${a.contentId}`));

  let sops: TaskContextV2['sops'] = [];
  let rules: TaskContextV2['rules'] = [];
  if (rev) {
    try {
      const lib = JSON.parse(rev.bytes) as { sops?: { sop_id: string; title: string; version: number }[]; rules?: { rule_id: string; title?: string }[] };
      sops = (lib.sops ?? []).map((s) => ({ sopId: s.sop_id, title: s.title, version: s.version }));
      rules = (lib.rules ?? []).map((r) => ({ ruleId: r.rule_id, title: r.title ?? r.rule_id }));
    } catch {
      /* an unreadable revision offers nothing to link */
    }
  }

  // The newest confirmed version of each profile.
  const confirmed = new Map<string, TaskContextV2['profiles'][number]>();
  for (const p of profiles) {
    if (confirmed.has(p.profileKey) || !approved.has(`profile:${p.id}`)) continue;
    const b = p.body as { name?: string; entity?: string };
    confirmed.set(p.profileKey, { key: p.profileKey, version: p.version, name: b.name ?? p.profileKey, entity: b.entity ?? '' });
  }

  // The newest confirmed content of a project-level section.
  const confirmedContent = (key: string | undefined, kind: string) => (key ? (contents.find((c) => c.sectionKey === key && c.kind === kind && approved.has(`section:${c.id}`)) ?? null) : null);
  let dataset: TaskContextV2['dataset'] = null;
  const binding = InputsBinding.safeParse(confirmedContent(sectionOf(form, 'inputs', 'project')?.key, 'inputs')?.content);
  if (binding.success) {
    const sent = await db.studioDatasetVersion.findUnique({ where: { clientId_alias_version: { clientId, alias: binding.data.dataset.alias, version: binding.data.dataset.version } }, select: { envelope: true } });
    const ids = (sent?.envelope as { body?: { case_ids?: unknown } } | undefined)?.body?.case_ids;
    dataset = { alias: binding.data.dataset.alias, version: binding.data.dataset.version, caseIds: Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : null };
  }
  const defaults = RubricDefaults.safeParse(confirmedContent(sectionOf(form, 'rubric', 'project')?.key, 'rubric')?.content);

  const setup = await setupState(db, clientId, project);
  return {
    libraryRevision: rev ? { revision: rev.revision, exportId: rev.exportId, sha256: rev.bytesSha256 } : null,
    sops,
    rules,
    profiles: [...confirmed.values()],
    dataset,
    rubricDefaults: defaults.success ? defaults.data : null,
    ready: setup.model === 'v2' && setup.ready,
  };
}

/** The task's checks in the shape every workbench shows (one failing check per problem, or one passing check). */
export function taskChecksV2(form: TemplateProfileV2, output: unknown, ctx: TaskContextV2): TaskCheck[] {
  const problems = taskProblemsV2(form, output, ctx);
  if (!problems.length) return [{ id: 'sections.complete', section: 'submit', ok: true, message: `Every section of ${form.catalogWorkflowName} is complete` }];
  return problems.map((p) => ({ id: `sections.${p.path}`, section: p.section, ok: false, message: p.message }));
}
