import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { templateFits } from '../benchmark-v3/v4-template-fits';
import { z } from 'zod';
import type { EnvironmentReader } from '../anvil/studio-environment';
import type { InboxItemBody, StudioClient, StudioResult } from '../anvil/studio-client';
import { scenarioResult, type V4Assistant } from '../benchmark-v3/v4-assistant';
import { isHandoff } from '../benchmark-v3/v4-release-contract';
import { publishedScreenPin } from '../benchmark-v3/v4-screen-store';
import { briefShape, sectionLabel } from '../benchmark-v3/v4-setup-brief';
import {
  FAILURE_CHOICES, libraryContext, OUTPUT_PARTS, projectBrief, setupFlags, SmeAuthoring, savedRuleTexts, suggestions, WHO_CHOICES,
} from '../benchmark-v3/v4-sme-authoring';
import type { Db, Tx } from '../db';
import { AppError, conflict, notFound } from '../lib/errors';
import { runCandidateCommand, runCommand, runCommandPrepared } from '../platform/command';
import { POLICY_ACCESS, policyProject } from '../policy/access';
import type { SelectionGate } from '../staffing/selection-gate';
import { conversationInputProblems } from '../tasks/conversation/guards';
import { outstanding, ownTask, workContext } from './work';

/**
 * 20 Dec 2026: the new SME task authoring's reads and requests, plus the PM or Admin's side of "Request a new tool".
 * Every write is the signed-in person's own action, audited. The model only proposes facts; the SME judges each.
 * The tool request goes to the project's PM or Admin; on their OK Authoring sends it to Studio over the trusted link
 * (the sender pushes). Nothing here names a template, bank or use case.
 */
const IdParams = z.object({ id: z.string().uuid() });
const ProjectParams = z.object({ projectId: z.string().uuid() });
const RequestParams = ProjectParams.extend({ requestId: z.string().uuid() });
const ScenarioBody = z.object({ text: z.string().trim().min(3).max(4000) }).strict();
const ToolRequestBody = z.object({ need: z.string().trim().min(5).max(2000), environment: z.string().trim().max(200).default('') }).strict();
const DecisionBody = z.object({ decision: z.enum(['approve', 'decline']), reason: z.string().trim().max(1000).optional() }).strict();
const EDITABLE = ['ASSIGNED', 'IN_PROGRESS', 'REWORK'];

type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

const toolRequestView = (r: { id: string; need: string; environment: string | null; status: string; smeName: string | null; decidedName: string | null; decidedAt: Date | null; declineReason: string | null; push: unknown; createdAt: Date; taskInstanceId: string }) => ({
  id: r.id, taskId: r.taskInstanceId, need: r.need, environment: r.environment, status: r.status, requestedBy: r.smeName,
  decidedBy: r.decidedName, decidedAt: r.decidedAt?.toISOString() ?? null, declineReason: r.declineReason,
  push: record(r.push) ? r.push : null, at: r.createdAt.toISOString(),
});

const fitIds = async (db: Db | Tx, pin: { templateId: string; handoff: unknown }) => (await templateFits(db, pin)).map((f) => f.id);

/** The environment versions the template fits (frozen and later covered), each with its tools as Studio holds them. */
export async function environmentsOf(db: Db | Tx, pin: { templateId: string; handoff: unknown }, reader: EnvironmentReader) {
  return Promise.all((await templateFits(db, pin)).map(async (f) => {
    const r = await reader.tools(f.id);
    return { ...f, tools: r.ok ? r.tools : null, note: r.ok ? null : r.message };
  }));
}

/** What the new SME tabs read: Setup's values, the library's approved rules, the catalog's facts, the tools. */
export async function authoringContext(db: Db | Tx, t: { id: string; clientId: string; project: { id: string; templateId: string } ; drafting: unknown }, pin: { templateId: string; handoff: unknown; templateKey: string; version: number }, reader: EnvironmentReader) {
  const shape = briefShape(pin as never);
  const brief = await projectBrief(db, t.project);
  const lib = await libraryContext(db, t.clientId, brief?.content ?? null);
  const used = new Set(lib.rules.flatMap((r) => r.facts));
  const facts = lib.facts.filter((f) => used.has(f.id) || f.availability === 'case_data');
  const requests = await db.toolRequest.findMany({ where: { taskInstanceId: t.id }, orderBy: { createdAt: 'asc' } });
  const d = record(t.drafting) ? t.drafting : {};
  const authoring = record(d.authoring) ? SmeAuthoring.parse(d.authoring) : null;
  return {
    usesLibrary: Boolean(brief?.content.library),
    setup: {
      confirmed: brief?.confirmed ?? false,
      steps: shape.steps.map((s) => {
        const b = brief?.content.steps[s.name];
        return {
          name: s.name, goal: s.goal, labels: s.labels, meaning: b?.meaning ?? '', findingValues: b?.findingValues ?? [], values: b?.values ?? [],
          ...(s.skipWhen ? { skipWhen: s.skipWhen } : {}),
          notInSop: b?.notInSop ?? false,
          sop: (b?.sop ?? []).map((c) => {
            const doc = brief?.content.documents.find((x) => x.id === c.document);
            return { document: doc?.name ?? '', section: c.section, text: doc?.sections.find((x) => sectionLabel(x) === c.section)?.text.slice(0, 1200) ?? '' };
          }),
        };
      }),
      caseKinds: shape.caseKinds.map((k) => k.name), caseKindLabels: Object.fromEntries(shape.caseKinds.map((k) => [k.name, k.label])),
      decisions: shape.decisions, reviews: shape.reviews,
      // The Setup documents the SME may cite on Provenance (readiness gap 6).
      documents: (brief?.content.documents ?? []).map((x) => ({ id: x.id, name: x.name, kind: x.kind })),
    },
    library: { libraryId: lib.libraryId, rules: lib.rules },
    facts,
    suggestions: suggestions(shape, brief?.content ?? null, lib.rules),
    environments: await environmentsOf(db, pin, reader),
    failureChoices: FAILURE_CHOICES, outputParts: OUTPUT_PARTS, whoChoices: WHO_CHOICES,
    toolRequests: requests.map(toolRequestView),
    authoring,
    savedRuleTexts: authoring && brief?.content.library ? await savedRuleTexts(db, t.clientId, t.project.id, brief.content, authoring) : [],
    setupRevision: brief?.revision ?? null,
    setupFlags: await setupFlags(db, t.project, authoring),
  };
}

export const v4SmeAuthoringRoutes: FastifyPluginAsyncZod<{
  db: Db; selectionGate: SelectionGate; assistant: V4Assistant; environments: EnvironmentReader; studio: StudioClient | null;
}> = async (app, { db, selectionGate, assistant, environments, studio }) => {
  async function v4Task(tx: Db | Tx, taskId: string, smeUserId: string, editable: boolean) {
    const t = await ownTask(tx, taskId, smeUserId);
    const pin = await publishedScreenPin(tx, t.project.templateId, t.clientId);
    if (!pin) throw notFound('This task has no published Studio template.');
    const ctx = await workContext(tx, selectionGate, smeUserId, t.projectId);
    if (!ctx.ok) outstanding(ctx);
    if (editable && (t.quarantinedAt || !EDITABLE.includes(t.status))) throw new AppError(409, 'READ_ONLY', 'This task is read-only now.');
    return { t, pin };
  }

  app.get('/me/tasks/:id/v4/authoring', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams } }, async (req) => {
    const { t, pin } = await v4Task(db, req.params.id, req.candidate!.smeUserId, false);
    return authoringContext(db, t, pin, environments);
  });

  // Describe a scenario: the in-app model turns the SME's words into catalog facts and allowed values. It runs outside
  // the transaction (a model call can take time) and writes nothing to the task: the SME judges each fact and saves.
  app.post('/me/tasks/:id/v4/scenario', { config: { access: 'candidate', rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: IdParams, body: ScenarioBody } }, async (req) => {
    const { t } = await v4Task(db, req.params.id, req.candidate!.smeUserId, true);
    if (conversationInputProblems(req.body.text).length) throw new AppError(422, 'UNSAFE_INPUT', 'Remove sensitive data or instruction override attempts from the description.');
    const brief = await projectBrief(db, t.project);
    const lib = await libraryContext(db, t.clientId, brief?.content ?? null);
    if (!lib.facts.length) throw new AppError(409, 'NO_CASE_MODEL', 'The project\'s library has no fact catalog yet, so a scenario can\'t be turned into facts.');
    const facts = lib.facts.filter((f) => f.availability === 'case_data');
    const offered = (facts.length ? facts : lib.facts).map((f) => ({ id: f.id, label: f.label, type: f.type, ...(f.allowed.length ? { allowed: f.allowed } : {}), ...(f.unit ? { unit: f.unit } : {}) }));
    let out;
    try {
      const p = await assistant.convertScenario(req.body.text, offered);
      out = { ...scenarioResult(offered, p.raw), model: p.use.model };
      await db.auditEvent.create({ data: { clientId: t.clientId, actorId: 'scenario-assistant', actorType: 'SYSTEM', entityType: 'TaskInstance', entityId: t.id, action: 'task.scenario.converted', after: { model: p.use.model, facts: out.facts.length, notInModel: out.notInModel.length, inputTokens: p.use.inputTokens, outputTokens: p.use.outputTokens } } });
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(502, 'ASSISTANT_FAILED', 'The assistant could not read the description just now. Build the situation from facts instead, or try again.');
    }
    return out;
  });

  // Request a new tool: it goes to the project's PM or Admin. The task can't rely on it until Studio makes a new
  // environment version (principle 6).
  app.post('/me/tasks/:id/v4/tool-requests', { config: { access: 'candidate', rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: IdParams, body: ToolRequestBody } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const { t, pin } = await v4Task(tx, req.params.id, actor.smeUserId, true);
      if (conversationInputProblems(req.body.need).length) throw new AppError(422, 'UNSAFE_INPUT', 'Remove sensitive data or instruction override attempts from the request.');
      // Review of PR #163: only an environment version the template is fitted to.
      if (req.body.environment && !(await fitIds(tx, pin)).includes(req.body.environment)) throw new AppError(422, 'VALIDATION_FAILED', 'Choose an environment version the template is fitted to.');
      const me = await tx.smeUser.findUnique({ where: { id: actor.smeUserId }, select: { displayName: true } });
      const row = await tx.toolRequest.create({ data: {
        clientId: t.clientId, projectId: t.projectId, taskInstanceId: t.id, smeUserId: actor.smeUserId, smeName: me?.displayName ?? null,
        need: req.body.need, environment: req.body.environment || null,
      } });
      await audit({ entityType: 'ToolRequest', entityId: row.id, action: 'tool_request.raised', after: { taskId: t.id, environment: row.environment } });
      return { status: 201, body: toolRequestView(row) };
    });
    return reply;
  });

  // ───────── The PM or Admin's side ─────────
  app.get('/projects/:projectId/tool-requests', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const rows = await db.toolRequest.findMany({ where: { projectId: p.id, clientId: p.clientId }, orderBy: { createdAt: 'desc' } });
    return { requests: rows.map(toolRequestView), studioConnected: Boolean(studio) };
  });

  type Prep = { result: StudioResult | null; item: InboxItemBody | null; already: boolean };
  // Review of PR #163 (outbox order): nothing is pushed to Studio before the approval is committed. The decision only
  // records the decision; the push is the separate "send" step, which first checks the request is approved and unsent.
  // An approved request never goes back, so a push made after that check is never left behind by a refusal.
  async function prepareSend(actor: { userId: string; clientId: string; roles: string[] }, projectId: string, requestId: string): Promise<Prep> {
    const p = await policyProject(db, actor as never, projectId);
    const r = await db.toolRequest.findFirst({ where: { id: requestId, projectId: p.id } });
    if (!r) throw notFound('Tool request not found');
    if (r.status !== 'APPROVED') throw conflict('Only an approved tool request is sent to Studio.');
    if (record(r.push) && r.push.sentAt) return { result: null, item: null, already: true };
    const pin = await publishedScreenPin(db, p.templateId, p.clientId);
    const item: InboxItemBody = {
      kind: 'new_tool', source: 'adi-forge', template_id: (pin?.templateKey ?? '').slice(0, 64), version: pin?.version ?? 1, project_id: p.id,
      summary: r.need, evidence: [{ tool_request_id: r.id, task_id: r.taskInstanceId, requested_by: r.smeName ?? 'SME', approved_by: r.decidedName ?? 'PM/Admin', requested_at: r.createdAt.toISOString() }],
      ...(r.environment ? { environment_version: r.environment } : {}),
    };
    // The request's own id is the idempotency key, so a retry is the same Studio item.
    const result = studio ? await studio.sendInboxItem(item, `forge-tool-request-${r.id}`) : null;
    return { result, item, already: false };
  }
  const pushOf = (prep: Prep) => (prep.result?.ok
    ? { sentAt: new Date().toISOString(), itemId: String((prep.result.data as Row).id ?? (record(prep.result.data.data) ? prep.result.data.data.id : '') ?? '') }
    : { lastError: prep.result ? prep.result.message : 'Studio is not connected to Authoring here: the request is approved and waits to be sent.', at: new Date().toISOString() });

  app.post('/projects/:projectId/tool-requests/:requestId/decision', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: RequestParams, body: DecisionBody } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      const r = await tx.toolRequest.findFirst({ where: { id: req.params.requestId, projectId: p.id } });
      if (!r) throw notFound('Tool request not found');
      if (r.status !== 'PENDING') throw conflict('This tool request is already decided.');
      if (req.body.decision === 'decline' && !req.body.reason) throw new AppError(422, 'REASON_REQUIRED', 'Say why the tool request is declined.');
      const me = await tx.user.findFirst({ where: { id: actor.userId }, select: { name: true } });
      const approving = req.body.decision === 'approve';
      const out = await tx.toolRequest.update({ where: { id: r.id }, data: {
        status: approving ? 'APPROVED' : 'DECLINED', decidedById: actor.userId, decidedName: me?.name ?? null, decidedAt: new Date(),
        declineReason: approving ? null : req.body.reason!,
      } });
      await audit({ entityType: 'ToolRequest', entityId: r.id, action: approving ? 'tool_request.approved' : 'tool_request.declined', after: { reason: out.declineReason } });
      return { status: 200, body: toolRequestView(out) };
    });
    return reply;
  });

  // Send again an approved request that has not reached Studio yet.
  app.post('/projects/:projectId/tool-requests/:requestId/send', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: RequestParams } }, async (req, reply) => {
    await runCommandPrepared<Prep, unknown>(db, req, reply,
      async (actor) => prepareSend(actor, req.params.projectId, req.params.requestId),
      async ({ tx, actor, audit }, prep) => {
        const p = await policyProject(tx, actor, req.params.projectId);
        const r = await tx.toolRequest.findFirst({ where: { id: req.params.requestId, projectId: p.id } });
        if (!r) throw notFound('Tool request not found');
        if (r.status !== 'APPROVED') throw conflict('Only an approved tool request is sent to Studio.');
        if (prep.already || (record(r.push) && r.push.sentAt)) {
          await audit({ entityType: 'ToolRequest', entityId: r.id, action: 'tool_request.send_repeated', after: { push: r.push } });
          return { status: 200, body: toolRequestView(r) };
        }
        const out = await tx.toolRequest.update({ where: { id: r.id }, data: { push: pushOf(prep) } });
        await audit({ entityType: 'ToolRequest', entityId: r.id, action: 'tool_request.sent', after: { push: out.push } });
        return { status: 200, body: toolRequestView(out) };
      });
    return reply;
  });
};
