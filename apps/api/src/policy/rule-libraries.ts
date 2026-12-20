import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Actor } from '../auth/actor';
import type { Db, Tx } from '../db';
import { AppError, conflict, forbidden, notFound } from '../lib/errors';
import type { AuditInput } from '../platform/audit';
import { isAdmin } from './access';

/**
 * 20 Dec 2026 (owner): a client's rule libraries, under Admin. Each library is a first-class record with a name and a
 * description; it needs no template, project or budget. Its rules, versions, documents, imports, fact catalogs and
 * published revisions are stored where a project's library always was, under the library's scope id (the `projectId`
 * column of those tables, which has no foreign key to projects). So the import, approval, exclusion and publication
 * code is the same code a project's library used, given the scope.
 *
 * - A new library's scope is its own id.
 * - A library moved out of a project (the stopgap where a common library was imported into one project) keeps that
 *   project's id as its scope: the same rules, versions, approvals and revision numbers, with nothing copied and no rule
 *   row changed. The move is one record, under the Admin's name. After it, the project's own library routes refuse
 *   changes and point to the library.
 *
 * A project's Setup names a library record and the published revision it confirmed. Nothing here names a bank, use
 * case or template.
 */
export type LibraryRecord = {
  id: string; clientId: string; name: string; description: string; scopeId: string;
  movedFromProjectId: string | null; movedFromProjectName: string | null; createdById: string; createdByName: string; createdAt: Date;
};

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** One library record of the actor's client, or 404 (no existence leak across clients). Admins and PMs read. */
export async function libraryRecord(db: Db | Tx, actor: Actor, libraryId: string): Promise<LibraryRecord> {
  const row = await db.ruleLibrary.findFirst({ where: { id: libraryId, clientId: actor.clientId } });
  if (!row) throw notFound('Rule library not found');
  return row;
}

/** The library record whose rows live under this scope (a library's own id, or the project a library moved out of). */
export async function recordForScope(db: Db | Tx, clientId: string, scopeId: string): Promise<LibraryRecord | null> {
  return db.ruleLibrary.findFirst({ where: { clientId, scopeId } });
}

/** Refuses a change to a project's own library once it has moved into a library record (409, with where to go). */
export async function refuseMovedProjectLibrary(db: Db | Tx, clientId: string, projectId: string) {
  const moved = await recordForScope(db, clientId, projectId);
  if (moved) {
    throw new AppError(409, 'LIBRARY_MOVED', `This project's rule library moved to the rule library "${moved.name}" under Admin. Change it there.`, { libraryId: moved.id, name: moved.name });
  }
}

/** Each scope's rules by the state of their latest version. */
async function stateCounts(db: Db | Tx, scopeIds: string[]) {
  if (!scopeIds.length) return new Map<string, { rules: number; approved: number; draft: number; excluded: number }>();
  const rows = await db.$queryRaw<{ scope: string; state: string; n: bigint }[]>`
    SELECT r.project_id::text AS scope, v.state::text AS state, count(*)::bigint AS n FROM "PolicyRule" r
    JOIN LATERAL (SELECT state FROM "PolicyRuleVersion" WHERE rule_id = r.id ORDER BY version DESC LIMIT 1) v ON true
    WHERE r.project_id = ANY(${scopeIds}::uuid[]) GROUP BY r.project_id, v.state`;
  const out = new Map<string, { rules: number; approved: number; draft: number; excluded: number }>();
  for (const id of scopeIds) out.set(id, { rules: 0, approved: 0, draft: 0, excluded: 0 });
  for (const r of rows) {
    const c = out.get(r.scope)!;
    const n = Number(r.n);
    c.rules += n;
    if (r.state === 'REVIEWED') c.approved += n;
    else if (r.state === 'EXCLUDED') c.excluded += n;
    else if (r.state === 'DRAFT' || r.state === 'NEEDS_DEFINITION') c.draft += n;
  }
  return out;
}

/** The projects whose Setup names a library, by the library's scope (the latest Setup revision of each project). */
async function namedBy(db: Db | Tx, clientId: string, scopeIds: string[]) {
  if (!scopeIds.length) return new Map<string, { projectId: string; name: string; revision: number | null; confirmed: boolean }[]>();
  const rows = await db.$queryRaw<{ project_id: string; name: string; scope: string; revision: number | null; confirmed: boolean }[]>`
    SELECT DISTINCT ON (b.project_id) b.project_id::text AS project_id, p.name, b.content->'library'->>'projectId' AS scope,
      (b.content->'library'->>'revision')::int AS revision, b.confirmed
    FROM "v4_project_setup_briefs" b JOIN "Project" p ON p.id = b.project_id
    WHERE p.client_id = ${clientId}::uuid ORDER BY b.project_id, b.revision DESC`;
  const out = new Map<string, { projectId: string; name: string; revision: number | null; confirmed: boolean }[]>();
  for (const r of rows) {
    if (!r.scope || !scopeIds.includes(r.scope)) continue;
    out.set(r.scope, [...(out.get(r.scope) ?? []), { projectId: r.project_id, name: r.name, revision: r.revision, confirmed: r.confirmed }]);
  }
  return out;
}

/** The library list under Admin: every record of the client with its counts, last import and published revision. */
export async function libraryList(db: Db | Tx, clientId: string) {
  const records = await db.ruleLibrary.findMany({ where: { clientId }, orderBy: { name: 'asc' } });
  const scopes = records.map((r) => r.scopeId);
  const [counts, imports, exports, named] = await Promise.all([
    stateCounts(db, scopes),
    db.policyLibraryImport.findMany({ where: { clientId, projectId: { in: scopes } }, orderBy: { createdAt: 'desc' }, select: { projectId: true, libraryId: true, rules: true, createdAt: true } }),
    db.policyLibraryExport.findMany({ where: { clientId, projectId: { in: scopes } }, orderBy: { revision: 'desc' }, select: { projectId: true, revision: true, bytesSha256: true, rules: true, createdAt: true } }),
    namedBy(db, clientId, scopes),
  ]);
  return records.map((r) => {
    const imp = imports.find((i) => i.projectId === r.scopeId);
    const revs = exports.filter((e) => e.projectId === r.scopeId);
    return {
      id: r.id, name: r.name, description: r.description, scopeId: r.scopeId,
      movedFrom: r.movedFromProjectId ? { projectId: r.movedFromProjectId, name: r.movedFromProjectName } : null,
      createdBy: r.createdByName, createdAt: r.createdAt.toISOString(),
      counts: counts.get(r.scopeId)!,
      lastImport: imp ? { fileLibraryId: imp.libraryId, rules: imp.rules, at: imp.createdAt.toISOString() } : null,
      published: revs[0] ? { revision: revs[0].revision, sha256: revs[0].bytesSha256, rules: revs[0].rules, at: revs[0].createdAt.toISOString() } : null,
      revisions: revs.map((e) => e.revision),
      namedBy: named.get(r.scopeId) ?? [],
    };
  });
}
export type LibraryListEntry = Awaited<ReturnType<typeof libraryList>>[number];

async function actorName(tx: Db | Tx, actor: Actor) {
  const user = await tx.user.findFirst({ where: { id: actor.userId, clientId: actor.clientId }, select: { name: true } });
  if (!user?.name) throw conflict('Your account needs a recorded name before you change a rule library.');
  return user.name;
}

async function assertNameFree(tx: Tx, clientId: string, name: string) {
  const taken = await tx.ruleLibrary.findFirst({ where: { clientId, name: { equals: name.trim(), mode: 'insensitive' } }, select: { id: true } });
  if (taken) throw conflict(`A rule library named "${name.trim()}" already exists.`);
}

/** Admin: a new, empty library with just a name and a description. Its scope is its own id. */
export async function createLibrary(tx: Tx, actor: Actor, input: { name: string; description: string }, audit: (a: AuditInput) => Promise<void>) {
  if (!isAdmin(actor)) throw forbidden('Only an Admin creates a rule library.');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rule-library-name:' + actor.clientId}))`;
  await assertNameFree(tx, actor.clientId, input.name);
  const id = randomUUID();
  const row = await tx.ruleLibrary.create({ data: {
    id, clientId: actor.clientId, name: input.name.trim(), description: input.description.trim(), scopeId: id,
    createdById: actor.userId, createdByName: await actorName(tx, actor),
  } });
  await audit({ entityType: 'RuleLibrary', entityId: row.id, action: 'rule_library.created', after: { name: row.name, description: row.description } });
  return row;
}

/** The projects holding an imported library of their own that has not moved yet (what the Admin can move). */
export async function movableProjects(db: Db | Tx, clientId: string) {
  const imports = await db.policyLibraryImport.findMany({ where: { clientId }, orderBy: { createdAt: 'desc' }, select: { projectId: true, libraryId: true, createdAt: true } });
  const moved = new Set((await db.ruleLibrary.findMany({ where: { clientId }, select: { scopeId: true } })).map((r) => r.scopeId));
  const latest = new Map<string, (typeof imports)[number]>();
  for (const i of imports) if (!moved.has(i.projectId) && !latest.has(i.projectId)) latest.set(i.projectId, i);
  if (!latest.size) return [];
  const [projects, counts, exports] = await Promise.all([
    db.project.findMany({ where: { clientId, id: { in: [...latest.keys()] } }, select: { id: true, name: true } }),
    stateCounts(db, [...latest.keys()]),
    db.policyLibraryExport.findMany({ where: { clientId, projectId: { in: [...latest.keys()] } }, orderBy: { revision: 'desc' }, select: { projectId: true, revision: true } }),
  ]);
  // Only real projects: a library's own scope is never offered.
  return projects.map((p) => ({
    projectId: p.id, projectName: p.name, fileLibraryId: latest.get(p.id)!.libraryId, lastImportAt: latest.get(p.id)!.createdAt.toISOString(),
    counts: counts.get(p.id)!, revision: exports.find((e) => e.projectId === p.id)?.revision ?? null,
  })).sort((a, b) => a.projectName.localeCompare(b.projectName));
}

/**
 * Admin: move a project's own imported library into a library record. The record takes the project's id as its scope,
 * so the library keeps exactly the same rules, versions, approvals and revision numbers: nothing is copied and no rule
 * row changes. Recorded under the Admin's name. The project's Setup, if it names its own library, now names the record.
 */
export async function moveProjectLibrary(tx: Tx, actor: Actor, input: { projectId: string; name: string; description: string }, audit: (a: AuditInput) => Promise<void>) {
  if (!isAdmin(actor)) throw forbidden('Only an Admin moves a rule library.');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'rule-library-name:' + actor.clientId}))`;
  // The same lock the project's import and publication take, so neither runs while the library moves.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-library-import:' + input.projectId}))`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'policy-library:' + input.projectId}))`;
  const project = await tx.project.findFirst({ where: { id: input.projectId, clientId: actor.clientId }, select: { id: true, name: true } });
  if (!project) throw notFound('Project not found');
  const already = await recordForScope(tx, actor.clientId, project.id);
  if (already) throw conflict(`This project's library already moved to "${already.name}".`);
  const [imports, rules, exports] = await Promise.all([
    tx.policyLibraryImport.count({ where: { clientId: actor.clientId, projectId: project.id } }),
    tx.policyRule.count({ where: { clientId: actor.clientId, projectId: project.id } }),
    tx.policyLibraryExport.findMany({ where: { clientId: actor.clientId, projectId: project.id }, orderBy: { revision: 'asc' }, select: { revision: true, bytesSha256: true } }),
  ]);
  if (!imports) throw new AppError(422, 'NO_IMPORTED_LIBRARY', `${project.name} holds no imported rule library to move.`);
  await assertNameFree(tx, actor.clientId, input.name);
  const row = await tx.ruleLibrary.create({ data: {
    clientId: actor.clientId, name: input.name.trim(), description: input.description.trim(), scopeId: project.id,
    movedFromProjectId: project.id, movedFromProjectName: project.name, createdById: actor.userId, createdByName: await actorName(tx, actor),
  } });
  await audit({ entityType: 'RuleLibrary', entityId: row.id, action: 'rule_library.moved_from_project', after: {
    name: row.name, description: row.description, projectId: project.id, projectName: project.name, rules, imports,
    revisions: exports.map((e) => ({ revision: e.revision, sha256: e.bytesSha256 })),
  } });
  return { library: row, rules, imports, revisions: exports.map((e) => e.revision), summary: `${plural(rules, 'rule')} and ${plural(exports.length, 'published revision')} now belong to "${row.name}".` };
}

/** The rule versions a published revision ships, as "rule_id@version". */
export function revisionRuleSet(bytes: string): Set<string> {
  const lib = JSON.parse(bytes) as { rules?: { rule_id?: unknown; versions?: { version?: unknown }[] }[] };
  return new Set((lib.rules ?? []).flatMap((r) => (r.versions ?? []).map((v) => `${String(r.rule_id)}@${Number(v.version)}`)));
}

/** The published revision a project's Setup names: that revision when it names one, else the latest (older Setups). */
export async function namedRevision(db: Db | Tx, clientId: string, library: { projectId: string; revision?: number | undefined }) {
  return db.policyLibraryExport.findFirst({
    where: { clientId, projectId: library.projectId, ...(library.revision ? { revision: library.revision } : {}) },
    orderBy: { revision: 'desc' },
  });
}

/**
 * Registered inside a project's policy route plugins: once a project's library has moved into a library record, every
 * change through the project's own policy routes is refused (409) and points to the library. Reads still work.
 */
export function refuseWritesToMovedLibraries(app: FastifyInstance, db: Db) {
  app.addHook('preHandler', async (req) => {
    if (req.method === 'GET' || req.method === 'HEAD' || !req.actor) return;
    const projectId = (req.params as { projectId?: unknown } | undefined)?.projectId;
    if (typeof projectId !== 'string' || !/^[0-9a-f-]{36}$/i.test(projectId)) return;
    await refuseMovedProjectLibrary(db, req.actor.clientId, projectId);
  });
}
