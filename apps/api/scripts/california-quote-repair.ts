import { defaultStorage } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { loadVersionText } from '../src/policy/documents';
import { resolveCitation } from '../src/policy/extraction/normalise';

/**
 * Owner, 27 Nov 2026: 42 rule versions from California-Bank-KYC-Onboarding-Rules.pdf have quotes that are a path
 * ("rules.26.requirement") instead of words: LlamaExtract's citation "matching text" was a field path and the adapter
 * stored it. DRY RUN (read-only): for each such quote, the words the extraction gave for that field (the rule's
 * sourceQuote first for a requirement, then the field itself), checked word for word against the document version.
 * Prints the before → after per quote and how many resolve. Writes nothing.
 */
const PROJECT = process.argv[2] ?? '605fed3e-57d5-46b4-914f-0ba58d8cf91f';
const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const storage = defaultStorage(config);
const PATH = /^rules\.(\d+)\.([A-Za-z]+)$/;

const cites = await db.policyCitation.findMany({
  where: { quote: { startsWith: 'rules.' }, ruleVersion: { rule: { projectId: PROJECT } } },
  include: { ruleVersion: { include: { rule: true } }, documentVersion: { include: { document: true } } },
});
const affected = cites.filter((c) => PATH.test(c.quote.trim()));
const byDocVersion = new Map<string, unknown[]>();
const texts = new Map<string, { text: string; pages: string[] }>();
let clean = 0;
const rows: string[] = [];
const rules = new Map<string, { key: string; state: string; ok: number; total: number }>();
for (const c of affected) {
  const dvId = c.documentVersionId;
  if (!byDocVersion.has(dvId)) {
    const job = await db.extractionJob.findFirst({ where: { documentVersionId: dvId, rawReceiptKey: { not: null } }, orderBy: { createdAt: 'desc' } });
    const receipt = job?.rawReceiptKey ? JSON.parse((await storage.get(job.rawReceiptKey)).toString('utf8')) : null;
    byDocVersion.set(dvId, (receipt?.raw?.extract_result?.rules ?? []) as unknown[]);
    texts.set(dvId, await loadVersionText(storage, c.documentVersion));
  }
  const [, n, field] = PATH.exec(c.quote.trim())!;
  const raw = (byDocVersion.get(dvId)![Number(n)] ?? {}) as Record<string, unknown>;
  const options = [field === 'requirement' ? raw.sourceQuote : null, raw[field!]].filter((x): x is string => typeof x === 'string' && !!x.trim());
  let best: { quote: string; resolution: string } | null = null;
  for (const o of options) {
    const r = resolveCitation({ fieldPath: c.fieldPath, role: c.role as never, quote: o, page: null, chunkId: null, lineStart: null, lineEnd: null, confidence: null }, { ...texts.get(dvId)!, format: c.documentVersion.format });
    if (!best || (r.resolution === 'RESOLVED' && best.resolution !== 'RESOLVED')) best = { quote: r.quote, resolution: r.resolution };
    if (r.resolution === 'RESOLVED') break;
  }
  const ok = best?.resolution === 'RESOLVED';
  if (ok) clean++;
  const key = c.ruleVersion.rule.ruleKey;
  const s = rules.get(c.ruleVersionId) ?? { key, state: c.ruleVersion.state, ok: 0, total: 0 };
  s.total++;
  if (ok) s.ok++;
  rules.set(c.ruleVersionId, s);
  rows.push(`${key} [${c.ruleVersion.state}] ${c.fieldPath}: "${c.quote}" → ${best ? `"${best.quote.slice(0, 140)}" (${best.resolution})` : 'no words in the extraction output'}`);
}
for (const r of rows) console.log(r);
const vs = [...rules.values()];
console.log(`\nquotes: ${affected.length}, resolve word for word: ${clean}`);
console.log(`rule versions: ${vs.length} (draft ${vs.filter((v) => v.state !== 'REVIEWED').length}, reviewed ${vs.filter((v) => v.state === 'REVIEWED').length}); all quotes resolve: ${vs.filter((v) => v.ok === v.total).length}; drafts all resolve: ${vs.filter((v) => v.state !== 'REVIEWED' && v.ok === v.total).length}`);
await db.$disconnect();
