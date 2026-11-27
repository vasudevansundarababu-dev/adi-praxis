import { PolicyRuleBody } from '@praxis/shared';
import type { ObjectStorage } from '../candidate/storage';
import type { Db } from '../db';
import { ClaudeVertexContentDrafter, GeminiVertexContentDrafter } from '../meta-compiler/drafter';
import { writeAudit } from '../platform/audit';
import { answerCostUsd } from './answers';
import { loadVersionText } from './documents';
import { resolveCitation } from './extraction/normalise';
import { currentVersions, editRule, type CitationEdit } from './rules';
import { storeSuggestion } from './suggestions';

/**
 * Owner, 27 Nov 2026 (the one-rule review screen, "Yes, build it"): "What the AI understood". For each DRAFT rule that
 * belongs in the library, the AI writes the rule in plain lines (Applies to, Requires, Exceptions, Where) and, for each
 * line, the exact words in the source that back it; says when the rule always applies (no "when"); and asks what the
 * source doesn't settle. Every quote is checked word for word against the document version on the server: only quotes
 * found are kept, never invented. The answer is stored as a suggestion. Applying it (a separate, explicit step) is one
 * ordinary rule edit per rule that only ADDS verified quotes for lines that have none, and sets "always applies" only on
 * a rule with no condition; nothing is removed and nothing is approved. Open questions become open questions on the rule.
 */
export const UNDERSTANDING_PROMPT_VERSION = 'understanding/1';
export const UNDERSTANDING_BATCH = 10;

export type SpanField = 'applicability' | 'requirement' | 'exceptions';
export interface UnderstandingRuleInput {
  ruleKey: string;
  title: string;
  requirement: string;
  conditionText: string | null;
  exceptions: string[];
}
export interface Understanding {
  ruleKey: string;
  lines: { appliesTo: string; requires: string; exceptions: string; where: string };
  spans: { field: SpanField; quote: string; found: boolean }[];
  always: boolean;
  questions: string[];
}
export interface UnderstandingSuggester {
  readonly model: string;
  suggest(input: { document: { title: string; text: string }; rules: UnderstandingRuleInput[] }): Promise<{ raw: unknown; inputTokens: number; outputTokens: number }>;
}

/** Deterministic stand-in (tests, local): the requirement sentence as the "Requires" span when it is in the document. */
export class StubUnderstandingSuggester implements UnderstandingSuggester {
  readonly model = 'stub-understanding-1';
  async suggest({ document, rules }: { document: { title: string; text: string }; rules: UnderstandingRuleInput[] }) {
    const items = rules.map((r) => {
      const words = document.text.includes(r.requirement) ? r.requirement : r.requirement.split(' ').slice(0, 4).join(' ');
      const always = !r.conditionText;
      return { ruleKey: r.ruleKey, lines: { appliesTo: always ? 'Every application (always applies)' : r.conditionText, requires: r.requirement, exceptions: 'None stated', where: document.title }, spans: [{ field: 'requirement', quote: words }, { field: 'applicability', quote: 'words that are not in the document' }], always, questions: always ? [] : ['Does this apply to remote openings too?'] };
    });
    return { raw: { items }, inputTokens: 0, outputTokens: 0 };
  }
}

const SYSTEM = `You help a bank reviewer check extracted policy rules against the document they came from.
For each rule in <rules>, using ONLY <document>, return:
- "lines": the rule in plain business English, one short line each: "appliesTo" (who or what case it applies to; "Every application (always applies)" when the document gives no condition), "requires" (what must be done), "exceptions" ("None stated" if none), "where" (jurisdiction and process, e.g. "US · bank rule · account opening").
- "spans": for each of applicability, requirement and exceptions that the document states, the EXACT words copied from <document> that back the line (verbatim, same spelling and punctuation, at most one sentence). Never paraphrase a span; if you can't find the words, leave that span out.
- "always": true when the rule applies to every case in its process (no condition).
- "questions": short questions for the reviewer about what the document does not settle (may be empty).
Return JSON only: {"items":[{"ruleKey":...,"lines":{...},"spans":[{"field":"requirement","quote":"..."}],"always":false,"questions":[]}]}.`;

export class VertexUnderstandingSuggester implements UnderstandingSuggester {
  readonly model: string;
  private readonly call: (system: string, user: string) => Promise<{ text: string; inputTokens: number; outputTokens: number }>;
  constructor(setting: string, opts: { projectId: string; location: string }) {
    const [prefix, ...rest] = setting.split(':');
    if (rest.length && prefix === 'gemini') {
      const g = new GeminiVertexContentDrafter(rest.join(':'), { projectId: opts.projectId, location: opts.location });
      this.model = `gemini:${rest.join(':')}`;
      this.call = (system, user) => g.complete({ purpose: 'propose_field', system, user, maxOutputTokens: 16000, thinkingLevel: 'low', timeoutMs: 120_000 });
    } else {
      const id = rest.length && prefix === 'claude' ? rest.join(':') : setting;
      const c = new ClaudeVertexContentDrafter(id, { projectId: opts.projectId, region: opts.location });
      this.model = id;
      this.call = (system, user) => c.complete({ purpose: 'propose_field', system, user, maxOutputTokens: 16000, timeoutMs: 120_000 });
    }
  }
  async suggest(input: { document: { title: string; text: string }; rules: UnderstandingRuleInput[] }) {
    const user = `<document title="${input.document.title.replace(/"/g, '')}">\n${input.document.text}\n</document>\n<rules>${JSON.stringify(input.rules)}</rules>`;
    const r = await this.call(SYSTEM, user);
    let raw: unknown;
    try {
      raw = JSON.parse(r.text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch {
      raw = { items: [] };
    }
    return { raw, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 400) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The model's answer, checked: known rules only; every span checked word for word against the document (`found`). */
export function checkedUnderstanding(raw: unknown, asked: readonly string[], resolve: (field: SpanField, quote: string) => { quote: string; found: boolean }): Understanding[] {
  const items = isObj(raw) && Array.isArray(raw.items) ? raw.items : [];
  const out: Understanding[] = [];
  for (const it of items) {
    if (!isObj(it) || typeof it.ruleKey !== 'string' || !asked.includes(it.ruleKey) || out.some((o) => o.ruleKey === it.ruleKey)) continue;
    const l = isObj(it.lines) ? it.lines : {};
    const spans: Understanding['spans'] = [];
    for (const s of Array.isArray(it.spans) ? it.spans : []) {
      if (!isObj(s) || !['applicability', 'requirement', 'exceptions'].includes(String(s.field)) || !str(s.quote, 1000)) continue;
      const r = resolve(s.field as SpanField, str(s.quote, 1000));
      if (!spans.some((x) => x.field === s.field && x.quote === r.quote)) spans.push({ field: s.field as SpanField, quote: r.quote, found: r.found });
    }
    out.push({
      ruleKey: it.ruleKey,
      lines: { appliesTo: str(l.appliesTo), requires: str(l.requires), exceptions: str(l.exceptions) || 'None stated', where: str(l.where) },
      spans,
      always: it.always === true,
      questions: (Array.isArray(it.questions) ? it.questions : []).map((q) => str(q, 300)).filter(Boolean).slice(0, 3),
    });
  }
  return out;
}

const FIELD_PATH: Record<SpanField, string> = { applicability: 'applicability.conditionText', requirement: 'requirement', exceptions: 'exceptions' };

/**
 * What applying an understanding changes on one rule (pure): the verified quotes for lines with no found quote yet are
 * added; "always applies" is set only when the rule has no condition at all. Returns null when nothing would change.
 */
export function plannedEdit(body: PolicyRuleBody, citations: { fieldPath: string; resolution: string; quote: string; documentVersionId: string; role: string; locator?: unknown }[], u: Understanding, documentVersionId: string) {
  const has = (f: SpanField) => citations.some((c) => c.resolution === 'RESOLVED' && (c.fieldPath === FIELD_PATH[f] || c.fieldPath.startsWith(`${f}.`) || c.fieldPath === f));
  const add = u.spans.filter((s) => s.found && !has(s.field) && (s.field !== 'applicability' || !u.always)).filter((s, i, all) => all.findIndex((x) => x.field === s.field) === i);
  const always = u.always && body.condition === undefined;
  if (!add.length && !always) return null;
  const nextBody: PolicyRuleBody = always ? { ...body, condition: null, applicability: { ...body.applicability, universal: true, conditionText: null } } : body;
  const nextCitations: CitationEdit[] = [
    ...citations.map((c) => ({ documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role as CitationEdit['role'], quote: c.quote, section: ((c.locator ?? {}) as { section?: string | null }).section ?? null })),
    ...add.map((s) => ({ documentVersionId, fieldPath: FIELD_PATH[s.field], role: (s.field === 'exceptions' ? 'exception' : s.field === 'applicability' ? 'qualifies' : 'supports') as CitationEdit['role'], quote: s.quote, section: null })),
  ];
  return { body: nextBody, citations: nextCitations, added: add.map((s) => s.field), always };
}

/**
 * Runs the pass. `write: false` is a dry run (nothing stored). Only DRAFT rules whose AI exclusion verdict is not
 * "exclude" and that have no understanding for their current content. Stops before a batch once `stopUsd` is spent.
 */
export async function runUnderstandingPass(db: Db, input: { clientId: string; projectId: string; storage: ObjectStorage; suggester: UnderstandingSuggester; actorId: string; write: boolean; stopUsd: number; priceOverride?: string }) {
  const all = await currentVersions(db, input.clientId, input.projectId);
  const drafts = all.filter((i) => i.version.state === 'DRAFT' || i.version.state === 'NEEDS_DEFINITION');
  const sugg = await db.policyRuleSuggestion.findMany({ where: { projectId: input.projectId, source: { in: ['exclusion', 'understanding'] }, ruleVersionId: { in: drafts.map((d) => d.version.id) } } });
  const todo = drafts.filter((d) => {
    const mine = sugg.filter((s) => s.ruleVersionId === d.version.id && s.contentHash === d.version.contentHash);
    if (mine.some((s) => s.source === 'understanding')) return false;
    const ex = mine.find((s) => s.source === 'exclusion');
    return !(ex && isObj(ex.content) && ex.content.verdict === 'exclude');
  });
  // Grouped by the document of each rule's first quote; rules with no quote are skipped (nothing to read).
  const groups = new Map<string, typeof todo>();
  for (const d of todo) {
    const dv = d.version.citations[0]?.documentVersionId;
    if (dv) groups.set(dv, [...(groups.get(dv) ?? []), d]);
  }
  const results: (Understanding & { ruleId: string; versionId: string; contentHash: string; documentVersionId: string })[] = [];
  let spent = 0, inputTokens = 0, outputTokens = 0, calls = 0;
  for (const [dvId, rules] of groups) {
    const dv = rules[0]!.version.citations.find((c) => c.documentVersionId === dvId)!.documentVersion;
    const text = await loadVersionText(input.storage, dv);
    for (let i = 0; i < rules.length; i += UNDERSTANDING_BATCH) {
      if (spent >= input.stopUsd) break;
      const batch = rules.slice(i, i + UNDERSTANDING_BATCH);
      const asked = batch.map((d) => {
        const b = PolicyRuleBody.parse(d.version.body);
        return { ruleKey: d.rule.ruleKey, title: b.title, requirement: b.requirement, conditionText: b.applicability.conditionText ?? null, exceptions: b.exceptions.kind === 'listed' ? b.exceptions.items.map((x) => x.statement) : [] };
      });
      const r = await input.suggester.suggest({ document: { title: dv.document.title, text: text.text }, rules: asked });
      calls++;
      inputTokens += r.inputTokens;
      outputTokens += r.outputTokens;
      spent += answerCostUsd(input.suggester.model, r.inputTokens, r.outputTokens, input.priceOverride ?? '');
      const checked = checkedUnderstanding(r.raw, asked.map((a) => a.ruleKey), (field, quote) => {
        const res = resolveCitation({ fieldPath: FIELD_PATH[field], role: 'supports', quote, page: null, chunkId: null, lineStart: null, lineEnd: null, confidence: null }, { ...text, format: dv.format });
        return { quote: res.quote, found: res.resolution === 'RESOLVED' };
      });
      for (const u of checked) {
        const d = batch.find((x) => x.rule.ruleKey === u.ruleKey)!;
        results.push({ ...u, ruleId: d.rule.id, versionId: d.version.id, contentHash: d.version.contentHash, documentVersionId: dvId });
        if (input.write) await storeSuggestion(db, { clientId: input.clientId, projectId: input.projectId, ruleId: d.rule.id, ruleVersionId: d.version.id, contentHash: d.version.contentHash, source: 'understanding', model: input.suggester.model, promptVersion: UNDERSTANDING_PROMPT_VERSION, content: { ...u }, problems: [], createdById: input.actorId });
      }
    }
  }
  return { asked: todo.length, calls, inputTokens, outputTokens, costUsd: Math.round(spent * 1e6) / 1e6, results };
}

/**
 * Applies stored understandings (no model call): per rule, one ordinary edit by the system that only adds verified
 * quotes and sets "always applies" on a rule with no condition, with one audit row giving the reason; then stores the
 * understanding (and its open questions, as an open question on the rule) against the new content so the screen shows
 * them. Never approves, excludes or removes anything.
 */
export async function applyUnderstandings(db: Db, input: { clientId: string; projectId: string; storage: ObjectStorage; model: string; items: (Understanding & { ruleKey: string; documentVersionId: string })[]; actorId: string; reason: string }) {
  const all = await currentVersions(db, input.clientId, input.projectId);
  const report = { edited: 0, unchanged: 0, skipped: 0, questions: 0, failed: [] as string[] };
  for (const u of input.items) {
    const d = all.find((i) => i.rule.ruleKey === u.ruleKey && (i.version.state === 'DRAFT' || i.version.state === 'NEEDS_DEFINITION'));
    if (!d) { report.skipped++; continue; }
    try {
      await db.$transaction(async (tx) => {
        let version = d.version;
        const plan = plannedEdit(PolicyRuleBody.parse(d.version.body), d.version.citations, u, u.documentVersionId);
        if (plan) {
          const audit = (a: Parameters<typeof writeAudit>[2]) => writeAudit(tx, { clientId: input.clientId, actorType: 'SYSTEM', actorId: null, requestId: 'understanding-apply' }, { ...a, after: { ...(a.after as object), reason: input.reason, ruleKey: u.ruleKey, added: plan.added, always: plan.always } });
          version = (await editRule(tx, { loadText: (v) => loadVersionText(input.storage, v) }, { clientId: input.clientId, projectId: input.projectId, ruleId: d.rule.id, actorId: input.actorId, expectedContentHash: d.version.contentHash, body: plan.body, citations: plan.citations }, audit)) as typeof version;
          report.edited++;
        } else report.unchanged++;
        await storeSuggestion(tx, { clientId: input.clientId, projectId: input.projectId, ruleId: d.rule.id, ruleVersionId: version.id, contentHash: version.contentHash, source: 'understanding', model: input.model, promptVersion: UNDERSTANDING_PROMPT_VERSION, content: { ...u }, problems: [], createdById: input.actorId });
        if (u.questions.length) {
          await storeSuggestion(tx, { clientId: input.clientId, projectId: input.projectId, ruleId: d.rule.id, ruleVersionId: version.id, contentHash: version.contentHash, source: 'enrichment', model: input.model, promptVersion: UNDERSTANDING_PROMPT_VERSION, content: { question: u.questions.join(' ') }, problems: [], createdById: input.actorId });
          report.questions++;
        }
      });
    } catch (e) {
      report.failed.push(`${u.ruleKey}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return report;
}
