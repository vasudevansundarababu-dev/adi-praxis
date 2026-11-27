import { writeFileSync } from 'node:fs';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { approvedTaskExport } from '../src/anvil/approved-task-export';

/**
 * Read only: builds one approved task revision's approved-task-export.v1 exactly as the route serves it, and writes it
 * to a file (for Studio's dry-run). Nothing is stored or sent.
 *   tsx scripts/task-export-dry-run.ts <taskId> <revision> <out.json>
 */
const [taskId, rev, out] = process.argv.slice(2);
if (!taskId || !rev || !out) throw new Error('Usage: task-export-dry-run.ts <taskId> <revision> <out.json>');
const db = createDb(loadConfig().DATABASE_URL);
const t = await db.taskInstance.findUniqueOrThrow({ where: { id: taskId }, select: { clientId: true } });
const body = await approvedTaskExport(db, t.clientId, taskId, Number(rev));
if (!body) throw new Error('No approved revision with that number.');
writeFileSync(out, JSON.stringify(body, null, 1));
console.log(JSON.stringify({ out, project_id: body.project_id, task: body.task, template: body.template, clauses: Array.isArray(body.policy_clauses) ? body.policy_clauses.length : 0, snapshots: (body.policy_snapshot_refs as unknown[]).length, package_sha256: body.package_sha256 }));
await db.$disconnect();
