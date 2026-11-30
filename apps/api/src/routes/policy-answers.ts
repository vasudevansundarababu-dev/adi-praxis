import { conditionLabel, PolicyRuleBody, type FactCatalog } from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ObjectStorage } from '../candidate/storage';
import type { Config } from '../config';
import type { Db, Tx } from '../db';
import { aiErrorForLog, aiUnavailableMessage } from '../lib/ai-errors';
import { AppError, conflict, notFound } from '../lib/errors';
import { runCommand } from '../platform/command';
import { POLICY_ACCESS, policyProject } from '../policy/access';
import { ANSWER_FIELDS, ANSWER_PROMPT_VERSION, answerCostUsd, applyChanges, checkedProposal, startOfBudgetDay, StubAnswerFiller, VertexAnswerFiller, withCondition, withPairedFields, type AnswerFiller, type ProposedChange } from '../policy/answers';
import { loadVersionText } from '../policy/documents';
import { conditionCatalog } from '../policy/fact-catalog';
import { policyAiModel } from '../policy/rule-assistant';
import { simpleReviewList } from '../policy/review-queue';
import { currentExclusions } from '../policy/exclusion';
import { storeSuggestion } from '../policy/suggestions';
import { editRule } from '../policy/rules';
import { prepareRule } from '../policy/prepare';
import { projectRuleCheck } from '../policy/project-rule-check';
import { CLARIFY_QUESTION } from '../policy/answers';
import { LINE_OF_FIELD } from '../policy/backing';

/**
 * Owner and Jose, 27 Nov 2026: answer an open question on the rule page. The answer is stored exactly as typed, with
 * who answered and when (append-only). "Fill from my answer" (the AI answer switch) also asks the policy model for
 * field changes; they are only proposals, shown before → after, and the reviewer accepts each one, which is an
 * ordinary rule edit (a new draft, every check unchanged). The AI answers stop for the day at the budget.
 */
export const ANSWER_ACTIONS = { answered: 'policy.question_answered', accepted: 'policy.answer_changes_accepted' } as const;
const PAUSED = 'AI answers are paused for today (budget reached). Your answer is saved; fill the fields by hand.';

export function defaultAnswerFiller(config: Config): AnswerFiller {
  return config.assistantMode === 'vertex' && config.AI_ANSWER_ENABLED ? new VertexAnswerFiller(policyAiModel(config), { projectId: config.VERTEX_PROJECT_ID, location: config.VERTEX_LOCATION }) : new StubAnswerFiller();
}

/** Today's AI answer spend for a client, in USD. */
export async function answerSpendToday(db: Db | Tx, clientId: string): Promise<number> {
  const r = await db.policyQuestionAnswer.aggregate({ where: { clientId, createdAt: { gte: startOfBudgetDay() } }, _sum: { costUsd: true } });
  return Number(r._sum.costUsd ?? 0);
}

/** The rule page's aids: whether field links and the AI answer are on, and whether today's AI budget is used up. */
export async function ruleAids(db: Db | Tx, config: Config, clientId: string) {
  const spent = config.AI_ANSWER_ENABLED ? await answerSpendToday(db, clientId) : 0;
  return { simpleReview: config.RULE_SIMPLE_REVIEW_ENABLED, fieldLinks: config.RULE_FIELD_LINKS_ENABLED, aiAnswer: config.AI_ANSWER_ENABLED, aiPaused: config.AI_ANSWER_ENABLED && spent >= config.AI_ANSWER_DAILY_BUDGET_USD };
}

export interface AnswerDto {
  id: string;
  ruleVersionId: string;
  question: string;
  answer: string;
  answeredBy: string;
  answeredAt: string;
  aiStatus: string;
  aiMessage: string | null;
  changes: ProposedChange[];
  costUsd: number | null;
  accepted: string[];
}

/** Every answer on a rule (newest first), with what the reviewer accepted from each. */
export async function answersFor(db: Db | Tx, clientId: string, ruleId: string): Promise<AnswerDto[]> {
  const rows = await db.policyQuestionAnswer.findMany({ where: { clientId, ruleId }, orderBy: { createdAt: 'desc' }, take: 50 });
  if (!rows.length) return [];
  const users = await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.answeredById))] } }, select: { id: true, name: true } });
  const events = await db.auditEvent.findMany({ where: { clientId, action: ANSWER_ACTIONS.accepted, entityType: 'PolicyQuestionAnswer', entityId: { in: rows.map((r) => r.id) } }, select: { entityId: true, after: true } });
  return rows.map((r) => ({
    id: r.id,
    ruleVersionId: r.ruleVersionId,
    question: r.question,
    answer: r.answer,
    answeredBy: users.find((u) => u.id === r.answeredById)?.name ?? 'Unknown',
    answeredAt: r.createdAt.toISOString(),
    aiStatus: r.aiStatus,
    aiMessage: r.aiMessage,
    changes: (Array.isArray(r.aiProposal) ? r.aiProposal : []) as unknown as ProposedChange[],
    costUsd: r.costUsd === null ? null : Number(r.costUsd),
    accepted: events.filter((e) => e.entityId === r.id).flatMap((e) => ((e.after as { fields?: string[] } | null)?.fields ?? [])),
  }));
}

const Params = z.object({ projectId: z.string().uuid(), ruleId: z.string().uuid() });
const AnswerBody = z.object({ expectedContentHash: z.string().min(1), question: z.string().trim().min(1).max(2000), answer: z.string().min(1).max(4000), fill: z.boolean().default(false) });
const AcceptBody = z.object({ expectedContentHash: z.string().min(1), fields: z.array(z.enum(ANSWER_FIELDS)).min(1) });

export const policyAnswerRoutes: FastifyPluginAsyncZod<{ db: Db; config: Config; storage: ObjectStorage; filler?: AnswerFiller }> = async (app, { db, config, storage, filler = defaultAnswerFiller(config) }) => {
  const loadText = (v: { textStorageKey: string }) => loadVersionText(storage, v);
  const label = (catalog: FactCatalog | null) => (c: unknown) => conditionLabel(c as never, catalog);

  // Owner, 27 Nov 2026: "Keep" — a person dismisses the AI's exclusion suggestion for this rule's current content. Recorded
  // (who and when, with the suggestion it dismissed); the rule goes back to the normal list; a re-run doesn't ask again
  // until the rule changes. Changes nothing else.
  app.post('/projects/:projectId/policy/rules/:ruleId/exclusion/keep', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params: Params, body: z.object({ expectedContentHash: z.string().min(1) }) } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      const latest = await tx.policyRuleVersion.findFirst({ where: { ruleId: req.params.ruleId, clientId: actor.clientId, rule: { projectId: p.id } }, orderBy: { version: 'desc' }, include: { rule: { select: { ruleKey: true } } } });
      if (!latest) throw notFound('Rule not found');
      if (latest.contentHash !== req.body.expectedContentHash) throw conflict('This rule changed since you opened it. Reload first.');
      const s = (await currentExclusions(tx, p.id, [latest])).get(latest.id);
      if (!s) throw new AppError(422, 'NO_SUGGESTION', 'There is no AI suggestion to exclude this rule.');
      await storeSuggestion(tx, { clientId: actor.clientId, projectId: p.id, ruleId: req.params.ruleId, ruleVersionId: latest.id, contentHash: latest.contentHash, source: 'exclusion_kept', model: 'person', promptVersion: 'keep/1', content: { keptBy: actor.userId, at: new Date().toISOString() }, problems: [], createdById: actor.userId });
      await audit({ entityType: 'PolicyRuleVersion', entityId: latest.id, action: 'policy.exclusion_kept', after: { ruleKey: latest.rule.ruleKey, decidedBy: 'person', suggestedByAi: { model: s.model, at: s.at, reason: s.verdict.reason } } });
      return { status: 200, body: { kept: true } };
    });
    return reply;
  });

  // Owner, 27 Nov 2026: the one-rule review screen's list (reads only). Behind RULE_SIMPLE_REVIEW_ENABLED (on).
  // Owner, 27 Nov 2026: before the expert decides, the system attaches the document's own words, "always applies" where no
  // condition was set and library defaults from the document (one system edit, audited). Called when a draft opens on
  // the one-rule screen; nothing happens when nothing can be filled, or when the rule changed since it was opened.
  app.post('/projects/:projectId/policy/rules/:ruleId/prepare', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params: Params, body: z.object({ expectedContentHash: z.string().min(1) }) } }, async (req, reply) => {
    // Nothing to fill (the usual case once a rule was prepared): answered without a command, so nothing is written.
    const p0 = await policyProject(db, req.actor!, req.params.projectId);
    const plan = await db.$transaction((tx) => prepareRule(tx, { loadText }, { clientId: req.actor!.clientId, projectId: p0.id, ruleId: req.params.ruleId, expectedContentHash: req.body.expectedContentHash, dryRun: true }, async () => undefined), { timeout: 30_000 });
    if (!plan.changes.length) return { changed: false, changes: [], contentHash: plan.contentHash };
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      const out = await prepareRule(tx, { loadText }, { clientId: actor.clientId, projectId: p.id, ruleId: req.params.ruleId, expectedContentHash: req.body.expectedContentHash }, audit);
      return { status: 200, body: out };
    });
    return reply;
  });

  // E-012 §3.4 (owner, 28 Nov 2026): the rule check over the project, for the PM. Read only: the fixes the system makes
  // when a draft opens, the fixes it can't make with certainty, and one batched list of plain-language questions.
  app.get('/projects/:projectId/policy/rule-check', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params: z.object({ projectId: z.string().uuid() }) } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    return projectRuleCheck(db, req.actor!.clientId, p.id, loadText);
  });

  // Owner, 27 Nov 2026: the experts' clarifications ("Change something") and answers, per project, verbatim, with what
  // was accepted from each (who, when). Later they can become a bank addendum. ?format=json downloads them.
  app.get('/projects/:projectId/policy/clarifications', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params: z.object({ projectId: z.string().uuid() }), querystring: z.object({ format: z.enum(['json']).optional() }) } }, async (req, reply) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const rows = await db.policyQuestionAnswer.findMany({ where: { clientId: req.actor!.clientId, projectId: p.id }, orderBy: { createdAt: 'asc' }, include: { rule: { select: { ruleKey: true } } } });
    const users = await db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.answeredById))] } }, select: { id: true, name: true } });
    const events = rows.length ? await db.auditEvent.findMany({ where: { clientId: req.actor!.clientId, action: ANSWER_ACTIONS.accepted, entityType: 'PolicyQuestionAnswer', entityId: { in: rows.map((r) => r.id) } }, select: { entityId: true, after: true, createdAt: true } }) : [];
    const items = rows.map((r) => {
      const acc = events.filter((e) => e.entityId === r.id);
      const fields = acc.flatMap((e) => ((e.after as { fields?: string[] } | null)?.fields ?? []));
      const changes = ((Array.isArray(r.aiProposal) ? r.aiProposal : []) as unknown as ProposedChange[]).filter((c) => fields.includes(c.field));
      return { id: r.id, ruleKey: r.rule.ruleKey, ruleId: r.ruleId, kind: r.question === CLARIFY_QUESTION ? 'clarification' : 'answer', question: r.question, text: r.answer, by: users.find((u) => u.id === r.answeredById)?.name ?? 'Unknown', at: r.createdAt.toISOString(), accepted: changes.map((c) => ({ field: c.field, line: LINE_OF_FIELD[c.field] ?? null, before: c.before, after: c.after })), acceptedAt: acc[0]?.createdAt.toISOString() ?? null };
    });
    if (req.query.format === 'json') {
      reply.header('content-disposition', `attachment; filename="expert-clarifications-${p.id.slice(0, 8)}.json"`);
      return { project_id: p.id, exported_at: new Date().toISOString(), items };
    }
    return { items };
  });

  app.get('/projects/:projectId/policy/simple-review', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params: z.object({ projectId: z.string().uuid() }) } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    if (!config.RULE_SIMPLE_REVIEW_ENABLED) throw notFound('The one-rule review screen is turned off.');
    return { items: await simpleReviewList(db, req.actor!.clientId, p.id) };
  });

  app.post('/projects/:projectId/policy/rules/:ruleId/answers', { config: { access: POLICY_ACCESS, rateLimit: { max: 30, timeWindow: '1 minute' } }, schema: { tags: ['policy'], params: Params, body: AnswerBody } }, async (req, reply) => {
    const actor = req.actor!;
    const p = await policyProject(db, actor, req.params.projectId);
    const latest = await db.policyRuleVersion.findFirst({ where: { ruleId: req.params.ruleId, clientId: actor.clientId, rule: { projectId: p.id } }, orderBy: { version: 'desc' }, include: { rule: { select: { ruleKey: true } } } });
    if (!latest) throw notFound('Rule not found');
    if (latest.contentHash !== req.body.expectedContentHash) throw conflict('This rule changed since you opened it. Reload, then answer again.');
    const body = PolicyRuleBody.parse(latest.body);
    let ai: { status: 'none' | 'proposed' | 'unmapped' | 'failed' | 'paused'; message: string | null; changes: ProposedChange[]; inputTokens: number | null; outputTokens: number | null; costUsd: number | null; model: string | null } = { status: 'none', message: null, changes: [], inputTokens: null, outputTokens: null, costUsd: null, model: null };
    if (req.body.fill) {
      if (!config.AI_ANSWER_ENABLED) throw new AppError(409, 'AI_ANSWER_OFF', 'Fill from my answer is turned off. Save your answer and fill the fields by hand.');
      if ((await answerSpendToday(db, actor.clientId)) >= config.AI_ANSWER_DAILY_BUDGET_USD) ai = { ...ai, status: 'paused', message: PAUSED };
      else {
        const catalog = await conditionCatalog(db, p.id);
        const started = Date.now();
        try {
          const rule = { ruleKey: latest.rule.ruleKey, title: body.title, requirement: body.requirement, library: body.library ?? null, condition: body.condition ?? null, effectiveFrom: body.effective.from, appliesTo: body.applicability.conditionText, exceptions: body.exceptions.kind === 'listed' ? body.exceptions.items.map((e) => e.statement) : body.exceptions.kind === 'none' ? [] : null };
          const r = await filler.fill({ question: req.body.question, answer: req.body.answer, rule, catalog });
          // New words for when it applies always come with the condition that is checked (pass A defect, 27 Nov).
          const checked = await withCondition(filler, checkedProposal(r.raw, body, catalog, label(catalog)), { rule, body, catalog, conditionText: label(catalog) });
          const inputTokens = r.inputTokens + checked.inputTokens;
          const outputTokens = r.outputTokens + checked.outputTokens;
          const cost = answerCostUsd(filler.model, inputTokens, outputTokens, config.POLICY_AI_PRICE_USD_PER_MTOK);
          ai = { status: checked.changes.length ? 'proposed' : 'unmapped', message: checked.message, changes: checked.changes, inputTokens, outputTokens, costUsd: cost, model: filler.model };
          // Logged like the Support Bot's answers: model, time and tokens (and here the cost).
          req.log.info({ answerFill: { model: filler.model, ms: Date.now() - started, inputTokens, outputTokens, costUsd: cost, changes: checked.changes.length } }, 'policy answer fill');
        } catch (err) {
          req.log.warn({ answerFill: { model: filler.model, ms: Date.now() - started, error: aiErrorForLog(err) } }, 'policy answer fill failed');
          ai = { ...ai, status: 'failed', model: filler.model, message: aiUnavailableMessage(err, 'Fill from my answer', 'Your answer is saved; fill the fields by hand.', 'The AI could not read your answer this time. Your answer is saved; try again or fill the fields by hand.') };
        }
      }
    }
    await runCommand(db, req, reply, async ({ tx, audit }) => {
      const row = await tx.policyQuestionAnswer.create({
        data: {
          clientId: actor.clientId,
          projectId: p.id,
          ruleId: req.params.ruleId,
          ruleVersionId: latest.id,
          contentHash: latest.contentHash,
          question: req.body.question,
          answer: req.body.answer,
          answeredById: actor.userId,
          aiStatus: ai.status,
          aiModel: ai.model,
          aiPromptVersion: req.body.fill ? ANSWER_PROMPT_VERSION : null,
          aiProposal: ai.changes.length ? (ai.changes as never) : undefined,
          aiMessage: ai.message,
          inputTokens: ai.inputTokens,
          outputTokens: ai.outputTokens,
          costUsd: ai.costUsd,
        },
      });
      await audit({ entityType: 'PolicyQuestionAnswer', entityId: row.id, action: ANSWER_ACTIONS.answered, after: { ruleId: req.params.ruleId, ruleVersionId: latest.id, aiStatus: ai.status, changes: ai.changes.map((c) => c.field), costUsd: ai.costUsd } });
      return { status: 201, body: (await answersFor(tx, actor.clientId, req.params.ruleId)).find((a) => a.id === row.id)! };
    });
    return reply;
  });

  app.post('/projects/:projectId/policy/answers/:answerId/accept', { config: { access: POLICY_ACCESS }, schema: { tags: ['policy'], params: z.object({ projectId: z.string().uuid(), answerId: z.string().uuid() }), body: AcceptBody } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      const a = await tx.policyQuestionAnswer.findFirst({ where: { id: req.params.answerId, clientId: actor.clientId, projectId: p.id } });
      if (!a) throw notFound('Answer not found');
      const proposed = (Array.isArray(a.aiProposal) ? a.aiProposal : []) as unknown as ProposedChange[];
      // Accepting the words for when it applies also accepts the condition proposed with them (pass A defect, 27 Nov).
      const fields = withPairedFields(req.body.fields, proposed);
      const chosen = proposed.filter((c) => fields.includes(c.field));
      if (chosen.length !== fields.length) throw new AppError(422, 'NOT_PROPOSED', 'Only changes the AI proposed for this answer can be accepted.');
      const latest = await tx.policyRuleVersion.findFirst({ where: { ruleId: a.ruleId, clientId: actor.clientId }, orderBy: { version: 'desc' } });
      if (!latest) throw notFound('Rule not found');
      // Accepting is an ordinary rule edit: a new draft, the quotes untouched, every check unchanged.
      const next = applyChanges(PolicyRuleBody.parse(latest.body), chosen);
      if (!PolicyRuleBody.safeParse(next).success) throw new AppError(422, 'CHANGES_INCOMPLETE', 'These changes can’t be saved on their own: customer types, product lines and channels need the Process too. Accept the Process change as well, or set the Process in Library details first.');
      const v = await editRule(tx, { loadText }, { clientId: actor.clientId, projectId: p.id, ruleId: a.ruleId, actorId: actor.userId, expectedContentHash: req.body.expectedContentHash, body: next }, audit);
      await audit({ entityType: 'PolicyQuestionAnswer', entityId: a.id, action: ANSWER_ACTIONS.accepted, after: { fields: chosen.map((c) => c.field), ruleVersionId: v.id } });
      return { status: 200, body: { versionId: v.id, version: v.version, state: v.state, contentHash: v.contentHash } };
    });
    return reply;
  });
};
