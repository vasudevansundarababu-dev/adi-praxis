import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { InputsBinding, isOffsetDateTime, sectionOf, taskTitleV2 } from '@praxis/shared';
import type { Prisma } from '@prisma/client';
import { caseScriptPinsOf, prepareCaseScripts, recordCaseScripts, type CaseScriptsPrepared } from '../anvil/case-scripts';
import { jcsSha256 } from '../anvil/jcs';
import { rlgymTemplateRef } from '../anvil/rlgym-export';
import type { InboxItemBody, StudioClient, StudioResult } from '../anvil/studio-client';
import type { Db, Tx } from '../db';
import { AppError, notFound } from '../lib/errors';
import { runCandidateCommandPrepared, runCommandPrepared, runStaffOrServiceCommand } from '../platform/command';
import { POLICY_ACCESS, policyProject } from '../policy/access';
import { formV2Of } from '../projects/setup';
import { ownTask } from './work';

/**
 * E-022 §3 (the owner's example: "a new edge case scenario from Authoring would force Studio to do an environment
 * rebuild… That annoys me"): an edge case is content, not code.
 * - The SME raises an edge-case request from a task (contracts-e022 §13); the API sends it straight to Studio's inbox as
 *   `edge_case_request`. Studio's environment author adds a recipe variant on screen and publishes a new dataset version.
 * - Studio posts the new dataset version back (`POST /integrations/studio/dataset-versions`, the manifest envelope with
 *   its case ids). Projects bound to that dataset are offered it on Environment and data; binding stays the PM's step,
 *   and the SME then adds the case and its hidden key to the task. No code, no image rebuild.
 * Every attempt is kept (append-only); the PM sees each one and can send again one that didn't reach Studio.
 */
const SERVICE = { roles: [] as const, apiClient: 'ANVIL' as const };
const ContentIdParam = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
const Raise = z.object({ wanted: z.string().trim().min(10).max(4000), example: z.string().trim().max(4000).optional(), caseHint: z.string().trim().max(200).optional() }).strict();

/** The request body (contracts-e022 §13 with Authoring's review: project and case hint). */
async function requestBody(db: Db | Tx, task: { id: string; revision: number; output: unknown; project: { id: string; template: Parameters<typeof rlgymTemplateRef>[1] & { workflowName: string; profileId: string | null } } }, raise: z.infer<typeof Raise>) {
  const form = await formV2Of(db, task.project.template);
  if (!form) throw new AppError(409, 'NOT_A_SECTIONS_TEMPLATE', 'Edge-case requests are for templates whose tasks have test cases (sections by kind).');
  const inputsKey = sectionOf(form, 'inputs', 'project')?.key;
  const binding = inputsKey ? await db.projectSectionContent.findFirst({ where: { projectId: task.project.id, sectionKey: inputsKey, kind: 'inputs' }, orderBy: { version: 'desc' }, select: { content: true } }) : null;
  const b = InputsBinding.safeParse(binding?.content);
  const ref = await rlgymTemplateRef(db, task.project.template);
  const evidence = {
    task: { id: task.id, version: task.revision, title: taskTitleV2(form, task.output) },
    template: { id: form.templateId, version: task.project.template.version, profile_id: form.profileId },
    ...(b.success ? { dataset: { alias: b.data.dataset.alias, version: b.data.dataset.version } } : {}),
    project: { id: task.project.id },
    wanted: raise.wanted,
    ...(raise.example ? { example: raise.example } : {}),
    ...(raise.caseHint ? { case_hint: raise.caseHint } : {}),
    raised_by_role: 'sme',
  };
  const requestId = `ecr-${jcsSha256(evidence).slice(0, 20)}`;
  const item: InboxItemBody = { kind: 'edge_case_request', source: 'adi-forge', template_id: ref?.id ?? form.templateId, version: ref?.version ?? task.project.template.version, project_id: task.project.id, summary: raise.wanted.slice(0, 1000), evidence: [{ request_id: requestId, ...evidence }] };
  return { requestId, item };
}

const outcomeOf = (studio: StudioClient | null, r: StudioResult | null) => (!studio || !r ? 'not_configured' : r.ok ? 'sent' : 'failed');

export const edgeCaseRequestRoutes: FastifyPluginAsyncZod<{ db: Db; studio: StudioClient | null }> = async (app, { db, studio }) => {
  type Prep = { requestId: string; item: InboxItemBody; result: StudioResult | null; existing: { id: string; outcome: string } | null; projectId: string };

  // ───────── The SME raises it from the task ─────────
  app.post('/me/tasks/:id/edge-case-requests', { config: { access: 'candidate', rateLimit: { max: 10, timeWindow: '1 minute' } }, schema: { tags: ['work'], params: z.object({ id: z.string().uuid() }), body: Raise } }, async (req, reply) => {
    await runCandidateCommandPrepared<Prep, unknown>(
      db,
      req,
      reply,
      async (actor) => {
        const t = await ownTask(db, req.params.id, actor.smeUserId);
        const { requestId, item } = await requestBody(db, t, req.body);
        // The same request twice (same task, same words) is the same request: it is not sent again.
        const existing = await db.edgeCaseRequest.findUnique({ where: { requestId }, select: { id: true, outcome: true } });
        const result = existing || !studio ? null : await studio.sendInboxItem(item, requestId);
        return { requestId, item, result, existing, projectId: t.projectId };
      },
      async ({ tx, actor, audit }, prep) => {
        if (prep.existing) {
          await audit({ entityType: 'EdgeCaseRequest', entityId: prep.existing.id, action: 'edge_case_request.repeated', after: { requestId: prep.requestId } });
          return { status: 200, body: { requestId: prep.requestId, outcome: prep.existing.outcome, repeated: true } };
        }
        const outcome = outcomeOf(studio, prep.result);
        const row = await tx.edgeCaseRequest.create({
          data: {
            clientId: actor.clientId,
            projectId: prep.projectId,
            taskInstanceId: req.params.id,
            requestId: prep.requestId,
            body: prep.item as unknown as Prisma.InputJsonValue,
            bodySha256: jcsSha256(prep.item),
            outcome,
            httpStatus: prep.result?.httpStatus ?? null,
            ...(prep.result?.ok ? { receipt: prep.result.data as Prisma.InputJsonValue } : prep.result ? { error: { code: prep.result.code, message: prep.result.message } } : {}),
            createdById: actor.smeUserId,
          },
        });
        await audit({ entityType: 'EdgeCaseRequest', entityId: row.id, action: `edge_case_request.${outcome}`, after: { requestId: row.requestId, taskId: req.params.id, outcome, studioItemId: prep.result?.ok ? (prep.result.data.id ?? null) : null } });
        const message = outcome === 'sent' ? 'Sent to Studio. When Studio publishes a dataset version with the new case, your project manager binds it and you add the case.' : outcome === 'failed' ? 'Saved, but Studio did not take it yet. Your project manager can send it again.' : 'Saved. Studio isn’t connected here yet; your project manager will send it.';
        return { status: 201, body: { requestId: row.requestId, outcome, message } };
      },
    );
    return reply;
  });

  // ───────── The PM sees every request and sends again one that didn't reach Studio ─────────
  app.get('/projects/:projectId/edge-case-requests', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: z.object({ projectId: z.string().uuid() }) } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const rows = await db.edgeCaseRequest.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'desc' }, take: 50 });
    const sent = new Set(rows.filter((r) => r.outcome === 'sent').map((r) => r.requestId.replace(/-r\d+$/, '')));
    return {
      connected: !!studio,
      items: rows.map((r) => {
        const ev = ((r.body as { evidence?: Record<string, unknown>[] }).evidence ?? [])[0] ?? {};
        return { id: r.id, requestId: r.requestId, taskId: r.taskInstanceId, task: ev.task ?? null, wanted: ev.wanted ?? '', outcome: r.outcome, studioItemId: (r.receipt as { id?: string } | null)?.id ?? null, error: r.error, at: r.createdAt.toISOString(), canResend: r.outcome !== 'sent' && !sent.has(r.requestId.replace(/-r\d+$/, '')) };
      }),
    };
  });

  // D-198 (Studio v6, the time layer): a PM or Admin loads a dataset version's case scripts from Studio again, now (the
  // worker retries a waiting version on its own). A loaded version stays as it is.
  app.post('/projects/:projectId/case-scripts/load', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: z.object({ projectId: z.string().uuid() }), body: z.object({ alias: ContentIdParam, version: z.number().int().min(1) }).strict() } }, async (req, reply) => {
    // Studio is asked after the idempotency check and outside the transaction (a replay never asks it again).
    await runCommandPrepared<CaseScriptsPrepared, unknown>(
      db,
      req,
      reply,
      async (actor) => {
        const p = await policyProject(db, actor, req.params.projectId);
        const dv = await db.studioDatasetVersion.findUnique({ where: { clientId_alias_version: { clientId: p.clientId, alias: req.body.alias, version: req.body.version } }, select: { id: true } });
        if (!dv) throw notFound('Dataset version not found');
        const prep = await prepareCaseScripts(db, studio, dv.id);
        if (!prep) throw new AppError(409, 'NO_CASE_SCRIPTS', `${req.body.alias} version ${req.body.version} has no case scripts: its manifest pins none.`);
        return prep;
      },
      async ({ tx, audit }, prep) => {
        const r = await recordCaseScripts(tx, prep, audit, true);
        return { status: 200, body: { alias: req.body.alias, version: req.body.version, state: r.state, note: r.note ?? null, attempts: r.attempts, checkedAt: r.checkedAt ?? null, cases: r.cases ? Object.keys(r.cases).length : 0 } };
      },
    );
    return reply;
  });

  type ResendPrep = { row: { id: string; requestId: string; projectId: string; taskInstanceId: string | null; body: unknown }; attempt: string; result: StudioResult };
  app.post('/projects/:projectId/edge-case-requests/:rowId/resend', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: z.object({ projectId: z.string().uuid(), rowId: z.string().uuid() }), body: z.object({}).strict() } }, async (req, reply) => {
    await runCommandPrepared<ResendPrep, unknown>(
      db,
      req,
      reply,
      async (actor) => {
        if (!studio) throw new AppError(409, 'STUDIO_NOT_CONNECTED', 'Studio isn’t connected yet.');
        const p = await policyProject(db, actor, req.params.projectId);
        const row = await db.edgeCaseRequest.findFirst({ where: { id: req.params.rowId, projectId: p.id } });
        if (!row) throw notFound('Request not found');
        const base = row.requestId.replace(/-r\d+$/, '');
        if (await db.edgeCaseRequest.count({ where: { projectId: p.id, requestId: { startsWith: base }, outcome: 'sent' } })) throw new AppError(409, 'ALREADY_SENT', 'Studio already has this request.');
        const attempts = await db.edgeCaseRequest.count({ where: { projectId: p.id, requestId: { startsWith: base } } });
        const attempt = `${base}-r${attempts + 1}`;
        const result = await studio.sendInboxItem(row.body as unknown as InboxItemBody, base);
        return { row, attempt, result };
      },
      async ({ tx, actor, audit }, { row, attempt, result }) => {
        const outcome = result.ok ? 'sent' : 'failed';
        const created = await tx.edgeCaseRequest.create({ data: { clientId: actor.clientId, projectId: row.projectId, taskInstanceId: row.taskInstanceId, requestId: attempt, body: row.body as Prisma.InputJsonValue, bodySha256: jcsSha256(row.body), outcome, httpStatus: result.httpStatus, ...(result.ok ? { receipt: result.data as Prisma.InputJsonValue } : { error: { code: result.code, message: result.message } }), createdById: actor.userId } });
        await audit({ entityType: 'EdgeCaseRequest', entityId: created.id, action: `edge_case_request.resent_${outcome}`, after: { requestId: attempt, of: row.requestId } });
        return { status: result.ok ? 201 : result.kind === 'rejected' ? 422 : 503, body: { requestId: attempt, outcome, ...(result.ok ? {} : { message: `Studio did not take it: ${result.message}` }) } };
      },
    );
    return reply;
  });

  // ───────── Studio posts a new dataset version back (contracts-e022 §4 manifest; R3) ─────────
  // contracts-e022 §0 and §4 (draft 3, agreed with Studio 30 Nov): the envelope itself is the request body. Its id is the
  // dataset's name (the alias projects bind); the manifest lists every case id and, per case, its dataset_case envelope's
  // hash, bank entity and variant. Only approved content is received.
  const ContentId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
  const Envelope = z
    .object({
      schema_version: z.literal('adi.content.v1'),
      content_type: z.literal('dataset_version'),
      body_schema: z.literal('urn:adi-labs:content:dataset_version:v1').optional(),
      id: ContentId,
      version: z.string().regex(/^[0-9]{1,6}$/),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      owner_app: z.literal('studio'),
      approval: z.object({ state: z.literal('approved') }).passthrough(),
      body: z
        .object({
          case_ids: z.array(ContentId).max(100_000),
          // D-198 (Studio v6, the time layer; contracts proposal §5): a case may pin its v2 script (JCS sha256 of the object
          // sent at reset) and its clock (a date and time with its offset).
          cases: z
            .array(
              z
                .object({
                  case_id: ContentId,
                  sha256: z.string().regex(/^[0-9a-f]{64}$/),
                  entity: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,31}$/).optional(),
                  variant: z.string().min(1).max(200).optional(),
                  script_sha256: z.string().regex(/^[0-9a-f]{64}$/, '64 lower-case hex digits').optional(),
                  clock_now: z.string().refine(isOffsetDateTime, 'a date and time with its offset (2026-06-10T10:00:00-04:00)').optional(),
                })
                .passthrough(),
            )
            .max(100_000)
            .optional(),
        })
        .passthrough()
        .superRefine((b, ctx) => {
          const ids = new Set(b.case_ids);
          if (ids.size !== b.case_ids.length) ctx.addIssue({ code: 'custom', path: ['case_ids'], message: 'a case id is listed twice' });
          const seen = new Set<string>();
          (b.cases ?? []).forEach((c, i) => {
            if (!ids.has(c.case_id)) ctx.addIssue({ code: 'custom', path: ['cases', i, 'case_id'], message: `${c.case_id} is not in case_ids` });
            if (seen.has(c.case_id)) ctx.addIssue({ code: 'custom', path: ['cases', i, 'case_id'], message: `${c.case_id} is listed twice` });
            seen.add(c.case_id);
          });
        }),
    })
    .passthrough();
  app.post('/integrations/studio/dataset-versions', { config: { access: SERVICE }, bodyLimit: 10_000_000, schema: { tags: ['anvil'], body: z.record(z.string(), z.unknown()) } }, async (req, reply) => {
    const client = req.apiClient;
    if (!client) throw new AppError(401, 'UNAUTHENTICATED', 'A service key is required.');
    const parsed = Envelope.safeParse(req.body);
    if (!parsed.success) throw new AppError(422, 'VALIDATION_FAILED', `Not a dataset_version envelope: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const e = parsed.data;
    // The consumer always re-hashes (contracts-e022 §0.2).
    if (jcsSha256(e.body) !== e.sha256) throw new AppError(409, 'HASH_MISMATCH', 'The body does not hash to the envelope’s sha256.');
    const version = Number(e.version);
    const known = await db.studioDatasetVersion.findUnique({ where: { clientId_alias_version: { clientId: client.clientId, alias: e.id, version } } });
    if (known) {
      if (known.sha256 !== e.sha256) throw new AppError(409, 'CONFLICT', `Dataset ${e.id} version ${version} was received before with different content; a change is a new version.`);
      return reply.status(200).send({ alias: e.id, version, sha256: e.sha256, received: 'already' });
    }
    await runStaffOrServiceCommand(db, req, reply, async ({ tx, audit }) => {
      const row = await tx.studioDatasetVersion.create({ data: { clientId: client.clientId, alias: e.id, version, sha256: e.sha256, envelope: req.body as Prisma.InputJsonValue } });
      // D-198: a version that pins case scripts waits for them; the worker fetches and verifies them (never this request,
      // which is Studio's own call).
      const pins = caseScriptPinsOf(req.body);
      if (pins) await tx.studioCaseScripts.create({ data: { clientId: client.clientId, datasetVersionId: row.id, state: 'waiting' } });
      await audit({ entityType: 'StudioDatasetVersion', entityId: row.id, action: 'studio.dataset_version_received', after: { alias: e.id, version, sha256: e.sha256, cases: e.body.case_ids.length, ...(pins ? { caseScripts: 'waiting', pinned: pins.cases.size } : {}) } });
      return { status: 201, body: { alias: e.id, version, sha256: e.sha256, received: 'new' } };
    });
    return reply;
  });
};
