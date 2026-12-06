import { readFileSync, writeFileSync } from 'node:fs';
import { PolicyRuleBody } from '@praxis/shared';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { answerCostUsd } from '../src/policy/answers';
import { EXCLUSION_BATCH, EXCLUSION_PROMPT_VERSION, runExclusionPass, StubExclusionSuggester, VertexExclusionSuggester, type ExclusionVerdict } from '../src/policy/exclusion';
import { policyAiModel } from '../src/policy/rule-assistant';
import { currentVersions } from '../src/policy/rules';
import { storeSuggestion } from '../src/policy/suggestions';

/**
 * The AI exclusion-suggestion pass (owner, 27 Nov 2026). Never excludes anything: it only stores suggestions.
 *   --estimate <projectId>                     no model call: counts the drafts and estimates the cost
 *   --dry-run <projectId> --out <file> [--compare <list.md>]   LIVE=1 required: asks the model, writes NOTHING to the
 *                                              database; saves the verdicts and the cost to <file>; compares with a list
 *   --apply-from <file> <projectId>            stores the saved verdicts as suggestions, with no new model call
 *   --stub <projectId>                         the deterministic stand-in (tests only), stored
 */
const args = process.argv.slice(2);
const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const ACTOR = 'system:exclusion-pass';
const model = policyAiModel(config);

async function project(id: string) {
  return db.project.findUniqueOrThrow({ where: { id }, select: { id: true, clientId: true } });
}

if (args[0] === '--estimate') {
  const p = await project(args[1]!);
  const all = await currentVersions(db, p.clientId, p.id);
  const drafts = all.filter((i) => i.version.state === 'DRAFT' || i.version.state === 'NEEDS_DEFINITION');
  // Per call: instructions (~700 tokens) + every rule's key/title/state (~18 tokens each) + 15 rules in full (~170 each).
  const calls = Math.ceil(drafts.length / EXCLUSION_BATCH);
  const input = calls * (700 + all.length * 18 + EXCLUSION_BATCH * 170);
  const output = calls * (EXCLUSION_BATCH * 70 + 1500); // the answers plus low thinking
  const usd = answerCostUsd(model, input, output, config.POLICY_AI_PRICE_USD_PER_MTOK);
  console.log(JSON.stringify({ model, drafts: drafts.length, rules: all.length, calls, inputTokens: input, outputTokens: output, estimatedUsd: Math.round(usd * 10000) / 10000, perRuleUsd: Math.round((usd / Math.max(1, drafts.length)) * 1e6) / 1e6 }, null, 2));
} else if (args[0] === '--dry-run') {
  if (process.env.LIVE !== '1') throw new Error('A dry run asks the live model: set LIVE=1 (only with the owner’s approved budget).');
  const p = await project(args[1]!);
  const suggester = new VertexExclusionSuggester(model, { projectId: config.VERTEX_PROJECT_ID, location: config.VERTEX_LOCATION });
  const r = await runExclusionPass(db, { clientId: p.clientId, projectId: p.id, suggester, actorId: ACTOR, write: false, stopUsd: Number(flag('--stop-usd') ?? '0.5'), priceOverride: config.POLICY_AI_PRICE_USD_PER_MTOK });
  const out = flag('--out')!;
  writeFileSync(out, JSON.stringify({ projectId: p.id, model: suggester.model, promptVersion: EXCLUSION_PROMPT_VERSION, at: new Date().toISOString(), ...r }, null, 2));
  const exclude = r.verdicts.filter((v) => v.verdict === 'exclude');
  const summary: Record<string, unknown> = { asked: r.asked, calls: r.calls, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd, suggestExclude: exclude.length };
  const list = flag('--compare');
  if (list) {
    const agreed = new Set([...readFileSync(list, 'utf8').matchAll(/\bR-[A-Z0-9-]+\b/g)].map((m) => m[0]).filter((k) => !/^R-$/.test(k)));
    const ai = new Set(exclude.map((v) => v.ruleKey));
    const asked = new Set(r.verdicts.map((v) => v.ruleKey));
    summary.compare = {
      agreedInList: agreed.size,
      agreedAndAsked: [...agreed].filter((k) => asked.has(k)).length,
      matches: [...agreed].filter((k) => ai.has(k)).sort(),
      misses: [...agreed].filter((k) => asked.has(k) && !ai.has(k)).sort(),
      extras: [...ai].filter((k) => !agreed.has(k)).sort(),
    };
  }
  console.log(JSON.stringify(summary, null, 2));
} else if (args[0] === '--apply-from') {
  const saved = JSON.parse(readFileSync(args[1]!, 'utf8')) as { projectId: string; model: string; verdicts: ExclusionVerdict[] };
  const p = await project(args[2] ?? saved.projectId);
  const all = await currentVersions(db, p.clientId, p.id);
  let stored = 0;
  let skipped = 0;
  for (const v of saved.verdicts) {
    const d = all.find((i) => i.rule.ruleKey === v.ruleKey && (i.version.state === 'DRAFT' || i.version.state === 'NEEDS_DEFINITION'));
    if (!d) { skipped++; continue; }
    PolicyRuleBody.parse(d.version.body);
    await storeSuggestion(db, { clientId: p.clientId, projectId: p.id, ruleId: d.rule.id, ruleVersionId: d.version.id, contentHash: d.version.contentHash, source: 'exclusion', model: saved.model, promptVersion: EXCLUSION_PROMPT_VERSION, content: { ...v }, problems: [], createdById: ACTOR });
    stored++;
  }
  console.log(JSON.stringify({ stored, skipped }));
} else if (args[0] === '--stub') {
  const p = await project(args[1]!);
  const r = await runExclusionPass(db, { clientId: p.clientId, projectId: p.id, suggester: new StubExclusionSuggester(), actorId: ACTOR, write: true, stopUsd: 1 });
  console.log(JSON.stringify({ asked: r.asked, exclude: r.verdicts.filter((v) => v.verdict === 'exclude').map((v) => v.ruleKey) }));
} else {
  console.log('Usage: --estimate <projectId> | --dry-run <projectId> --out <file> [--compare <list.md>] [--stop-usd 0.5] | --apply-from <file> [projectId] | --stub <projectId>');
}
await db.$disconnect();
// Exit even if a client library left a handle open (a test fixture must never hang the run).
process.stdout.write("", () => process.exit(0));
