import { defaultStorage } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { loadVersionText } from '../src/policy/documents';
import { projectRuleCheck } from '../src/policy/project-rule-check';

/**
 * E-012 §3.4: the rule check over one project, read only (any database; nothing is written, no AI). Prints the counts
 * and the lists the PM sees on the Review rules tab.
 *   pnpm --filter @praxis/api exec tsx scripts/rule-check-report.ts <projectId> [--full]
 */
const [projectId, full] = process.argv.slice(2);
if (!projectId) throw new Error('usage: rule-check-report.ts <projectId> [--full]');
const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const storage = defaultStorage(config);
const p = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, clientId: true } });
const r = await projectRuleCheck(db, p.clientId, p.id, (v) => loadVersionText(storage, v));
const byCode = (xs: { code: string }[]) => Object.fromEntries([...new Set(xs.map((x) => x.code))].map((c) => [c, xs.filter((x) => x.code === c).length]));
console.log(JSON.stringify({ package: r.package, checked: r.checked, willFix: r.willFix.length, pm: r.pm.length, pmByCode: byCode(r.pm), questions: r.questions.length, questionsByCode: byCode(r.questions), ...(full ? { lists: { willFix: r.willFix, pm: r.pm, questions: r.questions } } : {}) }, null, 2));
await db.$disconnect();
