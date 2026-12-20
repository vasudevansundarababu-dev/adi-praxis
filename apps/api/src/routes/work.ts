import { projectScreen } from '../benchmark-v3/v4-project-setup';
import { asJson, publishedScreenPin, screenTemplate } from '../benchmark-v3/v4-screen-store';
import { entryProblems, taskScreenEntries } from '../benchmark-v3/v4-screen-entries';
import { isHandoff } from '../benchmark-v3/v4-release-contract';
import { submitV4Task, v4TaskExtras } from './v4-task-authoring';
import { NoEnvironmentReader, type EnvironmentReader } from '../anvil/studio-environment';
import { checkStudioDraft, readStudioCoverage } from '../benchmark-v3/studio-draft-check';
import { persistedDelegatedTaskDraft } from '../benchmark-v3/delegated-task-draft';
import { readDelegatedTaskEvidence } from '../benchmark-v3/delegated-task-signoff';
import { readDelegatedApprovalProof } from '../auth/delegated-pilot';
import { snapshotTask } from '../policy/task-policy';
import { taskPhase, templateStartingGraph, profileById } from '@praxis/shared';
import { caseScriptOverridesOf, storedCaseKeysOf } from '@praxis/shared';
import { jobCasesView } from '../tasks/case-keys';
import { Prisma } from '@prisma/client';
import { taskShapeProblemsV2 } from '@praxis/shared';
import { formV2Of, setupState } from '../projects/setup';
import { taskContextV2 } from '../projects/task-context';
import { CAPPED_TASK_STATUSES, identityEligible, OPEN_TASK_STATUSES, SaveTaskRequest, SubmitTaskRequest } from '@praxis/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Db, Tx } from '../db';
import type { CandidateActor } from '../auth/actor';
import { isArchived } from '../benchmark-v3/archive';
import { isStudioTemplateV3 } from '../benchmark-v3/studio-template';
import { studioTaskScope } from '../benchmark-v3/task-scope';
import { StudioTaskPatch, StudioTaskSubmission, StudioCommonProposal, studioAuthoringView, type StudioTaskAuthoring } from '../benchmark-v3/task-draft';
import { jcsSha256 } from '../anvil/jcs';
import { AppError, conflict, notFound } from '../lib/errors';
import { runCandidateCommand, runCandidateCommandPrepared } from '../platform/command';
import type { SelectionGate } from '../staffing/selection-gate';
import type { EmbeddingProvider } from '../tasks/embeddings';
import { caseLockProblem, definitionFor } from '../tasks/definitions';
import { redeemInvite } from '../tasks/invites';
import { findSimilar } from '../tasks/similarity';
import { evaluateTask, submitTask, type StoredChecks } from '../tasks/submission';
import { activeAssignment, allocateTasks, templateRef } from '../tasks/task-service';
import { forgeSettings } from '../forge/settings';
import { directlyAssignedSme } from '../forge/sourcing';
import { forgeTermsAccepted } from '../forge/candidate';
import { conversationInputProblems } from '../tasks/conversation/guards';
import { allowEditor, experienceOf } from '../tasks/authoring-experience';
import { AUTHORSHIP_VERSION } from '../tasks/conversation/authorship';
import { chatOf, draftingWith } from '../tasks/conversation/service';
import { authoringPolicyView, effectivePolicy, sidecar } from '../policy/task-policy';
import { profileSaveProblems, shownExportStatus } from '../tasks/profile-output';
import { tutorialOf } from '../forge/tutorial';
import { servedTutorial } from '../forge/tutorial-video/service';
import { normaliseRubricOutput, rubricSubmitChecks } from '../tasks/rubric/service';
import { jointTemplateSpec } from '../anvil/joint-template';
import { declaredToolIds } from '../anvil/tool-binding';
import { orderedTools, toolOptionLabel } from '@praxis/shared';

const IdParams = z.object({ id: z.string().uuid() });

/** D-164: what "Run checks" says when the duplicate check's embedding call fails (Submit still waits for it). */
export const SIMILARITY_UNAVAILABLE_ON_CHECK =
  'The duplicate check is unavailable right now, so similar tasks are not shown. Your other checks ran. Your work is saved; submitting waits until the duplicate check is back.';

/**
 * The template's declared tools as dropdown choices, in the tool guide's order and labelled "<purpose> — <tool>"
 * (D-016), or null when it declares none. A tool outside the guide keeps its ID (and effect when stated).
 */
function stepToolsOf(template: Parameters<typeof jointTemplateSpec>[0]): { id: string; label: string }[] | null {
  const spec = jointTemplateSpec(template);
  const ids = spec ? declaredToolIds(spec.execution) : null;
  if (!ids?.length) return null;
  const tools = (spec!.execution as { tools?: { id?: unknown; effect?: unknown }[] }).tools ?? [];
  return orderedTools(ids).map((id) => {
    const effect = tools.find((x) => x?.id === id)?.effect;
    const label = toolOptionLabel(id);
    return { id, label: label !== id ? label : typeof effect === 'string' && effect ? `${id} (${effect})` : id };
  });
}

/** What still stands between this candidate and the project's tasks (SPEC FLOW 3, candidate login step 4). */
type Step = { step: 'identity' | 'account' | 'accept' | 'onboarding' | 'eligibility' | 'not_assigned' | 'terms'; message: string; href: string | null };

/**
 * Whether the SME works on this project through the MVP1 new flow: the setting is on and a PM or Admin assigned them
 * (as SME) in Resource assignments. Then being assigned is the selection: no identity check, no selection or
 * onboarding gate, and tasks come only from the PM (no pulling).
 */

export async function directWork(tx: Db | Tx, u: { id: string; clientId: string }, projectId: string) {
  if (!(await forgeSettings(tx, u.clientId)).newFlow) return false;
  return directlyAssignedSme(tx, u.id, projectId);
}

export async function workContext(tx: Db | Tx, gate: SelectionGate, smeUserId: string, projectId: string): Promise<{ ok: true; candidateId: string; paId: string; direct: boolean } | ({ ok: false } & Step)> {
  const u = await tx.smeUser.findUniqueOrThrow({ where: { id: smeUserId } });
  if (u.accountStatus !== 'ACTIVE') return { ok: false, step: 'account', message: 'Your account is not active. Contact support.', href: null };
  const direct = await directWork(tx, u, projectId);
  if (!direct && !identityEligible(u.identityStatus)) return { ok: false, step: 'identity', message: 'Verify your identity to open tasks.', href: '/verify' };
  const candidate = await tx.candidate.findUnique({ where: { smeUserId } });
  const sa = direct ? null : await tx.smeAssignment.findFirst({ where: { smeUserId, projectId }, orderBy: { createdAt: 'desc' } });
  if (sa?.status === 'PROPOSED') return { ok: false, step: 'accept', message: 'Accept the assignment on your home page first.', href: '/home' };
  const pa = candidate ? await activeAssignment(tx, projectId, candidate.id) : null;
  if (!candidate || !pa) return { ok: false, step: 'not_assigned', message: 'You are not assigned to this project.', href: '/home' };
  if (direct) {
    // MVP1: the one-time Before you start screen (contributor terms, synthetic data only) comes before any work.
    if (!(await forgeTermsAccepted(tx, u.id, u.clientId))) return { ok: false, step: 'terms', message: 'Accept the contributor terms first.', href: '/welcome' };
    return { ok: true, candidateId: candidate.id, paId: pa.id, direct: true };
  }
  const g = await gate.check(tx, { candidateId: candidate.id, projectId });
  if (!g.ok) {
    const onboarding = /onboarding|terms|checklist/.test(g.reason);
    return { ok: false, step: onboarding ? 'onboarding' : 'eligibility', message: `Before you can work on this project: ${g.reason}.`, href: onboarding && sa ? `/enrollments/${sa.enrollmentId}/onboarding` : '/home' };
  }
  return { ok: true, candidateId: candidate.id, paId: pa.id, direct: false };
}

export function outstanding(s: Step): never {
  throw new AppError(409, 'OUTSTANDING_STEP', s.message, s);
}

/** Decisions the author acts on: accept, rework, reject, and an Expert's material edit to reconfirm (not passes or minor edits). */
const AUTHOR_FACING_REVIEWS = { OR: [{ decision: { in: ['ACCEPT', 'REWORK', 'REJECT'] } }, { decision: 'EDIT', material: true }] } satisfies Prisma.TaskReviewWhereInput;

export async function ownTask(tx: Db | Tx, taskId: string, smeUserId: string) {
  const t = await tx.taskInstance.findFirst({ where: { id: taskId, assignedTo: { smeUserId } }, include: { project: { include: { template: true } }, reviews: { where: AUTHOR_FACING_REVIEWS, orderBy: { createdAt: 'desc' }, take: 1 } } });
  if (!t) throw notFound('Task not found');
  return t;
}

const taskSummary = (t: { id: string; status: string; taskType: string; input: unknown; submittedAt: Date | null; activeSeconds: number; assignedAt: Date | null; revision: number }) => ({
  id: t.id,
  status: t.status,
  taskType: t.taskType,
  brief: (t.input as { slot?: { brief?: string } }).slot?.brief ?? null,
  isOpenSlot: (t.input as { slot?: { isOpen?: boolean } }).slot?.isOpen ?? false,
  assignedAt: t.assignedAt?.toISOString() ?? null,
  submittedAt: t.submittedAt?.toISOString() ?? null,
  activeSeconds: t.activeSeconds,
  revision: t.revision,
});

/** FLOW 3 for candidates: invite, project task list, pull, autosave, check and submit. */
export const workRoutes: FastifyPluginAsyncZod<{ db: Db; selectionGate: SelectionGate; embeddings: EmbeddingProvider; rubricEnabled?: boolean; suggestionsEnabled?: boolean; studioAuthoring?: StudioTaskAuthoring; environments?: EnvironmentReader }> = async (app, { db, selectionGate, embeddings, rubricEnabled = false, suggestionsEnabled = false, studioAuthoring, environments = new NoEnvironmentReader() }) => {
  const studioContext = async (client: Db | Tx, task: Awaited<ReturnType<typeof ownTask>>, actor: CandidateActor) => {
    const scope = await studioTaskScope(client, task, actor);
    if (!scope.reviewOnly && !scope.readOnly) {
      const ctx = await workContext(client, selectionGate, actor.smeUserId, task.projectId);
      if (!ctx.ok) outstanding(ctx);
    }
    return scope;
  };

  const assertStudioEditable = (task: Awaited<ReturnType<typeof ownTask>>, readOnly: boolean, actor: CandidateActor) => {
    if (readOnly || !['ASSIGNED', 'IN_PROGRESS', 'REWORK'].includes(task.status)) throw new AppError(409, 'READ_ONLY', 'This task is read-only now.');
    if (task.project.status === 'PAUSED') throw new AppError(409, 'PROJECT_PAUSED', 'The project is paused.');
    const consent = chatOf(task).consent;
    if (consent?.version !== AUTHORSHIP_VERSION || consent.smeUserId !== actor.smeUserId) {
      throw new AppError(409, 'AUTHORSHIP_CONSENT_REQUIRED', 'Accept the human-authorship terms before editing.');
    }
  };

  const coverageOf = (bundle: string) => readStudioCoverage(studioAuthoring, bundle);
  const checkStudio = (output: unknown, bundle: string) => checkStudioDraft(studioAuthoring, output, bundle);


  app.post('/me/invites/redeem', { config: { access: 'candidate', rateLimit: { max: 20, timeWindow: '1 minute' } }, schema: { tags: ['work'], body: z.object({ token: z.string().min(20).max(200) }) } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => ({ status: 200, body: await redeemInvite(tx, req.body.token, actor.smeUserId, audit) }));
    return reply;
  });

  app.get('/me/projects', { config: { access: 'candidate' }, schema: { tags: ['work'] } }, async (req) => {
    const candidate = await db.candidate.findUnique({ where: { smeUserId: req.candidate!.smeUserId } });
    if (!candidate) return { items: [] };
    const pas = await db.projectAssignment.findMany({ where: { candidateId: candidate.id, releasedAt: null }, include: { project: true, smeAssignment: true } });
    const accepted = pas.filter((p) => !p.smeAssignment || ['ACCEPTED', 'HANDED_OFF'].includes(p.smeAssignment.status));
    const counts = await db.taskInstance.groupBy({ by: ['projectId', 'status'], where: { assignedToId: candidate.id, projectId: { in: accepted.map((p) => p.projectId) } }, _count: true });
    return {
      items: accepted.map((p) => ({
        projectId: p.projectId,
        name: p.project.name,
        status: p.project.status,
        taskMode: p.project.taskMode,
        counts: Object.fromEntries(counts.filter((c) => c.projectId === p.projectId).map((c) => [c.status, c._count])),
      })),
    };
  });

  // A candidate sees only tasks from projects they are assigned to; anything missing names the outstanding step.
  app.get('/me/projects/:id', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams } }, async (req) => {
    const ctx = await workContext(db, selectionGate, req.candidate!.smeUserId, req.params.id);
    if (!ctx.ok) outstanding(ctx);
    const p = await db.project.findUniqueOrThrow({ where: { id: req.params.id }, include: { template: true } });
    const tasks = await db.taskInstance.findMany({ where: { projectId: p.id, assignedToId: ctx.candidateId }, orderBy: { assignedAt: 'asc' } });
    const open = tasks.filter((t) => (OPEN_TASK_STATUSES as readonly string[]).includes(t.status)).length;
    const capped = tasks.filter((t) => (CAPPED_TASK_STATUSES as readonly string[]).includes(t.status)).length;
    const cap = p.taskMode === 'AUTHORING' ? p.maxPerExpert : null;
    return {
      project: { id: p.id, name: p.name, status: p.status, taskMode: p.taskMode, tptMinutes: p.tptMinutes, workflow: p.template.workflowName, humanGate: p.template.humanGate },
      tasks: tasks.map(taskSummary),
      limits: { openCap: p.openTaskCapPerCandidate, open, perExpertCap: cap, used: capped },
      // New flow: the PM or Admin chooses each task, so nothing is pulled.
      canPull: !ctx.direct && !isArchived(p) && p.status !== 'PAUSED' && open < p.openTaskCapPerCandidate && (cap === null || capped < cap),
    };
  });

  app.post('/me/projects/:id/tasks/next', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const ctx = await workContext(tx, selectionGate, actor.smeUserId, req.params.id);
      if (!ctx.ok) outstanding(ctx);
      if (ctx.direct) throw new AppError(409, 'PM_ASSIGNS_TASKS', 'Your project manager assigns your tasks. They are listed on your home page.');
      const [t] = await allocateTasks(tx, { projectId: req.params.id, candidateId: ctx.candidateId, want: 1 }, audit);
      if (!t) throw new AppError(409, 'NO_TASK', 'No task is available for you right now: you may be at your limit, or every suitable slot is taken.');
      return { status: 200, body: taskSummary(t) };
    });
    return reply;
  });

  app.get('/me/tasks/:id', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams } }, async (req) => {
    const t = await ownTask(db, req.params.id, req.candidate!.smeUserId);
    const pin = await publishedScreenPin(db, t.project.templateId, t.clientId);
    if (pin) {
      const screen = await projectScreen(db, pin, t.projectId, 'sme_task');
      return {
        ...taskSummary(t), studioV4: true, projectName: t.project.name, screen,
        entries: t.quarantinedAt ? {} : taskScreenEntries(t.drafting),
        savedAt: t.lastSavedAt?.toISOString() ?? null,
        readOnly: Boolean(t.quarantinedAt) || t.project.status === 'PAUSED' || !['ASSIGNED', 'IN_PROGRESS', 'REWORK'].includes(t.status),
        ...(await v4TaskExtras(db, t, pin, req.candidate!.smeUserId)),
      };
    }
    if (isStudioTemplateV3(t.project.template)) {
      const scope = await studioContext(db, t, req.candidate!);
      const [rawView, coverage] = await Promise.all([studioAuthoring?.view(scope.pin.bundleSha256), coverageOf(scope.pin.bundleSha256)]);
      const fetched = studioAuthoringView(rawView);
      const releaseView = fetched?.bundle_sha256 === scope.pin.bundleSha256 ? fetched : null;
      const latest = ['SUBMITTED', 'ACCEPTED'].includes(t.status) ? await db.taskSubmission.findFirst({
        where: { clientId: t.clientId, taskInstanceId: t.id },
        orderBy: { version: 'desc' },
        select: { id: true, version: true, output: true },
      }) : null;
      const submission = StudioTaskSubmission.safeParse(latest?.output).data;
      const pinned = latest && submission?.bundle_sha256 === scope.pin.bundleSha256 ? latest : null;
      const signed = pinned ? await db.benchmarkSmeSignoff.findMany({
        where: { clientId: t.clientId, submissionId: pinned.id, signerSmeUserId: req.candidate!.smeUserId, bundleSha256: scope.pin.bundleSha256 },
        select: { scope: true },
      }) : [];
      const pilotDraft = persistedDelegatedTaskDraft(t.drafting);
      const currentPilotDraft = pilotDraft?.bundle_sha256 === scope.pin.bundleSha256 && pilotDraft.revision === t.revision &&
        pilotDraft.output_sha256 === jcsSha256(t.output) ? pilotDraft : null;
      const pilotEvidence = currentPilotDraft ? await db.benchmarkDelegatedTaskEvidence.findFirst({
        where: {
          clientId: t.clientId, projectId: t.projectId, taskId: t.id, draftRevision: t.revision, bundleSha256: scope.pin.bundleSha256,
        },
      }) : null;
      const provenance = pilotEvidence ? readDelegatedTaskEvidence(pilotEvidence).procedure.approval_provenance :
        readDelegatedApprovalProof(currentPilotDraft?.approval_provenance, 'authoring.task_draft.save');
      return {
        ...taskSummary(t), projectId: t.projectId, projectName: t.project.name, studioV3: true,
        ...(provenance ? { delegated_pilot: { approval_provenance: provenance, signed: !!pilotEvidence } } : {}),
        readOnly: scope.readOnly || !['ASSIGNED', 'IN_PROGRESS', 'REWORK'].includes(t.status),
        authConsent: chatOf(t).consent?.version === AUTHORSHIP_VERSION,
        submissionVersion: pinned?.version ?? null,
        submittedCoverageSha256: pinned ? submission?.coverage_rows_sha256 ?? null : null,
        signedScopes: signed.map((row) => row.scope).filter((scope) => scope === 'procedure' || (scope === 'coverage_attestation' && !!submission?.coverage_rows_sha256)),
        studio: { key: scope.pin.templateKey, version: scope.pin.templateVersion, bundle_sha256: scope.pin.bundleSha256, review_only: scope.reviewOnly, releaseView, coverage },
        output: t.quarantinedAt ? null : StudioTaskPatch.safeParse(t.output).data ?? null,
      };
    }
    const template = await templateRef(db, t.project.templateId);
    const checks = t.checks as StoredChecks | null;
    // E-021: a template whose form declares sections by kind: the form itself and what the project offers to link to.
    const sectionsForm = t.taskType === 'AUTHORING' ? await formV2Of(db, t.project.template) : null;
    const taskContext = sectionsForm ? await taskContextV2(db, t.clientId, t.project, sectionsForm) : null;
    const review = t.reviews[0];
    return {
      ...taskSummary(t),
      projectId: t.projectId,
      projectName: t.project.name,
      authoringExperience: t.project.authoringExperience,
      effectiveAuthoringExperience: experienceOf(t.project),
      reviewRoute: t.project.reviewRoute,
      agentMode: t.project.template.agentMode,
      phase: taskPhase(t.status, { reviewRoute: t.project.reviewRoute, pendingStage: t.reviewStage }),
      startingGraph: t.taskType === 'AUTHORING' ? templateStartingGraph(t.project.template.workflowName, t.project.templateVersion, t.project.template.profileId) : null,
      authoringWorkspace: (t.drafting as { workspace?: unknown } | null)?.workspace ?? null,
      tptMinutes: t.project.tptMinutes,
      // MVP1 step 7: the template's tutorial video, or null.
      tutorial: await servedTutorial(tutorialOf(t.project.template)),
      // Rubric editor, S4 policy picker and the SME form wording (RUBRIC_RECOMMENDATIONS_ENABLED; off by default).
      formV2: rubricEnabled,
      // Suggested text, provenance and section confirmation (FIELD_SUGGESTIONS_ENABLED; off by default).
      fieldSuggestions: suggestionsEnabled,
      definition: definitionFor(template).key,
      template: {
        workflow: template.workflowName,
        profileId: template.profileId ?? null,
        // The chosen form itself: an uploaded form (golden task pack) is not in the browser's built-in registry.
        profile: template.profileId ? (profileById(template.profileId) ?? null) : null,
        domain: template.domainName,
        primaryWork: t.project.template.primaryWork,
        verificationCriteria: t.project.template.verificationCriteria,
        humanGate: t.project.template.humanGate,
        coverageDimensions: template.coverageDimensions,
        edgeCases: template.edgeCases,
        collectionSchema: template.collectionSchema,
        // APR-13d: the tool IDs a procedure step may name (the S5 step Tool dropdown), or null when none are declared.
        stepTools: stepToolsOf(t.project.template),
      },
      sectionsForm,
      taskContext,
      // D-194: a job task (its cases are the queue): how many cases its case keys hold, never a key's value. D-198: with the
      // time layer, which cases too (ids and the dataset's variants), so the SME can open each case's timeline.
      jobCases: sectionsForm ? jobCasesView(storedCaseKeysOf(t.caseKeys), taskContext) : null,
      // D-198: a PM's script for a case of this task, which the agent gets in place of the dataset's (a script, never a key).
      caseScriptOverrides: sectionsForm ? Object.fromEntries(Object.entries(caseScriptOverridesOf(t.caseScriptOverrides)).map(([id, o]) => [id, { script: o.script, at: o.at }])) : null,
      input: t.input,
      output: t.quarantinedAt ? null : t.output,
      coverageTags: t.coverageTags,
      checks: checks?.results ?? null,
      exportStatus: shownExportStatus({ workflowName: template.workflowName, profileId: template.profileId }, checks?.export),
      // Authors see only the closest tasks' briefs, never other authors' content.
      readOnly: isArchived(t.project) || !['ASSIGNED', 'IN_PROGRESS', 'REWORK'].includes(t.status),
      review: review ? { decision: review.decision, comments: review.comments, notes: review.notes, rejectReason: review.rejectReason, at: review.createdAt.toISOString(), stage: review.stage, editReason: review.editReason, version: review.submissionVersion } : null,
    };
  });

  // OD9: the SME sees the agent-visible rules of their own task, read-only. Evaluator-only rules never leave the server.
  app.get('/me/tasks/:id/policy', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams } }, async (req) => {
    const t = await ownTask(db, req.params.id, req.candidate!.smeUserId);
    const snap = await db.taskPolicySnapshot.findFirst({ where: { taskInstanceId: t.id }, orderBy: { version: 'desc' } });
    if (snap) return { configured: true, readOnly: true, ...sidecar(snap, { agentVisibleOnly: true }) };
    const eff = await effectivePolicy(db, t.clientId, t);
    if (!eff) return { configured: false, readOnly: true, rules: [], task_changes: [] };
    const view = authoringPolicyView(eff.body);
    return { configured: true, readOnly: true, snapshot_id: null, project_rule_set: eff.body.project_rule_set, rules: view.rules, task_changes: view.task_changes };
  });

  // W01: a sample accepted task of the same workflow from a different coverage cell (accepted content is synthetic).
  app.get('/me/tasks/:id/sample', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams } }, async (req) => {
    const t = await ownTask(db, req.params.id, req.candidate!.smeUserId);
    const mine = JSON.stringify(t.coverageTags ?? null);
    const recent = await db.approvedTaskRecord.findMany({
      where: { clientId: t.clientId, workflow: t.project.template.workflowName, supersedesId: null, taskMode: 'AUTHORING' },
      orderBy: { seq: 'desc' },
      take: 20,
      select: { output: true, coverageTags: true },
    });
    const other = recent.find((r) => JSON.stringify(r.coverageTags) !== mine);
    return other ? { source: 'dataset', coverageTags: other.coverageTags, output: other.output } : { source: 'none', coverageTags: null, output: null };
  });

  // Autosave (TASK-KYC W01–W06): the draft, time actively spent, and optimistic concurrency by revision.
  app.post('/me/tasks/:id/authoring-workspace', {config:{access:'candidate'}, schema:{params:IdParams,body:z.object({view:z.enum(['CLASSIC','CHATBOT']),answer:z.string().max(4000)}).strict()}},async(req,reply)=>{
    await runCandidateCommand(db,req,reply,async({tx,actor,audit})=>{
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const t=await ownTask(tx,req.params.id,actor.smeUserId);const ctx=await workContext(tx,selectionGate,actor.smeUserId,t.projectId);if(!ctx.ok)outstanding(ctx);
      if(t.taskType!=='AUTHORING'||!['ASSIGNED','IN_PROGRESS','REWORK'].includes(t.status)||t.quarantinedAt)throw new AppError(409,'READ_ONLY','This task is read-only.');
      if(t.project.status==='PAUSED')throw new AppError(409,'PROJECT_PAUSED','Project is paused.');
      allowEditor(t.project,req.body.view);
      if(req.body.answer && t.project.authoringExperience==='CLASSIC')throw new AppError(403,'AUTHORING_VIEW_DISABLED','Chatbot is disabled.');
      if(req.body.answer&&conversationInputProblems(req.body.answer).length)throw new AppError(422,'UNSAFE_INPUT','Remove sensitive data or instruction override attempts before saving.');
      const workspace={view:req.body.view,answer:req.body.answer};
      await tx.taskInstance.update({where:{id:t.id},data:{drafting:{...((t.drafting??{}) as object),workspace} as Prisma.InputJsonValue}});
      await audit({entityType:'TaskInstance',entityId:t.id,action:'task.workspace.saved',after:{view:req.body.view}});
      return {status:200,body:workspace};
    });return reply;
  });

  app.put('/me/tasks/:id', { config: { access: 'candidate', rateLimit: { max: 120, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: IdParams, body: SaveTaskRequest } }, async (req, reply) => {
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit }) => {
      await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${req.params.id}::uuid FOR UPDATE`;
      const t = await ownTask(tx, req.params.id, actor.smeUserId);
      const pin = await publishedScreenPin(tx, t.project.templateId, t.clientId);
      if (pin) {
        const ctx = await workContext(tx, selectionGate, actor.smeUserId, t.projectId);
        if (!ctx.ok) outstanding(ctx);
        if (t.quarantinedAt || !['ASSIGNED', 'IN_PROGRESS', 'REWORK'].includes(t.status)) {
          throw new AppError(409, 'READ_ONLY', 'This task is read-only now.');
        }
        if (t.project.status === 'PAUSED') throw new AppError(409, 'PROJECT_PAUSED', 'This project is paused.');
        if (!isHandoff(pin.handoff)) throw conflict('The published Studio template could not be verified.');
        const problems = entryProblems(screenTemplate(pin.handoff).capture ?? [], req.body.output);
        if (problems.length) throw new AppError(422, 'SCREEN_ENTRIES_INVALID', 'The draft contains invalid fields.', { problems });
        if (conversationInputProblems(JSON.stringify(req.body.output)).length) {
          throw new AppError(422, 'UNSAFE_INPUT', 'Remove sensitive data or instruction override attempts before saving.');
        }
        const now = new Date();
        const { count } = await tx.taskInstance.updateMany({
          where: { id: t.id, revision: req.body.expectedRevision },
          data: {
            drafting: asJson({ ...(t.drafting as object | null), screenEntries: req.body.output }),
            status: 'IN_PROGRESS', startedAt: t.startedAt ?? now, lastSavedAt: now,
            activeSeconds: { increment: req.body.activeSecondsDelta }, revision: { increment: 1 },
          },
        });
        if (!count) throw new AppError(409, 'STALE_REVISION', 'This task changed in another window. Reload to continue.', { revision: t.revision });
        if (t.slotId && t.status === 'ASSIGNED') await tx.coverageSlot.update({ where: { id: t.slotId }, data: { status: 'IN_PROGRESS' } });
        await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.saved', after: { revision: t.revision + 1, activeSecondsDelta: req.body.activeSecondsDelta } });
        return { status: 200, body: { revision: t.revision + 1, savedAt: now.toISOString() } };
      }
      if (isStudioTemplateV3(t.project.template)) {
        const scope = await studioContext(tx, t, actor);
        assertStudioEditable(t, scope.readOnly, actor);
        const output = StudioTaskPatch.safeParse(req.body.output);
        if (!output.success) throw new AppError(422, 'STUDIO_TASK_FIELDS_INVALID', 'Only the Studio v3 SME-editable fields can be saved.', { issues: output.error.issues });
        if (conversationInputProblems(JSON.stringify(output.data)).length) throw new AppError(422, 'UNSAFE_INPUT', 'Remove sensitive data or instruction override attempts before saving.');
        const now = new Date();
        const { count } = await tx.taskInstance.updateMany({
          where: { id: t.id, revision: req.body.expectedRevision },
          data: {
            output: output.data, status: 'IN_PROGRESS', startedAt: t.startedAt ?? now, lastSavedAt: now,
            activeSeconds: { increment: req.body.activeSecondsDelta }, revision: { increment: 1 },
          },
        });
        if (!count) throw new AppError(409, 'STALE_REVISION', 'This task changed in another window. Reload to continue.', { revision: t.revision });
        await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.studio_draft_saved', after: { revision: t.revision + 1, bundleSha256: scope.pin.bundleSha256 } });
        return { status: 200, body: { revision: t.revision + 1, savedAt: now.toISOString() } };
      }
      const formV2 = t.taskType === 'AUTHORING' ? await formV2Of(tx, t.project.template) : null;
      if (t.taskType === 'AUTHORING') {
        // D-156: a task in the template's own sections has one editor (the sections editor), whatever the project's
        // authoring experience; Classic or Chatbot applies to the S1–S8 form only. The authorship agreement applies to all.
        if (!formV2) allowEditor(t.project,'CLASSIC');
        if (t.project.authoringExperience && chatOf(t).consent?.version !== AUTHORSHIP_VERSION) throw new AppError(409,'AUTHORSHIP_CONSENT_REQUIRED','Accept the human-authorship terms before editing.');
      }
      const ctx = await workContext(tx, selectionGate, actor.smeUserId, t.projectId);
      if (!ctx.ok) outstanding(ctx);
      if (!['ASSIGNED', 'IN_PROGRESS', 'REWORK'].includes(t.status)) throw new AppError(409, 'READ_ONLY', 'This task is read-only now.');
      if (t.project.status === 'PAUSED') throw new AppError(409, 'PROJECT_PAUSED', 'This project is paused. Your work is saved; you can continue when it resumes.');
      // E-021 §3.5 step 3: task authoring opens when every project-level section of the setup passes.
      if (formV2) {
        const setup = await setupState(tx, t.clientId, t.project);
        if (setup.model === 'v2' && !setup.ready) throw new AppError(409, 'PROJECT_NOT_READY', 'Task authoring opens when the project’s setup is finished (the PM’s Setup tab). Nothing you wrote is lost.', { waitingFor: setup.waitingFor });
      }
      const shape = t.taskType === 'AUTHORING' ? (formV2 ? taskShapeProblemsV2(formV2, req.body.output) : profileSaveProblems(t.project.template, req.body.output)) : [];
      if (shape.length) throw new AppError(422, 'INVALID_PROFILE_OUTPUT', 'This draft does not match the template profile.', { problems: shape });
      const locked = t.taskType === 'AUTHORING' ? caseLockProblem(t.input, req.body.output) : null;
      if (locked) throw new AppError(422, 'CASE_SELECTOR_LOCKED', locked);
      // D9 (flag on): a mapped criterion's evaluator and version always come from the template (correct values unchanged).
      const output = rubricEnabled && t.taskType === 'AUTHORING' && !formV2 ? normaliseRubricOutput(t, req.body.output) : req.body.output;
      const now = new Date();
      const { count } = await tx.taskInstance.updateMany({
        where: { id: t.id, revision: req.body.expectedRevision },
        data: {
          ...(t.taskType === 'AUTHORING' && t.project.authoringExperience ? {drafting: JSON.parse(JSON.stringify(draftingWith(t,{...chatOf(t),humanOnly:true,declaration:undefined,needsReview:true}))) as Prisma.InputJsonValue} : {}),
          output: output as Prisma.InputJsonValue,
          status: 'IN_PROGRESS',
          startedAt: t.startedAt ?? now,
          lastSavedAt: now,
          activeSeconds: { increment: req.body.activeSecondsDelta },
          revision: { increment: 1 },
        },
      });
      if (!count) throw new AppError(409, 'STALE_REVISION', 'This task changed in another window. Reload to continue.', { revision: t.revision });
      if (t.slotId && t.status === 'ASSIGNED') await tx.coverageSlot.update({ where: { id: t.slotId }, data: { status: 'IN_PROGRESS' } });
      if (t.status !== 'IN_PROGRESS') await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.started', before: { status: t.status }, after: { status: 'IN_PROGRESS' } });
      else await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.saved', after: { revision: t.revision + 1, activeSecondsDelta: req.body.activeSecondsDelta } });
      return { status: 200, body: { revision: t.revision + 1, savedAt: now.toISOString() } };
    });
    return reply;
  });

  app.post('/me/tasks/:id/studio-proposals', {
    config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams, body: StudioCommonProposal },
  }, async (req, reply) => {
    await runCandidateCommandPrepared(
      db, req, reply,
      async (actor) => {
        const task = await ownTask(db, req.params.id, actor.smeUserId);
        const scope = await studioContext(db, task, actor);
        assertStudioEditable(task, scope.readOnly, actor);
        if (!studioAuthoring?.proposeCommon) throw new AppError(503, 'STUDIO_PROPOSALS_UNAVAILABLE', 'Studio Common procedure proposals are unavailable.');
        const input = { ...req.body, task_id: task.id, bundle_sha256: scope.pin.bundleSha256 };
        const result = z.object({ proposal_id: z.string().min(1) }).safeParse(await studioAuthoring.proposeCommon(input, jcsSha256(input)));
        if (!result.success) throw new AppError(502, 'STUDIO_PROPOSAL_MISMATCH', 'Studio did not return a proposal reference.');
        return { task, ...result.data };
      },
      async ({ audit }, { task, proposal_id }) => {
        await audit({ entityType: 'TaskInstance', entityId: task.id, action: 'task.studio_common_proposed', after: { proposalId: proposal_id, commonId: req.body.common_id } });
        return { status: 201, body: { proposal_id } };
      },
    );
    return reply;
  });

  // W06: run every automated check now (no state change) and show the closest existing tasks' briefs.
  // D-164 (UC2–UC4 rehearsal): the duplicate check's embedding is a model call. When it fails, the task's own checks
  // still come back, with a plain note that the duplicate check is unavailable. Submitting still waits for it.
  app.post('/me/tasks/:id/check', { config: { access: 'candidate', rateLimit: { max: 30, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: IdParams } }, async (req) => {
    const t = await ownTask(db, req.params.id, req.candidate!.smeUserId);
    if (isStudioTemplateV3(t.project.template)) {
      const scope = await studioContext(db, t, req.candidate!);
      const result = await checkStudio(t.output, scope.pin.bundleSha256);
      return { studioIssues: result.issues, coverageSha256: result.coverageSha256 ?? null, valid: !!result.receipt && !result.issues.some((issue) => issue.blocking), checks: [], flags: [], similar: [] };
    }
    const ev = await evaluateTask(db, t, { rubricChecks: rubricEnabled, suggestionChecks: suggestionsEnabled });
    let similar: { brief: string | null; score: number; flagged: boolean }[] = [];
    let similarityUnavailable: string | undefined;
    if (t.taskType === 'AUTHORING' && t.output) {
      const embedding = await embeddings.embed(ev.text).catch((err: unknown) => {
        // The reason only (never the request): an expired sign-in or quota, for whoever runs the service.
        req.log.warn({ taskId: t.id, reason: err instanceof Error ? err.message.slice(0, 300) : 'unknown' }, 'duplicate check unavailable: the embedding call failed');
        similarityUnavailable = SIMILARITY_UNAVAILABLE_ON_CHECK;
        return null;
      });
      if (embedding) {
        const matches = await findSimilar(db, { taskId: t.id, lineageId: ev.lineageId, projectId: ev.similarProjectId, embedding, coverage: ev.coverage, keyInputs: ev.keyInputs, threshold: ev.threshold, limit: 3 });
        const others = await db.taskInstance.findMany({ where: { id: { in: matches.map((m) => m.taskId) } }, select: { id: true, input: true } });
        similar = matches.map((m) => ({ brief: ((others.find((o) => o.id === m.taskId)?.input ?? {}) as { slot?: { brief?: string } }).slot?.brief ?? null, score: Math.round(Math.max(m.embeddingScore, m.structuredScore) * 100) / 100, flagged: m.flagged }));
      }
    }
    return { checks: ev.checks, flags: ev.flags, similar, ...(similarityUnavailable ? { similarityUnavailable } : {}) };
  });

  app.post('/me/tasks/:id/submit', { config: { access: 'candidate' }, schema: { tags: ['work'], params: IdParams, body: SubmitTaskRequest } }, async (req, reply) => {
    // The embedding (a model call) is computed before the transaction; the revision check keeps it consistent.
    const pre = await ownTask(db, req.params.id, req.candidate!.smeUserId);
    if (await publishedScreenPin(db, pre.project.templateId, pre.clientId)) {
      await submitV4Task(db, req, reply, selectionGate, environments);
      return reply;
    }
    if (isStudioTemplateV3(pre.project.template)) {
      await runCandidateCommandPrepared(
        db,
        req,
        reply,
        async (actor) => {
          const scope = await studioContext(db, pre, actor);
          assertStudioEditable(pre, scope.readOnly, actor);
          if (pre.revision !== req.body.expectedRevision) throw new AppError(409, 'STALE_REVISION', 'Reload the current task revision before submitting.');
          const result = await checkStudio(pre.output, scope.pin.bundleSha256);
          if (!result.authored || !result.receipt || result.issues.some((issue) => issue.blocking)) {
            throw new AppError(422, 'STUDIO_COMPILE_BLOCKED', 'Resolve the procedure issues before submitting.', { issues: result.issues });
          }
          return { authored: result.authored, receipt: result.receipt, coverageSha256: result.coverageSha256 ?? null };
        },
        async ({ tx, actor, audit, emit }, { authored, receipt, coverageSha256 }) => {
          await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${pre.projectId}::uuid FOR UPDATE`;
          await tx.$executeRaw`SELECT 1 FROM "TaskInstance" WHERE id = ${pre.id}::uuid FOR UPDATE`;
          const task = await ownTask(tx, pre.id, actor.smeUserId);
          const scope = await studioContext(tx, task, actor);
          assertStudioEditable(task, scope.readOnly, actor);
          if (task.revision !== req.body.expectedRevision || scope.pin.bundleSha256 !== receipt.bundle_sha256) {
            throw new AppError(409, 'STALE_REVISION', 'The task or Studio bundle changed. Reload before submitting.');
          }
          const latest = await tx.taskSubmission.findFirst({
            where: { taskInstanceId: task.id, clientId: actor.clientId }, orderBy: { version: 'desc' }, select: { version: true },
          });
          const version = (latest?.version ?? 0) + 1;
          const policy = await snapshotTask(tx, {
            clientId: task.clientId, task: { id: task.id, projectId: task.projectId },
            actorId: 'task-submission', studioBundleSha256: receipt.bundle_sha256,
          });
          await tx.taskSubmission.create({
            data: {
              clientId: actor.clientId, taskInstanceId: task.id, version, policySnapshotId: policy?.snapshot.id ?? null,
              output: { bundle_sha256: receipt.bundle_sha256, authored, ...(coverageSha256 ? { coverage_rows_sha256: coverageSha256 } : {}) },
              coverageTags: { rows: authored.coverage }, checks: receipt,
            },
          });
          await tx.taskInstance.update({
            where: { id: task.id },
            data: {
              status: 'SUBMITTED', submittedAt: new Date(), revision: { increment: 1 }, checks: receipt,
              reviewStage: !scope.reviewOnly && task.project.reviewRoute === 'SME_EXPERT_PM' ? 'EXPERT_REVIEW' : null,
            },
          });
          await audit({
            entityType: 'TaskInstance', entityId: task.id, action: 'task.studio_procedure_submitted',
            after: { version, bundleSha256: receipt.bundle_sha256, procedureRowsSha256: receipt.rows_sha256, coverageRowsSha256: coverageSha256 },
          });
          if (!scope.reviewOnly) {
            await emit({ name: 'task.submitted', aggregateType: 'TaskInstance', aggregateId: task.id, payload: { taskId: task.id, projectId: task.projectId, version, flaggedDuplicate: false } });
          }
          return { status: 200, body: { status: 'SUBMITTED', version, coverageRowsSha256: coverageSha256 } };
        },
      );
      return reply;
    }
    let embedding: number[] | null = null;
    if (pre.taskType === 'AUTHORING' && pre.output && pre.revision === req.body.expectedRevision) {
      const ev = await evaluateTask(db, pre);
      // Every authored task is compared before review; if the embedding service is down, submission waits.
      embedding = await embeddings.embed(ev.text).catch(() => {
        throw new AppError(503, 'SIMILARITY_UNAVAILABLE', 'The duplicate check is unavailable right now. Your work is saved; try submitting again shortly.');
      });
    }
    await runCandidateCommand(db, req, reply, async ({ tx, actor, audit, emit }) => {
      const t = await ownTask(tx, req.params.id, actor.smeUserId);
      const ctx = await workContext(tx, selectionGate, actor.smeUserId, t.projectId);
      if (!ctx.ok) outstanding(ctx);
      if (t.project.status === 'PAUSED') throw new AppError(409, 'PROJECT_PAUSED', 'This project is paused. Your work is saved; you can submit when it resumes.');
      const r = await submitTask(tx, { task: t, body: req.body, embedding, embeddingModel: embedding ? embeddings.model : null, rubricChecks: rubricEnabled, suggestionChecks: suggestionsEnabled }, audit, emit);
      return { status: 200, body: { status: 'SUBMITTED', version: r.version } };
    });
    return reply;
  });
};
