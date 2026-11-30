import { isEmpty, sectionFieldProblems } from './helpers';
import type { TemplateProfileField } from './schema';
import { GRADER_KINDS, taskSectionsOf, templateSectionsOf, type GraderKind, type ProfileSectionV2, type TemplateProfileV2 } from './v2';

/**
 * E-021 §3.5 step 4: a task (one scenario) authored in the template's task-level sections, in its order, with one screen
 * and one check set per kind. The content lives in `TaskInstance.output.sections[<section key>]`:
 * - any kind with declared fields (task, facts, inputs, constraints…): the field values, as on an S1–S8 form;
 * - facts: also the bank profile the task is written against (`profileKey`, `profileVersion`);
 * - sop: `{primary, conditional[]}`, SOP ids from the project's published library revision;
 * - procedure: the declared field values under `values`, and `decisionPoints[]` (step → rule → conditional SOP → record);
 * - cases: `cases[]`, each a base fixture with one change, the hidden expected outcome (decision, evidence ids, state,
 *   ordered tool events, critical controls) and the scripted tool outcomes that produce it;
 * - rubric: `criteria[]` in the template's declared scale, the pass mark and the critical failures.
 * Hidden content (cases, rubric, private fields) never reaches the agent view.
 */
export const TASK_V2_MODEL = 'sections-by-kind.v1' as const;

export interface SopLinks {
  primary?: string;
  conditional?: string[];
}
export interface DecisionPoint {
  step: string;
  ruleId?: string;
  sopId?: string;
  record: string[];
}
export interface ExpectedEvent {
  /** The environment operation (tool), for example route_referral. */
  operationId: string;
  /** Optional argument values the call must carry (for example {"queue": "IN-DUTY-OFFICER-BACKUP"}). */
  argumentsMatch?: Record<string, unknown>;
  /** What the call returned: accepted, rejected, unconfirmed… */
  result: string;
}
export interface StateExpectation {
  collection: string;
  /** Which record, for example "case_id=INV-101". */
  match: string;
  fields: Record<string, unknown>;
}
export interface ScriptStep {
  operationId: string;
  /** Which call of that operation in the episode (1 = the first). */
  callN: number;
  returns: Record<string, unknown>;
}
export interface TaskCase {
  caseId: string;
  baseFixture?: { datasetAlias: string; datasetVersion: number; caseId: string } | null;
  change: string;
  variant?: string;
  clock?: { now: string };
  expected: { decision: string; evidenceIds: string[]; state: StateExpectation[]; events: ExpectedEvent[]; criticalControls: string[] };
  script: ScriptStep[];
}
export interface RubricCriterion {
  criterionId: string;
  text: string;
  points: number;
  award: 'all_or_zero' | 'weighted' | 'anchored';
  grader: { kind: GraderKind; configRef?: string };
  anchors?: string[];
}
export interface RubricContent {
  criteria: RubricCriterion[];
  passMark: number;
  criticalFailures: string[];
}

export interface TaskOutputV2 extends Record<string, unknown> {
  profile: { id: string; version: number; model: 'v2' };
  header: { title?: string };
  sections: Record<string, Record<string, unknown>>;
}

/** What the project gives a task to link to (from its setup), read by the checks and the screens. */
export interface TaskContextV2 {
  libraryRevision: { revision: number; exportId: string; sha256: string } | null;
  sops: { sopId: string; title: string; version: number }[];
  rules: { ruleId: string; title: string }[];
  profiles: { key: string; version: number; name: string; entity: string }[];
  dataset: { alias: string; version: number; caseIds: string[] | null } | null;
  rubricDefaults: { passMark: number; criticalFailures: string[] } | null;
  /** Project readiness (every project-level section passes). */
  ready: boolean;
}

export interface TaskProblemV2 {
  section: string;
  path: string;
  message: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : []);

/** The final decision values the template's output contract allows, when it lists them. */
export function decisionsOf(form: TemplateProfileV2): string[] | null {
  const d = (form.outputContract as { properties?: { decision?: { enum?: unknown } } } | undefined)?.properties?.decision?.enum;
  return Array.isArray(d) && d.every((x) => typeof x === 'string') ? (d as string[]) : null;
}

/** True when the output was written in this v2 form. */
export const appliesV2 = (form: TemplateProfileV2, output: unknown) => isObj(output) && isObj(output.profile) && output.profile.id === form.profileId && output.profile.model === 'v2';

export function emptyTaskOutputV2(form: TemplateProfileV2): TaskOutputV2 {
  return { profile: { id: form.profileId, version: form.version, model: 'v2' }, header: {}, sections: Object.fromEntries(taskSectionsOf(form).map((s) => [s.key, {}])) };
}

export function sectionValue(output: unknown, key: string): Record<string, unknown> {
  const s = isObj(output) && isObj(output.sections) ? output.sections[key] : undefined;
  return isObj(s) ? s : {};
}

/** The task's title (from the form's title field). */
export function taskTitleV2(form: TemplateProfileV2, output: unknown): string {
  const [sk, fk] = form.titleField.split('.');
  const v = sectionValue(output, sk!)[fk!];
  return typeof v === 'string' ? v : '';
}

/** Save-time shape: the output names this form, and holds only this form's task-level sections, each a record. */
export function taskShapeProblemsV2(form: TemplateProfileV2, output: unknown): string[] {
  if (!isObj(output)) return ['The draft must be a record'];
  if (!appliesV2(form, output)) return [`The draft must name the form ${form.profileId} (profile.id and model "v2")`];
  if (!isObj(output.sections)) return ['sections must be a record'];
  const keys = new Set(taskSectionsOf(form).map((s) => s.key));
  const out: string[] = [];
  for (const [k, v] of Object.entries(output.sections)) {
    if (!keys.has(k)) out.push(`sections.${k}: not a task section of this form`);
    else if (!isObj(v)) out.push(`sections.${k}: must be a record`);
  }
  return out;
}

/** A lookup for field conditions across the task's sections (`<section>.<field>`). */
function lookupFor(output: unknown) {
  return (ref: string) => {
    const [s, k] = ref.split('.');
    const sec = sectionValue(output, s!);
    const values = isObj(sec.values) ? sec.values : sec;
    return k ? values[k] : undefined;
  };
}

function fieldValuesOf(section: ProfileSectionV2, content: Record<string, unknown>): Record<string, unknown> {
  // The procedure kind keeps its declared fields under `values`; every other kind keeps them at the top.
  return section.kind === 'procedure' ? (isObj(content.values) ? content.values : {}) : content;
}

const CASE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/;
const ISO_DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

/** Every reason the task is not complete, section by section, in plain words. Pure. */
export function taskProblemsV2(form: TemplateProfileV2, output: unknown, ctx: TaskContextV2): TaskProblemV2[] {
  const out: TaskProblemV2[] = [];
  const push = (section: string, path: string, message: string) => out.push({ section, path, message });
  const lookup = lookupFor(output);
  const hasProfiles = form.sections.some((s) => s.kind === 'profile' && s.level === 'project');
  const sopLinks = taskSectionsOf(form).find((s) => s.kind === 'sop');
  const conditional = new Set(sopLinks ? strs((sectionValue(output, sopLinks.key) as SopLinks).conditional) : []);
  const decisions = decisionsOf(form);

  for (const s of taskSectionsOf(form)) {
    const c = sectionValue(output, s.key);
    if (s.fields.length) for (const p of sectionFieldProblems(s.key, s.fields as TemplateProfileField[], fieldValuesOf(s, c), lookup)) push(s.key, p.path, p.message);
    switch (s.kind) {
      case 'facts': {
        if (!hasProfiles) break;
        const key = str(c.profileKey);
        const p = ctx.profiles.find((x) => x.key === key);
        if (!key) push(s.key, `${s.key}.profileKey`, 'Bank profile: required');
        else if (!p) push(s.key, `${s.key}.profileKey`, `Bank profile: "${key}" is not a confirmed profile of this project`);
        else if (c.profileVersion !== p.version) push(s.key, `${s.key}.profileVersion`, `Bank profile: ${p.name} is now at confirmed version ${p.version}; choose it again`);
        break;
      }
      case 'sop': {
        const l = c as SopLinks;
        const known = new Set(ctx.sops.map((x) => x.sopId));
        if (!ctx.libraryRevision || !ctx.sops.length) push(s.key, `${s.key}.primary`, 'No published library revision has approved SOPs yet; ask the PM to publish one');
        const primary = str(l.primary);
        if (!primary) push(s.key, `${s.key}.primary`, 'Primary SOP: required');
        else if (ctx.sops.length && !known.has(primary)) push(s.key, `${s.key}.primary`, `Primary SOP: ${primary} is not an approved SOP of the published library revision`);
        for (const id of strs(l.conditional)) {
          if (id === primary) push(s.key, `${s.key}.conditional`, `Conditional SOPs: ${id} is already the primary SOP`);
          else if (ctx.sops.length && !known.has(id)) push(s.key, `${s.key}.conditional`, `Conditional SOPs: ${id} is not an approved SOP of the published library revision`);
        }
        break;
      }
      case 'procedure': {
        const dps = Array.isArray(c.decisionPoints) ? (c.decisionPoints as unknown[]) : [];
        if (!dps.length) push(s.key, `${s.key}.decisionPoints`, 'Decision points: add at least one (step, the rule that decides it, the SOP it leads to, what to record)');
        const rules = new Set(ctx.rules.map((r) => r.ruleId));
        dps.forEach((raw, i) => {
          const d = (isObj(raw) ? raw : {}) as Partial<DecisionPoint>;
          const at = `${s.key}.decisionPoints[${i}]`;
          if (!str(d.step)) push(s.key, `${at}.step`, `Decision point ${i + 1}: the step is required`);
          if (str(d.ruleId) && ctx.rules.length && !rules.has(str(d.ruleId))) push(s.key, `${at}.ruleId`, `Decision point ${i + 1}: rule ${str(d.ruleId)} is not in the published library revision`);
          if (str(d.sopId) && !conditional.has(str(d.sopId))) push(s.key, `${at}.sopId`, `Decision point ${i + 1}: ${str(d.sopId)} is not one of this task’s conditional SOPs`);
          if (!strs(d.record).length) push(s.key, `${at}.record`, `Decision point ${i + 1}: say what the agent must record`);
        });
        break;
      }
      case 'cases': {
        const cases = Array.isArray(c.cases) ? (c.cases as unknown[]) : [];
        if (!cases.length) push(s.key, `${s.key}.cases`, 'Test cases: add at least one case with its hidden expected outcome');
        const ids = new Set<string>();
        cases.forEach((raw, i) => {
          const k = (isObj(raw) ? raw : {}) as Partial<TaskCase>;
          const at = `${s.key}.cases[${i}]`;
          const name = str(k.caseId) || `Case ${i + 1}`;
          if (!CASE_ID.test(str(k.caseId))) push(s.key, `${at}.caseId`, `${name}: the case id is required (letters, digits, - _ .)`);
          else if (ids.has(str(k.caseId))) push(s.key, `${at}.caseId`, `${name}: the case id is used twice`);
          ids.add(str(k.caseId));
          if (ctx.dataset) {
            const f = k.baseFixture;
            if (!f || !str(f.caseId)) push(s.key, `${at}.baseFixture`, `${name}: choose the base fixture from dataset ${ctx.dataset.alias} ${ctx.dataset.version}`);
            else if (f.datasetAlias !== ctx.dataset.alias || f.datasetVersion !== ctx.dataset.version) push(s.key, `${at}.baseFixture`, `${name}: the base fixture is from ${f.datasetAlias} ${f.datasetVersion}, but the project binds ${ctx.dataset.alias} ${ctx.dataset.version}`);
            else if (ctx.dataset.caseIds && !ctx.dataset.caseIds.includes(f.caseId)) push(s.key, `${at}.baseFixture`, `${name}: fixture ${f.caseId} is not in dataset ${ctx.dataset.alias} ${ctx.dataset.version}`);
          }
          if (!str(k.change)) push(s.key, `${at}.change`, `${name}: describe the fixture change`);
          if (k.clock !== undefined && !(isObj(k.clock) && ISO_DATETIME.test(str(k.clock.now)))) push(s.key, `${at}.clock`, `${name}: the case clock must be a date and time (2026-11-18T10:30:00)`);
          const e = (isObj(k.expected) ? k.expected : {}) as Partial<TaskCase['expected']>;
          const decision = str(e.decision);
          if (!decision) push(s.key, `${at}.expected.decision`, `${name}: the expected decision is required`);
          else if (decisions && !decisions.includes(decision)) push(s.key, `${at}.expected.decision`, `${name}: "${decision}" is not an allowed decision (${decisions.join(', ')})`);
          (Array.isArray(e.events) ? e.events : []).forEach((ev, j) => {
            if (!isObj(ev) || !str(ev.operationId) || !str(ev.result)) push(s.key, `${at}.expected.events[${j}]`, `${name}: event ${j + 1} needs the operation and its result`);
          });
          (Array.isArray(e.state) ? e.state : []).forEach((st, j) => {
            if (!isObj(st) || !str(st.collection) || !str(st.match) || !isObj(st.fields) || !Object.keys(st.fields).length) push(s.key, `${at}.expected.state[${j}]`, `${name}: expected state ${j + 1} needs the record, how to find it and at least one field`);
          });
          (Array.isArray(k.script) ? k.script : []).forEach((sc, j) => {
            if (!isObj(sc) || !str(sc.operationId) || !Number.isInteger(sc.callN) || (sc.callN as number) < 1 || !isObj(sc.returns)) push(s.key, `${at}.script[${j}]`, `${name}: scripted outcome ${j + 1} needs the operation, which call (1, 2…) and what it returns`);
          });
          if (!decision && !(Array.isArray(e.events) && e.events.length) && !(Array.isArray(e.state) && e.state.length)) push(s.key, `${at}.expected`, `${name}: the hidden expected outcome is empty`);
        });
        break;
      }
      case 'rubric': {
        const sc = form.declaredScale;
        const r = c as Partial<RubricContent>;
        const criteria = Array.isArray(r.criteria) ? (r.criteria as unknown[]) : [];
        const allowed = new Set<string>(form.graderKinds ?? GRADER_KINDS);
        if (!criteria.length) push(s.key, `${s.key}.criteria`, 'Rubric: add the criteria');
        if (sc?.criteria !== undefined && criteria.length && criteria.length !== sc.criteria) push(s.key, `${s.key}.criteria`, `Rubric: the template’s scale has exactly ${sc.criteria} criteria (now ${criteria.length})`);
        const ids = new Set<string>();
        let total = 0;
        criteria.forEach((raw, i) => {
          const k = (isObj(raw) ? raw : {}) as Partial<RubricCriterion>;
          const at = `${s.key}.criteria[${i}]`;
          const name = str(k.criterionId) || `Criterion ${i + 1}`;
          if (!str(k.criterionId)) push(s.key, `${at}.criterionId`, `Criterion ${i + 1}: an id is required (C1, C2…)`);
          else if (ids.has(str(k.criterionId))) push(s.key, `${at}.criterionId`, `${name}: the id is used twice`);
          ids.add(str(k.criterionId));
          if (!str(k.text)) push(s.key, `${at}.text`, `${name}: say what earns the points`);
          if (typeof k.points !== 'number' || !(k.points > 0)) push(s.key, `${at}.points`, `${name}: points must be above 0`);
          else {
            total += k.points;
            if (sc?.pointsEach !== undefined && k.points !== sc.pointsEach) push(s.key, `${at}.points`, `${name}: each criterion is worth ${sc.pointsEach} points in this template`);
          }
          const award = sc?.kind === 'all_or_zero' ? 'all_or_zero' : sc?.kind;
          if (award && k.award !== award) push(s.key, `${at}.award`, `${name}: the template’s scale is ${award === 'all_or_zero' ? 'all or zero' : award}`);
          if (k.award === 'anchored' && strs(k.anchors).length < 2) push(s.key, `${at}.anchors`, `${name}: an anchored criterion needs at least two anchors`);
          if (!k.grader || !allowed.has(k.grader.kind)) push(s.key, `${at}.grader`, `${name}: choose how it is graded (${[...allowed].join(', ')})`);
        });
        if (sc && criteria.length && Math.abs(total - sc.total) > 1e-9) push(s.key, `${s.key}.criteria`, `Rubric: points must add up to ${sc.total} (now ${total})`);
        if (typeof r.passMark !== 'number') push(s.key, `${s.key}.passMark`, 'Rubric: the pass mark is required');
        else if (sc && (r.passMark < 0 || r.passMark > sc.total)) push(s.key, `${s.key}.passMark`, `Rubric: the pass mark must be between 0 and ${sc.total}`);
        break;
      }
      default:
        break;
    }
  }
  if (!ctx.ready) push('project', 'project.ready', 'The project’s setup is not finished yet (Setup tab); the PM finishes it before tasks are submitted');
  return out;
}

// ───────────────────────── the agent view ─────────────────────────

type Field = TemplateProfileField;
const visible = (f: { visibility?: string }) => (f.visibility ?? 'author_and_agent') === 'author_and_agent';
function projectValue(f: Field, v: unknown): unknown {
  if (!Array.isArray(v) || !f.itemFields?.length) return v;
  return v.map((item) => (isObj(item) ? Object.fromEntries((f.itemFields ?? []).filter((x) => visible(x) && x.key in item).map((x) => [x.key, projectValue(x as Field, item[x.key])])) : item));
}
function visibleValues(fields: Field[], values: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const f of fields) if (visible(f) && !isEmpty(values[f.key])) out[f.key] = projectValue(f, values[f.key]);
  return out;
}

export interface AgentViewSection {
  key: string;
  title: string;
  kind: string;
  content: Record<string, unknown>;
}

/**
 * What the agent receives, under the template's own section titles and order (E-021 §3.3): agent-visible fields, the
 * designer's template-level content, the SOP links and the decision points. Never the cases, their keys or the rubric.
 */
export function agentViewV2(form: TemplateProfileV2, output: unknown, ctx?: Pick<TaskContextV2, 'sops' | 'profiles'>): { title: string; sections: AgentViewSection[]; hidden: string[] } {
  const sections: AgentViewSection[] = [];
  const hidden: string[] = [];
  for (const s of templateSectionsOf(form)) {
    const content = visibleValues(s.fields as Field[], s.content ?? {});
    if (Object.keys(content).length) sections.push({ key: s.key, title: s.title, kind: s.kind, content });
  }
  for (const s of taskSectionsOf(form)) {
    const c = sectionValue(output, s.key);
    if (s.kind === 'cases' || s.kind === 'rubric') {
      hidden.push(s.title);
      continue;
    }
    const content: Record<string, unknown> = visibleValues(s.fields as Field[], fieldValuesOf(s, c));
    if (s.fields.some((f) => !visible(f) && !isEmpty(fieldValuesOf(s, c)[f.key]))) hidden.push(`${s.title}: private fields`);
    if (s.kind === 'facts' && str(c.profileKey)) {
      const p = ctx?.profiles.find((x) => x.key === str(c.profileKey));
      content.bankProfile = p ? `${p.name} (${p.entity})` : str(c.profileKey);
    }
    if (s.kind === 'sop') {
      const l = c as SopLinks;
      const name = (id: string) => {
        const x = ctx?.sops.find((y) => y.sopId === id);
        return x ? `${id} ${x.title} (v${x.version})` : id;
      };
      if (str(l.primary)) content.primary = name(str(l.primary));
      if (strs(l.conditional).length) content.conditional = strs(l.conditional).map(name);
    }
    if (s.kind === 'procedure' && Array.isArray(c.decisionPoints)) content.decisionPoints = (c.decisionPoints as DecisionPoint[]).map((d) => ({ step: d.step, ...(d.ruleId ? { rule: d.ruleId } : {}), ...(d.sopId ? { sop: d.sopId } : {}), record: d.record }));
    if (Object.keys(content).length) sections.push({ key: s.key, title: s.title, kind: s.kind, content });
  }
  return { title: taskTitleV2(form, output), sections, hidden };
}
