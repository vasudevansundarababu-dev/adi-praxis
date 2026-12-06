import { writeFileSync } from 'node:fs';
import { defaultStorage } from '../src/app';
import { jcs, jcsSha256 } from '../src/anvil/jcs';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { loadVersionText } from '../src/policy/documents';
import { libraryValueProblems } from '../src/policy/condition-values';
import { projectFactCatalog } from '../src/policy/fact-catalog';
import { buildPolicyLibrary } from '../src/policy/library-export';

/**
 * Read only: builds a project's policy library (C1) exactly as an export would, and writes it to a file for Studio's
 * dry-run validation. Nothing is stored (no export revision), nothing is sent.
 * It also checks every condition value against the fact catalog (28 Nov 2026: seven rules said "California" where the
 * cases carry "CA", and no check refused them). Any value problem is printed and the run exits 1, so it can't pass
 * silently; versions that can never be in force (a later version shadows them) are listed apart, not refused. A country
 * fact (residency, citizenship) with a value that is also a US state code is a warning (it may mean the state).
 *   tsx scripts/library-dry-run.ts <projectId> <out.json>
 */
const [projectId, out] = process.argv.slice(2);
if (!projectId || !out) throw new Error('Usage: library-dry-run.ts <projectId> <out.json>');
const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const storage = defaultStorage(config);
const p = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, clientId: true } });
const built = await buildPolicyLibrary(db, p.clientId, p.id, { loadText: (v) => loadVersionText(storage, v) });
const contentSha256 = jcsSha256(built.content);
const latest = await db.policyLibraryExport.findFirst({ where: { projectId: p.id }, orderBy: { revision: 'desc' }, select: { revision: true } });
const revision = (latest?.revision ?? 0) + 1;
const library = { ...built.content, export: { export_id: `plx-${contentSha256.slice(0, 16)}-r${revision}`, project_id: p.id, library_revision: revision, exported_at: new Date().toISOString(), exported_by: 'dry-run' } };
writeFileSync(out, jcs(library));
const kinds: Record<string, number> = {};
for (const r of built.content.rules) for (const v of r.versions as { backing?: { kind: string } }[]) kinds[v.backing?.kind ?? 'none'] = (kinds[v.backing?.kind ?? 'none'] ?? 0) + 1;
const catalog = await projectFactCatalog(db, p.id);
const values = catalog ? libraryValueProblems(built.content as never, catalog) : { problems: ['The project has no fact catalog, so the condition values can’t be checked.'], shadowedWithProblems: [], warnings: [] };
console.log(JSON.stringify({ out, schema_version: built.content.schema_version, rules: built.counts.rules, versions: built.counts.versions, backing: kinds, problems: built.problems.length, firstProblems: built.problems.slice(0, 5), valueProblems: values.problems, shadowedValueProblems: values.shadowedWithProblems, valueWarnings: values.warnings, contentSha256 }));
await db.$disconnect();
if (built.problems.length || values.problems.length) process.exit(1);
