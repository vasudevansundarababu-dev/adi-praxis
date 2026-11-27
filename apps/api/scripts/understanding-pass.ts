import { readFileSync, writeFileSync } from 'node:fs';
import { defaultStorage } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { answerCostUsd } from '../src/policy/answers';
import { loadVersionText } from '../src/policy/documents';
import { currentVersions } from '../src/policy/rules';
import { policyAiModel } from '../src/policy/rule-assistant';
import { applyUnderstandings, runUnderstandingPass, StubUnderstandingSuggester, UNDERSTANDING_BATCH, VertexUnderstandingSuggester, type Understanding } from '../src/policy/understanding';

/**
 * "What the AI understood" pass for the one-rule review screen (owner, 27 Nov 2026). Never approves or excludes.
 *   --estimate <projectId>                    no model call: the cost for the drafts that belong
 *   --dry-run <projectId> --out <file>        LIVE=1: asks the model, stores NOTHING; saves the result and the cost
 *   --apply-from <file>                       no model call: adds verified quotes (and "always applies" where the rule
 *                                             has no condition) as one ordinary edit per rule, stores the understanding
 *                                             and its open questions
 *   --stub <projectId>                        the test stand-in, run and applied (test projects only)
 */
const args = process.argv.slice(2);
const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const storage = defaultStorage(config);
const ACTOR = 'system:understanding-pass';
const REASON = 'One-rule review screen: the AI’s verified source words (owner, 27 Nov)';
const model = policyAiModel(config);
const project = (id: string) => db.project.findUniqueOrThrow({ where: { id }, select: { id: true, clientId: true } });

if (args[0] === '--estimate') {
  const p = await project(args[1]!);
  const all = await currentVersions(db, p.clientId, p.id);
  const drafts = all.filter((i) => i.version.state === 'DRAFT' || i.version.state === 'NEEDS_DEFINITION');
  const ex = await db.policyRuleSuggestion.findMany({ where: { projectId: p.id, source: 'exclusion', ruleVersionId: { in: drafts.map((d) => d.version.id) } } });
  const belong = drafts.filter((d) => !ex.some((s) => s.ruleVersionId === d.version.id && s.contentHash === d.version.contentHash && (s.content as { verdict?: string }).verdict === 'exclude'));
  const groups = new Map<string, { n: number; tokens: number }>();
  for (const d of belong) {
    const c = d.version.citations[0];
    if (!c) continue;
    const g = groups.get(c.documentVersionId) ?? { n: 0, tokens: Math.ceil((await loadVersionText(storage, c.documentVersion)).text.length / 4) };
    g.n++;
    groups.set(c.documentVersionId, g);
  }
  let input = 0, output = 0, calls = 0;
  for (const g of groups.values()) {
    const k = Math.ceil(g.n / UNDERSTANDING_BATCH);
    calls += k;
    input += k * (g.tokens + 800) + g.n * 160;
    output += g.n * 420 + k * 2000; // the lines, spans and questions, plus low thinking
  }
  const usd = answerCostUsd(model, input, output, config.POLICY_AI_PRICE_USD_PER_MTOK);
  console.log(JSON.stringify({ model, belong: belong.length, withSource: [...groups.values()].reduce((s, g) => s + g.n, 0), documents: groups.size, calls, inputTokens: input, outputTokens: output, estimatedUsd: Math.round(usd * 10000) / 10000 }, null, 2));
} else if (args[0] === '--dry-run') {
  if (process.env.LIVE !== '1') throw new Error('A dry run asks the live model: set LIVE=1 (only with the owner’s approved budget).');
  const p = await project(args[1]!);
  const suggester = new VertexUnderstandingSuggester(model, { projectId: config.VERTEX_PROJECT_ID, location: config.VERTEX_LOCATION });
  const r = await runUnderstandingPass(db, { clientId: p.clientId, projectId: p.id, storage, suggester, actorId: ACTOR, write: false, stopUsd: Number(flag('--stop-usd') ?? '0.5'), priceOverride: config.POLICY_AI_PRICE_USD_PER_MTOK });
  writeFileSync(flag('--out')!, JSON.stringify({ projectId: p.id, clientId: p.clientId, model: suggester.model, at: new Date().toISOString(), ...r }, null, 2));
  const spans = r.results.flatMap((x) => x.spans);
  console.log(JSON.stringify({ asked: r.asked, answered: r.results.length, calls: r.calls, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd, spans: spans.length, spansFound: spans.filter((s) => s.found).length, always: r.results.filter((x) => x.always).length, withQuestions: r.results.filter((x) => x.questions.length).length }, null, 2));
} else if (args[0] === '--apply-from') {
  const saved = JSON.parse(readFileSync(args[1]!, 'utf8')) as { projectId: string; clientId: string; model: string; results: (Understanding & { documentVersionId: string })[] };
  console.log(JSON.stringify(await applyUnderstandings(db, { clientId: saved.clientId, projectId: saved.projectId, storage, model: saved.model, items: saved.results, actorId: ACTOR, reason: REASON })));
} else if (args[0] === '--stub') {
  const p = await project(args[1]!);
  const r = await runUnderstandingPass(db, { clientId: p.clientId, projectId: p.id, storage, suggester: new StubUnderstandingSuggester(), actorId: ACTOR, write: false, stopUsd: 1 });
  console.log(JSON.stringify(await applyUnderstandings(db, { clientId: p.clientId, projectId: p.id, storage, model: 'stub-understanding-1', items: r.results, actorId: ACTOR, reason: REASON })));
} else {
  console.log('Usage: --estimate <projectId> | --dry-run <projectId> --out <file> [--stop-usd 0.5] | --apply-from <file> | --stub <projectId>');
}
await db.$disconnect();
// Exit even if a client library left a handle open (a test fixture must never hang the run).
process.stdout.write("", () => process.exit(0));
