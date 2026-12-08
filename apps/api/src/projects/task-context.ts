import { caseScenarioOf, type CaseScenario, FieldValues, hasBuiltInScreen, InputsBinding, projectSectionsOf, RubricDefaults, sectionOf, sectionValue, taskProblemsV2, taskSectionsOf, type DatasetVersionView, type ProjectSectionView, RegulationsContent, type RegulationEntry, type RuleLibraryView, type SectionKind, type TaskCheck, type TaskContextV2, type TaskPinsV2, type TemplateProfileV2, type V2CheckOptions } from '@praxis/shared';
import { caseScriptsByVersion } from '../anvil/case-scripts';
import type { Db, Tx } from '../db';
import { publishedLibrary } from '../policy/library-publication';
import { setupState } from './setup';

/**
 * E-021 §3.5 step 4: what a project offers its tasks to link to, read from its setup. Two modes:
 * - **now** (authoring): the newest published library revision (its approved SOPs and rules), the newest confirmed
 *   profiles, the confirmed environment and dataset binding (with every version Studio has sent of that dataset), the
 *   confirmed rubric defaults and the project's readiness;
 * - **pinned** (approval already made: export, the content API): exactly the versions written into the approved record.
 */
type Project = { id: string; templateId: string };

/**
 * Every version Studio has sent of a dataset: case ids and, when Studio's manifest gives them (`cases[]`, contracts-e022
 * §4), each case's SHA-256 and bank entity code, its work item and (D-193) its scenario's checks.
 */
/**
 * D-176 (A2 §6): a case's work item as Studio gives it (`cases[].work_item`): display pairs, shown verbatim on the SME's
 * Starting point. Taken whole when well formed (at most 20 pairs, a label of 1–80 characters, a value of at most 500),
 * otherwise ignored whole: never shown half-read. Pure.
 */
export function workItemOf(v: unknown): { label: string; value: string }[] | null {
  if (!Array.isArray(v) || !v.length || v.length > 20) return null;
  const out: { label: string; value: string }[] = [];
  for (const x of v) {
    const p = x as { label?: unknown; value?: unknown } | null;
    if (!p || typeof p !== 'object' || typeof p.label !== 'string' || typeof p.value !== 'string') return null;
    const label = p.label.trim();
    if (!label || label.length > 80 || p.value.length > 500) return null;
    out.push({ label, value: p.value });
  }
  return out;
}

export async function datasetVersions(db: Db | Tx, clientId: string, alias: string): Promise<DatasetVersionView[]> {
  const rows = await db.studioDatasetVersion.findMany({ where: { clientId, alias }, orderBy: { version: 'asc' }, select: { id: true, version: true, envelope: true } });
  // D-198 (Studio v6, the time layer): each version's case scripts, when its manifest pins them.
  const scripts = await caseScriptsByVersion(db, rows.map((r) => r.id));
  return rows.map((r) => {
    const body = ((r.envelope as { body?: Record<string, unknown> } | null)?.body ?? {}) as { case_ids?: unknown; cases?: unknown };
    const ids = new Set<string>(Array.isArray(body.case_ids) ? body.case_ids.filter((x): x is string => typeof x === 'string') : []);
    const caseHashes: Record<string, string> = {};
    const caseEntities: Record<string, string> = {};
    const workItems: Record<string, { label: string; value: string }[]> = {};
    const caseScenarios: Record<string, CaseScenario> = {};
    const caseVariants: Record<string, string> = {};
    if (Array.isArray(body.cases))
      for (const c of body.cases as { case_id?: unknown; sha256?: unknown; entity?: unknown; work_item?: unknown; scenario?: unknown; variant?: unknown }[]) {
        if (typeof c?.case_id !== 'string') continue;
        ids.add(c.case_id);
        if (typeof c.sha256 === 'string' && /^[0-9a-f]{64}$/.test(c.sha256)) caseHashes[c.case_id] = c.sha256;
        if (typeof c.entity === 'string' && c.entity) caseEntities[c.case_id] = c.entity;
        const w = workItemOf(c.work_item);
        if (w) workItems[c.case_id] = w;
        // D-193 (the C1 contract's §9): the case's alert scenario and its checks, the ids of its trigger checks.
        const sc = caseScenarioOf(c.scenario);
        if (sc) caseScenarios[c.case_id] = sc;
        if (typeof c.variant === 'string' && c.variant.trim()) caseVariants[c.case_id] = c.variant.trim();
      }
    const caseScripts = scripts.get(r.id);
    // D-198: the variants and case scripts only with the time layer (a version without it reads as before).
    return { version: r.version, caseIds: [...ids], caseHashes, caseEntities, ...(Object.keys(workItems).length ? { workItems } : {}), ...(Object.keys(caseScenarios).length ? { caseScenarios } : {}), ...(caseScripts ? { caseScripts, ...(Object.keys(caseVariants).length ? { caseVariants } : {}) } : {}) };
  });
}

type RevisionVersion = { version: number; text_sha256: string; requirement?: string; text?: string; source?: { document_id?: string; document_version?: number; locator?: unknown; quote?: string } };
type RevisionBody = {
  library_id?: string;
  documents?: { document_id: string; document_version: number; title: string; jurisdiction?: string | null; sha256: string }[];
  sops?: { sop_id: string; title: string; version: number; text?: unknown }[];
  rules?: { rule_id: string; title?: string; versions?: RevisionVersion[] }[];
  regulations?: { regulation_id: string; title: string; jurisdiction?: string; version: string }[];
  tables?: { table_key: string; title: string; version: number }[];
};

/** D-175 (A2 §4): the revision's regulations and tables, as View as agent lists them (undefined when it has neither). */
function libraryOf(lib: RevisionBody): TaskContextV2['library'] {
  const regulations = (lib.regulations ?? []).map((g) => ({ regulationId: g.regulation_id, title: g.title, jurisdiction: g.jurisdiction ?? null, version: g.version }));
  const tables = (lib.tables ?? []).map((t) => ({ tableKey: t.table_key, title: t.title, version: t.version }));
  return regulations.length || tables.length ? { regulations, tables } : undefined;
}

/**
 * D-171: the Applicable rules picker's view of a library revision: each source document with the rules it holds, at
 * their newest version in the revision (rules without a source document under their own heading). Pure.
 */
export function ruleLibraryOf(lib: RevisionBody, revision: number): RuleLibraryView {
  const key = (id: string, v: number) => `${id}@${v}`;
  const ref = `library revision ${revision}`;
  type Doc = RuleLibraryView['documents'][number];
  const docs = new Map<string, Doc>((lib.documents ?? []).map((d) => [key(d.document_id, d.document_version), { documentVersionId: key(d.document_id, d.document_version), title: d.title, jurisdiction: d.jurisdiction ?? null, category: null, effectiveFrom: null, policyId: d.document_id, version: String(d.document_version), publicationRef: ref, sha256: d.sha256, rules: [] }]));
  const other: Doc = { documentVersionId: 'no-source', title: 'Rules without a source document', jurisdiction: null, category: null, effectiveFrom: null, policyId: 'no-source', version: '1', publicationRef: ref, sha256: '', rules: [] };
  for (const r of lib.rules ?? []) {
    const v = (r.versions ?? []).at(-1);
    if (!v) continue;
    const src = v.source;
    const doc = src?.document_id !== undefined && src.document_version !== undefined ? docs.get(key(src.document_id, src.document_version)) : undefined;
    (doc ?? other).rules.push({ ruleKey: r.rule_id, ruleVersionId: key(r.rule_id, v.version), contentHash: null, version: v.version, textSha256: v.text_sha256, title: r.title ?? r.rule_id, requirement: v.requirement ?? v.text ?? '', marking: null, appliesWhen: null, quote: src?.quote ?? null, locator: src?.locator ?? null });
  }
  return { setVersion: revision, documents: [...docs.values(), other].filter((d) => d.rules.length) };
}

/** D-173 (A2 §2): the project's regulations as last confirmed (its regulations section's newest confirmed version), or []. */
export async function confirmedRegulations(db: Db | Tx, clientId: string, projectId: string, form: TemplateProfileV2): Promise<RegulationEntry[]> {
  const s = sectionOf(form, 'regulations', 'project');
  if (!s) return [];
  const parsed = RegulationsContent.safeParse((await confirmedSection(db, clientId, projectId, s.key, 'regulations'))?.content);
  return parsed.success ? parsed.data.regulations : [];
}

/** A library revision's SOPs and rules, and its id (the library id the content API serves it under). */
async function revisionParts(db: Db | Tx, clientId: string, projectId: string, revision: number | null) {
  const rev = await db.policyLibraryExport.findFirst({ where: { ...publishedLibrary, clientId, projectId, ...(revision === null ? {} : { revision }) }, orderBy: { revision: 'desc' }, select: { revision: true, exportId: true, bytesSha256: true, bytes: true } });
  if (!rev) return null;
  try {
    const lib = JSON.parse(rev.bytes) as RevisionBody;
    return {
      rev,
      libraryId: lib.library_id ?? `project-${projectId}.library`,
      sops: (lib.sops ?? []).map((s) => ({ sopId: s.sop_id, title: s.title, version: s.version, ...(typeof s.text === 'string' && s.text ? { text: s.text } : {}) })),
      // D-171: each rule's versions in the revision, for the Applicable rules checks.
      rules: (lib.rules ?? []).map((r) => ({ ruleId: r.rule_id, title: r.title ?? r.rule_id, versions: (r.versions ?? []).map((v) => ({ version: v.version, textSha256: v.text_sha256 })) })),
      ruleLibrary: () => ruleLibraryOf(lib, rev.revision),
      library: libraryOf(lib),
    };
  } catch {
    return { rev, libraryId: `project-${projectId}.library`, sops: [], rules: [], ruleLibrary: (): RuleLibraryView => ({ setVersion: rev.revision, documents: [] }), library: undefined };
  }
}

/** The newest confirmed version of each profile (or, with `at`, confirmed by then). */
async function confirmedProfiles(db: Db | Tx, clientId: string, projectId: string) {
  const [profiles, approvals] = await Promise.all([
    db.projectProfile.findMany({ where: { clientId, projectId }, orderBy: [{ profileKey: 'asc' }, { version: 'desc' }], select: { id: true, profileKey: true, version: true, body: true, bodySha256: true } }),
    db.projectContentApproval.findMany({ where: { clientId, projectId, contentType: 'profile' }, select: { contentId: true } }),
  ]);
  const ok = new Set(approvals.map((a) => a.contentId));
  return profiles.filter((p) => ok.has(p.id));
}
const profileView = (p: { profileKey: string; version: number; body: unknown }) => {
  const b = p.body as { name?: string; entity?: string };
  return { key: p.profileKey, version: p.version, name: b.name ?? p.profileKey, entity: b.entity ?? '', body: p.body as Record<string, unknown> };
};

/**
 * What "What the agent sees" needs on a reviewer's page (E-021): the newest library revision's SOPs and every confirmed
 * profile version (each task names the version it was written against).
 */
export async function agentViewContextV2(db: Db | Tx, clientId: string, projectId: string, form: TemplateProfileV2): Promise<Pick<TaskContextV2, 'sops' | 'profiles' | 'projectSections' | 'library'> & Partial<Pick<TaskContextV2, 'dataset'>>> {
  const lib = await revisionParts(db, clientId, projectId, null);
  // D-198: with the time layer, the dataset's versions too, so the read view shows each case's timeline (case data and
  // scripts, never a key). A project whose dataset has no case scripts reads as before.
  const binding = InputsBinding.safeParse((await confirmedSection(db, clientId, projectId, sectionOf(form, 'inputs', 'project')?.key, 'inputs'))?.content);
  const versions = binding.success ? await datasetVersions(db, clientId, binding.data.dataset.alias) : [];
  const dataset = binding.success && versions.some((v) => v.caseScripts) ? { alias: binding.data.dataset.alias, version: binding.data.dataset.version, versions } : null;
  return { sops: lib?.sops ?? [], profiles: (await confirmedProfiles(db, clientId, projectId)).map(profileView), projectSections: await projectSectionsNow(db, clientId, projectId, form), ...(lib?.library ? { library: lib.library } : {}), ...(dataset ? { dataset } : {}) };
}

/** The newest confirmed content of a project-level section of a kind. */
async function confirmedSection(db: Db | Tx, clientId: string, projectId: string, key: string | undefined, kind: string) {
  if (!key) return null;
  const [rows, approvals] = await Promise.all([
    db.projectSectionContent.findMany({ where: { clientId, projectId, sectionKey: key, kind }, orderBy: { version: 'desc' }, select: { id: true, version: true, content: true } }),
    db.projectContentApproval.findMany({ where: { clientId, projectId, contentType: 'section' }, select: { contentId: true } }),
  ]);
  const ok = new Set(approvals.map((a) => a.contentId));
  return rows.find((r) => ok.has(r.id)) ?? null;
}

/**
 * The project-level sections the agent sees (contracts-e022 §7 `project_sections`, confirmed with the RL Gym): each
 * section of a kind without a built-in screen that declares at least one agent-visible field, at its newest confirmed
 * version, with only those fields' values (possibly none filled in), in the template's order. The RL Gym blocks a task
 * whose body lacks such a section, so one is never left out for being empty; one with only private fields never goes.
 */
export async function projectSectionsNow(db: Db | Tx, clientId: string, projectId: string, form: TemplateProfileV2): Promise<ProjectSectionView[]> {
  const out: ProjectSectionView[] = [];
  for (const s of projectSectionsOf(form)) {
    const shown = s.fields.filter((f) => (f.visibility ?? 'author_and_agent') === 'author_and_agent');
    if (hasBuiltInScreen(s.kind as SectionKind, 'project') || !shown.length) continue;
    const row = await confirmedSection(db, clientId, projectId, s.key, s.kind);
    const parsed = FieldValues.safeParse(row?.content);
    if (!row || !parsed.success) continue;
    const values = Object.fromEntries(
      shown
        .flatMap((f) => {
          const v = parsed.data.values[f.key];
          return v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) ? [] : [[f.key, v] as const];
        }),
    );
    out.push({ key: s.key, title: s.title, kind: s.kind, version: row.version, values });
  }
  return out;
}

export async function taskContextV2(db: Db | Tx, clientId: string, project: Project, form: TemplateProfileV2): Promise<TaskContextV2> {
  const lib = await revisionParts(db, clientId, project.id, null);
  const latestPerKey = new Map<string, ReturnType<typeof profileView>>();
  for (const p of await confirmedProfiles(db, clientId, project.id)) if (!latestPerKey.has(p.profileKey)) latestPerKey.set(p.profileKey, profileView(p));
  const binding = InputsBinding.safeParse((await confirmedSection(db, clientId, project.id, sectionOf(form, 'inputs', 'project')?.key, 'inputs'))?.content);
  const defaults = RubricDefaults.safeParse((await confirmedSection(db, clientId, project.id, sectionOf(form, 'rubric', 'project')?.key, 'rubric'))?.content);
  const setup = await setupState(db, clientId, project);
  return {
    libraryRevision: lib ? { revision: lib.rev.revision, exportId: lib.rev.exportId, sha256: lib.rev.bytesSha256 } : null,
    sops: lib?.sops ?? [],
    rules: lib?.rules ?? [],
    // D-171: the Applicable rules picker reads the revision from here (no separate route or feature switch).
    ...(lib && taskSectionsOf(form).some((s) => s.kind === 'rules') ? { ruleLibrary: lib.ruleLibrary() } : {}),
    ...(lib?.library ? { library: lib.library } : {}),
    profiles: [...latestPerKey.values()],
    environment: binding.success ? binding.data.environment : null,
    dataset: binding.success ? { alias: binding.data.dataset.alias, version: binding.data.dataset.version, versions: await datasetVersions(db, clientId, binding.data.dataset.alias) } : null,
    rubricDefaults: defaults.success ? defaults.data : null,
    projectSections: await projectSectionsNow(db, clientId, project.id, form),
    ready: setup.model === 'v2' && setup.ready,
  };
}

/** The context an approved task was checked against, rebuilt from the pins in its record. */
export async function pinnedContextV2(db: Db | Tx, clientId: string, project: Project, pins: TaskPinsV2): Promise<TaskContextV2> {
  const lib = pins.libraryRevision ? await revisionParts(db, clientId, project.id, pins.libraryRevision.revision) : null;
  const confirmed = await confirmedProfiles(db, clientId, project.id);
  const profile = pins.profile ? confirmed.find((p) => p.profileKey === pins.profile!.key && p.version === pins.profile!.version) : undefined;
  return {
    libraryRevision: lib ? { revision: lib.rev.revision, exportId: lib.rev.exportId, sha256: lib.rev.bytesSha256 } : null,
    sops: lib?.sops ?? [],
    rules: lib?.rules ?? [],
    profiles: profile ? [profileView(profile)] : [],
    environment: pins.environment,
    dataset: pins.dataset ? { ...pins.dataset, versions: await datasetVersions(db, clientId, pins.dataset.alias) } : null,
    rubricDefaults: null,
    // The re-checks against the pins don't read the project's settings; the envelope issued at approval carries them.
    projectSections: [],
    ready: true,
  };
}

/**
 * The pins written into an approved record at approval: the newest published library revision, the profile the task
 * names (key and version, with its body's SHA-256), and the confirmed environment and dataset binding.
 */
export async function pinsNow(db: Db | Tx, clientId: string, project: Project, form: TemplateProfileV2, output: unknown, at: Date): Promise<TaskPinsV2> {
  const lib = await revisionParts(db, clientId, project.id, null);
  const factsKey = taskSectionsOf(form).find((s) => s.kind === 'facts')?.key;
  const facts = factsKey ? sectionValue(output, factsKey) : {};
  let profile: TaskPinsV2['profile'] = null;
  if (typeof facts.profileKey === 'string' && typeof facts.profileVersion === 'number') {
    const p = await db.projectProfile.findFirst({ where: { clientId, projectId: project.id, profileKey: facts.profileKey, version: facts.profileVersion }, select: { bodySha256: true } });
    if (p) profile = { key: facts.profileKey, version: facts.profileVersion, sha256: p.bodySha256 };
  }
  const binding = InputsBinding.safeParse((await confirmedSection(db, clientId, project.id, sectionOf(form, 'inputs', 'project')?.key, 'inputs'))?.content);
  return {
    libraryRevision: lib ? { id: lib.libraryId, revision: lib.rev.revision, sha256: lib.rev.bytesSha256 } : null,
    profile,
    environment: binding.success ? binding.data.environment : null,
    dataset: binding.success ? binding.data.dataset : null,
    pinnedAt: at.toISOString(),
  };
}

/** The task's checks in the shape every workbench shows (one failing check per problem, or one passing check). */
export function taskChecksV2(form: TemplateProfileV2, output: unknown, ctx: TaskContextV2, opts: V2CheckOptions = {}): TaskCheck[] {
  const problems = taskProblemsV2(form, output, ctx, opts);
  if (!problems.length) return [{ id: 'sections.complete', section: 'submit', ok: true, message: `Every section of ${form.catalogWorkflowName} is complete` }];
  return problems.map((p) => ({ id: `sections.${p.path}`, section: p.section, ok: false, message: p.message }));
}
