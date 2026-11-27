import { defaultStorage } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { writeAudit } from '../src/platform/audit';
import { loadVersionText } from '../src/policy/documents';
import { buildPolicyLibrary } from '../src/policy/library-export';
import { boundProcess, prepareRule, projectDocs, PREPARE_ACTOR } from '../src/policy/prepare';
import { reviewQueue, ruleQueueFlags, simpleReviewList } from '../src/policy/review-queue';
import { currentVersions, markReviewed, setApplied } from '../src/policy/rules';

/**
 * Owner, 27 Nov 2026: before the expert decides, the system fills in what it can on every draft (the document's own
 * words, "always applies", library defaults from the document). No AI, no cost. Never approves or excludes on a live
 * database.
 *   --apply <projectId>                 prepare every draft (one system edit per rule, audited)
 *   --check <projectId> [--simulate]    scratch or e2e databases only: prepare, then report how each draft reaches
 *                                       "Ready to approve" on the one-rule screen; --simulate also approves the rules
 *                                       named with --walk in one click, runs Confirm all ready and builds the C1 export
 *   --walk KEY,KEY,…                    the rules to walk (with --check)
 *   --count <projectId>                 read only, any database: how each draft reaches "Ready to approve" now
 */
const args = process.argv.slice(2);
const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const storage = defaultStorage(config);
const loadText = (v: { textStorageKey: string }) => loadVersionText(storage, v);
const dbName = new URL(config.DATABASE_URL).pathname.slice(1);
const projectId = args[1]!;
const p = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { id: true, clientId: true, template: { select: { anvilSpec: true } } } });
const sysAudit = (tx: Parameters<typeof writeAudit>[0]) => (a: Parameters<typeof writeAudit>[2]) => writeAudit(tx, { clientId: p.clientId, actorType: 'SYSTEM', actorId: null, requestId: 'prepare-pass' }, a);

async function prepareAll() {
  const docs = await projectDocs(db, p.id, loadText);
  const process_ = boundProcess(p.template?.anvilSpec ?? null);
  const drafts = (await currentVersions(db, p.clientId, p.id)).filter((i) => i.version.state === 'DRAFT' || i.version.state === 'NEEDS_DEFINITION');
  const tally = new Map<string, number>();
  let changed = 0;
  for (const d of drafts) {
    const r = await db.$transaction((tx) => prepareRule(tx, { loadText, docs, process: process_ }, { clientId: p.clientId, projectId: p.id, ruleId: d.rule.id }, sysAudit(tx)), { timeout: 60_000 }).catch((e: Error) => ({ changed: false, changes: [`refused: ${e.message.slice(0, 160)}`], contentHash: null }));
    if (r.changed) changed++;
    for (const c of r.changes) tally.set(c.replace(/^quote \d+/, 'quote n').replace(/: .*\(from the document\)$/, ' (from the document)'), (tally.get(c.replace(/^quote \d+/, 'quote n').replace(/: .*\(from the document\)$/, ' (from the document)')) ?? 0) + 1);
  }
  return { drafts: drafts.length, changed, changes: Object.fromEntries([...tally].sort((a, b) => b[1] - a[1])) };
}

/** The clicks on the one-rule screen to reach "Ready to approve", and what is left that can't be done there. */
function clicksFor(flags: { code: string; message: string }[]) {
  let clicks = 0;
  const steps: string[] = [];
  const blockers: string[] = [];
  const msgs = flags.flatMap((f) => (f.code === 'not_ready' ? f.message.split(/(?<=\.)\s+(?=[A-Z“"])/).map((m) => ({ code: 'not_ready', message: m })) : [f]));
  let dateCounted = false;
  for (const f of msgs) {
    const m = f.message;
    if (f.code === 'not_ready') {
      if (/^Quote \d+/.test(m)) { clicks += 1; steps.push('remove a quote not in the document'); }
      else if (/^Choose whether/.test(m)) { clicks += 1; steps.push('choose the type'); }
      else if (/^Add the requirement/.test(m)) { clicks += 2; steps.push('write the requirement'); }
      else if (/^Define where/.test(m)) { clicks += 1; steps.push('it applies everywhere'); }
      else if (/^Set the effective scope/.test(m)) { if (!dateCounted) { clicks += 2; steps.push('the in-force date'); dateCounted = true; } }
      else if (m.trim()) blockers.push(m);
    } else if (f.code === 'open_question' || f.code === 'needs_review' || f.code === 'outside_scope') { clicks += 2; steps.push('answer its question'); }
    else if (f.code === 'library_incomplete') {
      const n = (/Missing for the policy library: ([^.]+)\./.exec(m)?.[1] ?? '').split(/,\s*/).filter(Boolean).length + (/not a country|not an ISO|isn't a/.test(m) ? 1 : 0);
      clicks += 2 * Math.max(n, 1);
      steps.push(`library: ${(/Missing for the policy library: ([^.]+)\./.exec(m)?.[1] ?? m).trim()}`);
    } else if (f.code === 'no_effective_date') { if (!dateCounted) { clicks += 2; steps.push('the in-force date'); dateCounted = true; } }
    else if (f.code === 'condition_not_set') { clicks += 1; steps.push('it always applies'); }
    else if (f.code === 'condition_invalid') { clicks += 3; steps.push('when it applies (a fact and a value)'); }
    else if (f.code === 'change_missing') { clicks += 3; steps.push('how it changes the version before'); }
    else blockers.push(`${f.code}: ${m}`);
  }
  return { clicks: clicks + 1, steps, blockers };
}

/** Read only: the paths to "Ready to approve" for the drafts as they are now. */
async function count() {
  const list = (await simpleReviewList(db, p.clientId, p.id)).filter((i) => i.group === 'decide' || i.group === 'exclude');
  const out = { drafts: list.length, oneClick: 0, answerFirst: 0, otherInline: 0, other: [] as { ruleKey: string; steps: string[]; blockers: string[] }[] };
  for (const it of list) {
    const c = clicksFor(await ruleQueueFlags(db, p.clientId, p.id, it.ruleId));
    if (!c.steps.length && !c.blockers.length) out.oneClick++;
    else if (c.steps.includes('answer its question')) out.answerFirst++;
    else out.otherInline++;
    if (c.blockers.length || (c.steps.length && !c.steps.includes('answer its question'))) out.other.push({ ruleKey: it.ruleKey, steps: c.steps, blockers: c.blockers });
  }
  console.log(JSON.stringify({ db: dbName, ...out }, null, 2));
}

async function check(walk: string[], simulate: boolean) {
  if (!/scratch|e2e/.test(dbName)) throw new Error(`--check writes: scratch or e2e databases only (this is ${dbName}).`);
  const before = await currentVersions(db, p.clientId, p.id);
  const warnBefore = new Map(before.filter((i) => i.version.state === 'DRAFT' && i.version.citations.some((c) => c.resolution !== 'RESOLVED')).map((i) => [i.rule.ruleKey, i.version.citations.filter((c) => c.resolution !== 'RESOLVED').length]));
  // R-ACCENT-AND-TRANSLITERATION-ACCEPTANCE's state: shown as "always applies" while unquoted "when" words remain.
  const accent = before.filter((i) => {
    if (i.version.state !== 'DRAFT' && i.version.state !== 'NEEDS_DEFINITION') return false;
    const b = i.version.body as { condition?: unknown; applicability?: { conditionText?: string | null } };
    return b.condition === null && !!b.applicability?.conditionText && !i.version.citations.some((c) => c.resolution === 'RESOLVED' && c.fieldPath.startsWith('applicability'));
  }).map((i) => i.rule.ruleKey);
  const prepared = await prepareAll();
  const list = await simpleReviewList(db, p.clientId, p.id);
  const drafts = list.filter((i) => i.group === 'decide' || i.group === 'exclude');
  const paths = { correct_as_is: 0, correct_after_fixes: 0, answer_then_correct: 0, exclude_ai_suggests: 0, cannot: 0 };
  const clickHist: Record<string, number> = {};
  const cannot: { ruleKey: string; why: string[] }[] = [];
  const over2: { ruleKey: string; clicks: number; steps: string[] }[] = [];
  const rows = new Map<string, { group: string; clicks: number; steps: string[]; blockers: string[] }>();
  for (const it of drafts) {
    const flags = await ruleQueueFlags(db, p.clientId, p.id, it.ruleId);
    const c = clicksFor(flags);
    rows.set(it.ruleKey, { group: it.group, ...c });
    if (it.group === 'exclude') { paths.exclude_ai_suggests++; continue; }
    if (c.blockers.length) { paths.cannot++; cannot.push({ ruleKey: it.ruleKey, why: c.blockers }); continue; }
    if (c.steps.includes('answer its question')) paths.answer_then_correct++;
    else if (c.steps.length) paths.correct_after_fixes++;
    else paths.correct_as_is++;
    clickHist[String(c.clicks)] = (clickHist[String(c.clicks)] ?? 0) + 1;
    if (c.clicks > 2) over2.push({ ruleKey: it.ruleKey, clicks: c.clicks, steps: c.steps });
  }
  const all = await currentVersions(db, p.clientId, p.id);
  const walked = walk.map((key) => {
    const i = all.find((x) => x.rule.ruleKey === key);
    const r = rows.get(key);
    return { ruleKey: key, state: i?.version.state ?? 'not found', quotes: i ? `${i.version.citations.filter((c) => c.resolution === 'RESOLVED').length} found / ${i.version.citations.length}` : '', ...(r ? { path: r.group === 'exclude' ? 'exclude (AI suggests)' : r.blockers.length ? 'cannot' : 'correct', clicks: r.group === 'exclude' ? 2 : r.clicks, steps: r.steps, blockers: r.blockers } : {}) };
  });
  const california = [...warnBefore.keys()].map((key) => {
    const i = all.find((x) => x.rule.ruleKey === key)!;
    const r = rows.get(key);
    return { ruleKey: key, warnBefore: warnBefore.get(key), warnAfter: i.version.citations.filter((c) => c.resolution !== 'RESOLVED').length, clicks: r ? (r.group === 'exclude' ? 2 : r.clicks) : null, steps: r?.steps ?? [], group: r?.group ?? i.version.state };
  });
  const out: Record<string, unknown> = { db: dbName, accentState: { count: accent.length, rules: accent }, prepared, drafts: drafts.length, paths, clicks: clickHist, cannot, moreThanTwoClicks: over2, walked, quotesNotFoundBefore: california };
  if (simulate) {
    const actor = await db.user.findFirstOrThrow({ where: { clientId: p.clientId, roles: { hasSome: ['PM'] } }, select: { id: true, name: true } });
    const audit = (tx: Parameters<typeof writeAudit>[0]) => (a: Parameters<typeof writeAudit>[2]) => writeAudit(tx, { clientId: p.clientId, actorType: 'USER', actorId: actor.id, requestId: 'final-check' }, a);
    const oneClick: Record<string, string> = {};
    for (const key of walk) {
      const i = (await currentVersions(db, p.clientId, p.id)).find((x) => x.rule.ruleKey === key);
      if (!i || (i.version.state !== 'DRAFT' && i.version.state !== 'NEEDS_DEFINITION')) { oneClick[key] = i?.version.state ?? 'not found'; continue; }
      const flags = await ruleQueueFlags(db, p.clientId, p.id, i.rule.id);
      if (flags.length) { oneClick[key] = `not one click: ${flags.map((f) => f.code).join(', ')}`; continue; }
      await db.$transaction((tx) => markReviewed(tx, { clientId: p.clientId, projectId: p.id, ruleVersionId: i.version.id, actorId: actor.id, expectedContentHash: i.version.contentHash }, audit(tx)));
      oneClick[key] = 'approved in one click';
    }
    const queue = await reviewQueue(db, p.clientId, p.id);
    const ready = queue.filter((q) => !q.flags.length);
    await db.$transaction(async (tx) => { for (const q of ready) await setApplied(tx, { clientId: p.clientId, projectId: p.id, ruleId: q.ruleId, actorId: actor.id, roles: ['PM'], applied: true, expectedContentHash: q.contentHash }, audit(tx)); }, { timeout: 120_000 });
    const lib = await buildPolicyLibrary(db, p.clientId, p.id, { loadText });
    const basis: Record<string, Record<string, number>> = {};
    let withBacking = 0, versions = 0;
    for (const r of lib.content.rules) for (const v of r.versions) {
      versions++;
      if (v.backing) withBacking++;
      for (const [line, b] of Object.entries(v.backing ?? {})) { basis[line] ??= {}; basis[line][(b as { basis: string }).basis] = (basis[line][(b as { basis: string }).basis] ?? 0) + 1; }
    }
    out.simulate = { actor: actor.name, oneClick, confirmAllReady: ready.length, export: { rules: lib.counts.rules, versions, withBacking, problems: lib.problems.length, firstProblems: lib.problems.slice(0, 8), basisByLine: basis } };
  }
  console.log(JSON.stringify(out, null, 2));
}

if (args[0] === '--apply') console.log(JSON.stringify({ db: dbName, actor: PREPARE_ACTOR, ...(await prepareAll()) }, null, 2));
else if (args[0] === '--count') await count();
else if (args[0] === '--check') await check((flag('--walk') ?? '').split(',').filter(Boolean), args.includes('--simulate'));
else throw new Error('Usage: --apply <projectId> | --check <projectId> [--simulate] [--walk KEY,…]');
await db.$disconnect();
