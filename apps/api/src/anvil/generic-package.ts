import { agentGraphProjection, agentProjection, coveredCaseValues, followUpsOf, type BenchmarkDiagnostic, type TemplateProfile, WorkflowGraph } from '@praxis/shared';
import type { ApprovedTaskRecord, Template } from '@prisma/client';
import { jcs, jcsBytes, JcsError, jcsSha256, sha256Hex } from './jcs';
import { caseSelectorOf } from '../tasks/task-service';
import { jointHashes, jointTemplateSpec, type JointTemplateSpec } from './joint-template';
import { declaredToolIds, TOOL_UNDECLARED, undeclaredTools, undeclaredToolMessage } from './tool-binding';
import { writeZip } from './zip';
import { benchmarkPrivatePart } from './benchmark';

/**
 * Generic authored-task export package for Anvil (`praxis.authored-task-export.v1`; Anvil's generic export API and
 * four confirmations, 11 Nov 2026). Layout: `praxis-export.json`, `forms/<profile>.json` (the published
 * authoring.profile, exactly), `tasks/<task>/actor.json` (the public projection Anvil recomputes) and
 * `private/<task>/reference.json` (the complete authored record, grader-only). Every file is RFC 8785 JSON, hashed with
 * JCS SHA-256. Content is synthetic; the review provenance is an opaque reference, never personnel data.
 *
 * Large exports are split into parts of at most 200 tasks and below Anvil's 1 MiB compressed bound, with one batch ID,
 * a consistent part count and unique indexes. Identifiers are derived from the content, so the same tasks always give
 * the same package (and a changed task gives a new package version, never a conflicting one).
 */
export const GENERIC_EXPORT_SCHEMA = 'praxis.authored-task-export.v1' as const;
export const MAX_TASKS_PER_PART = 200;
/** Anvil's compressed bound is 1,048,576 bytes; parts stay under it with room for the manifest's final batch numbers. */
export const MAX_PART_BYTES = 1_040_000;
const PRIVATE_VISIBILITIES = new Set(['private_reference', 'private_rubric', 'evaluation_private']);
/**
 * KYC v7 selector block (Anvil's written answers, 15 Nov 2026). A template whose case selector is not the state
 * (v7: `field: 'product'`, `source: 'S1.applicationType'`) gives each task entry
 * `case_selector: {field, value}` and, when `S1.exampleGoverningState` is filled, `coverage: {example_governing_state}`.
 * Anvil asked to confirm whether v6 packages should also carry `{field: 'governing_state'}`; this default (false) keeps
 * v6 packages byte-identical. Set to true only once that is agreed.
 */
export const CASE_SELECTOR_IN_STATE_PACKAGES = false;
const STATE_SELECTOR_FIELD = 'governing_state';

export interface PackageInput {
  record: ApprovedTaskRecord;
  template: Template;
}

/** Why a task could not be put in a package (Praxis-side; nothing was sent to Anvil for it). */
export interface PackageProblem {
  recordId: string;
  taskId: string;
  code: string;
  message: string;
}

export interface PackagePart {
  partIndex: number;
  partCount: number;
  packageId: string;
  /** Raw ZIP bytes and their SHA-256 (the retained-artifact hash). */
  zip: Buffer;
  zipSha256: string;
  /** Anvil's package identity: JCS SHA-256 of {manifest, files: path -> JCS SHA-256}. */
  packageSha256: string;
  manifest: Record<string, unknown>;
  /** Record IDs in this part, in manifest order; `taskIds[i]` is the manifest's tasks[i]. */
  recordIds: string[];
  taskIds: string[];
}

export interface BuiltPackages {
  batchId: string | null;
  parts: PackagePart[];
  problems: PackageProblem[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The authored record as Anvil receives it: profile reference, title header, S1-S8 and the agent view of the graph. */
export function authoredRecord(output: unknown): { authored: Record<string, unknown> } | { problem: { code: string; message: string } } {
  if (!isObj(output) || !isObj(output.profile) || !isObj(output.sections)) return { problem: { code: 'GENERIC_TASK_NOT_PROFILE', message: 'This task was not authored on a sections form, so it has no generic export.' } };
  const p = output.profile as { id?: unknown; version?: unknown };
  const authored: Record<string, unknown> = { profile: { id: p.id, version: p.version }, sections: output.sections };
  const title = isObj(output.header) ? output.header.title : undefined;
  if (typeof title === 'string') authored.header = { title };
  if (output.workflowGraph !== undefined && output.workflowGraph !== null) {
    const g = WorkflowGraph.safeParse(output.workflowGraph);
    if (!g.success) return { problem: { code: 'GENERIC_GRAPH_INVALID', message: 'The task’s workflow does not pass the graph schema.' } };
    // Only the agent view leaves Praxis: Anvil copies the authored graph into actor.json, so private artifact
    // declarations and rubric links must never be in it.
    authored.workflowGraph = agentGraphProjection(g.data);
  }
  return { authored };
}

/** Anvil's public projection (actor.json), computed exactly as Anvil recomputes it from the published form. */
export function actorProjection(form: Record<string, unknown>, authored: Record<string, unknown>): Record<string, unknown> {
  type Field = { key: string; type: string; visibility?: string; itemFields?: Field[] };
  const publicFields = (defs: Field[], values: unknown): Record<string, unknown> => {
    if (!isObj(values)) throw new Error('Section object required');
    const out: Record<string, unknown> = {};
    for (const f of defs) {
      if (!(f.key in values) || PRIVATE_VISIBILITIES.has(f.visibility ?? '') || f.type === 'criterion') continue;
      let v = values[f.key];
      if (f.itemFields?.length && Array.isArray(v)) v = v.filter(isObj).map((item) => publicFields(f.itemFields!, item));
      out[f.key] = structuredClone(v);
    }
    return out;
  };
  const source = isObj(authored.sections) ? authored.sections : {};
  const sections: Record<string, unknown> = {};
  for (const s of (form.sections as { key: string; fields?: Field[] }[]) ?? []) {
    const v = publicFields(s.fields ?? [], source[s.key] ?? {});
    // D-016: a procedure step's conditional follow-ups reach the agent with the step (only when a step has any, so
    // packages without them keep their exact bytes).
    if (s.key === 'S5' && Array.isArray(v.steps) && isObj(source.S5) && Array.isArray(source.S5.steps)) {
      const raw = (source.S5.steps as unknown[]).filter(isObj);
      v.steps = (v.steps as Record<string, unknown>[]).map((step, i) => {
        const f = followUpsOf(raw[i]);
        return f.length ? { ...step, followUps: f } : step;
      });
    }
    if (Object.keys(v).length) sections[s.key] = v;
  }
  const header = isObj(authored.header) ? authored.header : {};
  const s1 = isObj(source.S1) ? source.S1 : {};
  const result: Record<string, unknown> = { profile: { id: form.profileId, version: form.version }, title: 'title' in header ? header.title : 'title' in s1 ? s1.title : '', sections };
  if (authored.workflowGraph !== undefined && authored.workflowGraph !== null) result.workflowGraph = structuredClone(authored.workflowGraph);
  return result;
}

interface TaskFiles {
  input: PackageInput;
  spec: JointTemplateSpec;
  templateSha256: string;
  formPath: string;
  form: Record<string, unknown>;
  actor: Record<string, unknown>;
  privateRef: Record<string, unknown>;
  entry: Record<string, unknown>;
}

/** Opaque provenance of the human acceptance: the dataset record and its content hash. Never a person. */
const receiptRef = (r: ApprovedTaskRecord) => `praxis-approved-record:${r.id}:${r.contentHash.slice(0, 16)}`;

/**
 * The task entry's selector fields (see CASE_SELECTOR_IN_STATE_PACKAGES): the slot's case value is the selected value;
 * an authored value at the selector's source that differs is a problem, never guessed. No fields for a template
 * without a selector, or for a state selector while v6 stays unchanged.
 */
function selectorBlock(input: PackageInput, authored: Record<string, unknown>): { fields: Record<string, unknown> } | { problem: { code: string; message: string } } {
  const sel = caseSelectorOf(input.template.caseSelector);
  if (!sel || (sel.field === STATE_SELECTOR_FIELD && !CASE_SELECTOR_IN_STATE_PACKAGES)) return { fields: {} };
  const sections = isObj(authored.sections) ? authored.sections : {};
  const [sectionKey, fieldKey] = sel.source.split('.');
  const s = sectionKey ? sections[sectionKey] : undefined;
  const authoredValue = isObj(s) && fieldKey ? s[fieldKey] : undefined;
  // KYC Judgment v1 §16: a stratified selector (one task for every value) carries the task's covered list.
  if (sel.strategy === 'stratified') {
    const values = coveredCaseValues(sel, authored);
    if (!values?.length) return { problem: { code: 'GENERIC_CASE_SELECTOR_MISSING', message: `The task covers no ${sel.field} value: choose at least one in ${sel.source}.` } };
    return { fields: { case_selector: { field: sel.field, values, strategy: 'stratified' } } };
  }
  const slot = isObj(input.record.input) && isObj(input.record.input.slot) ? input.record.input.slot : {};
  // A slot made for another selector field (the template changed under it) is a conflict, never ignored.
  if (isObj(slot.case) && slot.case.field !== sel.field) return { problem: { code: 'GENERIC_CASE_SELECTOR_MISMATCH', message: `The task's slot is for ${String(slot.case.field)}, but its template selects tasks by ${sel.field}.` } };
  const slotCase = isObj(slot.case) && typeof slot.case.value === 'string' ? slot.case.value : undefined;
  const authoredText = typeof authoredValue === 'string' && authoredValue !== '' ? authoredValue : undefined;
  const value = slotCase ?? authoredText;
  if (!value) return { problem: { code: 'GENERIC_CASE_SELECTOR_MISSING', message: `The task has no ${sel.field} value (from its task slot or ${sel.source}).` } };
  if (slotCase && authoredText && authoredText !== slotCase) return { problem: { code: 'GENERIC_CASE_SELECTOR_MISMATCH', message: `The task's slot is ${sel.field} "${slotCase}" but ${sel.source} says "${authoredText}". Fix the task so they agree.` } };
  if (!sel.values.includes(value)) return { problem: { code: 'GENERIC_CASE_SELECTOR_UNKNOWN', message: `The task's ${sel.field} "${value}" is not one of the template's values (${sel.values.join(', ')}).` } };
  const s1 = isObj(sections.S1) ? sections.S1 : {};
  const example = typeof s1.exampleGoverningState === 'string' && s1.exampleGoverningState.trim() !== '' ? s1.exampleGoverningState : undefined;
  return { fields: { case_selector: { field: sel.field, value }, ...(example ? { coverage: { example_governing_state: example } } : {}) } };
}

/**
 * Package problems the author can fix in the task itself (D18). Any other package problem is the template's or RL
 * Gym's (form, publication, private exposure, size): it is reported as "not validated", never as a task repair.
 */
export const AUTHOR_FIXABLE_PACKAGE: ReadonlySet<string> = new Set(['GENERIC_GRAPH_INVALID', 'GENERIC_CASE_SELECTOR_MISSING', 'GENERIC_CASE_SELECTOR_MISMATCH', 'GENERIC_CASE_SELECTOR_UNKNOWN', 'GENERIC_NOT_CANONICAL', 'GENERIC_PROJECTION_FAILED', TOOL_UNDECLARED]);

/**
 * D18: the per-task package checks for one task, before or after it has an approved record (the record's identity
 * only labels the entry). Null when the task packages cleanly.
 */
export function taskPackageProblem(input: PackageInput): PackageProblem | null {
  const t = taskFiles(input);
  return 'code' in t ? t : null;
}

function taskFiles(input: PackageInput, opts: { checkTools?: boolean } = {}): TaskFiles | PackageProblem {
  const { record, template } = input;
  const base = { recordId: record.id, taskId: record.taskInstanceId };
  if (template.status !== 'PUBLISHED' && template.status !== 'RETIRED') return { ...base, code: 'GENERIC_TEMPLATE_NOT_PUBLISHED', message: 'The task’s template version is not published.' };
  const spec = jointTemplateSpec(template);
  if (!spec) return { ...base, code: 'GENERIC_TEMPLATE_NOT_JOINT', message: 'This template version has no RL Gym execution part (it was not proposed by RL Gym as a joint template spec), so RL Gym cannot take its tasks yet.' };
  const a = authoredRecord(record.output);
  if ('problem' in a) return { ...base, ...a.problem };
  const form = spec.authoring.profile;
  const ref = a.authored.profile as { id: unknown; version: unknown };
  if (ref.id !== form.profileId || ref.version !== form.version) return { ...base, code: 'GENERIC_FORM_MISMATCH', message: `The task was authored on form ${String(ref.id)} v${String(ref.version)}, not the template’s ${String(form.profileId)} v${String(form.version)}.` };
  // APR-13d: every non-blank procedure step tool must be one of the template's declared tool IDs.
  const tools = undeclaredTools(spec.execution, a.authored.sections);
  if (tools.length && opts.checkTools !== false) return { ...base, code: TOOL_UNDECLARED, message: undeclaredToolMessage(tools, spec.execution) };
  try {
    const actor = actorProjection(form, a.authored);
    // Anvil copies whole items of structured fields into actor.json; Praxis hides private sub-fields (e.g. a policy
    // citation's rationale). A task is sent only when Anvil's public view equals Praxis's agent view, so nothing
    // private can reach an agent through the export.
    // The form is Praxis's own schema, so Praxis's allow-list projection applies to it directly.
    const praxisView = form.storage === 'canonical' ? null : agentProjection(form as unknown as TemplateProfile, record.output);
    if (!praxisView || jcs((praxisView as { sections?: unknown }).sections ?? {}) !== jcs(actor.sections)) return { ...base, code: 'GENERIC_PRIVATE_EXPOSURE', message: 'RL Gym’s public view of this task would include fields ADI Forge keeps private (for example a policy citation’s rationale), so it is not sent. The published form must declare those sub-fields as private.' };
    const privateRef = { purpose: 'grader_only_reference_and_rubric', access: 'private_rubric', authored: a.authored };
    const formPath = `forms/${String(form.profileId)}.json`;
    const taskId = record.taskInstanceId;
    const { template_sha256 } = jointHashes(spec);
    const selector = selectorBlock(input, a.authored);
    if ('problem' in selector) return { ...base, ...selector.problem };
    const entry = {
      task_id: taskId,
      revision_id: record.id,
      template: { id: spec.template_id, version: spec.version, sha256: template_sha256 },
      form: { path: formPath, sha256: jcsSha256(form) },
      actor: { path: `tasks/${taskId}/actor.json`, sha256: jcsSha256(actor) },
      private_assets: [{ path: `private/${taskId}/reference.json`, sha256: jcsSha256(privateRef), purpose: 'grader_only_reference_and_rubric', access: 'private_rubric' }],
      agent_mode: template.agentMode,
      review: { status: 'approved', revision_id: record.id, receipt_ref: receiptRef(record) },
      ...selector.fields,
    };
    return { input, spec, templateSha256: template_sha256, formPath, form, actor, privateRef, entry };
  } catch (e) {
    if (e instanceof JcsError) return { ...base, code: 'GENERIC_NOT_CANONICAL', message: `The task cannot be written as RFC 8785 JSON: ${e.message}.` };
    return { ...base, code: 'GENERIC_PROJECTION_FAILED', message: 'The task’s sections do not fit its published form.' };
  }
}

/**
 * The JCS SHA-256 of each file a task contributes to a package (form, actor.json, private reference.json), as the
 * export declares them; or the package problem when the task cannot be packaged. `checkTools: false` hashes content
 * that predates the APR-13d tool check (a corrected task's predecessor), never to build a package.
 */
export function taskAssetHashes(input: PackageInput, opts: { checkTools?: boolean } = {}): { form: string; actor: string; reference: string } | PackageProblem {
  const t = taskFiles(input, opts);
  if ('code' in t) return t;
  return { form: jcsSha256(t.form), actor: jcsSha256(t.actor), reference: jcsSha256(t.privateRef) };
}

function assemble(tasks: TaskFiles[], ids: { packageId: string; batchId: string; partIndex: number; partCount: number }) {
  const manifest = {
    schema_version: GENERIC_EXPORT_SCHEMA,
    package_id: ids.packageId,
    package_version: '1',
    batch: { id: ids.batchId, part_index: ids.partIndex, part_count: ids.partCount },
    content_classification: 'synthetic',
    tasks: tasks.map((t) => t.entry),
    execution: { location: 'anvil_only', paid_calls: false },
  };
  const files = new Map<string, unknown>([['praxis-export.json', manifest]]);
  for (const t of tasks) {
    files.set(t.formPath, t.form);
    files.set((t.entry.actor as { path: string }).path, t.actor);
    files.set((t.entry.private_assets as { path: string }[])[0]!.path, t.privateRef);
  }
  const paths = [...files.keys()].sort();
  const zip = writeZip(paths.map((p) => ({ path: p, bytes: jcsBytes(files.get(p)) })));
  const packageSha256 = jcsSha256({ manifest, files: Object.fromEntries(paths.map((p) => [p, jcsSha256(files.get(p))])) });
  return { manifest, zip, packageSha256 };
}

/**
 * Builds the export packages for approved records (one per task, in the given order). Tasks Praxis cannot package
 * are returned as problems and left out; a form path that two different forms would share is a problem too.
 */
export function buildGenericPackages(inputs: PackageInput[], scope: { projectId: string }): BuiltPackages {
  const problems: PackageProblem[] = [];
  const ready: TaskFiles[] = [];
  const forms = new Map<string, string>();
  for (const input of inputs) {
    const t = taskFiles(input);
    if ('code' in t) {
      problems.push(t);
      continue;
    }
    const formHash = jcsSha256(t.form);
    const known = forms.get(t.formPath);
    if (known && known !== formHash) {
      problems.push({ recordId: input.record.id, taskId: input.record.taskInstanceId, code: 'GENERIC_FORM_CONFLICT', message: `Two different forms are published as ${t.formPath}; export them separately.` });
      continue;
    }
    forms.set(t.formPath, formHash);
    ready.push(t);
  }
  // A case-selector template's tasks cover its values together: when one task's selector value is missing, unknown or
  // conflicting, none of that template version's tasks is sent, so an export never silently lacks a value.
  const selectorBlocked = new Set(inputs.filter((i) => problems.some((p) => p.recordId === i.record.id && p.code.startsWith('GENERIC_CASE_SELECTOR_'))).map((i) => i.template.id));
  if (selectorBlocked.size) {
    for (const t of ready.filter((r) => selectorBlocked.has(r.input.template.id)))
      problems.push({ recordId: t.input.record.id, taskId: t.input.record.taskInstanceId, code: 'GENERIC_CASE_SELECTOR_BATCH_BLOCKED', message: 'Not sent: another task of this template has a selector problem, and the template’s tasks are sent together. Fix that task first.' });
    ready.splice(0, ready.length, ...ready.filter((r) => !selectorBlocked.has(r.input.template.id)));
  }
  if (!ready.length) return { batchId: null, parts: [], problems };

  // Content-derived batch identity: the same tasks (same revisions, templates and files) give the same IDs.
  const batchHash = jcsSha256({ project: scope.projectId, tasks: ready.map((t) => t.entry) }).slice(0, 24);
  const batchId = `praxis-${batchHash}`;
  const ids = (i: number, n: number) => ({ packageId: `praxis-${batchHash}-p${i}`, batchId, partIndex: i, partCount: n });

  // Greedy split by task count and compressed size (sized with a placeholder part count, then rebuilt).
  const groups: TaskFiles[][] = [];
  let current: TaskFiles[] = [];
  for (const t of ready) {
    const trial = [...current, t];
    if (trial.length > MAX_TASKS_PER_PART || assemble(trial, ids(9999, 9999)).zip.length > MAX_PART_BYTES) {
      if (!current.length) {
        problems.push({ recordId: t.input.record.id, taskId: t.input.record.taskInstanceId, code: 'GENERIC_TASK_TOO_LARGE', message: 'This one task is larger than RL Gym’s 1 MiB package bound.' });
        continue;
      }
      groups.push(current);
      current = [t];
      if (assemble(current, ids(9999, 9999)).zip.length > MAX_PART_BYTES) {
        problems.push({ recordId: t.input.record.id, taskId: t.input.record.taskInstanceId, code: 'GENERIC_TASK_TOO_LARGE', message: 'This one task is larger than RL Gym’s 1 MiB package bound.' });
        current = [];
      }
    } else current = trial;
  }
  if (current.length) groups.push(current);

  const parts = groups.map((g, i) => {
    const built = assemble(g, ids(i + 1, groups.length));
    return {
      partIndex: i + 1,
      partCount: groups.length,
      packageId: ids(i + 1, groups.length).packageId,
      zip: built.zip,
      zipSha256: sha256Hex(built.zip),
      packageSha256: built.packageSha256,
      manifest: built.manifest,
      recordIds: g.map((t) => t.input.record.id),
      taskIds: g.map((t) => t.input.record.taskInstanceId),
    };
  });
  return { batchId, parts, problems };
}

/**
 * One approved task revision as the new RL Gym fetches it by hash (`praxis.authored-task-package.v1`; design
 * docs/design/FORGE-RLGYM-V2-DESIGN.md part 1). RL Gym stores the `actor` and `private` parts separately and checks the
 * package against `package_sha256`, the SHA-256 of its canonical JSON. `actor` is the agent's view (Anvil's public
 * projection, as in the ZIP's actor.json); `private` is the grader-only reference (as in reference.json). Same checks
 * as the ZIP export, so a task that cannot be exported has no package.
 */
export const TASK_PACKAGE_SCHEMA = 'praxis.authored-task-package.v1' as const;

export function buildTaskPackage(input: PackageInput, revision: number, benchmark: unknown = null, clauses: Record<string, unknown>[] = [], diagnostics: readonly BenchmarkDiagnostic[] = []): { package: Record<string, unknown>; packageSha256: string; bytes: Buffer } | PackageProblem {
  const t = taskFiles(input);
  if ('code' in t) return t;
  const entry = t.entry as { template: unknown; form: { sha256: string }; agent_mode: unknown; review: unknown };
  const form = t.form as { profileId?: unknown; version?: unknown };
  const tools = declaredToolIds(t.spec.execution);
  const authored = t.privateRef.authored as { sections?: Record<string, unknown> };
  const s7 = authored.sections?.S7;
  // Add reporting-only rows to the legacy private package, after public projection and validation.
  const privateRef = diagnostics.length && isObj(s7) && Array.isArray(s7.criteria)
    ? { ...t.privateRef, authored: { ...authored, sections: { ...authored.sections, S7: { ...s7, diagnostic_checks: diagnostics } } } }
    : t.privateRef;
  const pkg = {
    schema: TASK_PACKAGE_SCHEMA,
    task_id: input.record.taskInstanceId,
    revision,
    revision_id: input.record.id,
    template: entry.template,
    form: { profile_id: form.profileId, version: form.version, sha256: entry.form.sha256 },
    agent_mode: entry.agent_mode,
    content_classification: 'synthetic',
    review: entry.review,
    // RL Gym (22 Nov): `actor.tools`, when present, is the list of operations the agent may call; every other call is
    // refused. Forge sends the template's declared tool IDs; a template that declares none sends no list (an empty
    // list would refuse every call).
    actor: tools?.length ? { ...t.actor, tools } : t.actor,
    // AUTHORING-SPEC 1.6 / 2.4: slice tags, the focused edge case and (sme templates) the slot values. Added only when
    // present, so packages of other templates keep their bytes and hashes.
    // E-002: the cited clause versions with their approved conditions, only when there are any (bytes unchanged otherwise).
    private: { ...privateRef, ...benchmarkPrivatePart(input.template, authored.sections, benchmark), ...(clauses.length ? { clauses } : {}) },
  };
  // RFC 8785 bytes, as every product hashes them. RL Gym's import still re-serialises with Python's encoder, which
  // differs for non-integer numbers (criterion weights such as 0.5); RL Gym is changing to hash the raw body (22 Nov).
  try {
    const bytes = jcsBytes(pkg);
    return { package: pkg, packageSha256: sha256Hex(bytes), bytes };
  } catch (e) {
    if (e instanceof JcsError) return { recordId: input.record.id, taskId: input.record.taskInstanceId, code: 'GENERIC_NOT_CANONICAL', message: `The task cannot be written as RFC 8785 JSON: ${e.message}.` };
    throw e;
  }
}

/** For tests and diagnostics: the canonical text of a value (never logged with private content). */
export const canonicalText = jcs;
