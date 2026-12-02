import '@fastify/multipart';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { DESIGN_PARTS, SOP_ID, projectSectionsOf, readDesignSetup, sectionOf, type DesignPart, type SectionKind } from '@praxis/shared';
import { jcsSha256 } from '../anvil/jcs';
import { confirmedRegulations } from '../projects/task-context';
import type { MalwareScanner, ObjectStorage } from '../candidate/storage';
import type { Config } from '../config';
import type { Db, Tx } from '../db';
import type { Actor } from '../auth/actor';
import { AppError, badRequest, conflict, notFound } from '../lib/errors';
import { runCommand } from '../platform/command';
import { POLICY_ACCESS, isAdmin, policyProject } from '../policy/access';
import { MAX_POLICY_BYTES, readPolicyDocument } from '../policy/document-reader';
import { addDocumentVersion } from '../policy/documents';
import { environmentFamilyOf, OWN_STORE_KINDS, profileBodyProblems, projectFormV2, sectionContentProblems, setupState } from '../projects/setup';
import { moveProjectV2, moveStateV2 } from '../projects/move-v2';
import { regulationTextProblems, saveProfileVersion, saveSectionVersion } from '../projects/setup-save';
import { applyDesignImport, designProvenance, planDesignImport, publicParts, sopsTextNeeded } from '../projects/design-import';

/**
 * E-021 §3.5 steps 2–3: the setup of a project built from a v2 template (sections by kind). PM (owner) or Admin only,
 * like the policy library. Every change is a new immutable version, confirmed by a person; nothing is overwritten.
 * - GET  /projects/:id/setup                        one entry per project-level section, in the template's order, and readiness
 * - bank profiles (kind "profile"), section content (kind "inputs", "rubric" and any kind with declared fields),
 *   and the SOP library (kind "sop": documents with libraryKind "sop", approved, published with the rules).
 */
const ProjectParams = z.object({ projectId: z.string().uuid() });
const KeyParam = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(60);
const perSession = (max: number) => ({ max, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => req.cookies?.praxis_session ?? req.ip });
const role = (actor: Actor) => (isAdmin(actor) ? 'ADMIN' : 'PM');
/** An optional confirmation note (an empty POST is a valid confirmation). */
const noteOf = (body: unknown) => {
  const n = body && typeof body === 'object' ? (body as { note?: unknown }).note : undefined;
  return typeof n === 'string' && n.trim() ? n.trim().slice(0, 1000) : null;
};

/** The project's v2 form and the project-level section of a kind, or a plain-language refusal. */
async function formWith(tx: Db | Tx, project: { templateId: string }, kind: SectionKind) {
  const pf = await projectFormV2(tx, project);
  if (!pf) throw new AppError(409, 'NOT_A_SECTIONS_TEMPLATE', 'This project’s template has the fixed S1–S8 form; it has no setup sections.');
  const section = sectionOf(pf.form, kind, 'project');
  if (!section) throw new AppError(409, 'NOT_IN_TEMPLATE', `This project’s template has no ${kind} section.`);
  return { ...pf, section };
}

const SopMeta = z.object({
  sopId: z.string().trim().regex(SOP_ID, 'SOP ids are capitals, digits and hyphens (TRIAGE-01)'),
  title: z.string().trim().min(1).max(300),
  jurisdiction: z.string().trim().max(20).nullish(),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
});
const SopText = SopMeta.extend({ text: z.string().min(1).max(500_000), format: z.enum(['txt', 'md']).default('md') });
/** E-030: the design agent's setup values (the file as JSON), the bank to take from a bundle, and the parts the PM ticked. */
const DesignImportBody = z
  .object({
    file: z.record(z.string(), z.unknown()),
    bank: z.string().trim().min(1).max(60).nullish(),
    parts: z.array(z.enum(DESIGN_PARTS as unknown as [DesignPart, ...DesignPart[]])).max(DESIGN_PARTS.length).optional(),
  })
  .strict();
const designImportsOf = (tx: Db | Tx, clientId: string, projectId: string) => tx.projectDesignImport.findMany({ where: { clientId, projectId }, orderBy: { createdAt: 'desc' }, take: 100, select: { id: true, designRun: true, bank: true, fileSha256: true, summary: true, createdAt: true } });
/** D-173: a regulation's text: a new regulation document, or the next version of one (its id). */
const RegulationTextMeta = z.object({ documentId: z.string().uuid().optional(), title: z.string().trim().min(1).max(300) });
const RegulationTextBody = RegulationTextMeta.extend({ text: z.string().min(1).max(500_000), format: z.enum(['txt', 'md']).default('md') }).strict();

export const projectSetupRoutes: FastifyPluginAsyncZod<{ db: Db; config: Config; storage: ObjectStorage; scanner: MalwareScanner }> = async (app, { db, config, storage, scanner }) => {
  const maxPages = config.policy.maxPages;

  app.get('/projects/:projectId/setup', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    return setupState(db, req.actor!.clientId, p);
  });

  // ───────── Move to the newer version (E-021 §3.5, by section key and kind; PM or Admin) ─────────
  app.get('/projects/:projectId/setup/move', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const state = await moveStateV2(db, p);
    if (!state) throw new AppError(409, 'NOT_A_SECTIONS_TEMPLATE', 'This project’s template has the fixed S1–S8 form.');
    return state;
  });

  app.post('/projects/:projectId/setup/move', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams, body: z.object({ toTemplateId: z.string().uuid() }).strict() } }, async (req, reply) => {
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${p.id}::uuid FOR UPDATE`;
      const r = await moveProjectV2(tx, p, req.body.toTemplateId, actor.userId, audit);
      return { status: 200, body: { moved: true, to: r.successor, carried: r.carried, resubmitted: r.resubmitted, sentBack: r.sentBack, changes: r.changes } };
    });
    return reply;
  });

  // ───────── Bank profiles (kind "profile") ─────────
  app.get('/projects/:projectId/setup/profiles', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const { section } = await formWith(db, p, 'profile');
    const [rows, approvals, imports] = await Promise.all([
      db.projectProfile.findMany({ where: { projectId: p.id }, orderBy: [{ profileKey: 'asc' }, { version: 'desc' }] }),
      db.projectContentApproval.findMany({ where: { projectId: p.id, contentType: 'profile' } }),
      designImportsOf(db, req.actor!.clientId, p.id),
    ]);
    const fromDesign = designProvenance(imports).profiles;
    const byId = new Map(approvals.map((a) => [a.contentId, a]));
    const keys = [...new Set(rows.map((r) => r.profileKey))];
    return {
      section: { key: section.key, title: section.title, help: section.help ?? null },
      items: keys.map((key) => ({
        key,
        versions: rows
          .filter((r) => r.profileKey === key)
          .map((r) => {
            const a = byId.get(r.id);
            return { version: r.version, body: r.body, bodySha256: r.bodySha256, createdAt: r.createdAt.toISOString(), confirmed: a ? { role: a.approvedRole, at: a.approvedAt.toISOString() } : null, fromDesignRun: fromDesign.get(`${r.profileKey}@${r.version}`) ?? null };
          }),
      })),
    };
  });

  app.post(
    '/projects/:projectId/setup/profiles',
    { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams, body: z.object({ profileKey: KeyParam, body: z.unknown() }).strict() } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const p = await policyProject(tx, actor, req.params.projectId);
        await formWith(tx, p, 'profile');
        const problems = profileBodyProblems(req.body.body);
        if (problems.length) throw new AppError(422, 'PROFILE_INVALID', `The profile has problems: ${problems.slice(0, 5).join('; ')}`, { problems });
        const { row, sha, created } = await saveProfileVersion(tx, audit, { clientId: actor.clientId, projectId: p.id, actorId: actor.userId, profileKey: req.body.profileKey, body: req.body.body });
        return { status: created ? 201 : 200, body: { profileKey: row.profileKey, version: row.version, bodySha256: sha, created } };
      });
      return reply;
    },
  );

  app.post(
    '/projects/:projectId/setup/profiles/:profileKey/versions/:version/confirm',
    { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams.extend({ profileKey: KeyParam, version: z.coerce.number().int().positive() }) } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const p = await policyProject(tx, actor, req.params.projectId);
        await formWith(tx, p, 'profile');
        const row = await tx.projectProfile.findFirst({ where: { projectId: p.id, profileKey: req.params.profileKey, version: req.params.version } });
        if (!row) throw notFound('Profile version not found');
        const latest = await tx.projectProfile.findFirst({ where: { projectId: p.id, profileKey: row.profileKey }, orderBy: { version: 'desc' }, select: { version: true } });
        if (latest && latest.version !== row.version) throw conflict(`Version ${row.version} is not the newest; confirm version ${latest.version}.`);
        if (await tx.projectContentApproval.findUnique({ where: { contentType_contentId: { contentType: 'profile', contentId: row.id } } })) throw conflict(`Version ${row.version} is already confirmed.`);
        const a = await tx.projectContentApproval.create({ data: { clientId: actor.clientId, projectId: p.id, contentType: 'profile', contentId: row.id, approvedById: actor.userId, approvedRole: role(actor), note: noteOf(req.body) } });
        await audit({ entityType: 'ProjectProfile', entityId: row.id, action: 'project_profile.confirmed', after: { projectId: p.id, profileKey: row.profileKey, version: row.version, bodySha256: row.bodySha256, role: a.approvedRole } });
        return { status: 201, body: { profileKey: row.profileKey, version: row.version, confirmed: { role: a.approvedRole, at: a.approvedAt.toISOString() } } };
      });
      return reply;
    },
  );

  // ───────── Section content (inputs, rubric defaults, any kind with declared fields) ─────────
  const contentSection = async (tx: Db | Tx, project: { templateId: string }, key: string) => {
    const pf = await projectFormV2(tx, project);
    if (!pf) throw new AppError(409, 'NOT_A_SECTIONS_TEMPLATE', 'This project’s template has the fixed S1–S8 form; it has no setup sections.');
    const section = projectSectionsOf(pf.form).find((s) => s.key === key);
    if (!section) throw notFound('No such project section in this template');
    if (OWN_STORE_KINDS.includes(section.kind)) throw new AppError(409, 'OWN_SCREEN', `${section.title} has its own screen (${section.kind}).`);
    return { ...pf, section };
  };

  app.get('/projects/:projectId/setup/sections/:sectionKey', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams.extend({ sectionKey: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/) }) } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const { form, section, template } = await contentSection(db, p, req.params.sectionKey);
    const [rows, approvals, datasets, imports] = await Promise.all([
      db.projectSectionContent.findMany({ where: { projectId: p.id, sectionKey: section.key, kind: section.kind }, orderBy: { version: 'desc' } }),
      db.projectContentApproval.findMany({ where: { projectId: p.id, contentType: 'section' } }),
      section.kind === 'inputs' ? db.studioDatasetVersion.findMany({ where: { clientId: req.actor!.clientId }, orderBy: [{ alias: 'asc' }, { version: 'desc' }], select: { alias: true, version: true, sha256: true, receivedAt: true } }) : Promise.resolve([]),
      designImportsOf(db, req.actor!.clientId, p.id),
    ]);
    const byId = new Map(approvals.map((a) => [a.contentId, a]));
    const fromDesign = designProvenance(imports).sections;
    return {
      section: { key: section.key, title: section.title, kind: section.kind, help: section.help ?? null, fields: section.fields },
      declaredScale: form.declaredScale ?? null,
      datasets: datasets.map((d) => ({ alias: d.alias, version: d.version, sha256: d.sha256, receivedAt: d.receivedAt.toISOString() })),
      environmentFamily: environmentFamilyOf(template.anvilSpec),
      versions: rows.map((r) => {
        const a = byId.get(r.id);
        return { version: r.version, content: r.content, contentSha256: r.contentSha256, createdAt: r.createdAt.toISOString(), confirmed: a ? { role: a.approvedRole, at: a.approvedAt.toISOString() } : null, problems: sectionContentProblems(form, section, r.content, { environmentFamily: environmentFamilyOf(template.anvilSpec) }), fromDesignRun: fromDesign.get(`${section.key}@${r.version}`) ?? null };
      }),
    };
  });

  app.post(
    '/projects/:projectId/setup/sections/:sectionKey',
    { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams.extend({ sectionKey: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/) }), body: z.object({ content: z.unknown() }).strict() } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const p = await policyProject(tx, actor, req.params.projectId);
        const { form, section, template } = await contentSection(tx, p, req.params.sectionKey);
        const problems = [...sectionContentProblems(form, section, req.body.content, { environmentFamily: environmentFamilyOf(template.anvilSpec) }), ...(section.kind === 'regulations' ? await regulationTextProblems(tx, p.id, req.body.content) : [])];
        if (problems.length) throw new AppError(422, 'SECTION_INVALID', `${section.title} has problems: ${problems.slice(0, 5).join('; ')}`, { problems });
        const { row, sha, created } = await saveSectionVersion(tx, audit, { clientId: actor.clientId, projectId: p.id, actorId: actor.userId, section, content: req.body.content });
        return { status: created ? 201 : 200, body: { sectionKey: section.key, version: row.version, contentSha256: sha, created } };
      });
      return reply;
    },
  );

  app.post(
    '/projects/:projectId/setup/sections/:sectionKey/versions/:version/confirm',
    { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams.extend({ sectionKey: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/), version: z.coerce.number().int().positive() }) } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const p = await policyProject(tx, actor, req.params.projectId);
        const { form, section, template } = await contentSection(tx, p, req.params.sectionKey);
        const row = await tx.projectSectionContent.findFirst({ where: { projectId: p.id, sectionKey: section.key, kind: section.kind, version: req.params.version } });
        if (!row) throw notFound('Section version not found');
        const latest = await tx.projectSectionContent.findFirst({ where: { projectId: p.id, sectionKey: section.key }, orderBy: { version: 'desc' }, select: { version: true } });
        if (latest && latest.version !== row.version) throw conflict(`Version ${row.version} is not the newest; confirm version ${latest.version}.`);
        const problems = sectionContentProblems(form, section, row.content, { environmentFamily: environmentFamilyOf(template.anvilSpec) });
        if (problems.length) throw new AppError(422, 'SECTION_INVALID', `Version ${row.version} has problems: ${problems.slice(0, 5).join('; ')}`, { problems });
        if (await tx.projectContentApproval.findUnique({ where: { contentType_contentId: { contentType: 'section', contentId: row.id } } })) throw conflict(`Version ${row.version} is already confirmed.`);
        const a = await tx.projectContentApproval.create({ data: { clientId: actor.clientId, projectId: p.id, contentType: 'section', contentId: row.id, approvedById: actor.userId, approvedRole: role(actor), note: noteOf(req.body) } });
        await audit({ entityType: 'ProjectSectionContent', entityId: row.id, action: 'project_section.confirmed', after: { projectId: p.id, sectionKey: row.sectionKey, version: row.version, contentSha256: row.contentSha256, role: a.approvedRole } });
        return { status: 201, body: { sectionKey: row.sectionKey, version: row.version, confirmed: { role: a.approvedRole, at: a.approvedAt.toISOString() } } };
      });
      return reply;
    },
  );

  // ───────── Import from design (E-030; PM or Admin) ─────────
  /**
   * The design agent's setup values for this project. dryRun=1 shows what importing each part would do and saves
   * nothing; otherwise the parts the PM ticked are imported, as new versions and drafts the PM still confirms.
   */
  app.post(
    '/projects/:projectId/setup/design-import',
    { config: { access: POLICY_ACCESS, rateLimit: perSession(30) }, bodyLimit: 2_000_000, schema: { tags: ['projects'], params: ProjectParams, querystring: z.object({ dryRun: z.enum(['0', '1']).default('0') }), body: DesignImportBody } },
    async (req, reply) => {
      const read = readDesignSetup(req.body.file, req.body.bank ?? null);
      if (!read.ok) throw new AppError(422, 'DESIGN_FILE_INVALID', read.problem, { banks: read.banks });
      const { setup } = read;
      const fileSha256 = jcsSha256(req.body.file);
      const head = { designRun: setup.designRun, bank: setup.bank, banks: read.banks, fileSha256 };
      if (req.query.dryRun === '1') {
        const p = await policyProject(db, req.actor!, req.params.projectId);
        return reply.send({ ...head, parts: publicParts(await planDesignImport(db, { clientId: req.actor!.clientId, project: p, setup })) });
      }
      const chosen = [...new Set(req.body.parts ?? [])];
      if (!chosen.length) throw badRequest('Tick at least one part to import.');
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const p = await policyProject(tx, actor, req.params.projectId);
        // One import at a time per project, so two imports never add the same rule or row twice.
        await tx.$executeRaw`SELECT 1 FROM "Project" WHERE id = ${p.id}::uuid FOR UPDATE`;
        const parts = await planDesignImport(tx, { clientId: actor.clientId, project: p, setup });
        const r = await applyDesignImport({ tx, audit, clientId: actor.clientId, projectId: p.id, actorId: actor.userId, deps: { storage, scanner, maxPages } }, { setup, fileSha256, parts, chosen });
        return { status: 201, body: { ...head, importId: r.row.id, applied: r.applied, summary: r.summary } };
      });
      return reply;
    },
  );

  app.get('/projects/:projectId/setup/design-imports', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const rows = await designImportsOf(db, req.actor!.clientId, p.id);
    return { items: rows.map((r) => ({ id: r.id, designRun: r.designRun, bank: r.bank, fileSha256: r.fileSha256, createdAt: r.createdAt.toISOString(), summary: r.summary })) };
  });

  // ───────── SOP library (kind "sop": policy documents with libraryKind "sop") ─────────
  app.get('/projects/:projectId/setup/sops', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const { section } = await formWith(db, p, 'sop');
    const [docs, approvals, latestRev, imports, allIds] = await Promise.all([
      db.policyDocument.findMany({ where: { projectId: p.id, libraryKind: 'sop', archivedAt: null }, orderBy: { sopId: 'asc' }, include: { versions: { orderBy: { version: 'desc' } } } }),
      db.projectContentApproval.findMany({ where: { projectId: p.id, contentType: 'sop' } }),
      db.policyLibraryExport.findFirst({ where: { projectId: p.id }, orderBy: { revision: 'desc' }, select: { revision: true, bytes: true } }),
      designImportsOf(db, req.actor!.clientId, p.id),
      db.policyDocument.findMany({ where: { projectId: p.id, libraryKind: 'sop' }, select: { sopId: true } }),
    ]);
    const byId = new Map(approvals.map((a) => [a.contentId, a]));
    let inRev = new Map<string, number>();
    try {
      const lib = latestRev ? (JSON.parse(latestRev.bytes) as { sops?: { document_version_id: string }[] }) : null;
      inRev = new Map((lib?.sops ?? []).map((s) => [s.document_version_id, latestRev!.revision]));
    } catch {
      inRev = new Map();
    }
    return {
      section: { key: section.key, title: section.title, help: section.help ?? null },
      latestRevision: latestRev?.revision ?? null,
      // E-030: SOPs an import from design listed whose text isn't uploaded yet.
      textNeeded: sopsTextNeeded(imports, new Set(allIds.map((d) => d.sopId).filter((x): x is string => !!x))),
      items: docs.map((d) => ({
        documentId: d.id,
        sopId: d.sopId,
        title: d.title,
        jurisdiction: d.jurisdiction,
        effectiveFrom: d.effectiveFrom?.toISOString().slice(0, 10) ?? null,
        versions: d.versions.map((v) => {
          const a = byId.get(v.id);
          return { id: v.id, version: v.version, fileName: v.fileName, sha256: v.sha256, createdAt: v.createdAt.toISOString(), approved: a ? { role: a.approvedRole, at: a.approvedAt.toISOString() } : null, inRevision: inRev.get(v.id) ?? null };
        }),
      })),
    };
  });

  /** D-173: a regulation's text, as a policy document of kind "regulation" (new, or the next version of the one given). */
  const addRegulationText = async (tx: Tx, actor: Actor, audit: Parameters<typeof addDocumentVersion>[3], project: { id: string; templateId: string }, meta: z.infer<typeof RegulationTextMeta>, fileName: string, buf: Buffer, origin: 'UPLOAD' | 'MANUAL_TEXT', read: Awaited<ReturnType<typeof readPolicyDocument>>) => {
    await formWith(tx, project, 'regulations');
    const existing = meta.documentId ? await tx.policyDocument.findFirst({ where: { id: meta.documentId, projectId: project.id, libraryKind: 'regulation', archivedAt: null } }) : null;
    if (meta.documentId && !existing) throw notFound('Regulation document');
    const r = await addDocumentVersion(tx, { storage, scanner, maxPages }, { clientId: actor.clientId, projectId: project.id, actorId: actor.userId, documentId: existing?.id ?? null, meta: { title: meta.title, jurisdiction: null, effectiveFrom: null }, fileName, buf, origin, read }, audit);
    if (!existing) {
      await tx.policyDocument.update({ where: { id: r.document.id }, data: { libraryKind: 'regulation' } });
      await audit({ entityType: 'PolicyDocument', entityId: r.document.id, action: 'policy.regulation_text_created', after: { projectId: project.id, title: meta.title } });
    } else if (!r.created) await audit({ entityType: 'PolicyDocumentVersion', entityId: r.version.id, action: 'policy.regulation_text_reused', after: { documentId: r.document.id, sha256: r.version.sha256 } });
    return { status: r.created ? 201 : 200, body: { documentId: r.document.id, version: r.version.version, versionId: r.version.id, sha256: r.version.sha256, created: r.created } };
  };

  app.post('/projects/:projectId/setup/regulations', { config: { access: POLICY_ACCESS, rateLimit: perSession(30) }, schema: { tags: ['projects'], params: ProjectParams } }, async (req, reply) => {
    const file = await req.file({ limits: { fileSize: MAX_POLICY_BYTES + 1, files: 1, fields: 10 } });
    if (!file) throw badRequest('Attach the regulation’s file');
    const buf = await file.toBuffer();
    if (file.file.truncated || buf.length > MAX_POLICY_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', 'The file is larger than 10 MB.');
    const fields = Object.fromEntries(Object.entries(file.fields).map(([k, v]) => [k, (v as { value?: string } | undefined)?.value || undefined]));
    const meta = RegulationTextMeta.safeParse({ ...fields, title: fields.title || file.filename });
    if (!meta.success) throw badRequest(`Check the regulation’s details: ${meta.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const read = await readPolicyDocument(buf, file.filename, maxPages);
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      return addRegulationText(tx, actor, audit, p, meta.data, file.filename, buf, 'UPLOAD', read);
    });
    return reply;
  });

  app.post('/projects/:projectId/setup/regulations/text', { config: { access: POLICY_ACCESS, rateLimit: perSession(30) }, schema: { tags: ['projects'], params: ProjectParams, body: RegulationTextBody } }, async (req, reply) => {
    const b = req.body;
    const buf = Buffer.from(b.text, 'utf8');
    if (buf.length > MAX_POLICY_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', 'The text is larger than 10 MB.');
    const fileName = `regulation.${b.format}`;
    const read = await readPolicyDocument(buf, fileName, maxPages);
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      return addRegulationText(tx, actor, audit, p, { documentId: b.documentId, title: b.title }, fileName, buf, 'MANUAL_TEXT', read);
    });
    return reply;
  });

  /** D-173: the project's confirmed regulations (for a bank rule's "implements regulation"); none without the section. */
  app.get('/projects/:projectId/setup/regulations', { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams } }, async (req) => {
    const p = await policyProject(db, req.actor!, req.params.projectId);
    const pf = await projectFormV2(db, p);
    const regulations = pf ? await confirmedRegulations(db, req.actor!.clientId, p.id, pf.form) : [];
    return { regulations: regulations.map((g) => ({ regulationId: g.regulationId, title: g.title, jurisdiction: g.jurisdiction, version: g.version })) };
  });

  /** Creates the SOP document (or adds a version to the SOP with this id). */
  const addSop = async (tx: Tx, actor: Actor, audit: Parameters<typeof addDocumentVersion>[3], project: { id: string; templateId: string }, meta: z.infer<typeof SopMeta>, fileName: string, buf: Buffer, origin: 'UPLOAD' | 'MANUAL_TEXT', read: Awaited<ReturnType<typeof readPolicyDocument>>) => {
    await formWith(tx, project, 'sop');
    const existing = await tx.policyDocument.findFirst({ where: { projectId: project.id, sopId: meta.sopId, archivedAt: null } });
    const r = await addDocumentVersion(tx, { storage, scanner, maxPages }, { clientId: actor.clientId, projectId: project.id, actorId: actor.userId, documentId: existing?.id ?? null, meta: { title: meta.title, jurisdiction: meta.jurisdiction ?? null, effectiveFrom: meta.effectiveFrom ?? null }, fileName, buf, origin, read }, audit);
    if (!r.created) await audit({ entityType: 'PolicyDocumentVersion', entityId: r.version.id, action: 'policy.sop_version_reused', after: { sopId: meta.sopId, sha256: r.version.sha256 } });
    if (!existing) {
      await tx.policyDocument.update({ where: { id: r.document.id }, data: { libraryKind: 'sop', sopId: meta.sopId } });
      await audit({ entityType: 'PolicyDocument', entityId: r.document.id, action: 'policy.sop_created', after: { projectId: project.id, sopId: meta.sopId, title: meta.title } });
    }
    return { status: r.created ? 201 : 200, body: { documentId: r.document.id, sopId: meta.sopId, version: r.version.version, versionId: r.version.id, created: r.created } };
  };

  app.post('/projects/:projectId/setup/sops', { config: { access: POLICY_ACCESS, rateLimit: perSession(30) }, schema: { tags: ['projects'], params: ProjectParams } }, async (req, reply) => {
    const file = await req.file({ limits: { fileSize: MAX_POLICY_BYTES + 1, files: 1, fields: 10 } });
    if (!file) throw badRequest('Attach the SOP file');
    const buf = await file.toBuffer();
    if (file.file.truncated || buf.length > MAX_POLICY_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', 'The file is larger than 10 MB.');
    const fields = Object.fromEntries(Object.entries(file.fields).map(([k, v]) => [k, (v as { value?: string } | undefined)?.value || undefined]));
    const meta = SopMeta.safeParse({ ...fields, title: fields.title || file.filename });
    if (!meta.success) throw badRequest(`Check the SOP details: ${meta.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    const read = await readPolicyDocument(buf, file.filename, maxPages);
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      return addSop(tx, actor, audit, p, meta.data, file.filename, buf, 'UPLOAD', read);
    });
    return reply;
  });

  app.post('/projects/:projectId/setup/sops/text', { config: { access: POLICY_ACCESS, rateLimit: perSession(30) }, schema: { tags: ['projects'], params: ProjectParams, body: SopText } }, async (req, reply) => {
    const b = req.body;
    const buf = Buffer.from(b.text, 'utf8');
    if (buf.length > MAX_POLICY_BYTES) throw new AppError(413, 'FILE_TOO_LARGE', 'The text is larger than 10 MB.');
    const fileName = `${b.sopId}.${b.format}`;
    const read = await readPolicyDocument(buf, fileName, maxPages);
    await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
      const p = await policyProject(tx, actor, req.params.projectId);
      return addSop(tx, actor, audit, p, b, fileName, buf, 'MANUAL_TEXT', read);
    });
    return reply;
  });

  app.post(
    '/projects/:projectId/setup/sops/:documentId/versions/:versionId/approve',
    { config: { access: POLICY_ACCESS }, schema: { tags: ['projects'], params: ProjectParams.extend({ documentId: z.string().uuid(), versionId: z.string().uuid() }) } },
    async (req, reply) => {
      await runCommand(db, req, reply, async ({ tx, actor, audit }) => {
        const p = await policyProject(tx, actor, req.params.projectId);
        await formWith(tx, p, 'sop');
        const doc = await tx.policyDocument.findFirst({ where: { id: req.params.documentId, projectId: p.id, libraryKind: 'sop', archivedAt: null } });
        if (!doc) throw notFound('SOP not found');
        const v = await tx.policyDocumentVersion.findFirst({ where: { id: req.params.versionId, documentId: doc.id } });
        if (!v) throw notFound('SOP version not found');
        if (v.version !== doc.latestVersion) throw conflict(`Version ${v.version} is not the newest; review version ${doc.latestVersion}.`);
        if (await tx.projectContentApproval.findUnique({ where: { contentType_contentId: { contentType: 'sop', contentId: v.id } } })) throw conflict(`${doc.sopId} version ${v.version} is already approved.`);
        const a = await tx.projectContentApproval.create({ data: { clientId: actor.clientId, projectId: p.id, contentType: 'sop', contentId: v.id, approvedById: actor.userId, approvedRole: role(actor), note: noteOf(req.body) } });
        await audit({ entityType: 'PolicyDocumentVersion', entityId: v.id, action: 'policy.sop_approved', after: { projectId: p.id, sopId: doc.sopId, version: v.version, sha256: v.sha256, role: a.approvedRole } });
        return { status: 201, body: { sopId: doc.sopId, version: v.version, approved: { role: a.approvedRole, at: a.approvedAt.toISOString() } } };
      });
      return reply;
    },
  );
};
