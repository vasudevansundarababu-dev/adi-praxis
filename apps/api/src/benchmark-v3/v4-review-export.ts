import type { StudioV4Release } from '@prisma/client';
import { templateFits } from './v4-template-fits';
import { jcsSha256 } from '../anvil/jcs';
import type { Actor } from '../auth/actor';
import type { ObjectStorage } from '../candidate/storage';
import type { Db, Tx } from '../db';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { contentHash } from '../tasks/stage-review';
import { EXPERT_TASK_TYPES } from '../tasks/task-service';
import { setupView } from './v4-project-setup';
import { publishedScreenPin, readScreen } from './v4-screen-store';
import { procedureItems } from './v4-task-authoring';
import { plainWords } from '@praxis/shared';
import { FAILURE_CHOICES, libraryContext, OUTPUT_PARTS, projectBrief, setupFlags, SmeAuthoring, staleRuleLinks, staleRuleText, WHO_CHOICES } from './v4-sme-authoring';
import { briefShape, confirmedBrief, findingMappingProblems, reopenedBrief } from './v4-setup-brief';
import { pickFactMap, publishedFactMaps, revisionCatalogAndMap, templateCaseKinds } from '../policy/fact-map';
import { publishedLibrary } from '../policy/library-publication';
import { sha256 } from '../lib/crypto';

/** The SME's step associations, in template step order: {key, name, rules: [{rule_id, version, notes}]}. */
export function stepAssociations(pin: { handoff: unknown }, authoring: Row) {
  const template = record(pin.handoff) && record(pin.handoff.compiled) && record((pin.handoff.compiled as Row).template) ? (pin.handoff.compiled as Row).template as Row : {};
  const names = (Array.isArray(template.steps) ? template.steps : []).map((x) => (record(x) ? String(x.name ?? '') : ''));
  const steps = record(authoring.steps) ? authoring.steps : {};
  return names.map((name, i) => {
    const rules = record(steps[name]) && Array.isArray((steps[name] as Row).rules) ? ((steps[name] as Row).rules as Row[]) : [];
    return {
      key: String(i + 1), name,
      rules: rules.map((r) => ({
        rule_id: String(r.ruleKey), version: Number(r.version),
        ...(r.appliesTo ? { applies_to: String(r.appliesTo) } : {}), ...(r.rationale ? { rationale: String(r.rationale) } : {}), ...(r.exception ? { exception: String(r.exception) } : {}),
      })),
    };
  });
}

/** The rule versions a published library revision ships: "rule_id@version". */
export function shippedRules(bytes: string): Set<string> {
  const lib = JSON.parse(bytes) as { rules?: { rule_id?: unknown; versions?: { version?: unknown }[] }[] };
  return new Set((lib.rules ?? []).flatMap((r) => (r.versions ?? []).map((v) => `${String(r.rule_id)}@${Number(v.version)}`)));
}
const taskName = (i: number, authoring: Row) => {
  const title = record(authoring.assignment) && typeof authoring.assignment.title === 'string' ? authoring.assignment.title.trim() : '';
  return `Task ${i + 1}${title ? ` (${title})` : ''}`;
};

/** coverage-situation.v1: each approved task's situations, as the RL Gym's Data Studio reads a data request. */
export function dataRequests(tasks: { taskId: string; output: unknown }[]) {
  return tasks.flatMap(({ taskId, output }) => {
    const authoring = record(output) && record(output.authoring) ? output.authoring : {};
    const situations = Array.isArray(authoring.situations) ? authoring.situations.filter(record) : [];
    return situations.map((s, i) => ({
      schema_version: 'adi.forge.coverage-situation.v1', task_id: taskId, situation: i + 1,
      facts: Array.isArray(s.facts) ? s.facts : [], cases: s.cases,
    }));
  });
}

/**
 * The submission as it travels (review of PR #163, owner's rule: no free text for coverage): the SME's own words that
 * were only input to the model ("Describe a scenario", kept on each situation as its note) stay in Authoring as
 * provenance and are left out. Everything else is the submission as approved.
 */
export function exportedSubmission(output: unknown): unknown {
  if (!record(output) || !record(output.authoring) || !Array.isArray(output.authoring.situations)) return output;
  const situations = output.authoring.situations.map((x) => {
    if (!record(x)) return x;
    const { note: _note, ...kept } = x;
    return kept;
  });
  return { ...output, authoring: { ...output.authoring, situations } };
}

/**
 * I8 (owner, 13 Dec 2026): the Admin or the project's PM approves or returns a submitted Studio V4 task, and exports
 * the project for the RL Gym once its setup is confirmed for the current template version and its tasks are approved
 * (F7.2). No use-case name is written here (F7.1) and there is no coverage sign-off (F7.3). The decision is the
 * person's, recorded under their name, on the exact submitted version.
 */
export const V4_EXPORT_SCHEMA = 'adi.forge.project-export.v4';
type Audit = (i: AuditInput) => Promise<void>;
type Row = Record<string, unknown>;
const record = (v: unknown): v is Row => !!v && typeof v === 'object' && !Array.isArray(v);

/** The published V4 release a project is on, or null for any other project. */
export async function v4ReleaseOf(db: Db | Tx, project: { templateId: string; clientId: string }) {
  return publishedScreenPin(db, project.templateId, project.clientId);
}

type V4Task = {
  id: string; clientId: string; projectId: string; status: string; revision: number;
  submissions: { id: string; version: number; output: unknown; checks: unknown; submittedAt: Date }[];
  reviews: { id: string; decision: string; submissionVersion: number; contentHash: string | null; reviewerId: string; createdAt: Date }[];
};

/** The latest submission of a V4 task, when it is one I7 wrote. */
function v4Submission(t: Pick<V4Task, 'submissions'>) {
  const latest = t.submissions.at(-1);
  return latest && record(latest.output) && latest.output.kind === 'studio_v4_task' ? latest : null;
}

/** The approval that holds: the latest decision is Accept, on the latest submitted version, for its exact content. */
export function heldApproval(t: Pick<V4Task, 'status' | 'submissions' | 'reviews'>) {
  const latest = v4Submission(t);
  const last = t.reviews.at(-1);
  if (t.status !== 'ACCEPTED' || !latest || !last || last.decision !== 'ACCEPT') return null;
  return last.submissionVersion === latest.version && last.contentHash === contentHash(latest.output) ? { review: last, submission: latest } : null;
}

/** What the review page shows for a V4 task: every group as submitted, the check, the sign-off and the signed sheet. */
export async function v4ReviewView(db: Db | Tx, pin: StudioV4Release, t: V4Task) {
  const latest = v4Submission(t);
  const screen = await readScreen(db, pin, 'sme_task');
  const definition = screen.current?.definition ?? null;
  const out = (latest?.output ?? {}) as Row;
  const values = record(out.procedure) ? (out.procedure as Record<string, string>) : {};
  const template = record(pin.handoff) && record(pin.handoff.compiled) ? (pin.handoff.compiled as Row).template as Row : {};
  const items = procedureItems(template ?? {}, { rulesFromLibrary: record(out.authoring) }).map((item) => ({ id: item.id, label: item.label, value: values[item.id] ?? '' }));
  const checks = record(latest?.checks) && Array.isArray(latest.checks.problems) ? latest.checks.problems as string[] : null;
  return {
    template: { key: pin.templateKey, version: pin.version },
    scopeRecordKinds: out.scopeRecordKinds ?? null,
    version: latest?.version ?? null,
    submittedAt: latest?.submittedAt.toISOString() ?? null,
    sha256: latest ? jcsSha256(latest.output) : null,
    screen: definition ? {
      tabs: definition.tabs.map(({ id, label }) => ({ id, label })),
      fields: definition.fields.map(({ field, tab, label }) => ({ field, tab, label, value: record(out.screenEntries) ? out.screenEntries[field] ?? null : null })),
    } : null,
    procedure: items,
    // 20 Dec 2026: the new authoring tabs as submitted (rules per step, tools, rights, coverage, output, provenance).
    authoring: record(out.authoring) ? out.authoring : null,
    authoringLabels: record(out.authoring) ? await authoringLabels(db, pin, t) : null,
    // 20 Dec 2026: steps whose Setup changed after this version was written (the PM may return it to the SME).
    setupFlags: record(out.authoring) ? await setupFlags(db, { id: t.projectId, templateId: pin.templateId }, SmeAuthoring.parse(out.authoring)) : [],
    check: checks ? { problems: checks } : null,
    signOff: record(out.signOff) ? out.signOff : null,
    signedSheet: record(out.signedSheet) ? out.signedSheet : null,
    submittedOnBehalf: out.submittedOnBehalf === true,
    approved: Boolean(heldApproval(t)),
  };
}

/** Words for what the authored task stores as codes: failure choices, output parts, who, environments, facts, case kinds. */
async function authoringLabels(db: Db | Tx, pin: StudioV4Release, t: { projectId: string }) {
  const project = await db.project.findUnique({ where: { id: t.projectId }, select: { id: true, templateId: true, clientId: true } });
  const brief = project ? await projectBrief(db, project) : null;
  const lib = project ? await libraryContext(db, project.clientId, brief?.content ?? null) : { facts: [] as { id: string; label: string }[] };
  const fits = await templateFits(db, pin);
  const template = record(pin.handoff) && record(pin.handoff.compiled) && record((pin.handoff.compiled as Row).template) ? (pin.handoff.compiled as Row).template as Row : {};
  return {
    failure: Object.fromEntries(FAILURE_CHOICES.map((c) => [c.value, c.label])),
    output: Object.fromEntries(OUTPUT_PARTS.map((p) => [p.id, p.label])),
    who: Object.fromEntries(WHO_CHOICES.map((w) => [w.value, w.label])),
    environments: Object.fromEntries(fits.map((f) => [f.id, `${f.key} · version ${f.version}`])),
    facts: Object.fromEntries(lib.facts.map((f) => [f.id, f.label])),
    caseKinds: Object.fromEntries((Array.isArray(template.case_kinds) ? template.case_kinds as Row[] : []).map((k) => [String(k.name), plainWords(String(k.name))])),
  };
}

const DECISIONS = { APPROVE: 'ACCEPT', REWORK: 'REWORK' } as const;

/**
 * Approve, or Return with a reason, on the exact submitted version. The caller has already refused the task's own
 * SME (by email) and anyone who declared a conflict, and limited a PM to projects they own.
 */
export async function v4Decide(tx: Tx, actorId: string, t: V4Task, body: { decision: string; expectedVersion: number; expectedRevision: number; comments: { section: string; text: string }[]; notes?: string }, audit: Audit) {
  if (t.status !== 'SUBMITTED') throw new AppError(409, 'NOT_AWAITING_REVIEW', 'This task is not waiting for a decision.');
  if (body.decision !== 'APPROVE' && body.decision !== 'REWORK') throw badRequest('Approve the task, or Return it to the SME with your reason.');
  const latest = v4Submission(t);
  if (!latest) throw conflict('This task has no submitted version to decide on.');
  if (t.revision !== body.expectedRevision || latest.version !== body.expectedVersion) {
    throw new AppError(409, 'STALE_REVISION', 'The task or its submitted version changed. Reload before deciding.');
  }
  const reason = [...body.comments.map((c) => c.text.trim()), body.notes?.trim() ?? ''].filter(Boolean);
  if (body.decision === 'REWORK' && !reason.length) throw badRequest('Say why the task is returned.');
  const decision = DECISIONS[body.decision];
  const hash = contentHash(latest.output);
  const review = await tx.taskReview.create({ data: {
    clientId: t.clientId, taskInstanceId: t.id, reviewerId: actorId, decision, submissionVersion: latest.version,
    contentHash: hash, checklist: {}, comments: body.comments, notes: body.notes ?? null,
  } });
  const status = decision === 'ACCEPT' ? 'ACCEPTED' : 'REWORK';
  await tx.taskInstance.update({ where: { id: t.id }, data: { status, reviewerId: actorId, reviewNotes: body.notes ?? null, revision: { increment: 1 } } });
  await audit({
    entityType: 'TaskInstance', entityId: t.id, action: decision === 'ACCEPT' ? 'task.accepted' : 'task.rework_requested',
    before: { status: 'SUBMITTED' },
    after: { status, via: 'tasks_tab', studioV4: true, reviewId: review.id, version: latest.version, submissionId: latest.id, contentHash: hash },
  });
  return { status };
}

/**
 * Review of PR #163: the PM or Admin sends an approved V4 task back to its SME (for example when Setup changed on a step
 * it has rules on). A V4 task's approved record is its approved submission and that approval, which stay as they are;
 * the task goes back to its SME for a new version.
 */
export async function v4SendBack(tx: Tx, actorId: string, t: V4Task & { revision: number; slotId: string | null }, notes: string, audit: Audit) {
  const held = heldApproval(t);
  if (!held) throw new AppError(409, 'NOT_APPROVED', 'Only an approved task can be sent back for rework.');
  const text = notes.trim();
  const { count } = await tx.taskInstance.updateMany({ where: { id: t.id, status: 'ACCEPTED', revision: t.revision }, data: { status: 'REWORK', reviewStage: null, reworkCount: { increment: 1 }, revision: { increment: 1 }, reviewNotes: text, reviewerId: actorId } });
  if (!count) throw new AppError(409, 'STALE_REVISION', 'The task changed since you opened it. Reload and try again.');
  await tx.taskReview.create({ data: { clientId: t.clientId, taskInstanceId: t.id, submissionVersion: held.submission.version, reviewerId: actorId, decision: 'REWORK', checklist: {}, comments: [{ section: 'general', text, source: 'pm_send_back' }], notes: text } });
  if (t.slotId) await tx.coverageSlot.update({ where: { id: t.slotId }, data: { status: 'IN_PROGRESS' } });
  await audit({ entityType: 'TaskInstance', entityId: t.id, action: 'task.sent_back_after_approval', before: { status: 'ACCEPTED', revision: t.revision }, after: { status: 'REWORK', studioV4: true, approvedVersion: held.submission.version, approvalReviewId: held.review.id, recordKept: true, notes: text, via: 'tasks_tab' } });
  return { status: 'REWORK' as const, recordId: held.review.id, recordKept: true };
}

/** The signed judgement sheet of the task's submitted version, for the reviewer, checked against its recorded hash. */
export async function v4SignedSheet(db: Db | Tx, storage: ObjectStorage, t: V4Task & { drafting: unknown }) {
  const sheet = record(v4Submission(t)?.output) ? (v4Submission(t)!.output as Row).signedSheet as Row | null : null;
  const kept = record(t.drafting) && record(t.drafting.signedSheet) ? t.drafting.signedSheet as Row : null;
  if (!sheet || !kept || kept.sha256 !== sheet.sha256 || typeof kept.storageKey !== 'string') throw notFound('This submission has no signed sheet.');
  const bytes = await storage.get(kept.storageKey);
  const { createHash } = await import('node:crypto');
  if (createHash('sha256').update(bytes).digest('hex') !== sheet.sha256) throw new AppError(409, 'SHEET_INTEGRITY', 'The stored sheet does not match its recorded hash.');
  return { bytes, contentType: String(sheet.contentType ?? 'application/octet-stream'), fileName: String(sheet.fileName ?? 'signed-sheet') };
}

const TASK_INCLUDE = {
  submissions: { orderBy: { version: 'asc' as const } },
  reviews: { orderBy: { createdAt: 'asc' as const } },
  assignedTo: { include: { smeUser: { select: { displayName: true, contactEmail: true } } } },
};

/**
 * Export needs confirmed setup, a published library belonging to the project, and approval of every latest submission.
 */
export async function v4ExportReadiness(db: Db | Tx, actor: Actor, project: { id: string; clientId: string; templateId: string; status: string }) {
  const pin = await v4ReleaseOf(db, project);
  if (!pin) throw conflict('This project is not on a published Studio template.');
  const setup = await setupView(db, project, pin);
  const tasks = await db.taskInstance.findMany({ where: { projectId: project.id, clientId: project.clientId, taskType: EXPERT_TASK_TYPES }, include: TASK_INCLUDE, orderBy: { createdAt: 'asc' } });
  const rows = tasks.map((t) => ({ t, held: heldApproval(t) }));
  const reasons: string[] = [];
  if (['DRAFT', 'ARCHIVED', 'CANCELLED'].includes(project.status)) reasons.push('The project is not active.');
  const brief = await confirmedBrief(db, project);
  if (!brief) reasons.push(`Confirm the Project Setup brief for template version ${pin.version}.`);
  if (brief && await reopenedBrief(db, project)) reasons.push('Setup is re-opened for correction. Confirm it again before exporting.');
  const library = await db.policyLibraryExport.findFirst({
    where: { ...publishedLibrary, clientId: project.clientId, projectId: project.id },
    orderBy: { revision: 'desc' },
  });
  const libraryDocument = library ? readPublishedLibrary(library) : null;
  if (!library) reasons.push('Publish this project’s own rule library before exporting.');
  else if (!libraryDocument) reasons.push('The published rule library does not match this project or its recorded revision.');
  if (brief?.content.library && brief.content.library.projectId !== project.id) {
    reasons.push('Re-open Setup, select this project’s own rule library, and confirm Setup before exporting.');
  }
  if (brief) reasons.push(...findingMappingProblems(briefShape(pin), brief.content));
  if (!tasks.length) reasons.push('The project has no tasks.');
  const waiting = rows.filter(({ held }) => !held).length;
  if (waiting) reasons.push(`${waiting} of ${tasks.length} task${tasks.length === 1 ? ' is' : 's are'} not approved yet.`);
  // 20 Dec 2026 (review of PR #163): every rule an approved task names, at its version, must be in the library
  // revision that ships; and a task authored on an earlier Setup whose ruled steps changed waits for its SME.
  const shipped = libraryDocument && library ? shippedRules(library.bytes) : null;
  const ruleBrief = brief?.content ?? (await projectBrief(db, project))?.content;
  const { rules } = await libraryContext(db, project.clientId, ruleBrief ?? null);
  for (const [i, { t, held }] of rows.entries()) {
    const output = held ? held.submission.output : t.drafting;
    const authoring = record(output) && record(output.authoring) ? output.authoring : null;
    if (!authoring) continue;
    const name = taskName(i, authoring);
    if (held && shipped) for (const step of stepAssociations(pin, authoring)) for (const r of step.rules) {
      if (!shipped.has(`${r.rule_id}@${r.version}`)) reasons.push(`${name}: step ${step.key} (${step.name}) names ${r.rule_id} version ${r.version}, which is not in library revision ${library!.revision}. Return the task so its SME can choose again.`);
    }
    const parsed = SmeAuthoring.safeParse(authoring);
    if (parsed.success) reasons.push(...staleRuleLinks(parsed.data, rules).map((link) => `${name}: ${staleRuleText(link)}`));
    const flags = held && parsed.success ? await setupFlags(db, project, parsed.data) : [];
    if (flags.length) reasons.push(`${name}: Setup changed on ${flags.map((f) => f.step).join(', ')} after it was authored. Return the task so its SME can look at those steps and save it again.`);
  }
  // 20 Dec 2026 (owner): the fact map is picked from the template's case kinds; when none (or more than one) serves
  // them, the export still goes, without a map, and this says so.
  const factMap = libraryDocument && library ? pickFactMap(publishedFactMaps(library.factMaps), templateCaseKinds(pin.handoff), library.revision) : { map: null, notice: null };
  const notices = factMap.notice ? [factMap.notice] : [];
  return { pin, setup, brief, library, libraryDocument, rows, reasons, factMap: factMap.map, notices };
}

function readPublishedLibrary(library: { bytes: string; bytesSha256: string; projectId: string; revision: number; exportId: string }): Row | null {
  if (sha256(library.bytes) !== library.bytesSha256) return null;
  let document: unknown;
  try {
    document = JSON.parse(library.bytes);
  } catch {
    return null;
  }
  if (!record(document) || !record(document.export)) return null;
  const pin = document.export;
  return pin.project_id === library.projectId && pin.library_revision === library.revision && pin.export_id === library.exportId ? document : null;
}

/** The export body: the project, the template publication, the confirmed setup and the approved tasks, as submitted. */
export async function v4ExportBody(db: Db | Tx, ready: Awaited<ReturnType<typeof v4ExportReadiness>>, project: { id: string; name: string }, workspace: string, exportedBy: { id: string; name: string; role: string }) {
  const { pin, setup, rows, brief, library, libraryDocument } = ready;
  if (!library || !libraryDocument) throw conflict('Publish this project’s own rule library before exporting.');
  const publication = await db.studioV4Publication.findUnique({ where: { templateId: pin.templateId } });
  if (!publication) throw conflict('The template has no publication receipt.');
  const entries = Object.fromEntries(Object.entries(setup.entries).map(([id, entry]) => [id, {
    value: entry.value, by: entry.by, name: entry.name, at: entry.at, ...(entry.parts ? { parts: entry.parts } : {}),
  }]));
  return {
    schema_version: V4_EXPORT_SCHEMA,
    project_id: project.id,
    project_name: project.name,
    template: { template_id: pin.templateId, key: pin.templateKey, version: pin.version, release_id: pin.releaseId, release_digest: pin.digest },
    publication: { receipt_sha256: jcsSha256(publication.receipt) },
    // 20 Dec 2026: a project on the new Setup has no confirmed old entries; its confirmed brief is the confirmation, and
    // its revision the Setup's revision (the RL Gym refuses a changed Setup at the same revision). Older projects as before.
    setup: { revision: !setup.confirmed && brief ? brief.revision : setup.revision, declaration_sha256: setup.declaration,
      confirmed: setup.confirmed ? { by: setup.confirmed.by, at: new Date(setup.confirmed.at).toISOString(), template_version: setup.confirmed.templateVersion }
        : brief ? { by: brief.by, at: new Date(brief.at).toISOString(), template_version: pin.version } : null,
      entries_sha256: jcsSha256(entries), entries },
    // The confirmed Setup brief and its coverage situations travel for projects using the new Setup.
    ...(brief ? await (async () => {
      // 20 Dec 2026: the RL Gym's send-backs this Setup answers, and the correction's own list, both by the RL Gym's ids.
      const answered = await db.setupSendBack.findMany({ where: { projectId: project.id, status: 'ADDRESSED', addressedRevision: { lte: brief.revision } }, orderBy: { createdAt: 'asc' }, select: { id: true, sendBackId: true } });
      const gymId = new Map(answered.map((r) => [r.id, r.sendBackId]));
      const content = brief.content.correction
        ? { ...brief.content, correction: { ...brief.content.correction, sendBacks: brief.content.correction.sendBacks.map((id) => gymId.get(id) ?? id) } }
        : brief.content;
      return { setup_brief: { revision: brief.revision, confirmed: { by: brief.by, at: brief.at }, content_sha256: jcsSha256(content), content,
        addresses_send_backs: answered.map((r) => r.sendBackId) } };
    })() : {}),
    rule_library: {
      source_project_id: library.projectId, revision: library.revision, export_id: library.exportId,
      sha256: library.bytesSha256, library: libraryDocument, ...await revisionCatalogAndMap(db, library, ready.factMap),
    },
    ...(brief ? { data_requests: dataRequests(rows.map(({ t, held }) => ({ taskId: t.id, output: held!.submission.output }))) } : {}),
    // 20 Dec 2026 (agreed with the RL Gym's intake): the person who pressed Export; the RL Gym records the arrival
    // under them.
    exported_by: exportedBy,
    tasks: rows.map(({ t, held }) => ({
      task_id: t.id,
      // 20 Dec 2026 (agreed with the RL Gym's reader): the SME's library rules per template step, keyed by the step's
      // 1-based position in the template, with its name and the SME's notes. Present only for the new authoring.
      ...(record((held!.submission.output as Row).authoring) ? { steps: stepAssociations(pin, (held!.submission.output as Row).authoring as Row) } : {}),
      submission_version: held!.submission.version,
      submission_sha256: jcsSha256(exportedSubmission(held!.submission.output)),
      submission: exportedSubmission(held!.submission.output),
      approval: { review_id: held!.review.id, by: held!.review.reviewerId, at: held!.review.createdAt.toISOString() },
    })),
    workspace,
  };
}
