import { PolicyRuleBody } from '@praxis/shared';
import type { Db, Tx } from '../db';
import { ClaudeVertexContentDrafter, GeminiVertexContentDrafter } from '../meta-compiler/drafter';
import { answerCostUsd } from './answers';
import { currentVersions } from './rules';
import { storeSuggestion } from './suggestions';

/**
 * Owner, 27 Nov 2026 ("AI suggests → human decides → excluded"; "Whole idea is to make it easy for user"): an AI pass that
 * says, for each DRAFT rule, whether it belongs in a KYC Judgment library for retail individual deposit account opening
 * (federal, California and bank rules), or suggests excluding it with a reason category and a one-line reason. It is a
 * suggestion only: it is stored against the exact rule version and never changes a rule's state. A person excludes (with
 * the AI's reason pre-filled and editable) or presses "Keep"; both are recorded. A rule that already has a suggestion
 * for its current content is not asked again; once it changes, it can be.
 */
export const EXCLUSION_PROMPT_VERSION = 'exclusion/1';
export const EXCLUSION_CATEGORIES = ['aml_after_opening', 'legal_entity', 'duplicate', 'other'] as const;
export type ExclusionCategory = (typeof EXCLUSION_CATEGORIES)[number];
export const CATEGORY_REASON: Record<ExclusionCategory, string> = {
  aml_after_opening: 'AML, not account opening',
  legal_entity: 'Legal-entity customers, out of scope (retail individuals)',
  duplicate: 'Duplicate of another rule',
  other: 'Out of scope',
};

export interface ExclusionRuleInput {
  ruleKey: string;
  title: string;
  requirement: string;
  source: string | null;
  document: string | null;
  state: string;
}
export interface ExclusionVerdict {
  ruleKey: string;
  verdict: 'belongs' | 'exclude';
  category: ExclusionCategory | null;
  reason: string;
  duplicateOf: string | null;
  /** How sure the AI is (owner, 27 Nov 2026): "low" shows as "AI is unsure" and is never ticked by default. */
  confidence?: 'high' | 'low';
}
export interface ExclusionSuggester {
  readonly model: string;
  suggest(input: { rules: ExclusionRuleInput[]; allRules: { ruleKey: string; title: string; state: string }[] }): Promise<{ raw: unknown; inputTokens: number; outputTokens: number }>;
}

/** Deterministic stand-in (tests, local): AML/after-opening words, legal-entity words, and a "-2" twin. Never live. */
export class StubExclusionSuggester implements ExclusionSuggester {
  readonly model = 'stub-exclusion-1';
  async suggest({ rules, allRules }: { rules: ExclusionRuleInput[]; allRules: { ruleKey: string; title: string; state: string }[] }) {
    const items = rules.map((r) => {
      const t = `${r.ruleKey} ${r.title} ${r.requirement}`.toLowerCase();
      const twin = /-2$/.test(r.ruleKey) ? r.ruleKey.replace(/-2$/, '') : null;
      if (twin && allRules.some((x) => x.ruleKey === twin)) return { ruleKey: r.ruleKey, verdict: 'exclude', category: 'duplicate', reason: `Same rule as ${twin}.`, duplicateOf: twin };
      if (/\b(sar|ctr|suspicious activity|currency transaction|structuring|refresh cycle|record retention|monitoring)\b/.test(t)) return { ruleKey: r.ruleKey, verdict: 'exclude', category: 'aml_after_opening', reason: 'AML work after the account is open, not an onboarding decision.' };
      if (/\b(beneficial owner|legal entit|ownership prong|control prong)\b/.test(t)) return { ruleKey: r.ruleKey, verdict: 'exclude', category: 'legal_entity', reason: 'About legal-entity customers; this library covers retail individuals.' };
      return { ruleKey: r.ruleKey, verdict: 'belongs', category: null, reason: 'Part of opening a retail individual account.' };
    });
    return { raw: { items }, inputTokens: 0, outputTokens: 0 };
  }
}

const SYSTEM = `You help a bank reviewer decide which extracted policy rules belong in a KYC Judgment library.
The library covers ONE thing: opening a retail deposit account for individuals (adults, minors with a parent or guardian, custodial and joint accounts), under US federal rules, California rules and the bank's own rules. It includes identity documents, CIP, verification, sanctions screening at opening, who decides, minors and guardians, addresses, tax IDs, and the decision at opening.
For each rule in <rules>, return one item:
- "verdict": "belongs" or "exclude".
- "category" (only when exclude): "aml_after_opening" (SAR, CTR, structuring, transaction monitoring, refresh cycles, record retention, private banking, correspondent or foreign banks: work after the account is open, not an onboarding decision), "legal_entity" (beneficial owners, legal entities, trusts as customers: this library is for individuals), "duplicate" (the same rule as another rule in <all_rules>), or "other".
- "reason": one short plain sentence for the reviewer.
- "confidence": "high" when you are sure, "low" when the rule could belong (for example task-design notes, bulletins, synthetic-data or version notes).
- "duplicateOf": for a duplicate, the ruleKey of the rule to KEEP from <all_rules>: prefer one whose state is REVIEWED (approved); otherwise the more complete one. Never the rule itself.
When in doubt, say "belongs": the reviewer can still exclude. Return JSON only: {"items":[{"ruleKey":...,"verdict":...,"category":...,"reason":...,"duplicateOf":...}]}.`;

/** One model call per batch on Vertex (the policy assistant's model), with token usage for the cost. */
export class VertexExclusionSuggester implements ExclusionSuggester {
  readonly model: string;
  private readonly call: (system: string, user: string) => Promise<{ text: string; inputTokens: number; outputTokens: number }>;
  constructor(setting: string, opts: { projectId: string; location: string }) {
    const [prefix, ...rest] = setting.split(':');
    if (rest.length && prefix === 'gemini') {
      const g = new GeminiVertexContentDrafter(rest.join(':'), { projectId: opts.projectId, location: opts.location });
      this.model = `gemini:${rest.join(':')}`;
      this.call = (system, user) => g.complete({ purpose: 'propose_field', system, user, maxOutputTokens: 8000, thinkingLevel: 'low', timeoutMs: 90_000 });
    } else {
      const id = rest.length && prefix === 'claude' ? rest.join(':') : setting;
      const c = new ClaudeVertexContentDrafter(id, { projectId: opts.projectId, region: opts.location });
      this.model = id;
      this.call = (system, user) => c.complete({ purpose: 'propose_field', system, user, maxOutputTokens: 8000, timeoutMs: 90_000 });
    }
  }
  async suggest(input: { rules: ExclusionRuleInput[]; allRules: { ruleKey: string; title: string; state: string }[] }) {
    const user = `<all_rules>${JSON.stringify(input.allRules)}</all_rules>\n<rules>${JSON.stringify(input.rules)}</rules>`;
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

/** The model's answer, checked: known rule keys only; an exclude needs a category and a reason; a duplicate names another existing rule. */
export function checkedExclusions(raw: unknown, asked: readonly string[], allKeys: ReadonlySet<string>): ExclusionVerdict[] {
  const items = isObj(raw) && Array.isArray(raw.items) ? raw.items : [];
  const out: ExclusionVerdict[] = [];
  for (const it of items) {
    if (!isObj(it) || typeof it.ruleKey !== 'string' || !asked.includes(it.ruleKey) || out.some((o) => o.ruleKey === it.ruleKey)) continue;
    const reason = typeof it.reason === 'string' ? it.reason.trim().slice(0, 300) : '';
    if (it.verdict !== 'exclude') {
      out.push({ ruleKey: it.ruleKey, verdict: 'belongs', category: null, reason, duplicateOf: null });
      continue;
    }
    let category = (EXCLUSION_CATEGORIES as readonly string[]).includes(String(it.category)) ? (it.category as ExclusionCategory) : 'other';
    let duplicateOf = typeof it.duplicateOf === 'string' && it.duplicateOf !== it.ruleKey && allKeys.has(it.duplicateOf) ? it.duplicateOf : null;
    if (category === 'duplicate' && !duplicateOf) category = 'other';
    if (category !== 'duplicate') duplicateOf = null;
    const confidence = it.confidence === 'low' || it.confidence === 'high' ? it.confidence : category === 'other' ? 'low' : 'high';
    out.push({ ruleKey: it.ruleKey, verdict: 'exclude', category, reason: reason || CATEGORY_REASON[category], duplicateOf, confidence });
  }
  return out;
}

/** Whether the AI is unsure: its own "low" confidence, or (when it gave none) the category "other" (task design, notes). */
export const unsure = (v: Pick<ExclusionVerdict, 'category' | 'confidence'>) => (v.confidence ? v.confidence === 'low' : v.category === 'other' || v.category === null);

/** The reason pre-filled for a person to confirm or edit. */
export const suggestedReason = (v: Pick<ExclusionVerdict, 'category' | 'duplicateOf'>) => (v.category === 'duplicate' && v.duplicateOf ? `Duplicate of ${v.duplicateOf}` : CATEGORY_REASON[v.category ?? 'other']);

export const EXCLUSION_BATCH = 15;

/**
 * Runs the pass over the project's DRAFT rules that have no exclusion suggestion (and no "Keep") for their current
 * content. `write: false` is a dry run: the model is asked, nothing is stored. Stops before a batch once `stopUsd` is spent.
 */
export async function runExclusionPass(db: Db, input: { clientId: string; projectId: string; suggester: ExclusionSuggester; actorId: string; write: boolean; stopUsd: number; priceOverride?: string; only?: string[] }) {
  const all = await currentVersions(db, input.clientId, input.projectId);
  const drafts = all.filter((i) => (i.version.state === 'DRAFT' || i.version.state === 'NEEDS_DEFINITION') && (!input.only || input.only.includes(i.rule.ruleKey)));
  const seen = await db.policyRuleSuggestion.findMany({ where: { projectId: input.projectId, source: { in: ['exclusion', 'exclusion_kept'] }, ruleVersionId: { in: drafts.map((d) => d.version.id) } }, select: { ruleVersionId: true, contentHash: true } });
  const todo = drafts.filter((d) => !seen.some((s) => s.ruleVersionId === d.version.id && s.contentHash === d.version.contentHash));
  const allRules = all.filter((i) => i.version.state !== 'EXCLUDED').map((i) => ({ ruleKey: i.rule.ruleKey, title: PolicyRuleBody.parse(i.version.body).title, state: i.version.state }));
  const allKeys = new Set(allRules.map((r) => r.ruleKey));
  const verdicts: ExclusionVerdict[] = [];
  let spent = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let calls = 0;
  for (let i = 0; i < todo.length; i += EXCLUSION_BATCH) {
    if (spent >= input.stopUsd) break;
    const batch = todo.slice(i, i + EXCLUSION_BATCH);
    const rules = batch.map((d) => {
      const b = PolicyRuleBody.parse(d.version.body);
      const q = d.version.citations.find((c) => c.fieldPath.startsWith('requirement') && c.resolution === 'RESOLVED') ?? d.version.citations[0];
      return { ruleKey: d.rule.ruleKey, title: b.title, requirement: b.requirement, source: q?.quote ?? null, document: q?.documentVersion.document.title ?? null, state: d.version.state };
    });
    const r = await input.suggester.suggest({ rules, allRules });
    calls++;
    inputTokens += r.inputTokens;
    outputTokens += r.outputTokens;
    spent += answerCostUsd(input.suggester.model, r.inputTokens, r.outputTokens, input.priceOverride ?? '');
    const checked = checkedExclusions(r.raw, rules.map((x) => x.ruleKey), allKeys);
    verdicts.push(...checked);
    if (input.write) {
      for (const v of checked) {
        const d = batch.find((x) => x.rule.ruleKey === v.ruleKey)!;
        await storeSuggestion(db, { clientId: input.clientId, projectId: input.projectId, ruleId: d.rule.id, ruleVersionId: d.version.id, contentHash: d.version.contentHash, source: 'exclusion', model: input.suggester.model, promptVersion: EXCLUSION_PROMPT_VERSION, content: { ...v }, problems: [], createdById: input.actorId });
      }
    }
  }
  return { asked: todo.length, calls, inputTokens, outputTokens, costUsd: Math.round(spent * 1_000_000) / 1_000_000, verdicts };
}

/** The current exclusion suggestion of each draft (for its exact version and content), unless a person pressed Keep. */
export async function currentExclusions(tx: Db | Tx, projectId: string, versions: { id: string; contentHash: string }[]) {
  const rows = await tx.policyRuleSuggestion.findMany({ where: { projectId, source: { in: ['exclusion', 'exclusion_kept'] }, ruleVersionId: { in: versions.map((v) => v.id) } }, orderBy: { createdAt: 'desc' } });
  const map = new Map<string, { verdict: ExclusionVerdict; model: string; at: string } | null>();
  for (const v of versions) {
    const mine = rows.filter((r) => r.ruleVersionId === v.id && r.contentHash === v.contentHash);
    if (mine.some((r) => r.source === 'exclusion_kept')) {
      map.set(v.id, null);
      continue;
    }
    const s = mine.find((r) => r.source === 'exclusion');
    const c = s?.content as unknown as ExclusionVerdict | undefined;
    map.set(v.id, s && c?.verdict === 'exclude' ? { verdict: c, model: s.model, at: s.createdAt.toISOString() } : null);
  }
  return map;
}
