import { appliesV2, emptyTaskOutputV2, fieldValuesOf, rubricStartV2, sectionValue, type TaskContextV2, type TaskOutputV2 } from './v2-task';
import { controlsAllChecked, taskSectionsOf, templateCriterionCheckOf, type ProfileSectionV2, type TemplateProfileV2 } from './v2';

/**
 * E-027 §7 (owner, 1 and 2 Dec 2026): "Author with AI from my document" on the SME task screen of a v2 task.
 * The SME uploads their document; the AI first checks that it fits the task, then proposes a value for every tab (Output
 * is the agent's answer contract and stays read-only), each with its source. The SME judges each item (Correct, Change
 * or Exclude) and applies the kept ones into the draft. The AI never saves, submits or decides: the SME saves and
 * submits, and a human Reviewer decides the task. The screen never calls this a "skill".
 */

/**
 * Where a proposed value comes from, shown as a chip beside it (E-027 §7.1): a page of the SME's document with its quote,
 * a rule or SOP of the project's library, a case of the dataset or one of its records (a value of the case's work item,
 * such as its alert id), the expected result worked out from the rules (the computed key), or (D-195) the project's
 * published rule library, for the parts of a cited rule the document doesn't give.
 */
export type DocSourceKind = 'document' | 'rule' | 'sop' | 'case' | 'record' | 'key' | 'template' | 'library';
/** D-195: the parts of a cited rule the published rule library can give: its source page / clause, quotation and applicability. */
export type DocLibraryFill = 'locator' | 'quote' | 'rationale';
export interface DocSource {
  kind: DocSourceKind;
  /** A document place (file, page, heading or line), or a rule, SOP, case or record id (for a library source, the rule's id). */
  ref: string;
  /** The document's own words, when the value comes from the document (at most 300 characters); for a library source, the rule's. */
  quote?: string;
  /** D-195: for a library source, which parts of the cited rule the library gave because the document didn't. */
  fills?: DocLibraryFill[];
}

/** What an item fills in its tab. List items (decision points, cases, criteria, cited rules) replace the tab's list. */
export type DocTarget =
  | { kind: 'field'; field: string }
  | { kind: 'sop' }
  | { kind: 'profile' }
  | { kind: 'decision_point' }
  | { kind: 'case' }
  | { kind: 'criterion' }
  | { kind: 'citation'; field: string };

export interface DocItem {
  /** Unique within its run, e.g. `task.title`, `steps.decision_point.2`. */
  id: string;
  /** The tab's section key. */
  section: string;
  target: DocTarget;
  /** What the SME sees, e.g. "Title", "Decision point 3", "Case TRG-US-1022". */
  label: string;
  value: unknown;
  sources: DocSource[];
  /**
   * The computed key for part of the value (E-027 §7.1 step 4), when the project has one: `path` is where in the value
   * (dotted; '' for the whole value). A Change that disagrees with it needs one line of reason; the SME's value wins and
   * the disagreement goes to the Admin as a possible data or rule defect.
   */
  key?: { path: string; value: unknown };
}

/** The value at a dotted path ('' is the value itself). */
export function valueAtPath(v: unknown, path: string): unknown {
  if (!path) return v;
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>)[k] : undefined), v);
}

export type DocJudgement = 'correct' | 'change' | 'exclude';
export const DOC_JUDGEMENTS: readonly DocJudgement[] = ['correct', 'change', 'exclude'];

/**
 * What the project would need for a document that doesn't fit it yet (E-027 §7.1 step 2), by the kind of change the
 * Admin makes: new records of kinds the dataset has, a new SOP, queue or decision value, or a new record kind or tool.
 * The SME never creates data or environments; the Admin follows up.
 */
export type DocGapChange = 'records' | 'sop_queue_decision' | 'record_kind_or_tool';
export const DOC_GAP_CHANGES: readonly DocGapChange[] = ['records', 'sop_queue_decision', 'record_kind_or_tool'];
export const DOC_GAP_CHANGE_LABEL: Record<DocGapChange, string> = {
  records: 'New records of existing kinds',
  sop_queue_decision: 'A new SOP, queue or decision value',
  record_kind_or_tool: 'A new record kind or tool',
};
export interface DocGap {
  need: string;
  change: DocGapChange;
  detail: string;
}

/** The part of the document used for this task (a document may hold several tasks or cases). */
export interface DocPart {
  label: string;
  caseId: string | null;
  where: string;
}

/** The fit check, made before anything is proposed: whether the document can be used to write this task, and why. */
export interface DocFit {
  fits: boolean;
  summary: string;
  reasons: string[];
  covers: { section: string; covered: boolean; note: string }[];
  /** Which part of the document matches this task's case, when one does. */
  part?: DocPart | null;
  /** What the project lacks for this document; any gap means nothing is filled. */
  gaps?: DocGap[];
}

/**
 * check_task.py's "no leak" words (the owner's /author-task, 1 Dec 2026): words that name an edge case or its answer.
 * A field the agent sees (not the objective, which names the allowed decisions by design) is flagged for the SME.
 */
export const LEAK_WORDS = ['wire', 'reversal', 'duplicate', 'unverified', 'gap', 'incomplete', 'urgent', 'referral', 'boundary', 'exactly', 'not met', 'met', 'escalat', 'closure', 'enhanced-review'];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null)) as T;
const WITH_VALUES = new Set(['procedure', 'cases', 'rubric']);

/** The list a list item fills in its section's content. */
function listKey(t: DocTarget): string | null {
  switch (t.kind) {
    case 'decision_point':
      return 'decisionPoints';
    case 'case':
      return 'cases';
    case 'criterion':
      return 'criteria';
    case 'citation':
      return t.field;
    default:
      return null;
  }
}

/**
 * The draft with the kept items written in (the SME's Correct and Change; Exclude writes nothing). Pure, so the screen
 * applies it to what the SME has open and the server can check the same result.
 * - A field item sets that field (procedure, cases and rubric keep declared fields under `values`).
 * - A list item replaces the tab's list with the kept items of that list, in the proposal's order; a list whose items
 *   were all excluded is left as it was.
 * - D-196: kept rubric criteria go onto the rubric's own criteria by id (onto the template's start when it has none,
 *   rubricStartV2), so a criterion the SME excluded keeps its place and the rubric keeps the scale's criteria. A kept
 *   criterion that leaves how it is scored open keeps the rubric's; one the template checks itself is graded by that check.
 * - Kept rubric criteria fill an empty pass mark and empty critical failures as the Rubric tab does when it is first
 *   opened: the project's pass mark (else the template's), the template's critical failures (CF1…), then the project's
 *   own, numbered after them (not when the template sets every control and its check). `rubricDefaults` is the task
 *   context's.
 */
export function applyDocItems(form: TemplateProfileV2, output: unknown, kept: DocItem[], rubricDefaults?: { passMark: number; criticalFailures: string[] } | null): TaskOutputV2 {
  const out = (appliesV2(form, output) ? clone(output) : emptyTaskOutputV2(form)) as TaskOutputV2;
  out.sections ??= {};
  const sections = new Map<string, ProfileSectionV2>(taskSectionsOf(form).map((s) => [s.key, s]));
  const lists = new Map<string, unknown[]>();
  for (const it of kept) {
    const s = sections.get(it.section);
    if (!s || s.kind === 'output') continue;
    const content = isObj(out.sections[s.key]) ? (out.sections[s.key] as Record<string, unknown>) : {};
    out.sections[s.key] = content;
    const t = it.target;
    if (t.kind === 'field') {
      if (WITH_VALUES.has(s.kind)) content.values = { ...(isObj(content.values) ? content.values : {}), [t.field]: clone(it.value) };
      else content[t.field] = clone(it.value);
      continue;
    }
    if (t.kind === 'sop') {
      const v = isObj(it.value) ? it.value : {};
      content.primary = typeof v.primary === 'string' ? v.primary : '';
      content.conditional = Array.isArray(v.conditional) ? clone(v.conditional) : [];
      continue;
    }
    if (t.kind === 'profile') {
      const v = isObj(it.value) ? it.value : {};
      content.profileKey = v.profileKey;
      content.profileVersion = v.profileVersion;
      continue;
    }
    const key = listKey(t);
    if (!key) continue;
    const at = `${s.key}\u0000${key}`;
    if (!lists.has(at)) lists.set(at, []);
    lists.get(at)!.push(clone(it.value));
  }
  for (const [at, items] of lists) {
    const [sk, key] = at.split('\u0000') as [string, string];
    const content = out.sections[sk] as Record<string, unknown>;
    const s = sections.get(sk)!;
    // D-191: a kept case that gives no trigger values (the key's outputs) keeps the ones the SME already chose for it.
    if (s.kind === 'cases' && key === 'cases' && Array.isArray(content.cases)) {
      const before = (content.cases as unknown[]).filter(isObj);
      for (const c of items.filter(isObj)) {
        const e = isObj(c.expected) ? c.expected : null;
        const prev = before.find((b) => b.caseId === c.caseId && isObj(b.expected) && isObj(b.expected.outputs));
        if (e && !isObj(e.outputs) && prev) e.outputs = clone((prev.expected as Record<string, unknown>).outputs);
      }
    }
    content[key] = s.kind === 'rubric' && key === 'criteria' ? mergeCriteria(form, Array.isArray(content.criteria) && content.criteria.length ? (content.criteria as unknown[]) : rubricStartV2(form, rubricDefaults).criteria, items) : items;
    if (s.kind === 'rubric' && key === 'criteria') {
      const sc = form.declaredScale;
      const passMark = rubricDefaults?.passMark ?? sc?.passMark;
      if (typeof content.passMark !== 'number' && typeof passMark === 'number') content.passMark = passMark;
      const cfs = Array.isArray(content.criticalFailures) ? (content.criticalFailures as unknown[]) : [];
      const own = sc?.criticalFailures ?? [];
      const projectOwn = controlsAllChecked(sc) ? [] : (rubricDefaults?.criticalFailures ?? []);
      const start = [...own.map((c) => ({ id: c.id, text: c.text })), ...projectOwn.map((text, i) => ({ id: `CF${own.length + i + 1}`, text }))];
      if (!cfs.length && start.length) content.criticalFailures = start;
    }
  }
  // The title field's value is also the task's header title (the screen keeps them together).
  const [tk, tf] = form.titleField.split('.');
  const title = fieldValuesOf(sections.get(tk!) ?? { kind: 'task' }, sectionValue(out, tk!))[tf!];
  if (typeof title === 'string') out.header = { ...(out.header ?? {}), title };
  return out;
}

/** D-196: kept criteria onto the rubric's, by id (ids compare case-insensitively); a criterion with a new id is added at the end. */
function mergeCriteria(form: TemplateProfileV2, base: unknown[], kept: unknown[]): Record<string, unknown>[] {
  const out = base.filter(isObj).map((c) => clone(c));
  const idOf = (c: Record<string, unknown>) => (typeof c.criterionId === 'string' ? c.criterionId.toLowerCase() : '');
  for (const k of kept.filter(isObj)) {
    const patch = clone(k);
    if (!(isObj(patch.grader) && typeof patch.grader.kind === 'string' && patch.grader.kind)) delete patch.grader;
    const check = templateCriterionCheckOf(form.declaredScale, patch.criterionId)?.check;
    if (check) patch.grader = { kind: check.kind };
    const at = idOf(patch) ? out.findIndex((c) => idOf(c) === idOf(patch)) : -1;
    if (at >= 0) out[at] = { ...out[at], ...patch };
    else out.push(patch);
  }
  return out;
}

/**
 * Words in a field the agent sees that give the answer away (check_task.py's "no leak" rule, generalised): an allowed
 * decision value, or a case's expected decision. The objective may name the allowed decisions by design. Shown as a
 * warning beside the item; the SME judges it.
 */
export function answerWords(text: string, decisions: string[]): string[] {
  const norm = (v: string) => v.toLowerCase().replace(/[_-]+/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const t = ` ${norm(text)} `;
  const words = [...new Set([...decisions, ...LEAK_WORDS])];
  return words.flatMap((d) => {
    const w = norm(d);
    if (w.length <= 2) return [];
    // "escalat" is a stem (escalate, escalation: the word as written is named); every other word is matched whole.
    if (d === 'escalat') return [...new Set(t.match(/\bescalat\w*/g) ?? [])];
    return t.includes(` ${w} `) ? [d] : [];
  });
}

/**
 * The cases a task may be about (E-027 §7.1: the task's case slot): the newest dataset version's cases of the task's
 * bank (its one confirmed profile), each with its work item as Studio gives it. D-194: every case, with no cap (the
 * first 120 were the limit before; UC1 has 240).
 */
export function docCaseChoices(ctx: TaskContextV2): { caseId: string; summary: string }[] {
  const ds = ctx.dataset;
  const v = ds?.versions.length ? ds.versions.reduce((a, b) => (b.version > a.version ? b : a)) : null;
  if (!v) return [];
  const entity = ctx.profiles.length === 1 ? ctx.profiles[0]!.entity : null;
  return v.caseIds
    .filter((id) => !entity || !v.caseEntities[id] || v.caseEntities[id] === entity)
    .map((caseId) => ({ caseId, summary: (v.workItems?.[caseId] ?? []).map((w) => `${w.label}: ${w.value}`).join('; ') }));
}
