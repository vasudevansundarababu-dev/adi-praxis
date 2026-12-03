import type { Prisma, TaskDocumentDraft, TaskInstance } from '@prisma/client';
import {
  answerWords,
  applyDocItems,
  authorFieldsOf,
  caseKeyOutputFields,
  citationFieldsOf,
  citationLocatorText,
  cleanKeyOutputs,
  decisionsOf,
  docCaseChoices,
  DOC_JUDGEMENTS,
  GRADER_KINDS,
  itemFieldsOf,
  keyOutputFields,
  ProjectRuleSetContent,
  SECTION_KIND_HELP,
  SOP_ID,
  taskProblemsV2,
  taskSectionsOf,
  taskTitleV2,
  templateCriterionCheckOf,
  templateToolIds,
  valueAtPath,
  type DocFit,
  type DocItem,
  type DocJudgement,
  type DocLibraryFill,
  type DocSource,
  type ItemField,
  type CaseScenario,
  type SectionKind,
  type TaskContextV2,
  type TemplateProfileField,
  type TemplateProfileV2,
  storedCaseKeysOf,
} from '@praxis/shared';
import { createHash } from 'node:crypto';
import type { ObjectStorage } from '../../candidate/storage';
import type { Db, Tx } from '../../db';
import { aiErrorForLog, aiFailureKind } from '../../lib/ai-errors';
import { AppError } from '../../lib/errors';
import { stableStringify } from '../../lib/crypto';
import type { writeAudit } from '../../platform/audit';
import { latestRuleSet } from '../../policy/rule-sets';
import { formV2Of, setupState } from '../../projects/setup';
import { taskContextV2 } from '../../projects/task-context';
import { extractSourceText, scanSource } from '../drafting/source-text';
import { sanitizeValue } from '../suggestions/assistant';
import { DOC_DRAFT_MAX_BYTES, DOCUMENT_DRAFT_PROMPT_VERSION, DocumentAuthorUnavailableError, MAX_DOCUMENT_CHARS, type AuthorBrief, type DocumentAuthor } from './author';

type Audit = (i: Parameters<typeof writeAudit>[2]) => Promise<void>;
type TaskWithProject = TaskInstance & { project: { id: string; clientId: string; templateId: string; status: string; authoringExperience: string | null; template: { workflowName: string; profileId: string | null } } };

/**
 * E-027 §7 "Author with AI from my document" (owner, 2 Dec 2026), on a v2 task the SME can still edit:
 * 1. the SME uploads their documents (Word or PDF; read from the bytes, scanned for malware and real identifiers) and
 *    picks the task's case, or leaves it to the AI (a document may hold several tasks; the AI uses the part about it);
 * 2. a fit check, before any fill (E-027 §7.1): the part about the task's case against what the project holds. A gap
 *    (new records, a new SOP, queue or decision value, a new record kind or tool) means nothing is proposed; the SME is
 *    told the Admin follows up, and the gap is on the task's history for the Admin;
 * 3. a proposal for every tab except Output, each value with its source, sanitised to the template and the project
 *    (ids only from the library, the dataset and the template), and checked with the task's own checks;
 * 4. the SME judges each item (Correct, Change, Exclude); the kept items go into the SME's own draft on screen.
 * The AI never saves, submits or decides. Every step is audited. Synthetic data only: a document that looks like it
 * holds real identifiers is refused before any model call, and such values are scrubbed from any proposal.
 */
export const DOC_EDITABLE = ['ASSIGNED', 'IN_PROGRESS', 'REWORK'];
/** A run still RUNNING after this long was cut off (the server restarted mid-run): it shows as failed, to try again. */
export const RUN_STALE_MS = 15 * 60_000;
/** At most this many AI runs per task per day (each is two paid model calls, made only on a click). */
export const RUNS_PER_TASK_PER_DAY = 20;
export const AI_NAME = 'The AI';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 4000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const strs = (v: unknown, max = 300) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim().slice(0, max)))] : []);

/**
 * D-196: the conditional SOPs a proposed decision point names, in order and each once: its "sopId" (one id), or several
 * given together (a list in "sopId" or "sopIds", or ids run together in one text, such as "ESC-03, US-SAN-REVIEW" or
 * "ESC-03 and US-SAN-REVIEW", where only the words shaped like an SOP id count).
 */
export function decisionPointSops(x: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const v of [x.sopIds, x.sopId].flatMap((v) => (Array.isArray(v) ? v : [v]))) {
    if (typeof v !== 'string' || !v.trim()) continue;
    const parts = v.trim().split(/[\s,;/&+]+/).filter(Boolean);
    out.push(...(parts.length > 1 ? parts.filter((p) => SOP_ID.test(p)) : [v.trim().slice(0, 120)]));
  }
  return [...new Set(out)];
}
const json = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as Prisma.InputJsonValue;
const hashOf = (v: unknown) => createHash('sha256').update(stableStringify(v ?? null)).digest('hex').slice(0, 16);

// ───────────────────────── Which tasks, and the context the AI reads ─────────────────────────

/** The task's v2 form; other tasks (KYC keeps its own drafting, W00) are refused. */
export async function docDraftForm(tx: Db | Tx, t: TaskWithProject): Promise<TemplateProfileV2> {
  const form = t.taskType === 'AUTHORING' ? await formV2Of(tx, t.project.template) : null;
  if (!form) throw new AppError(409, 'NOT_A_TABBED_TASK', 'Author with AI from a document is available on tasks written in the template’s tabs.');
  return form;
}

/** What the SME must have in place before AI help runs: an editable task, the authorship terms, a finished setup. */
export async function assertDocDraftable(tx: Db | Tx, t: TaskWithProject, consentVersion: string | null, authorshipVersion: string) {
  if (!DOC_EDITABLE.includes(t.status)) throw new AppError(409, 'READ_ONLY', 'This task is read-only now.');
  if (t.project.status === 'PAUSED') throw new AppError(409, 'PROJECT_PAUSED', 'This project is paused. Your work is saved; you can continue when it resumes.');
  if (t.project.authoringExperience && consentVersion !== authorshipVersion) throw new AppError(409, 'AUTHORSHIP_CONSENT_REQUIRED', 'Accept the authorship terms before using AI help.');
  const setup = await setupState(tx, t.clientId, t.project as never);
  if (setup.model === 'v2' && !setup.ready) throw new AppError(409, 'PROJECT_NOT_READY', 'AI help opens when the project’s setup is finished (the PM’s Setup tab).');
}

/**
 * D-195: a published rule's own "applies when": its annotation's, as the rule picker shows it, else its applicability
 * (a design import's `applies` is its condition), or null when it has none.
 */
export function appliesWhenOf(body: { applicability: { universal: boolean; actions: string[]; channels: string[]; locales: string[]; conditionText?: string | null }; annotation?: { appliesWhen: string | null } | null }): string | null {
  const own = (body.annotation?.appliesWhen ?? '').trim();
  if (own) return own;
  const a = body.applicability;
  if (a.universal) return 'Always applies';
  const parts = [a.actions.length ? `when the agent ${a.actions.join(' / ')}` : '', a.channels.length ? `on ${a.channels.join(', ')}` : '', a.locales.length ? `for ${a.locales.join(', ')}` : '', (a.conditionText ?? '').trim()].filter(Boolean);
  return parts.length ? parts.join('; ') : null;
}

/**
 * The context the card reads: the task's own, and (D-195) each library rule's "applies when" from the project's latest
 * published rule set, for the same rule version, so a rule the document gives no reason for can be proposed with it.
 * The library revision itself doesn't carry applicability; nothing else reads this addition.
 */
export async function docDraftContext(tx: Db | Tx, clientId: string, project: Parameters<typeof taskContextV2>[2], form: TemplateProfileV2): Promise<TaskContextV2> {
  const ctx = await taskContextV2(tx, clientId, project, form);
  if (!ctx.ruleLibrary?.documents.length) return ctx;
  const set = await latestRuleSet(tx, clientId, project.id);
  const parsed = set ? ProjectRuleSetContent.safeParse(set.content) : null;
  if (!parsed?.success) return ctx;
  const applies = new Map(parsed.data.rules.map((x) => [`${x.ruleKey}@${x.version}`, appliesWhenOf(x.body)] as const));
  const documents = ctx.ruleLibrary.documents.map((d) => ({ ...d, rules: d.rules.map((x) => ({ ...x, appliesWhen: x.appliesWhen ?? (x.version === null ? null : (applies.get(`${x.ruleKey}@${x.version}`) ?? null)) })) }));
  return { ...ctx, ruleLibrary: { ...ctx.ruleLibrary, documents } };
}

/**
 * The newest dataset version and the cases of the task's bank in it, with Studio's work item lines as the summary and
 * (D-193) each case's scenario checks, the ids of its trigger checks, when the dataset gives them.
 */
function datasetCases(ctx: TaskContextV2, entity: string | null) {
  const ds = ctx.dataset;
  const v = ds?.versions.length ? ds.versions.reduce((a, b) => (b.version > a.version ? b : a)) : null;
  if (!ds || !v) return { alias: null as string | null, version: null as number | null, cases: [] as { caseId: string; summary: string; checks?: string[] }[], records: new Set<string>(), scenarios: {} as Record<string, CaseScenario> };
  const ids = v.caseIds.filter((id) => !entity || !v.caseEntities[id] || v.caseEntities[id] === entity); // D-194: every case, no cap
  // The record ids Authoring knows: the values of each case's work item (its alert id, for example).
  const records = new Set(ids.flatMap((id) => (v.workItems?.[id] ?? []).map((w) => String(w.value))));
  const scenarios = v.caseScenarios ?? {};
  return {
    alias: ds.alias,
    version: v.version,
    cases: ids.map((caseId) => ({ caseId, summary: (v.workItems?.[caseId] ?? []).map((w) => `${w.label}: ${w.value}`).join('; '), ...(scenarios[caseId]?.checks?.length ? { checks: scenarios[caseId]!.checks } : {}) })),
    records,
    scenarios,
  };
}

/** The bank's dataset cases the task may use (the newest dataset version, the task's bank). */
export function bankCaseIds(ctx: TaskContextV2): string[] {
  return docCaseChoices(ctx).map((c) => c.caseId);
}

/** The task's bank, as the SME reads it in a reason. */
function bankLabel(ctx: TaskContextV2): string {
  const p = ctx.profiles.length === 1 ? ctx.profiles[0]! : null;
  if (!p) return 'the task’s bank';
  return p.entity && !p.name.includes(p.entity) ? `${p.name} (${p.entity})` : p.name;
}

/**
 * D-192 (owner, 2 Dec 2026): with no case picked, the task's case is the one the document names, found by the fit
 * check. It must be one of the project's dataset cases for the task's bank (any letter case; kept as the dataset writes
 * it). When the document names none, or names one the dataset lacks, it is not a fit, the reason says so, and nothing
 * is filled.
 */
export function caseFromDocument(fit: DocFit, ctx: TaskContextV2): DocFit {
  const named = typeof fit.part?.caseId === 'string' ? fit.part.caseId.trim() : '';
  const known = named ? bankCaseIds(ctx).find((id) => id.toLowerCase() === named.toLowerCase()) : undefined;
  if (known && fit.part) return { ...fit, part: { ...fit.part, caseId: known } };
  // Already not a fit, with no case named: the fit check's own reasons say why (several parts, another bank, …).
  if (!fit.fits && !named) return fit;
  const bank = bankLabel(ctx);
  const reason = named
    ? `The document names case ${named}, which isn’t in the project’s dataset for ${bank}. Nothing was filled. Check the case id in the document, or pick the case from the list, and try again.`
    : `The document doesn’t name a case from the project’s dataset for ${bank}, and no case was picked. Nothing was filled. Name the case in the document, or pick it from the list of cases, and try again.`;
  return { ...fit, fits: false, reasons: [reason, ...fit.reasons] };
}

export function briefFor(form: TemplateProfileV2, ctx: TaskContextV2, slot: AuthorBrief['slot'] = { caseId: null, title: null }, job: AuthorBrief['job'] = null): AuthorBrief {
  const tabs = taskSectionsOf(form).filter((s) => s.kind !== 'output');
  const bank = ctx.profiles.length === 1 ? { key: ctx.profiles[0]!.key, name: ctx.profiles[0]!.name, entity: ctx.profiles[0]!.entity } : null;
  const sc = form.declaredScale;
  const body = ctx.profiles.length === 1 ? ctx.profiles[0]!.body : {};
  const queues = (Array.isArray(body.queues) ? body.queues : []).filter(isObj).map((q) => ({ id: str(q.queue_id, 120), purpose: str(q.purpose, 300) })).filter((q) => q.id);
  const handoffs = (Array.isArray((form as { handoffs?: unknown }).handoffs) ? ((form as { handoffs: unknown[] }).handoffs) : []).filter(isObj).map((h) => ({ id: str(h.id, 80), route: str(h.route, 300) })).filter((h) => h.id);
  return {
    workflow: form.catalogWorkflowName,
    tabs: tabs.map((s) => ({
      key: s.key,
      title: s.title,
      kind: s.kind,
      instruction: (s.help ?? SECTION_KIND_HELP[s.kind as SectionKind] ?? '').slice(0, 2000),
      fields: authorFieldsOf(s)
        .filter((f) => f.type !== 'policy_citation')
        .map((f) => ({ key: f.key, label: f.label, type: f.type, required: f.required === true, help: f.help?.slice(0, 600), ...(f.options?.length ? { options: f.options.map((o) => o.value) } : {}), agentSees: (f.visibility ?? 'author_and_agent') === 'author_and_agent' && s.kind !== 'cases' && s.kind !== 'rubric' })),
    })),
    bank,
    decisions: decisionsOf(form),
    tools: templateToolIds(form),
    graders: [...(form.graderKinds ?? GRADER_KINDS)],
    scale: sc ? { kind: sc.kind, criteria: sc.criteria, pointsEach: sc.pointsEach, total: sc.total, passMark: sc.passMark, criticalFailures: sc.criticalFailures.map((c) => ({ id: c.id, text: c.text, checkedByTemplate: !!c.check })), ...(sc.criterionChecks?.length ? { criterionChecks: sc.criterionChecks.map((c) => ({ id: c.id, kind: c.check.kind, summary: c.check.summary })) } : {}) } : null,
    rules: ctx.rules.map((r) => ({ ruleId: r.ruleId, title: r.title })),
    sops: ctx.sops.map((x) => ({ sopId: x.sopId, title: x.title, ...(x.text ? { text: x.text } : {}) })),
    // D-194: a job's cases come from its case keys, so its brief lists none (and its slot has no case).
    cases: job ? [] : datasetCases(ctx, bank?.entity ?? null).cases,
    queues,
    handoffs,
    slot: job ? { caseId: null, title: slot.title } : slot,
    keyOutputs: keyOutputFields(form),
    ...(job ? { job } : {}),
  };
}

// ───────────────────────── The model's answer, kept to the template and the project ─────────────────────────

/** Replaces values that look like real identifiers (found in the document) anywhere in a value. */
function scrub<T>(v: T, forbidden: string[]): T {
  if (!forbidden.length) return v;
  if (typeof v === 'string') return forbidden.reduce((s, f) => s.split(f).join('[removed]'), v as string) as T;
  if (Array.isArray(v)) return v.map((x) => scrub(x, forbidden)) as T;
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x, forbidden)])) as T;
  return v;
}

export interface ProposalResult {
  items: DocItem[];
  /** What was dropped and why (ids not in the library or dataset, values of the wrong shape), shown to the SME. */
  dropped: string[];
  notes: string;
}

/**
 * The model's raw answer as items the SME can judge. Only what the template declares and the project holds survives:
 * fields of the tab, SOP and rule ids of the library revision, case ids of the dataset (of the task's bank), decision
 * values and grader kinds of the template, the template's critical failure ids. Each item keeps its source.
 */
export function itemsFromProposal(form: TemplateProfileV2, ctx: TaskContextV2, raw: unknown, forbidden: string[] = [], opts: { slotCaseId?: string | null; job?: boolean } = {}): ProposalResult {
  const r = (isObj(raw) ? scrub(raw, forbidden) : {}) as Record<string, unknown>;
  const items: DocItem[] = [];
  const dropped: string[] = [];
  const tabs = new Map(taskSectionsOf(form).filter((s) => s.kind !== 'output').map((s) => [s.key, s]));
  const tabOf = (v: unknown, kind: string) => {
    const t = tabs.get(str(v, 80));
    return t && t.kind === kind ? t : [...tabs.values()].find((s) => s.kind === kind);
  };
  const ruleIds = new Set(ctx.rules.map((x) => x.ruleId));
  const sopIds = new Set(ctx.sops.map((x) => x.sopId));
  const bank = ctx.profiles.length === 1 ? ctx.profiles[0]!.entity : null;
  const ds = datasetCases(ctx, bank);
  const caseIds = new Set(ds.cases.map((c) => c.caseId));
  const sourcesOf = (v: unknown): DocSource[] => {
    const list = Array.isArray(v) ? v : [v];
    const out: DocSource[] = [];
    for (const s of list.slice(0, 4)) {
      if (!isObj(s)) continue;
      const kind = str(s.kind, 20);
      const ref = str(s.ref, 200);
      if (kind === 'rule' && ruleIds.has(ref)) out.push({ kind, ref });
      else if (kind === 'sop' && sopIds.has(ref)) out.push({ kind, ref });
      else if (kind === 'case' && caseIds.has(ref)) out.push({ kind, ref });
      else if (kind === 'record' && ds.records.has(ref)) out.push({ kind, ref });
      else {
        const quote = str(s.quote, 300);
        out.push({ kind: 'document', ref: kind === 'document' && ref ? ref : 'the document', ...(quote ? { quote } : {}) });
      }
    }
    return out.length ? out : [{ kind: 'document', ref: 'the document' }];
  };

  // Fields of each tab (declared fields the SME writes; never the agent's answer form).
  const seen = new Set<string>();
  for (const f of Array.isArray(r.fields) ? r.fields : []) {
    if (!isObj(f)) continue;
    const s = tabs.get(str(f.tab, 80));
    const key = str(f.field, 80);
    const field = s ? (authorFieldsOf(s) as TemplateProfileField[]).find((x) => x.key === key && x.type !== 'policy_citation') : undefined;
    if (!s || !field) {
      dropped.push(`A value for ${str(f.tab, 80) || '?'}.${key || '?'}: that tab has no such field.`);
      continue;
    }
    const id = `${s.key}.${key}`;
    if (seen.has(id)) continue;
    const value = sanitizeValue(field, f.value);
    if (value === undefined) {
      dropped.push(`${s.title} › ${field.label}: the proposed value isn’t of the field’s kind${field.options?.length ? ` (one of ${field.options.map((o) => o.value).join(', ')})` : ''}.`);
      continue;
    }
    seen.add(id);
    items.push({ id, section: s.key, target: { kind: 'field', field: key }, label: field.label, value, sources: sourcesOf(f.source) });
  }

  // Task SOPs: the primary and conditional SOPs, from the library revision only.
  let conditional: string[] = [];
  const sop = isObj(r.sop) ? r.sop : null;
  const sopTab = sop ? tabOf(sop.tab, 'sop') : undefined;
  if (sop && sopTab) {
    const primary = str(sop.primary, 120);
    if (!sopIds.has(primary)) dropped.push(`Primary SOP ${primary || '(none)'}: not an approved SOP of the library revision.`);
    else {
      conditional = strs(sop.conditional, 120).filter((x) => x !== primary && sopIds.has(x));
      const unknown = strs(sop.conditional, 120).filter((x) => x !== primary && !sopIds.has(x));
      if (unknown.length) dropped.push(`Conditional SOPs ${unknown.join(', ')}: not approved SOPs of the library revision.`);
      items.push({ id: `${sopTab.key}.sop`, section: sopTab.key, target: { kind: 'sop' }, label: 'Primary and conditional SOPs', value: { primary, conditional }, sources: sourcesOf(sop.source) });
    }
  }

  // Applicable rules: cited by identity (the rule's version and text SHA-256 in the library revision), with every
  // sub-field the picker's "Add rule" gives the item (D-195: the identity sub-fields alone lost the rest).
  // D-195 (owner, 3 Dec 2026): the rule's source page / clause and quotation are the document's when it cites the rule
  // (its page or heading, and its words), else the published library's (as "Add rule" fills them); the applicability
  // rationale is the document's, else the rule's own "applies when". What the library gives carries a library source,
  // shown as a chip, and the SME judges it like any other value: nothing is filled silently (E-023).
  const applicable = new Set<string>();
  const rulesTab = [...tabs.values()].find((s) => s.kind === 'rules');
  if (rulesTab) {
    const field = citationFieldsOf(rulesTab)[0]!;
    const subs = itemFieldsOf(field as ItemField);
    const docs = ctx.ruleLibrary?.documents ?? [];
    let i = 0;
    for (const x of Array.isArray(r.rules) ? r.rules : []) {
      if (!isObj(x)) continue;
      const ruleId = str(x.ruleId, 120);
      const rule = ctx.rules.find((y) => y.ruleId === ruleId);
      if (!rule) {
        dropped.push(`Rule ${ruleId || '(none)'}: not a rule of the library revision.`);
        continue;
      }
      if (applicable.has(ruleId)) continue;
      const latest = (rule.versions ?? []).reduce<{ version: number; textSha256: string } | null>((a, b) => (!a || b.version > a.version ? b : a), null);
      const doc = docs.find((d) => d.rules.some((y) => y.ruleKey === ruleId && (!latest || y.version === latest.version)));
      const lib = doc?.rules.find((y) => y.ruleKey === ruleId && (!latest || y.version === latest.version));
      const value: Record<string, unknown> = {};
      for (const f of subs) value[f.key] = f.type === 'flag' ? false : f.type === 'number' ? undefined : '';
      Object.assign(value, { ruleId, ...(latest ? { ruleVersion: latest.version, textSha256: latest.textSha256 } : {}) });
      const sources = sourcesOf(x.source);
      // The document cites the rule when the AI gives a place in it (not just "the document") or its words; each part
      // the document gives is kept, and only a part it doesn't give comes from the library.
      const cited = sources.find((s) => s.kind === 'document' && (s.ref !== 'the document' || s.quote));
      const fills: DocLibraryFill[] = [];
      if ('locator' in value) {
        if (cited && cited.ref !== 'the document') value.locator = cited.ref;
        else if (doc && lib) {
          value.locator = citationLocatorText(lib.locator, doc.title);
          fills.push('locator');
        }
      }
      const libQuote = lib ? (lib.quote ?? '').trim() || lib.requirement : '';
      if ('quote' in value) {
        if (cited?.quote) value.quote = cited.quote;
        else if (libQuote) {
          value.quote = libQuote;
          fills.push('quote');
        }
      }
      for (const k of ['appliesTo', 'rationale', 'exception']) if (k in value) value[k] = str(x[k], 1000);
      if ('rationale' in value && !value.rationale && lib?.appliesWhen) {
        value.rationale = lib.appliesWhen;
        fills.push('rationale');
      }
      applicable.add(ruleId);
      const fromLibrary: DocSource[] = fills.length ? [{ kind: 'library', ref: ruleId, ...(fills.includes('quote') ? { quote: libQuote.slice(0, 300) } : {}), fills }] : [];
      items.push({ id: `${rulesTab.key}.rule.${i++}`, section: rulesTab.key, target: { kind: 'citation', field: field.key }, label: `Rule ${ruleId}`, value: JSON.parse(JSON.stringify(value)), sources: [...sources, ...fromLibrary] });
    }
  }

  // Decision points: step → the rule that settles it → the conditional SOP it leads to → what to record.
  // D-196 (owner, 3 Dec 2026): a decision point leads to one conditional SOP. A step the model gives several SOPs (a list,
  // or ids run together) becomes one point per SOP, each with the same step, rule and record, so every SOP is reached.
  const procTab = [...tabs.values()].find((s) => s.kind === 'procedure');
  if (procTab) {
    let i = 0;
    for (const x of Array.isArray(r.decisionPoints) ? r.decisionPoints : []) {
      if (!isObj(x)) continue;
      const step = str(x.step, 1000);
      if (!step) continue;
      let ruleId = str(x.ruleId, 120);
      if (ruleId && !(rulesTab ? applicable.has(ruleId) : ruleIds.has(ruleId))) {
        dropped.push(`Decision point “${step.slice(0, 60)}”: rule ${ruleId} isn’t ${rulesTab ? 'one of the proposed applicable rules' : 'in the library revision'}, so it was left out.`);
        ruleId = '';
      }
      const named = decisionPointSops(x);
      for (const sopId of named.filter((id) => !conditional.includes(id))) dropped.push(`Decision point “${step.slice(0, 60)}”: ${sopId} isn’t one of the proposed conditional SOPs, so it was left out.`);
      const sops = named.filter((id) => conditional.includes(id));
      const record = strs(x.record, 300).slice(0, 12);
      for (const sopId of sops.length ? sops : ['']) {
        items.push({ id: `${procTab.key}.decision_point.${i}`, section: procTab.key, target: { kind: 'decision_point' }, label: `Decision point ${i + 1}`, value: { step, ...(ruleId ? { ruleId } : {}), ...(sopId ? { sopId } : {}), record }, sources: sourcesOf(x.source) });
        i++;
      }
    }
  }

  // Cases: fixtures of the project's dataset (the task's bank), with the hidden expected outcome as a proposal.
  // D-194: a job's cases come from its case keys: any case the AI proposes is left out.
  const casesTab = opts.job ? undefined : [...tabs.values()].find((s) => s.kind === 'cases');
  if (opts.job && Array.isArray(r.cases) && r.cases.length) dropped.push('Cases: this task is the job, and its cases come from the case keys the Admin loads, so the proposed cases were left out.');
  const decisions = decisionsOf(form);
  const controls = new Set((form.declaredScale?.criticalFailures ?? []).map((c) => c.id));
  const libraryIds = new Set([...ruleIds, ...sopIds]);
  // D-191: the output values the template's criterion checks compare (C1: the trigger result and checks).
  const keyFields = keyOutputFields(form);
  if (casesTab) {
    let i = 0;
    const used = new Set<string>();
    // The task's case comes first (the SME's pick, or the case of the part the fit check used); it is always proposed.
    const slot = opts.slotCaseId && caseIds.has(opts.slotCaseId) ? opts.slotCaseId : null;
    const raws = (Array.isArray(r.cases) ? r.cases : []).filter(isObj);
    const ordered = slot ? [...raws.filter((x) => str(x.caseId, 128) === slot), ...raws.filter((x) => str(x.caseId, 128) !== slot)] : raws;
    if (slot && !ordered.some((x) => str(x.caseId, 128) === slot)) ordered.unshift({ caseId: slot, source: { kind: 'case', ref: slot } });
    for (const x of ordered) {
      const caseId = str(x.caseId, 128);
      if (!caseIds.has(caseId)) {
        dropped.push(`Case ${caseId || '(none)'}: not a case of the project’s dataset${bank ? ` for ${bank}` : ''}.`);
        continue;
      }
      if (used.has(caseId)) continue;
      used.add(caseId);
      const decision = str(x.decision, 120);
      if (decision && decisions && !decisions.includes(decision)) dropped.push(`Case ${caseId}: “${decision}” isn’t an allowed decision (${decisions.join(', ')}); the SME picks it.`);
      const expected: Record<string, unknown> = {
        ...(decision && (!decisions || decisions.includes(decision)) ? { decision } : {}),
        evidenceIds: strs(x.evidenceIds, 128).slice(0, 40),
        state: [],
        events: [],
        criticalControls: strs(x.criticalControls, 40).filter((c) => controls.has(c)),
        ...(Array.isArray(x.rules) ? { rules: strs(x.rules, 120).filter((c) => libraryIds.has(c)) } : {}),
      };
      // D-193: kept to this case's scenario checks (the dataset's), not one list for every case.
      const key = cleanKeyOutputs(keyFields.length ? caseKeyOutputFields(keyFields, ds.scenarios[caseId] ?? null) : keyFields, x.outputs, `Case ${caseId}`);
      dropped.push(...key.dropped);
      // D-192 (coordinator, 2 Dec): the key's values come only from the SME's document, with its own words as the
      // source; otherwise the SME picks them on the tab, unproposed.
      const keySources = key.outputs ? sourcesOf(x.outputsSource).filter((s) => s.kind === 'document' && !!s.quote) : [];
      if (key.outputs && keySources.length) expected.outputs = key.outputs;
      else if (key.outputs) dropped.push(`Case ${caseId}: ${keyFields.map((f) => f.label).join(' and ')} came without the document’s own words, so the SME picks them.`);
      items.push({
        id: `${casesTab.key}.case.${i}`,
        section: casesTab.key,
        target: { kind: 'case' },
        label: `Case ${caseId}`,
        value: { caseId, ...(ds.alias && ds.version ? { baseFixture: { datasetAlias: ds.alias, datasetVersion: ds.version, caseId } } : {}), change: str(x.change, 2000) || 'None. The fixture as generated.', expected, script: [] },
        sources: [...sourcesOf(x.source), ...keySources],
      });
      i++;
    }
  }

  // Rubric criteria in the template's declared scale; the grader kind is one the template allows.
  const rubricTab = [...tabs.values()].find((s) => s.kind === 'rubric');
  const sc = form.declaredScale;
  if (rubricTab && sc) {
    const graders = new Set<string>(form.graderKinds ?? GRADER_KINDS);
    const max = sc.criteria ?? 50;
    const points = sc.pointsEach ?? (sc.criteria ? sc.total / sc.criteria : undefined);
    const ids = new Set<string>();
    let i = 0;
    for (const x of Array.isArray(r.criteria) ? r.criteria : []) {
      if (!isObj(x) || i >= max) continue;
      const criterionId = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/.test(str(x.criterionId, 40)) ? str(x.criterionId, 40) : `C${i + 1}`;
      const text = str(x.text, 4000);
      if (!text || ids.has(criterionId.toLowerCase())) continue;
      ids.add(criterionId.toLowerCase());
      // D-196: a criterion the template checks itself is graded by that check; any other takes a kind the template allows,
      // or none (the SME chooses it on the tab): an unknown kind is never replaced by a default.
      const check = templateCriterionCheckOf(sc, criterionId)?.check;
      const grader = check ? check.kind : str(x.grader, 40);
      const anchors = Array.isArray(x.anchors) ? x.anchors.filter(isObj).map((a) => ({ points: typeof a.points === 'number' ? a.points : NaN, description: str(a.description, 1000) })).filter((a) => Number.isFinite(a.points) && a.description) : [];
      items.push({
        id: `${rubricTab.key}.criterion.${i}`,
        section: rubricTab.key,
        target: { kind: 'criterion' },
        label: `Criterion ${criterionId}`,
        value: { criterionId, text, ...(points !== undefined ? { points } : {}), award: sc.kind, ...(graders.has(grader) ? { grader: { kind: grader } } : {}), ...(sc.kind === 'anchored' && anchors.length === 3 ? { anchors } : {}) },
        sources: sourcesOf(x.source),
      });
      i++;
    }
  }
  return { items, dropped, notes: str(r.notes, 3000) };
}

/** A problem or warning shown on the proposal, with its tab. */
export interface ProposalProblem {
  section: string;
  path: string;
  message: string;
  level: 'problem' | 'warning';
}

/**
 * The task's own checks on the draft with every item applied (what would still be missing or wrong), and a warning on
 * each field the agent sees that names an allowed decision (a give-away; the objective may name them).
 */
export function proposalProblems(form: TemplateProfileV2, ctx: TaskContextV2, current: unknown, items: DocItem[], opts: { job?: { count: number } | null } = {}): ProposalProblem[] {
  const applied = applyDocItems(form, current, items, ctx.rubricDefaults);
  // D-194: a job is checked without its cases here (the server adds them from the case keys at submission).
  const out: ProposalProblem[] = taskProblemsV2(form, applied, ctx, opts.job ? { job: opts.job } : {})
    .filter((p) => p.section !== 'project')
    .map((p) => ({ section: p.section, path: p.path, message: p.message, level: 'problem' as const }));
  const decisions = decisionsOf(form) ?? [];
  const sections = new Map(taskSectionsOf(form).map((s) => [s.key, s]));
  for (const it of items) {
    if (it.target.kind !== 'field' || typeof it.value !== 'string') continue;
    const s = sections.get(it.section);
    const target = it.target;
    const f = s ? (s.fields as TemplateProfileField[]).find((x) => x.key === target.field) : undefined;
    if (!s || !f || s.kind === 'cases' || s.kind === 'rubric' || (f.visibility ?? 'author_and_agent') !== 'author_and_agent' || f.key === 'objective') continue;
    const hits = answerWords(it.value, decisions);
    if (hits.length) out.push({ section: s.key, path: `${s.key}.${f.key}`, message: `${f.label}: the agent sees this, and it names ${hits.join(', ')}, which may give the edge case or the answer away. Describe the work item only.`, level: 'warning' });
  }
  // check_task.py's case checks that Authoring can make (the case's records are Studio's and the RL Gym's).
  for (const it of items) {
    if (it.target.kind !== 'case') continue;
    const e = isObj(it.value) && isObj(it.value.expected) ? it.value.expected : {};
    if (!strs(e.evidenceIds).length) out.push({ section: it.section, path: `${it.section}.cases`, message: `${it.label}: no decisive evidence ids yet. Add the records that decide the case.`, level: 'warning' });
    if (!strs(e.criticalControls).length) out.push({ section: it.section, path: `${it.section}.cases`, message: `${it.label}: no critical controls listed.`, level: 'warning' });
  }
  return out;
}

// ───────────────────────── Runs ─────────────────────────

export const documentDraftView = (r: TaskDocumentDraft) => {
  const stale = r.status === 'RUNNING' && Date.now() - r.startedAt.getTime() > RUN_STALE_MS;
  return {
    id: r.id,
    sourceId: r.sourceId,
    sourceIds: sourceIdsOf(r),
    caseId: r.caseId,
    status: stale ? 'FAILED' : r.status,
    stage: r.stage,
    model: r.model,
    fit: (r.fit as DocFit | null) ?? null,
    items: r.items as unknown as DocItem[],
    problems: r.problems as unknown as ProposalProblem[],
    notes: r.notes,
    judgements: r.judgements,
    error: stale ? { kind: 'other', message: `${AI_NAME} stopped before it finished (the server restarted). Your draft is unchanged; try again.` } : r.error,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    shownAt: r.shownAt?.toISOString() ?? null,
    judgedAt: r.judgedAt?.toISOString() ?? null,
    appliedAt: r.appliedAt?.toISOString() ?? null,
  };
};

/** Every document a run reads, in the SME's order. */
export const sourceIdsOf = (r: Pick<TaskDocumentDraft, 'sourceId' | 'sourceIds'>): string[] => {
  const ids = Array.isArray(r.sourceIds) ? (r.sourceIds as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  return ids.length ? ids : [r.sourceId];
};

export async function startDocumentDraft(tx: Tx, args: { task: TaskWithProject; smeUserId: string; sourceIds: string[]; caseId?: string | null }, audit: Audit) {
  await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${args.task.id}::uuid FOR UPDATE`;
  const ids = [...new Set(args.sourceIds)];
  const found = await tx.taskSource.findMany({ where: { id: { in: ids }, taskInstanceId: args.task.id, deletedAt: null } });
  if (!ids.length || found.length !== ids.length) throw new AppError(404, 'NOT_FOUND', 'A document is not on this task any more. Upload it again.');
  const sources = ids.map((id) => found.find((x) => x.id === id)!);
  let caseId: string | null = null;
  // D-194: a job has no one case (its cases are the queue), so a picked case is ignored.
  if (args.caseId && !storedCaseKeysOf(args.task.caseKeys)) {
    const form = await docDraftForm(tx, args.task);
    const ctx = await taskContextV2(tx, args.task.clientId, args.task.project as never, form);
    if (!bankCaseIds(ctx).includes(args.caseId)) throw new AppError(422, 'UNKNOWN_CASE', `Case ${args.caseId} is not in the project’s dataset for this bank. Pick one from the list.`);
    caseId = args.caseId;
  }
  const running = await tx.taskDocumentDraft.findFirst({ where: { taskInstanceId: args.task.id, status: 'RUNNING', startedAt: { gt: new Date(Date.now() - RUN_STALE_MS) } } });
  if (running) throw new AppError(409, 'DRAFT_IN_PROGRESS', `${AI_NAME} is already reading a document for this task. Wait for it to finish.`, { runId: running.id });
  const today = await tx.taskDocumentDraft.count({ where: { taskInstanceId: args.task.id, createdAt: { gt: new Date(Date.now() - 24 * 3600_000) } } });
  if (today >= RUNS_PER_TASK_PER_DAY) throw new AppError(429, 'AI_DAILY_LIMIT', `This task has used AI help ${today} times today, the daily limit. Fill the tabs yourself, or try again tomorrow.`);
  const run = await tx.taskDocumentDraft.create({ data: { clientId: args.task.clientId, taskInstanceId: args.task.id, sourceId: ids[0]!, sourceIds: ids, caseId, promptVersion: DOCUMENT_DRAFT_PROMPT_VERSION, requestedById: args.smeUserId } });
  await audit({ entityType: 'TaskInstance', entityId: args.task.id, action: 'task.document_draft.requested', after: { runId: run.id, sourceIds: ids, sha256: sources.map((x) => x.sha256), caseId } });
  return run;
}

async function finish(db: Db, run: TaskDocumentDraft, data: Prisma.TaskDocumentDraftUpdateInput, action: string, after: Record<string, unknown>) {
  await db.$transaction(async (tx) => {
    await tx.taskDocumentDraft.update({ where: { id: run.id }, data: { ...data, finishedAt: new Date() } });
    await tx.auditEvent.create({ data: { clientId: run.clientId, actorType: 'SYSTEM', actorId: 'document-author', entityType: 'TaskInstance', entityId: run.taskInstanceId, action, after: json({ runId: run.id, ...after }) } });
  });
}

/** The friendly message for a failed model call; the technical detail stays with the run and in the server log. */
export function failureOf(err: unknown): { kind: string; message: string; detail: string } {
  const kind = err instanceof DocumentAuthorUnavailableError ? aiFailureKind(err) : 'other';
  const manual = 'Your draft is unchanged; you can fill the tabs yourself.';
  const message =
    kind === 'quota'
      ? `${AI_NAME} is busy right now. Try again in about a minute. ${manual}`
      : kind === 'timeout'
        ? `${AI_NAME} took too long to answer. Try again. ${manual}`
        : kind === 'signin_expired'
          ? `${AI_NAME} can’t be reached: the Google sign-in for AI on the server has expired. Ask an admin to sign in again. ${manual}`
          : `${AI_NAME} could not finish: ${err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300)}. ${manual}`;
  return { kind, message, detail: aiErrorForLog(err) };
}

/**
 * The background side (never inside a request's transaction): the fit check, then the proposal, then the checks. Each
 * stage is recorded on the run; a failure records its reason (the screen shows it). It never writes the task.
 */
export async function executeDocumentDraft(db: Db, deps: { author: DocumentAuthor; storage: ObjectStorage; log?: (msg: string, extra: Record<string, unknown>) => void }, runId: string) {
  const run = await db.taskDocumentDraft.findUnique({ where: { id: runId } });
  if (!run || run.status !== 'RUNNING') return;
  let input = 0;
  let output = 0;
  try {
    const task = await db.taskInstance.findUniqueOrThrow({ where: { id: run.taskInstanceId }, include: { project: { include: { template: true } } } });
    if (!DOC_EDITABLE.includes(task.status)) return finish(db, run, { status: 'FAILED', error: json({ kind: 'other', message: 'The task was submitted or closed before the AI finished. Nothing was changed.' }) }, 'task.document_draft.failed', { reason: 'read_only' });
    const form = await docDraftForm(db, task);
    const ctx = await docDraftContext(db, task.clientId, task.project, form);
    const ids = sourceIdsOf(run);
    const found = await db.taskSource.findMany({ where: { id: { in: ids }, deletedAt: null } });
    if (found.length !== ids.length) return finish(db, run, { status: 'FAILED', error: json({ kind: 'other', message: 'A document was removed before the AI read it. Upload it again.' }) }, 'task.document_draft.failed', { reason: 'source_removed' });
    const parts: { name: string; text: string }[] = [];
    for (const id of ids) {
      const src = found.find((x) => x.id === id)!;
      parts.push({ name: src.fileName, text: (await extractSourceText(await deps.storage.get(src.storageKey), DOC_DRAFT_MAX_BYTES)).text });
    }
    const scans = parts.map((x) => ({ name: x.name, scan: scanSource(x.text) }));
    const forbidden = [...new Set(scans.flatMap((x) => x.scan.forbidden))];
    // D-194: a job task (its cases are the queue) has no one case: the fit check reads the document's job-level content.
    const keys = storedCaseKeysOf(task.caseKeys);
    const job = keys ? { count: keys.rows.length } : null;
    const brief = briefFor(form, ctx, { caseId: job ? null : run.caseId, title: taskTitleV2(form, task.output) || null }, job);
    const flagged = scans.filter((x) => x.scan.flags.length);
    if (flagged.length) {
      const reasons = flagged.map((x) => `${parts.length > 1 ? `${x.name}: lines` : 'Lines'} ${[...new Set(x.scan.flags.map((f) => f.line))].slice(0, 8).join(', ')} look like real ${[...new Set(x.scan.flags.map((f) => f.kind))].join(', ').toLowerCase()} values.`);
      const fit: DocFit = { fits: false, summary: 'The document looks like it holds real identifiers.', reasons: [...reasons, 'Task content must be synthetic: remove them, then upload the document again.'], covers: [], part: null, gaps: [] };
      return finish(db, run, { status: 'NOT_A_FIT', fit: json(fit) }, 'task.document_draft.not_a_fit', { reasons: fit.reasons.length, realDataLines: flagged.reduce((n, x) => n + x.scan.flags.length, 0) });
    }
    // Several files are read as one document, each under its own name.
    const doc = parts.length === 1 ? parts[0]! : { name: parts.map((x) => x.name).join(' + '), text: parts.map((x) => `=== File: ${x.name} ===\n${x.text}`).join('\n\n') };
    const text = doc.text;
    const f = await deps.author.fit(brief, doc);
    input += f.use.inputTokens;
    output += f.use.outputTokens;
    let fit = f.fit;
    // E-027 §7.1 step 2: the part read must be about the task's case, and any gap means nothing is filled.
    if (job) fit = fit.part ? { ...fit, part: { ...fit.part, caseId: null } } : fit;
    else if (fit.fits && run.caseId && fit.part?.caseId && fit.part.caseId.trim().toLowerCase() !== run.caseId.toLowerCase()) fit = { ...fit, fits: false, reasons: [`No part of the document matches this task’s case (${run.caseId}): the part read is about ${fit.part.caseId}.`, ...fit.reasons] };
    else if (fit.fits && run.caseId && fit.part?.caseId) fit = { ...fit, part: { ...fit.part, caseId: run.caseId } };
    if (fit.fits && fit.gaps?.length) fit = { ...fit, fits: false };
    // D-192: with no case picked, the document must name a case of the project's dataset for the task's bank (not a job's).
    if (!run.caseId && !job) fit = caseFromDocument(fit, ctx);
    await db.taskDocumentDraft.update({ where: { id: run.id }, data: { fit: json(fit), stage: 'proposal', model: f.use.model, inputTokens: input, outputTokens: output } });
    if (!fit.fits)
      return finish(db, run, { status: 'NOT_A_FIT' }, 'task.document_draft.not_a_fit', { model: f.use.model, reasons: fit.reasons, gaps: (fit.gaps ?? []).map((g) => ({ need: g.need, change: g.change, detail: g.detail })), part: fit.part ?? null, caseId: run.caseId });
    const p = await deps.author.propose(brief, doc, fit);
    input += p.use.inputTokens;
    output += p.use.outputTokens;
    const result = itemsFromProposal(form, ctx, p.raw, forbidden, job ? { job: true } : { slotCaseId: run.caseId ?? fit.part?.caseId ?? null });
    if (!result.items.length) return finish(db, run, { status: 'FAILED', inputTokens: input, outputTokens: output, notes: result.notes || null, error: json({ kind: 'other', message: `${AI_NAME} proposed nothing usable from this document${result.dropped.length ? `: ${result.dropped.slice(0, 3).join(' ')}` : '.'} Your draft is unchanged.` }) }, 'task.document_draft.failed', { reason: 'empty', dropped: result.dropped.length });
    const problems = proposalProblems(form, ctx, task.output, result.items, { job });
    const cut = text.length > MAX_DOCUMENT_CHARS ? [`The document is long: the AI read its first ${MAX_DOCUMENT_CHARS.toLocaleString('en-US')} characters.`] : [];
    const notes = [...cut, result.notes, ...result.dropped.map((d) => `Left out: ${d}`)].filter(Boolean).join('\n');
    await finish(db, run, { status: 'READY', items: json(result.items), problems: json(problems), notes: notes || null, inputTokens: input, outputTokens: output, model: p.use.model }, 'task.document_draft.proposed', { model: p.use.model, items: result.items.length, dropped: result.dropped.length, problems: problems.length, part: fit.part ?? null, inputTokens: input, outputTokens: output });
  } catch (err) {
    const failure = failureOf(err);
    deps.log?.('document draft failed', { runId, err: failure.detail });
    await finish(db, run, { status: 'FAILED', inputTokens: input, outputTokens: output, error: json(failure) }, 'task.document_draft.failed', { kind: failure.kind, detail: failure.detail });
  }
}

export interface Judgement {
  itemId: string;
  decision: DocJudgement;
  /** Change: the SME's value (a field's value; a list item's whole value). Absent: kept as proposed, edited on its tab. */
  value?: unknown;
  /** One line, when a changed value disagrees with the computed key. */
  reason?: string;
}

/** The SME has seen the proposal (recorded once, for the owner's timing comparison; each later view is audited too). */
export async function markDocumentDraftShown(tx: Tx, args: { task: TaskWithProject; runId: string }, audit: Audit) {
  const run = await tx.taskDocumentDraft.findFirst({ where: { id: args.runId, taskInstanceId: args.task.id } });
  if (!run) throw new AppError(404, 'NOT_FOUND', 'Proposal not found');
  if (run.status !== 'READY' && run.status !== 'JUDGED') throw new AppError(409, 'NOT_READY', 'This proposal is not ready.');
  const first = !run.shownAt;
  const shownAt = run.shownAt ?? new Date();
  if (first) await tx.taskDocumentDraft.update({ where: { id: run.id }, data: { shownAt } });
  await audit({ entityType: 'TaskInstance', entityId: args.task.id, action: 'task.document_draft.shown', after: { runId: run.id, first, items: (run.items as unknown[]).length, ...(run.finishedAt ? { secondsAfterProposal: Math.round((shownAt.getTime() - run.finishedAt.getTime()) / 1000) } : {}) } });
  return { shownAt: shownAt.toISOString(), first };
}

/**
 * D-192: the kept items are in the SME's saved draft ("Apply", for the owner's timing comparison). Recorded once, after
 * judging; each later call is audited too and returns the first time.
 */
export async function markDocumentDraftApplied(tx: Tx, args: { task: TaskWithProject; runId: string }, audit: Audit) {
  const run = await tx.taskDocumentDraft.findFirst({ where: { id: args.runId, taskInstanceId: args.task.id } });
  if (!run) throw new AppError(404, 'NOT_FOUND', 'Proposal not found');
  if (run.status !== 'JUDGED') throw new AppError(409, 'NOT_JUDGED', 'Mark every item Correct, Change or Exclude first, then apply them.');
  const first = !run.appliedAt;
  const appliedAt = run.appliedAt ?? new Date();
  if (first) await tx.taskDocumentDraft.update({ where: { id: run.id }, data: { appliedAt } });
  await audit({ entityType: 'TaskInstance', entityId: args.task.id, action: 'task.document_draft.applied', after: { runId: run.id, first, ...(run.judgedAt ? { secondsAfterJudged: Math.round((appliedAt.getTime() - run.judgedAt.getTime()) / 1000) } : {}) } });
  return { appliedAt: appliedAt.toISOString(), first };
}

/** A changed value, kept to the item's own shape (the same rules as the proposal). */
function changedValue(form: TemplateProfileV2, ctx: TaskContextV2, it: DocItem, value: unknown): unknown {
  if (it.target.kind === 'field') {
    const target = it.target;
    const s = taskSectionsOf(form).find((x) => x.key === it.section)!;
    const f = (authorFieldsOf(s) as TemplateProfileField[]).find((x) => x.key === target.field)!;
    const v = sanitizeValue(f, value);
    if (v === undefined) throw new AppError(422, 'INVALID_CHANGE', `${it.label}: the changed value isn’t of the field’s kind${f.options?.length ? ` (one of ${f.options.map((o) => o.value).join(', ')})` : ''}.`);
    return v;
  }
  // A list item or the SOPs: re-checked through the proposal rules with the item alone.
  const kind = it.target.kind;
  const raw =
    kind === 'sop'
      ? { sop: { tab: it.section, ...(isObj(value) ? value : {}) } }
      : kind === 'citation'
        ? { rules: [{ tab: it.section, ...(isObj(value) ? value : {}) }] }
        : kind === 'decision_point'
          ? { decisionPoints: [{ tab: it.section, ...(isObj(value) ? value : {}) }] }
          : kind === 'case'
            ? { cases: [{ tab: it.section, ...(isObj(value) ? value : {}), ...(isObj(value) && isObj(value.expected) ? { decision: value.expected.decision, evidenceIds: value.expected.evidenceIds, criticalControls: value.expected.criticalControls, rules: value.expected.rules } : {}) }] }
            : { criteria: [{ tab: it.section, ...(isObj(value) ? value : {}), ...(isObj(value) && isObj(value.grader) ? { grader: value.grader.kind } : {}) }] };
  const again = itemsFromProposal(form, ctx, raw);
  if (!again.items.length) throw new AppError(422, 'INVALID_CHANGE', `${it.label}: the changed value can’t be used${again.dropped.length ? ` (${again.dropped[0]})` : ''}.`);
  const v = again.items[0]!.value;
  // D-195: a cited rule's place and words are locked, as on the Applicable rules tab: a change to the same rule keeps the
  // proposal's; its notes (what it applies to, why, any exception) are the SME's, as written.
  if (kind === 'citation' && isObj(v) && isObj(it.value) && isObj(value) && v.ruleId === it.value.ruleId) {
    for (const k of ['locator', 'quote']) if (k in v && typeof it.value[k] === 'string') v[k] = it.value[k];
    for (const k of ['appliesTo', 'rationale', 'exception']) if (k in v && typeof value[k] === 'string') v[k] = str(value[k], 1000);
  }
  return v;
}

/**
 * The SME's Correct / Change / Exclude for every item, recorded once (audited, with each kept value's hash for the
 * reviewer's provenance). Returns the kept items, which the screen writes into the SME's draft. Repeating it returns the
 * same kept items.
 */
export async function judgeDocumentDraft(tx: Tx, args: { task: TaskWithProject; runId: string; judgements: Judgement[] }, audit: Audit) {
  const run = await tx.taskDocumentDraft.findFirst({ where: { id: args.runId, taskInstanceId: args.task.id } });
  if (!run) throw new AppError(404, 'NOT_FOUND', 'Proposal not found');
  const items = run.items as unknown as DocItem[];
  if (run.status === 'JUDGED') {
    // Already judged (e.g. the screen was reloaded before the draft saved): the same kept items, applied again; the
    // judgements stay as first recorded.
    const stored = (run.judgements as { itemId: string; decision: DocJudgement; value?: unknown }[] | null) ?? [];
    const kept = stored.filter((j) => j.decision !== 'exclude').map((j) => ({ ...items.find((i) => i.id === j.itemId)!, ...(j.value !== undefined ? { value: j.value } : {}) }));
    await audit({ entityType: 'TaskInstance', entityId: args.task.id, action: 'task.document_draft.reapplied', after: { runId: run.id, kept: kept.length } });
    return { kept, repeated: true };
  }
  if (run.status !== 'READY') throw new AppError(409, 'NOT_READY', 'This proposal can’t be applied (it is not ready, or it failed).');
  const form = await docDraftForm(tx, args.task);
  const ctx = await docDraftContext(tx, args.task.clientId, args.task.project as never, form);
  const by = new Map(args.judgements.map((j) => [j.itemId, j]));
  const missing = items.filter((i) => !by.has(i.id));
  if (missing.length) throw new AppError(422, 'JUDGEMENT_MISSING', `Mark every item Correct, Change or Exclude first (${missing.length} left, e.g. ${missing[0]!.label}).`);
  const unknown = args.judgements.filter((j) => !items.some((i) => i.id === j.itemId));
  if (unknown.length) throw new AppError(422, 'UNKNOWN_ITEM', `Item ${unknown[0]!.itemId} is not in this proposal.`);
  const kept: DocItem[] = [];
  const stored: { itemId: string; section: string; decision: DocJudgement; changed: boolean; valueHash?: string; value?: unknown; reason?: string; disagreesWithKey?: boolean }[] = [];
  const disagreements: { itemId: string; label: string; key: unknown; value: unknown; reason: string }[] = [];
  for (const it of items) {
    const j = by.get(it.id)!;
    if (j.decision === 'exclude') {
      stored.push({ itemId: it.id, section: it.section, decision: 'exclude', changed: false });
      continue;
    }
    const value = j.decision === 'change' && j.value !== undefined ? changedValue(form, ctx, it, j.value) : it.value;
    const changed = j.decision === 'change';
    // E-027 §7.1 step 4: a value that disagrees with the computed key keeps both, with one line of reason; the SME's
    // value wins, and the disagreement goes to the Admin as a possible data or rule defect.
    let reason: string | undefined;
    if (changed && it.key && hashOf(valueAtPath(value, it.key.path)) !== hashOf(it.key.value)) {
      reason = (j.reason ?? '').trim().slice(0, 300);
      if (reason.length < 3) throw new AppError(422, 'REASON_REQUIRED', `${it.label}: your value differs from the computed key. Say in one line why.`);
      disagreements.push({ itemId: it.id, label: it.label, key: it.key.value, value: valueAtPath(value, it.key.path), reason });
    }
    kept.push({ ...it, value });
    stored.push({ itemId: it.id, section: it.section, decision: j.decision, changed, valueHash: hashOf(value), ...(j.value !== undefined && changed ? { value } : {}), ...(reason ? { reason, disagreesWithKey: true } : {}) });
  }
  const judgedAt = new Date();
  await tx.taskDocumentDraft.update({ where: { id: run.id }, data: { status: 'JUDGED', judgements: json(stored), judgedAt } });
  const counts = { correct: stored.filter((s) => s.decision === 'correct').length, change: stored.filter((s) => s.decision === 'change').length, exclude: stored.filter((s) => s.decision === 'exclude').length };
  // For the owner's comparison: the counts per tab, and when the documents were uploaded, the proposal was ready and
  // shown, and the judging finished.
  const perTab: Record<string, Record<DocJudgement, number>> = {};
  for (const x of stored) (perTab[x.section] ??= { correct: 0, change: 0, exclude: 0 })[x.decision] += 1;
  const uploads = await tx.taskSource.findMany({ where: { id: { in: sourceIdsOf(run) } }, select: { createdAt: true } });
  const uploadedAt = uploads.length ? new Date(Math.min(...uploads.map((x) => x.createdAt.getTime()))).toISOString() : null;
  await audit({ entityType: 'TaskInstance', entityId: args.task.id, action: 'task.document_draft.judged', after: { runId: run.id, ...counts, perTab, keyDisagreements: disagreements.length, uploadedAt, proposedAt: run.finishedAt?.toISOString() ?? null, shownAt: run.shownAt?.toISOString() ?? null, judgedAt: judgedAt.toISOString() } });
  for (const d of disagreements) await audit({ entityType: 'TaskInstance', entityId: args.task.id, action: 'task.document_draft.key_disagreement', after: { runId: run.id, ...d } });
  return { kept, repeated: false };
}

/** For the approved record and the reviewer: how many AI items were kept as proposed, changed or excluded. */
/**
 * E-027 §7.1: each "Author with AI from my document" run on a task, as the Admin's "How this task was made" shows it: the
 * files and when they were uploaded, when the proposal was asked for, ready and first shown, when the SME finished
 * judging and when the kept items went into the saved draft (D-192), Correct / Change / Exclude per tab, and the fit
 * check's result: whether it fitted and why, the part used, and the case, picked by the SME or found in the document
 * (D-192). Never the documents' text.
 */
export async function documentDraftHistory(db: Db | Tx, taskId: string) {
  const runs = await db.taskDocumentDraft.findMany({ where: { taskInstanceId: taskId }, orderBy: { createdAt: 'asc' }, take: 20 });
  if (!runs.length) return [];
  const sources = await db.taskSource.findMany({ where: { id: { in: [...new Set(runs.flatMap((r) => sourceIdsOf(r)))] } }, select: { id: true, fileName: true, createdAt: true } });
  return runs.map((r) => {
    const own = sourceIdsOf(r).flatMap((id) => sources.filter((s) => s.id === id));
    const judged = ((Array.isArray(r.judgements) ? r.judgements : []) as { itemId: string; decision: DocJudgement; section?: string; reason?: string; disagreesWithKey?: boolean }[]).filter((j) => DOC_JUDGEMENTS.includes(j.decision));
    const perTab: Record<string, Record<DocJudgement, number>> = {};
    for (const j of judged) (perTab[j.section ?? 'other'] ??= { correct: 0, change: 0, exclude: 0 })[j.decision] += 1;
    const fit = r.fit as DocFit | null;
    const proposed = r.status === 'READY' || r.status === 'JUDGED';
    const found = !r.caseId && fit?.fits ? (fit.part?.caseId ?? null) : null;
    return {
      id: r.id,
      status: r.status,
      model: r.model,
      caseId: r.caseId ?? found,
      caseFrom: r.caseId ? ('picked' as const) : found ? ('document' as const) : null,
      fit: fit ? { fits: fit.fits, summary: fit.summary, reasons: fit.reasons, part: fit.part ?? null } : null,
      files: own.map((s) => s.fileName),
      uploadedAt: own.length ? new Date(Math.min(...own.map((s) => s.createdAt.getTime()))).toISOString() : null,
      requestedAt: r.startedAt.toISOString(),
      proposedAt: proposed ? (r.finishedAt?.toISOString() ?? null) : null,
      shownAt: r.shownAt?.toISOString() ?? null,
      judgedAt: r.judgedAt?.toISOString() ?? null,
      appliedAt: r.appliedAt?.toISOString() ?? null,
      items: Array.isArray(r.items) ? r.items.length : 0,
      perTab,
      // The SME's value wins; each difference from the computed key goes to the Admin with the SME's one line.
      keyDisagreements: judged.filter((j) => j.disagreesWithKey).map((j) => ({ itemId: j.itemId, reason: j.reason ?? '' })),
      gaps: fit?.gaps ?? [],
      error: (r.error as { message?: string } | null)?.message ?? null,
    };
  });
}

export async function documentDraftProvenance(tx: Db | Tx, taskId: string) {
  const runs = await tx.taskDocumentDraft.findMany({ where: { taskInstanceId: taskId, status: 'JUDGED' }, orderBy: { createdAt: 'asc' } });
  if (!runs.length) return null;
  return runs.map((r) => {
    const j = (r.judgements as { decision: DocJudgement }[] | null) ?? [];
    return { model: r.model, promptVersion: r.promptVersion, sourceId: r.sourceId, judgedAt: r.judgedAt?.toISOString() ?? null, keptAsProposed: j.filter((x) => x.decision === 'correct').length, changed: j.filter((x) => x.decision === 'change').length, excluded: j.filter((x) => x.decision === 'exclude').length };
  });
}
