import { graphAgentView } from '../tasks/workflow-graph';
import { allowEditor } from '../tasks/authoring-experience';
import { AUTHORSHIP_VERSION, AUTHORSHIP_TERMS, generationRequest } from '../tasks/conversation/authorship';
import type { Prisma } from '@prisma/client';
import { authoringAgentView } from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db } from '../db';
import { AppError } from '../lib/errors';
import { isStudioTemplateV3 } from '../benchmark-v3/studio-template';
import { studioTaskScope } from '../benchmark-v3/task-scope';
import { runCandidateCommand } from '../platform/command';
import { retrievableRules, effectivePolicy } from '../policy/task-policy';
import type { SelectionGate } from '../staffing/selection-gate';
import { conversationInputProblems } from '../tasks/conversation/guards';
import { appendTurn, chatOf, CONVERSATION_VERSION, conversationView, decideProposal, draftingWith, editable } from '../tasks/conversation/service';
import { ownTask, outstanding, workContext } from './work';
import { profileAgentView } from '../tasks/profile-output';
import { unconfirmedSections } from '@praxis/shared';
import { sectionsProfile, suggestionStateOf } from '../tasks/suggestions/service';
const Params = z.object({ id: z.string().uuid() });
export const conversationRoutes: FastifyPluginAsyncZod<{ db: Db; selectionGate: SelectionGate; dailyModelCallCap?: number; suggestionsEnabled?: boolean }> = async (app, { db, selectionGate, dailyModelCallCap, suggestionsEnabled = false }) => {
  const load = async (tx: Parameters<typeof ownTask>[0], id: string, sme: string) => {
    const t = await ownTask(tx, id, sme);
    if (isStudioTemplateV3(t.project.template)) throw new AppError(409, 'STUDIO_TASK_EDITOR_ONLY', 'Use the Studio version 3 task editor.');
    const ctx = await workContext(tx, selectionGate, sme, t.projectId); if (!ctx.ok) outstanding(ctx);
    if (t.taskType !== 'AUTHORING') throw new AppError(409, 'NOT_AUTHORING', 'Conversation is for authoring tasks.');
    return t;
  };
  app.post('/me/tasks/:id/conversation/consent', { config: { access: 'candidate' }, schema: { params: Params, body: z.object({ version: z.literal(AUTHORSHIP_VERSION), accepted: z.literal(true) }).strict() } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({tx,actor,audit})=>{
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const t = await ownTask(tx, req.params.id, actor.smeUserId);
      const v3 = isStudioTemplateV3(t.project.template) ? await studioTaskScope(tx, t, actor) : null;
      if (v3?.readOnly) throw new AppError(409, 'READ_ONLY', 'This task is read-only now.');
      if (!v3?.reviewOnly) {
        const ctx = await workContext(tx, selectionGate, actor.smeUserId, t.projectId);
        if (!ctx.ok) outstanding(ctx);
      }
      if (t.taskType !== 'AUTHORING') throw new AppError(409, 'NOT_AUTHORING', 'Consent applies to authoring tasks.');
      editable(t);
      const chat = chatOf(t);
      chat.humanOnly=true; chat.consent={version:AUTHORSHIP_VERSION,at:new Date().toISOString(),smeUserId:actor.smeUserId};
      await tx.taskInstance.update({where:{id:t.id},data:{drafting:JSON.parse(JSON.stringify(draftingWith(t,chat))) as Prisma.InputJsonValue}});
      await audit({entityType:'TaskInstance',entityId:t.id,action:'task.authorship.consent',after:{version:AUTHORSHIP_VERSION}});
      return {status:200,body:{accepted:true,terms:AUTHORSHIP_TERMS}};
    }); return reply;
  });
  // One snapshot: the task (pending proposal) and its latest run are read together. Read separately, a run finishing
  // between the reads showed the run as done without its proposal, so the page stopped polling with no Confirm.
  app.get('/me/tasks/:id/conversation', { config: { access: 'candidate' }, schema: { params: Params } }, async req =>
    db.$transaction(async (tx) => conversationView(tx, await load(tx, req.params.id, req.candidate!.smeUserId)), { isolationLevel: 'RepeatableRead' }));
  app.get('/me/tasks/:id/agent-preview', { config: { access: 'candidate' }, schema: { params: Params } }, async req => {
    const t = await load(db, req.params.id, req.candidate!.smeUserId), policy = await effectivePolicy(db, t.clientId, t);
    const output = (t.output ?? {}) as Record<string, unknown>;
    const workflowGraph = graphAgentView(t.output);
    return { task: { ...(profileAgentView(t.project.template, output) ?? authoringAgentView(output)), ...(workflowGraph ? { workflowGraph } : {}) }, policy: policy ? retrievableRules(policy.body.rules) : [], note: 'Recorded responses are supplied only on matching tool calls. This is a preview, not execution.' };
  });
  app.post('/me/tasks/:id/conversation/messages', { config: { access: 'candidate', rateLimit: { max: 15, timeWindow: '1 minute' } }, schema: { params: Params, body: z.object({ content: z.string().trim().min(1).max(4000), expectedRevision: z.number().int().nonnegative() }).strict() } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const t = await load(tx, req.params.id, actor.smeUserId); editable(t);
      allowEditor(t.project,'CHATBOT');
      if (t.revision !== req.body.expectedRevision) throw new AppError(409, 'STALE_REVISION', 'Reload before continuing.');
      if (chatOf(t).consent?.version !== AUTHORSHIP_VERSION) throw new AppError(409,'AUTHORSHIP_CONSENT_REQUIRED','Accept the human-authorship terms before answering.');
      if (generationRequest(req.body.content)) throw new AppError(422,'AUTHOR_INPUT_REQUIRED','I can help only with your assigned task. Write the assessment yourself; I cannot generate answers or answer unrelated requests.');
      const inputProblems = conversationInputProblems(req.body.content);
      if (inputProblems.length) throw new AppError(422, 'UNSAFE_INPUT', 'Answer was not saved or sent to the model.', { problems: inputProblems });
      if (await tx.taskDraftRun.findFirst({ where: { taskInstanceId: t.id, status: { in: ['QUEUED', 'RUNNING'] } } })) throw new AppError(409, 'DRAFT_IN_PROGRESS', 'A model request is already active.');
      if (chatOf(t).pending) throw new AppError(409, 'PENDING_PROPOSAL', 'Confirm or discard the existing proposal first.');
      if (await tx.taskInterviewTurn.count({ where: { taskInstanceId: t.id, questionId: 'conversation' } }) >= 298) throw new AppError(409, 'CONVERSATION_LIMIT', 'Conversation limit reached; no history was discarded.');
      if (dailyModelCallCap !== undefined) {
        // Spend guard for the live model: a per-client cap on chatbot calls per UTC day. Nothing is queued past it.
        const since = new Date(); since.setUTCHours(0, 0, 0, 0);
        if ((await tx.taskDraftRun.count({ where: { clientId: t.clientId, section: 'CHAT', createdAt: { gte: since } } })) >= dailyModelCallCap) {
          throw new AppError(429, 'MODEL_DAILY_CAP', 'The assistant has reached today\'s usage limit. Your answer was not sent; keep authoring in Classic or try again tomorrow.');
        }
      }
      const policy = await effectivePolicy(tx, t.clientId, t);
      await appendTurn(tx, t, 'AUTHOR', req.body.content, 'answer:' + req.id);
      const run = await tx.taskDraftRun.create({ data: { clientId: t.clientId, taskInstanceId: t.id, section: 'CHAT', instruction: JSON.stringify({ revision: t.revision, policyDigest: policy?.digest ?? 'none' }), sourceIds: [], requestedById: actor.smeUserId, promptVersion: CONVERSATION_VERSION } });
      await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.conversation.message', after: { runId: run.id, revision: t.revision } });
      await emit({ name: 'task.draft.requested', aggregateType: 'TaskInstance', aggregateId: t.id, payload: { taskId: t.id, runId: run.id } });
      return { status: 202, body: { runId: run.id } };
    }); return reply;
  });
  app.post('/me/tasks/:id/conversation/decision', { config: { access: 'candidate' }, schema: { params: Params, body: z.object({ runId: z.string().uuid(), accept: z.boolean() }).strict() } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const t = await load(tx, req.params.id, actor.smeUserId); editable(t);
      if (req.body.accept) allowEditor(t.project,'CHATBOT');
      await decideProposal(tx, t, req.body.runId, req.body.accept);
      await audit({ entityType: 'TaskInstance', entityId: t.id, action: req.body.accept ? 'task.conversation.confirmed' : 'task.conversation.discarded', after: { runId: req.body.runId } });
      return { status: 200, body: { accepted: req.body.accept } };
    }); return reply;
  });
  app.post('/me/tasks/:id/conversation/review', { config: { access: 'candidate' }, schema: { params: Params, body: z.object({ expectedRevision: z.number().int().nonnegative(), ownWork: z.literal(true), noExternalLlm: z.literal(true), authorisedSources: z.literal(true), resolutions: z.array(z.object({question:z.string().max(4000),answer:z.string().trim().min(10).max(4000)}).strict()).max(50).optional() }).strict() } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const t = await load(tx, req.params.id, actor.smeUserId); editable(t); const chat = chatOf(t);
      if (chat.consent?.version !== AUTHORSHIP_VERSION) throw new AppError(409,'AUTHORSHIP_CONSENT_REQUIRED','Accept the human-authorship terms first.');
      const resolutions=req.body.resolutions??[];
      if(t.revision===req.body.expectedRevision&&!chat.pending&&chat.unresolved?.length&&chat.unresolved.every(q=>resolutions.some(r=>r.question===q))){
        for(const resolution of resolutions){if(conversationInputProblems(resolution.answer).length)throw new AppError(422,'UNSAFE_INPUT','Remove sensitive data from the clarification.');await appendTurn(tx,t,'AUTHOR',resolution.question+'\n'+resolution.answer,'clarification:'+req.id+':'+resolutions.indexOf(resolution));}
        chat.unresolved=[];
      }
      if (t.revision !== req.body.expectedRevision || chat.pending || chat.unresolved?.length) throw new AppError(409, 'REVIEW_INCOMPLETE', 'Resolve pending changes and follow-up questions before reviewing this revision.');
      // Owner decision 1 (15 Nov 2026): with suggested text on, earlier AI text is allowed once the author has confirmed
      // every section for its current content; without it, any earlier generative draft still blocks the declaration.
      const profile = suggestionsEnabled ? sectionsProfile(t) : null;
      if (profile) {
        const open = unconfirmedSections(profile, t.output ?? {}, suggestionStateOf(t));
        if (open.length) throw new AppError(409,'SECTIONS_NOT_CONFIRMED',`Confirm ${open.join(', ')} first: tick that you’ve read every field and it describes how this work is really done.`);
      } else if (await tx.taskDraftRun.count({where:{taskInstanceId:t.id,status:'SUCCEEDED',promptVersion:{not: 'authoring-facilitator/2'}}})) throw new AppError(409,'PRIOR_AI_DRAFT','Prior generative drafting requires a human-authorship review; no automatic declaration is allowed.');
      chat.declaration={revision:t.revision,at:new Date().toISOString(),smeUserId:actor.smeUserId};
      chat.policyDigest = (await effectivePolicy(tx,t.clientId,t))?.digest ?? 'none';
      chat.needsReview = false; chat.reviewedRevision = t.revision;
      await tx.taskInstance.update({ where: { id: t.id }, data: { drafting: JSON.parse(JSON.stringify(draftingWith(t, chat))) as Prisma.InputJsonValue } });
      await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.conversation.author_reviewed', after: { revision: t.revision } });
      return { status: 200, body: { reviewed: true } };
    }); return reply;
  });
};
