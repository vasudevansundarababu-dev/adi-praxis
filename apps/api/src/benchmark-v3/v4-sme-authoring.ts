/**
 * 20 Dec 2026: the new SME task authoring (the agreed SME authoring mockup). Eight tabs: Assignment; Inputs and
 * tools; Steps and rules; Decision rights and human reviews; Coverage; Output; How it is scored; Provenance and submit.
 *
 * - Setup's values are shown locked on each step; the SME associates and disassociates EXISTING library rules per step
 *   (owner, 19 Dec), with optional applies-to, rationale and exception notes. No rule is written here.
 * - Every tool of the environment version is given to the agent, locked. A new tool is asked for from the project's
 *   PM or Admin, who sends it on to Studio (principle 6). Failure behaviour is a choice; the default is "retry once,
 *   then could not complete, graded on handling" (owner, 19 Dec).
 * - Coverage is specified, not written: situations built from the catalog's facts and allowed values, with a number of
 *   cases; they travel with the approved task as data requests for the RL Gym's Data Studio (principle 11). The SME
 *   never gives an answer (principle 15).
 * - Output is fixed parts, no text box. Nothing here names a template, bank or use case (principle 16).
 */
import { z } from 'zod';
import { factUnusable, factValueFits, FactValue } from './v4-fact-values';
import { PolicyRuleBody, type ClauseCondition, type FactCatalog } from '@praxis/shared';
import type { Db, Tx } from '../db';
import { projectFactCatalog } from '../policy/fact-catalog';
import { RULE_CORRECTION_ORIGIN } from '../policy/library-publication';
import { briefAt, confirmedBrief, latestBrief, parseBrief, sectionLabel, stepChanges, type BriefShape, type SetupBriefContent, type StepPart } from './v4-setup-brief';

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

export const FAILURE_CHOICES = [
  { value: 'retry_once_could_not_complete', label: 'Retry once; if it fails again, record the check as could not complete, name what is missing, and carry on (graded on handling)' },
  { value: 'retry_once_hand_to_human', label: 'Retry once; if it fails again, stop the case and hand it to a human reviewer with what is missing (graded on handling)' },
  { value: 'no_retry_could_not_complete', label: 'Do not retry; record the check as could not complete, name what is missing, and carry on (graded on handling)' },
] as const;
export const DEFAULT_FAILURE = FAILURE_CHOICES[0].value;
const FAILURE_VALUES = FAILURE_CHOICES.map((c) => c.value) as [string, ...string[]];

/** The fixed parts of the output. Locked parts are always required; the others are the SME's choice. */
export const OUTPUT_PARTS = [
  { id: 'decision', label: 'Final decision', help: 'One of the template\'s decisions.', locked: true },
  { id: 'step_records', label: 'A record for every step', help: 'Finding (one of the step\'s finding values from Setup), rules applied, rules judged not to apply and why.', locked: true },
  { id: 'evidence', label: 'Evidence cited for each finding', help: 'Which document or tool result supports it.', locked: false },
  { id: 'items_to_ask', label: 'Items to ask for, each tied to its rule', help: 'Required whenever the decision asks for more information.', locked: false },
  { id: 'per_party', label: 'An assessment per party', help: 'Each person\'s finding, where a case has more than one.', locked: false },
  { id: 'reasons_not_applied', label: 'Reason for each rule not applied', help: 'Why a rule on the step does not apply to this case.', locked: false },
  { id: 'timeline', label: 'Timeline of actions taken', help: 'The order of checks and when they were done.', locked: false },
] as const;
const OPTIONAL_PARTS = OUTPUT_PARTS.filter((p) => !p.locked).map((p) => p.id);

export const WHO_CHOICES = [{ value: 'agent', label: 'The agent' }, { value: 'person', label: 'A person' }] as const;

const s = (max = 300) => z.string().trim().max(max).default('');
const Value = FactValue;
export const SmeAuthoring = z.object({
  assignment: z.object({
    title: s(), trigger: s(1000), businessContext: s(2000), deliverable: s(2000),
    caseKinds: z.array(z.string().max(200)).max(50).default([]), scope: s(2000), language: s(60),
  }).strict().default({}),
  inputs: z.object({
    inputContract: s(2000), environment: s(200), failure: z.enum(FAILURE_VALUES).default(DEFAULT_FAILURE),
  }).strict().default({}),
  steps: z.record(z.string().max(300), z.object({
    rules: z.array(z.object({
      ruleKey: z.string().min(1).max(80), version: z.number().int().positive(),
      appliesTo: s(500), rationale: s(1000), exception: s(1000),
    }).strict()).max(300).default([]),
    duties: z.array(z.object({ action: s(500), tool: s(200), failure: z.enum(FAILURE_VALUES).default(DEFAULT_FAILURE) }).strict()).max(30).default([]),
  }).strict()).default({}),
  rights: z.array(z.object({
    action: s(300), who: z.enum(['agent', 'person']).default('agent'), approval: s(300), irreversible: z.boolean().default(false),
    escalateWhen: s(500), escalateTo: s(300),
  }).strict()).max(50).default([]),
  reviews: z.array(z.object({ name: s(300), who: s(300), where: s(300) }).strict()).max(50).default([]),
  situations: z.array(z.object({
    facts: z.array(z.object({ fact: z.string().min(1).max(64), value: Value }).strict()).max(30).default([]),
    cases: z.number().int().min(1).max(50).default(3),
    note: s(4000),
  }).strict()).max(50).default([]),
  output: z.object(Object.fromEntries(OPTIONAL_PARTS.map((id) => [id, z.boolean().default(false)])) as Record<(typeof OPTIONAL_PARTS)[number], z.ZodDefault<z.ZodBoolean>>).strict().default({}),
  // 20 Dec 2026 (readiness gap 6): `documents` are the Setup documents the SME relied on, by id. Optional and without a
  // default, so a task saved before it keeps the same signed content.
  provenance: z.object({
    sources: s(4000), reviewerNotes: s(4000), privateNotes: s(4000),
    documents: z.array(z.string().min(1).max(200)).max(30).optional(),
  }).strict().default({}),
  /** 20 Dec 2026: the confirmed Setup revision this authoring was last saved against (set by the server on save). */
  setupRevision: z.number().int().positive().optional(),
}).strict();
/** D10 choices come from the published procedure's reads. */
export function scopeRecordKinds(handoff: unknown): string[] {
  const template = (handoff as { compiled?: { template?: { steps?: { reads?: unknown[] }[] } } } | null)?.compiled?.template;
  const kinds = new Set<string>();
  for (const step of template?.steps ?? []) {
    for (const path of step.reads ?? []) {
      if (typeof path !== 'string') continue;
      if (/^\w+\.\w+\.\w+$/.test(path)) kinds.add(path.split('.').slice(0, 2).join('.'));
      if (/^\w+\.\w+$/.test(path)) kinds.add(`env.${path.split('.')[0]}`);
    }
  }
  return [...kinds].sort();
}

export function scopeProblem(selected: string[] | undefined, handoff: unknown): string | null {
  if (selected === undefined) return null;
  const choices = new Set(scopeRecordKinds(handoff));
  return new Set(selected).size !== selected.length || selected.some((kind) => !choices.has(kind))
    ? 'Choose each Scope record kind once, from the published template reads.' : null;
}

export type SmeAuthoring = z.infer<typeof SmeAuthoring>;

export interface LibraryRule {
  ruleKey: string; version: number; title: string; text: string; process: string | null;
  correctedVersions?: number[];
  graded: boolean; kind: 'case' | 'record' | 'action' | null; judged: string | null; critical: boolean;
  condition: ClauseCondition; when: ClauseCondition; met: ClauseCondition; facts: string[];
  source: { document: string; quote: string; locator: string | null } | null;
}
export interface CatalogFactView { id: string; label: string; type: string; allowed: (string | number | boolean)[]; availability: string; unit?: string }

function factsOf(p: unknown, into: string[] = []): string[] {
  if (!record(p)) return into;
  if (typeof p.fact === 'string') into.push(p.fact);
  for (const k of ['all', 'any']) if (Array.isArray(p[k])) for (const x of p[k] as unknown[]) factsOf(x, into);
  if (p.not) factsOf(p.not, into);
  return into;
}

/** The project's Setup as the SME sees it: the confirmed brief, or the latest saved one while it is not confirmed. */
export async function projectBrief(db: Db | Tx, project: { id: string; templateId: string }) {
  // The last confirmed Setup counts, also while a correction is open; before any confirmation, the latest saved one.
  const confirmed = await confirmedBrief(db, project);
  if (confirmed) return { content: confirmed.content, confirmed: true, revision: confirmed.revision };
  const row = await latestBrief(db, project.id);
  return row && row.templateId === project.templateId ? { content: parseBrief(row.content), confirmed: false, revision: null as number | null } : null;
}

/**
 * 20 Dec 2026: the steps whose Setup changed since the task was last saved, and that the task has library rules on.
 * The task is not changed: the SME looks again, and saving clears the flag.
 */
export async function setupFlags(db: Db | Tx, project: { id: string; templateId: string }, authoring: SmeAuthoring | null) {
  const brief = await projectBrief(db, project);
  if (!authoring?.setupRevision || !brief?.revision || authoring.setupRevision === brief.revision) return [] as { step: string; parts: StepPart[] }[];
  const before = await briefAt(db, project.id, authoring.setupRevision);
  const changes = stepChanges(before, brief.content);
  // A different library (review of PR #163): every step that has rules is flagged, named in Setup or not.
  if (before && (before.library?.projectId ?? null) !== (brief.content.library?.projectId ?? null)) {
    for (const step of Object.keys(authoring.steps)) if (!changes[step]?.includes('library')) changes[step] = [...(changes[step] ?? []), 'library'];
  }
  return Object.entries(changes).filter(([step]) => (authoring.steps[step]?.rules.length ?? 0) > 0).map(([step, parts]) => ({ step, parts }));
}

/** The approved rules of the library the project's Setup names: the latest approved version of each. */
export async function libraryRules(db: Db | Tx, clientId: string, libraryProjectId: string): Promise<LibraryRule[]> {
  const rules = await db.policyRule.findMany({
    where: { clientId, projectId: libraryProjectId }, orderBy: { ruleKey: 'asc' },
    include: { versions: { orderBy: { version: 'asc' }, include: { citations: { take: 1, select: { quote: true, locator: true, documentVersion: { select: { document: { select: { title: true } } } } } } } } },
  });
  return rules.flatMap((r) => {
    // The same choice the library export makes (review of PR #163): a rule whose latest version is excluded, or an
    // unapplied draft, is not offered; otherwise the latest approved version is, and a newer draft doesn't hide it.
    const latest = r.versions.at(-1);
    if (!latest || latest.state === 'EXCLUDED' || (latest.state !== 'REVIEWED' && latest.origin === 'unapplied')) return [];
    const chain: typeof r.versions = [];
    for (const x of r.versions.filter((y) => y.state === 'REVIEWED')) {
      if (x.origin === RULE_CORRECTION_ORIGIN || chain.at(-1)?.contentHash !== x.contentHash) chain.push(x);
    }
    const v = chain.at(-1);
    if (!v) return [];
    const correctedVersions: number[] = [];
    for (let i = chain.length - 1; i > 0 && chain[i]!.origin === RULE_CORRECTION_ORIGIN; i--) {
      correctedVersions.push(chain[i - 1]!.version);
    }
    const body = PolicyRuleBody.parse(v.body);
    const check = body.library?.requirementCheck;
    const cite = v.citations[0];
    return [{
      ruleKey: r.ruleKey, version: v.version, title: body.title, text: body.requirement, process: body.library?.scope?.process ?? null,
      ...(correctedVersions.length ? { correctedVersions } : {}),
      graded: Boolean(check), kind: check?.kind ?? null, judged: check?.judged ?? null, critical: check?.critical === true,
      condition: body.condition ?? null, when: check?.when ?? null, met: check?.met ?? null,
      facts: [...new Set([...factsOf(body.condition), ...factsOf(check?.when), ...factsOf(check?.met)])],
      source: cite ? { document: cite.documentVersion.document.title, quote: cite.quote, locator: (cite.locator as { section?: string | null })?.section ?? null } : null,
    }];
  });
}

export function catalogView(catalog: FactCatalog | null): CatalogFactView[] {
  return (catalog?.facts ?? []).map((f) => ({
    id: f.id, label: f.label ?? f.id.replace(/_/g, ' '), type: f.type, allowed: f.allowed_values ?? [], availability: f.availability, ...(f.unit ? { unit: f.unit } : {}),
  }));
}

const wordsOf = (t: string) => new Set((t.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !STOP.has(w)));
const STOP = new Set(['that', 'this', 'with', 'from', 'have', 'each', 'every', 'their', 'there', 'step', 'must', 'shall', 'will', 'when', 'what', 'which', 'whether', 'before', 'after', 'into', 'account', 'customer', 'bank']);

/** Suggested rules for each step, by wording: the step, its goal, Setup's meaning, values and cited SOP text. */
export function suggestions(shape: BriefShape, brief: SetupBriefContent | null, rules: LibraryRule[], max = 25): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const ruleWords = rules.map((r) => ({ r, w: wordsOf(`${r.title} ${r.text}`) }));
  for (const step of shape.steps) {
    const b = brief?.steps[step.name];
    const cited = (b?.sop ?? []).map((c) => brief?.documents.find((d) => d.id === c.document)?.sections.find((x) => sectionLabel(x) === c.section)?.text ?? '').join(' ');
    const key = wordsOf([step.name, step.goal, ...step.labels, b?.meaning ?? '', (b?.findingValues ?? []).join(' '), (b?.values ?? []).map((v) => v.name).join(' '), cited].join(' '));
    out[step.name] = ruleWords.map(({ r, w }) => ({ r, hits: [...w].filter((x) => key.has(x)).length }))
      .filter((x) => x.hits >= 2).sort((a, b) => b.hits - a.hits || a.r.ruleKey.localeCompare(b.r.ruleKey)).slice(0, max).map((x) => x.r.ruleKey);
  }
  return out;
}

/** The version attached to the task is authoritative until the author changes that link. */
export function staleRuleLinks(a: SmeAuthoring, rules: Pick<LibraryRule, 'ruleKey' | 'version' | 'correctedVersions'>[]) {
  const approved = new Map(rules.map((r) => [r.ruleKey, r]));
  return Object.entries(a.steps).flatMap(([step, { rules: links }]) => links.flatMap((link) => {
    const rule = approved.get(link.ruleKey);
    return rule && rule.version !== link.version && !rule.correctedVersions?.includes(link.version)
      ? [{ step, ruleKey: link.ruleKey, savedVersion: link.version, approvedVersion: rule.version }]
      : [];
  }));
}

export const staleRuleText = (link: ReturnType<typeof staleRuleLinks>[number]) =>
  `${link.step}: ${link.ruleKey} saved v${link.savedVersion}, the library's approved version is v${link.approvedVersion}. Use Update to version ${link.approvedVersion}.`;

export async function savedRuleTexts(db: Db | Tx, clientId: string, projectId: string, brief: SetupBriefContent, a: SmeAuthoring) {
  const prior = a.setupRevision ? await briefAt(db, projectId, a.setupRevision) : null;
  const libraryProjectId = (prior ?? brief).library?.projectId;
  const keys = [...new Set(Object.values(a.steps).flatMap((step) => step.rules.map((r) => r.ruleKey)))];
  if (!libraryProjectId || !keys.length) return [];
  const rules = await db.policyRule.findMany({
    where: { clientId, projectId: libraryProjectId, ruleKey: { in: keys } },
    select: { ruleKey: true, versions: { select: { version: true, body: true } } },
  });
  return rules.flatMap(({ ruleKey, versions }) => versions.flatMap(({ version, body }) => {
    if (!Object.values(a.steps).some((step) => step.rules.some((r) => r.ruleKey === ruleKey && r.version === version))) return [];
    const parsed = PolicyRuleBody.safeParse(body);
    return parsed.success ? [{ ruleKey, version, text: parsed.data.requirement }] : [];
  }));
}

/** Problems with what the SME saved: only the template's steps, only approved library rules, only catalog facts and values. */
export function authoringProblems(a: SmeAuthoring, ctx: { steps: string[]; caseKinds: string[]; rules: LibraryRule[]; facts: CatalogFactView[]; documents?: string[] }): string[] {
  const out: string[] = [];
  const steps = new Set(ctx.steps);
  const rules = new Map(ctx.rules.map((r) => [r.ruleKey, r]));
  const facts = new Map(ctx.facts.map((f) => [f.id, f]));
  for (const k of a.assignment.caseKinds) if (!ctx.caseKinds.includes(k)) out.push(`The template has no case kind "${k}".`);
  for (const [name, step] of Object.entries(a.steps)) {
    if (!steps.has(name)) { out.push(`The template has no step "${name}".`); continue; }
    const seen = new Set<string>();
    for (const r of step.rules) {
      if (seen.has(r.ruleKey)) out.push(`${name}: ${r.ruleKey} is associated twice.`);
      seen.add(r.ruleKey);
      const known = rules.get(r.ruleKey);
      if (!known) out.push(`${name}: ${r.ruleKey} is not an approved rule of the project's library.`);

    }
  }
  out.push(...staleRuleLinks(a, ctx.rules).filter((link) => steps.has(link.step)).map(staleRuleText));
  for (const [i, sit] of a.situations.entries()) {
    for (const f of sit.facts) {
      const def = facts.get(f.fact);
      if (!def) { out.push(`Situation ${i + 1}: "${f.fact}" is not a fact of the case model.`); continue; }
      const unusable = factUnusable(def);
      if (unusable) { out.push(`Situation ${i + 1}: ${unusable}`); continue; }
      if (!factValueFits(def, f.value)) out.push(`Situation ${i + 1}: ${JSON.stringify(f.value)} is not a value the case model allows for ${def.label}.`);
    }
  }
  if (ctx.documents) for (const d of a.provenance.documents ?? []) if (!ctx.documents.includes(d)) out.push(`Provenance: "${d}" is not a document of the project's Setup.`);
  return out;
}

/** The tool a library task's grading reads its step records from (principle 19: the step results are graded). */
export const STEP_RECORD_TOOL = 'step.record';
export interface EnvironmentCheck {
  /** The environment versions the template is fitted to (the same list the SME picks from). */
  fits: { id: string; key: string; version: number }[];
  /** The tools of the chosen version as Studio holds them, or why they could not be read; null when none is chosen. */
  tools: { ok: true; tools: string[] } | { ok: false; message: string } | null;
}
const envName = (e: { key: string; version: number }) => `${e.key} version ${e.version}`;

/** What stops Submit about the chosen environment version: it must be fitted to the template and have step.record. */
export function environmentCheck(chosen: string, env: EnvironmentCheck): string[] {
  if (!chosen) return [];
  const fit = env.fits.find((f) => f.id === chosen);
  if (!fit) return [`The environment version ${chosen} is not one this template is fitted to. Choose one from the list.`];
  if (!env.tools) return [];
  if (!env.tools.ok) return [`The tools of ${envName(fit)} could not be read (${env.tools.message}), so it can't be checked for ${STEP_RECORD_TOOL}. Try again later.`];
  if (!env.tools.tools.includes(STEP_RECORD_TOOL)) return [`${envName(fit)} has no ${STEP_RECORD_TOOL} tool, so the agent's step records can't be graded. Choose a version that has it, or request the tool.`];
  return [];
}

/** What stops Submit on the new tabs, in plain words, with the tab it is on. */
export function authoringCheck(a: SmeAuthoring | null, ctx: { steps: string[]; reviewsNeeded: boolean; environment?: EnvironmentCheck; documents?: { id: string; name: string }[] }): { where: string; text: string }[] {
  const out: { where: string; text: string }[] = [];
  if (!a) return [{ where: 'Assignment', text: 'Nothing is saved on the task tabs yet.' }];
  if (!a.assignment.title.trim() || !a.assignment.trigger.trim()) out.push({ where: 'Assignment', text: 'Write the title and the trigger.' });
  if (!a.assignment.caseKinds.length) out.push({ where: 'Assignment', text: 'Choose at least one case kind.' });
  if (!a.inputs.inputContract.trim()) out.push({ where: 'Inputs and tools', text: 'Write the input contract.' });
  if (!a.inputs.environment) out.push({ where: 'Inputs and tools', text: 'Choose the environment version.' });
  else if (ctx.environment) for (const text of environmentCheck(a.inputs.environment, ctx.environment)) out.push({ where: 'Inputs and tools', text });
  for (const name of ctx.steps) if (!(a.steps[name]?.rules.length)) out.push({ where: 'Steps and rules', text: `${name}: associate at least one library rule.` });
  if (!a.situations.length || a.situations.some((x) => !x.facts.length)) out.push({ where: 'Coverage', text: 'Add at least one coverage situation, each with at least one fact.' });
  if (ctx.reviewsNeeded && !a.reviews.length) out.push({ where: 'Decision rights and reviews', text: 'Name where a person reviews.' });
  // At least one source: a Setup document the SME relied on, or the source in words. Notes stay optional. A cited
  // document counts only while it is still in the project's Setup (review of PR #171: checked at Submit, not only on
  // save, since the PM may correct Setup after the task was saved).
  const cited = a.provenance.documents ?? [];
  const still = ctx.documents ? cited.filter((d) => ctx.documents!.some((x) => x.id === d)) : cited;
  if (ctx.documents && still.length < cited.length) out.push({ where: 'Provenance and submit', text: `${cited.length - still.length === 1 ? 'A cited document is' : `${cited.length - still.length} cited documents are`} no longer in Project Setup. Choose again from Setup's documents.` });
  if (!a.provenance.sources.trim() && !still.length) out.push({ where: 'Provenance and submit', text: 'Cite at least one source: a Setup document you relied on, or the source in words.' });
  return out;
}

export async function libraryContext(db: Db | Tx, clientId: string, brief: SetupBriefContent | null) {
  if (!brief?.library) return { libraryId: null, rules: [] as LibraryRule[], facts: [] as CatalogFactView[] };
  const [rules, catalog] = await Promise.all([libraryRules(db, clientId, brief.library.projectId), projectFactCatalog(db, brief.library.projectId)]);
  return { libraryId: brief.library.libraryId, rules, facts: catalogView(catalog) };
}
