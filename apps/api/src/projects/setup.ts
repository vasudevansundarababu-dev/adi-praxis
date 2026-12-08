import {
  bankProfileProblems,
  BankProfileBody,
  durationWords,
  FieldValues,
  regulationsProblems,
  tableProblems,
  hasBuiltInScreen,
  InputsBinding,
  profileById,
  profileV2ForTemplate,
  projectSectionsOf,
  RubricDefaults,
  sectionFieldProblems,
  taskSectionsOf,
  templateSectionsOf,
  type ProfileSectionV2,
  type SectionKind,
  type TemplateProfileV2,
} from '@praxis/shared';
import { templateEnvironmentKey } from '../anvil/coverage-client';
import type { Db, Tx } from '../db';
import { publishedLibrary } from '../policy/library-publication';
import { loadUploadedProfiles } from '../templates/uploaded-profiles';

/**
 * E-021 §3.5: a project built from its template's sections. The project pins one template version; when that version's
 * form is v2 (sections by kind), the project's setup is one tab per project-level section, in the template's order, and a
 * readiness check across them opens task authoring. A project whose template uses an S1–S8 form is unchanged (KYC).
 */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The v2 form of a template version, loading stored forms first when this instance has not registered it yet. */
export async function formV2Of(db: Db | Tx, t: { workflowName: string; profileId: string | null }): Promise<TemplateProfileV2 | null> {
  if (!t.profileId) return null;
  let p = profileV2ForTemplate(t);
  if (!p && !profileById(t.profileId)) {
    await loadUploadedProfiles(db as Db);
    p = profileV2ForTemplate(t);
  }
  return p;
}

/** The project's template version and its v2 form (null for an S1–S8 form). */
export async function projectFormV2(db: Db | Tx, project: { templateId: string }) {
  const template = await db.template.findUnique({ where: { id: project.templateId }, select: { id: true, workflowName: true, profileId: true, version: true, lineageId: true, anvilSpec: true } });
  if (!template) return null;
  const form = await formV2Of(db, template);
  return form ? { template, form } : null;
}

/** Kinds with their own store: their content is not a ProjectSectionContent row. */
export const OWN_STORE_KINDS: readonly SectionKind[] = ['rules', 'sop', 'profile'];

/** The environment family a template declares (`aml-uc2-env@1` → `aml-uc2-env`), or null when it declares none. */
export const environmentFamilyOf = (anvilSpec: unknown) => templateEnvironmentKey(anvilSpec)?.split('@')[0] ?? null;

/** Why a project-level section's content cannot be saved (empty = it can). Pure. */
export function sectionContentProblems(form: TemplateProfileV2, section: ProfileSectionV2, content: unknown, opts: { environmentFamily?: string | null } = {}): string[] {
  if (section.kind === 'inputs') {
    const r = InputsBinding.safeParse(content);
    if (!r.success) return r.error.issues.map((i) => `${i.path.join('.') || 'binding'}: ${i.message}`);
    // E-021 §3.5 2d: the environment released in Studio for this template (any of its released versions).
    if (opts.environmentFamily && r.data.environment.id !== opts.environmentFamily) return [`The environment must be ${opts.environmentFamily}, the template’s own (not ${r.data.environment.id})`];
    return [];
  }
  if (section.kind === 'rubric') {
    const r = RubricDefaults.safeParse(content);
    if (!r.success) return r.error.issues.map((i) => `${i.path.join('.') || 'defaults'}: ${i.message}`);
    const total = form.declaredScale?.total ?? 0;
    return r.data.passMark > total ? [`The pass mark ${r.data.passMark} is above the template’s total of ${total} points`] : [];
  }
  // D-172 (A2 §1): a table's rows under its columns.
  if (section.kind === 'table') return tableProblems(section, content);
  // D-173 (A2 §2): the regulations library.
  if (section.kind === 'regulations') return regulationsProblems(content);
  const r = FieldValues.safeParse(content);
  if (!r.success) return r.error.issues.map((i) => `${i.path.join('.') || 'values'}: ${i.message}`);
  const known = new Set(section.fields.map((f) => f.key));
  const extra = Object.keys(r.data.values).filter((k) => !known.has(k));
  return [...extra.map((k) => `${k}: not a field of ${section.title}`), ...sectionFieldProblems(section.key, section.fields, r.data.values).map((p) => p.message)];
}

/** D-175: how many regulations a published revision carries (0 when it can't be read). */
function revisionRegulations(bytes: string | undefined): number {
  if (!bytes) return 0;
  try {
    const lib = JSON.parse(bytes) as { regulations?: unknown[] };
    return Array.isArray(lib.regulations) ? lib.regulations.length : 0;
  } catch {
    return 0;
  }
}

/** Profile body problems (shape plus queue and calendar consistency). Pure. */
export function profileBodyProblems(body: unknown): string[] {
  const r = BankProfileBody.safeParse(body);
  if (!r.success) return r.error.issues.map((i) => `${i.path.join('.') || 'profile'}: ${i.message}`);
  return bankProfileProblems(r.data);
}

export interface SectionState {
  key: string;
  title: string;
  kind: SectionKind;
  help: string | null;
  /** Authoring has a built-in screen for this kind; otherwise the section is filled through its declared fields. */
  builtIn: boolean;
  done: boolean;
  summary: string;
  /** What is still needed, in plain words (null when done). */
  waitingFor: string | null;
  /**
   * A newer version waiting for the PM while the section is done (D-153): tasks keep using the confirmed or published
   * one, and authoring stays open.
   */
  pending: string | null;
}

/** The library SOPs of the newest revision: their document version ids. */
function revisionSops(bytes: string | null | undefined): Set<string> {
  if (!bytes) return new Set();
  try {
    const lib = JSON.parse(bytes) as { sops?: { document_version_id?: string }[] };
    return new Set((lib.sops ?? []).map((s) => s.document_version_id).filter((x): x is string => typeof x === 'string'));
  } catch {
    return new Set();
  }
}

/** The setup state of a v2 project: one entry per project-level section, in the template's order, and readiness. */
export async function setupState(db: Db | Tx, clientId: string, project: { id: string; templateId: string }) {
  const pf = await projectFormV2(db, project);
  if (!pf) return { model: 'v1' as const };
  const { form, template } = pf;
  const [latestRev, sopDocs, approvals, profiles, contents] = await Promise.all([
    db.policyLibraryExport.findFirst({ where: { ...publishedLibrary, clientId, projectId: project.id }, orderBy: { revision: 'desc' } }),
    db.policyDocument.findMany({ where: { clientId, projectId: project.id, libraryKind: 'sop', archivedAt: null }, orderBy: { sopId: 'asc' }, include: { versions: { orderBy: { version: 'desc' }, select: { id: true, version: true } } } }),
    db.projectContentApproval.findMany({ where: { clientId, projectId: project.id }, select: { contentType: true, contentId: true } }),
    db.projectProfile.findMany({ where: { clientId, projectId: project.id }, orderBy: [{ profileKey: 'asc' }, { version: 'desc' }], select: { id: true, profileKey: true, version: true, body: true } }),
    db.projectSectionContent.findMany({ where: { clientId, projectId: project.id }, orderBy: [{ sectionKey: 'asc' }, { version: 'desc' }] }),
  ]);
  const approved = new Set(approvals.map((a) => `${a.contentType}:${a.contentId}`));
  const inRevision = revisionSops(latestRev?.bytes);

  // D-153: a section is done when it has something tasks can use (a published revision, a confirmed version). A newer
  // version waiting for the PM is `pending`: tasks keep the confirmed one and authoring stays open meanwhile.
  const stateOf = (s: ProfileSectionV2): Omit<SectionState, 'key' | 'title' | 'kind' | 'help' | 'builtIn'> => {
    switch (s.kind) {
      case 'rules': {
        const done = !!latestRev && latestRev.rules > 0;
        return { done, summary: latestRev ? `Revision ${latestRev.revision} published (${plural(latestRev.rules, 'rule')})` : 'No library revision yet', waitingFor: done ? null : 'Approve the rules and publish a library revision.', pending: null };
      }
      case 'sop': {
        if (!sopDocs.length) return { done: false, summary: 'No SOP yet', waitingFor: 'Upload the bank’s SOPs and approve them.', pending: null };
        const drafts = sopDocs.filter((d) => !d.versions[0] || !approved.has(`sop:${d.versions[0].id}`));
        const unpublished = sopDocs.filter((d) => d.versions[0] && approved.has(`sop:${d.versions[0].id}`) && !inRevision.has(d.versions[0].id));
        const approvedCount = sopDocs.length - drafts.length;
        const summary = `${approvedCount} of ${plural(sopDocs.length, 'SOP')} approved${drafts.length ? ` · ${drafts.map((d) => d.sopId).join(', ')} ${drafts.length === 1 ? 'is a draft' : 'are drafts'}` : ''}${unpublished.length ? ` · ${unpublished.length} not yet in a published revision` : ''}`;
        const waiting = [drafts.length ? `approve ${drafts.map((d) => d.sopId).join(', ')}` : null, unpublished.length ? 'publish a library revision so the approved SOPs are in it' : null].filter(Boolean);
        const words = waiting.length ? `${waiting.join(', then ')}.`.replace(/^./, (c) => c.toUpperCase()) : null;
        // Tasks link the SOPs of the published revision: once it carries approved SOPs, newer ones wait without closing authoring.
        return inRevision.size ? { done: true, summary, waitingFor: null, pending: words } : { done: false, summary, waitingFor: words ?? 'Publish a library revision that includes the approved SOPs.', pending: null };
      }
      case 'regulations': {
        // D-175 (A2 §3): done when the newest published revision carries the regulations (as the brief asks).
        const carried = revisionRegulations(latestRev?.bytes);
        const rows = contents.filter((c) => c.sectionKey === s.key && c.kind === 'regulations');
        const latest = rows[0] ?? null;
        const used = rows.find((r) => approved.has(`section:${r.id}`)) ?? null;
        const confirmNext = latest && latest !== used ? `Confirm version ${latest.version}, then publish a library revision.` : null;
        if (carried > 0) return { done: true, summary: `Revision ${latestRev!.revision} carries ${plural(carried, 'regulation')}`, waitingFor: null, pending: confirmNext };
        if (!latest) return { done: false, summary: 'No regulations yet', waitingFor: 'Add the regulations, confirm them, then publish a library revision.', pending: null };
        if (!used) return { done: false, summary: `Version ${latest.version} is not confirmed`, waitingFor: `Confirm version ${latest.version}, then publish a library revision.`, pending: null };
        return { done: false, summary: `Version ${used.version} confirmed`, waitingFor: 'Publish a library revision so the regulations are in it.', pending: null };
      }
      case 'profile': {
        const latest = new Map<string, (typeof profiles)[number]>();
        for (const p of profiles) if (!latest.has(p.profileKey)) latest.set(p.profileKey, p);
        if (!latest.size) return { done: false, summary: 'No profile yet', waitingFor: 'Add a profile for each bank entity and confirm it.', pending: null };
        const usable = new Set(profiles.filter((p) => approved.has(`profile:${p.id}`)).map((p) => p.profileKey));
        const open = [...latest.values()].filter((p) => !approved.has(`profile:${p.id}`));
        const words = open.length ? `Confirm ${open.map((p) => `${(p.body as { name?: string }).name ?? p.profileKey} (version ${p.version})`).join(', ')}.` : null;
        const summary = `${usable.size} of ${plural(latest.size, 'profile')} confirmed`;
        return usable.size ? { done: true, summary, waitingFor: null, pending: words } : { done: false, summary, waitingFor: words, pending: null };
      }
      default: {
        // Content counts only under the kind it was written for (a key reused for another kind starts empty).
        const rows = contents.filter((c) => c.sectionKey === s.key && c.kind === s.kind);
        const latest = rows[0] ?? null;
        if (!latest) return { done: false, summary: s.kind === 'inputs' ? 'Not bound yet' : 'Not filled in yet', waitingFor: s.kind === 'inputs' ? 'Bind the environment and dataset versions released in Studio.' : `Fill in ${s.title} and confirm it.`, pending: null };
        const check = (content: unknown) => sectionContentProblems(form, s, content, { environmentFamily: environmentFamilyOf(template.anvilSpec) });
        const latestProblems = check(latest.content);
        const used = rows.find((r) => approved.has(`section:${r.id}`)) ?? null;
        if (!used) {
          if (latestProblems.length) return { done: false, summary: `Version ${latest.version} has problems`, waitingFor: latestProblems.slice(0, 3).join('; '), pending: null };
          return { done: false, summary: `Version ${latest.version} is not confirmed`, waitingFor: `Confirm version ${latest.version}.`, pending: null };
        }
        const usedProblems = used === latest ? latestProblems : check(used.content);
        if (usedProblems.length) return { done: false, summary: `Version ${used.version} has problems`, waitingFor: usedProblems.slice(0, 3).join('; '), pending: null };
        let summary = `Confirmed (version ${used.version})`;
        if (s.kind === 'inputs') {
          const b = used.content as InputsBinding;
          summary = `Environment ${b.environment.id} ${b.environment.version} and dataset ${b.dataset.alias} ${b.dataset.version} bound`;
        }
        if (s.kind === 'rubric' && form.declaredScale) {
          const d = used.content as RubricDefaults;
          const sc = form.declaredScale;
          summary = `${sc.criteria && sc.pointsEach ? `${sc.criteria} × ${sc.pointsEach}` : `${sc.total} points`}, ${sc.kind === 'all_or_zero' ? 'all or zero' : 'three levels per criterion'}, pass ${d.passMark}`;
        }
        const pending = used === latest ? null : latestProblems.length ? `Version ${latest.version} has problems: ${latestProblems.slice(0, 2).join('; ')}` : `Confirm version ${latest.version}; tasks use version ${used.version} until then.`;
        return { done: true, summary, waitingFor: null, pending };
      }
    }
  };

  const sections: SectionState[] = projectSectionsOf(form).map((s) => ({ key: s.key, title: s.title, kind: s.kind, help: s.help ?? null, builtIn: hasBuiltInScreen(s.kind, 'project'), ...stateOf(s) }));
  const open = sections.filter((s) => !s.done);
  return {
    model: 'v2' as const,
    template: { id: template.id, name: template.workflowName, version: template.version, profileId: form.profileId, studioKey: form.templateId },
    declaredScale: form.declaredScale ?? null,
    sections,
    taskSections: taskSectionsOf(form).map((s) => ({ key: s.key, title: s.title, kind: s.kind })),
    templateSections: templateSectionsOf(form).map((s) => ({ key: s.key, title: s.title, kind: s.kind })),
    ready: open.length === 0,
    waitingFor: open.map((s) => `${s.title}: ${s.waitingFor ?? 'not done'}`),
  };
}
export type SetupState = Exclude<Awaited<ReturnType<typeof setupState>>, { model: 'v1' }>;

/** Words for a profile's queue line (help and summaries). */
export const queueWords = (q: { queue_id: string; backup_queue_id?: string; ack_target: { amount: number; unit: 'minutes' | 'hours' | 'business_hours' | 'business_days' } }) =>
  `${q.queue_id}${q.backup_queue_id ? ` (backup ${q.backup_queue_id})` : ''}, acknowledged within ${durationWords(q.ack_target)}`;
