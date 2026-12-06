import { PolicyRuleBody } from '@praxis/shared';
import { defaultStorage } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb } from '../src/db';
import { writeAudit } from '../src/platform/audit';
import { loadVersionText } from '../src/policy/documents';
import { resolveCitation } from '../src/policy/extraction/normalise';
import { editRule, type CitationEdit } from '../src/policy/rules';

/**
 * Owner, 27 Nov 2026 ("Yes, repair all 42"): rule versions from California-Bank-KYC-Onboarding-Rules.pdf have quotes that
 * are a path ("rules.26.requirement") instead of words: LlamaExtract's citation "matching text" was a field path and the
 * adapter stored it. For each such quote, the words the extraction gave for that field (the rule's sourceQuote first for
 * a requirement, then the field itself) are checked word for word against the document version; only a quote found
 * word for word replaces the path; one that isn't keeps its ⚠ for the owner. Nothing else in a rule changes.
 * Default is a dry run. `--apply` saves each rule as one ordinary edit (a draft is edited in place and stays a draft; an
 * approved rule gets a new draft version and goes back to the review queue; its approved version is unchanged), with one
 * audit row per rule carrying the reason, by the system (no person's name).
 */
const PROJECT = '605fed3e-57d5-46b4-914f-0ba58d8cf91f';
const APPLY = process.argv.includes('--apply');
const REASON = 'California quote repair: extraction stored a path instead of the words (owner, 27 Nov)';
const ACTOR = 'system:california-quote-repair';
const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const storage = defaultStorage(config);
const PATH = /^rules\.(\d+)\.([A-Za-z]+)$/;

const project = await db.project.findUniqueOrThrow({ where: { id: PROJECT }, select: { clientId: true } });
const extracted = new Map<string, unknown[]>();
const texts = new Map<string, { text: string; pages: string[] }>();
async function wordsFor(c: { quote: string; fieldPath: string; role: string; documentVersionId: string; documentVersion: { format: string; textStorageKey: string } }) {
  const dv = c.documentVersionId;
  if (!extracted.has(dv)) {
    const job = await db.extractionJob.findFirst({ where: { documentVersionId: dv, rawReceiptKey: { not: null } }, orderBy: { createdAt: 'desc' } });
    const receipt = job?.rawReceiptKey ? JSON.parse((await storage.get(job.rawReceiptKey)).toString('utf8')) : null;
    extracted.set(dv, (receipt?.raw?.extract_result?.rules ?? []) as unknown[]);
    texts.set(dv, await loadVersionText(storage, c.documentVersion));
  }
  const [, n, field] = PATH.exec(c.quote.trim())!;
  const raw = (extracted.get(dv)![Number(n)] ?? {}) as Record<string, unknown>;
  const options = [field === 'requirement' ? raw.sourceQuote : null, raw[field!]].filter((x): x is string => typeof x === 'string' && !!x.trim());
  for (const o of options) {
    const r = resolveCitation({ fieldPath: c.fieldPath, role: c.role as never, quote: o, page: null, chunkId: null, lineStart: null, lineEnd: null, confidence: null }, { ...texts.get(dv)!, format: c.documentVersion.format });
    if (r.resolution === 'RESOLVED') return r.quote;
  }
  return null;
}

// Every rule in the project whose latest version has at least one path quote.
const rules = await db.policyRule.findMany({ where: { projectId: PROJECT }, include: { versions: { orderBy: { version: 'desc' }, take: 1, include: { citations: { include: { documentVersion: true } } } } } });
const affected = rules.filter((r) => r.versions[0]?.citations.some((c) => PATH.test(c.quote.trim())));
const report = { draftsClean: [] as string[], draftsWithWarning: [] as string[], reviewedSentBack: [] as string[], reviewedWithWarning: [] as string[], unchanged: [] as string[], failed: [] as string[] };
for (const rule of affected) {
  const v = rule.versions[0]!;
  let left = 0;
  let changed = 0;
  const citations: CitationEdit[] = [];
  for (const c of v.citations) {
    let quote = c.quote;
    if (PATH.test(c.quote.trim())) {
      const w = await wordsFor(c);
      if (w) {
        quote = w;
        changed++;
      } else left++;
    }
    citations.push({ documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role as CitationEdit['role'], quote, section: (c.locator as { section?: string | null } | null)?.section ?? null });
  }
  const label = `${rule.ruleKey}${left ? ` (${left} quote${left > 1 ? 's' : ''} still ⚠)` : ''}`;
  if (!changed) {
    report.unchanged.push(label);
    continue;
  }
  const reviewed = v.state === 'REVIEWED';
  if (APPLY) {
    try {
      await db.$transaction(async (tx) => {
        const audit = (a: Parameters<typeof writeAudit>[2]) => writeAudit(tx, { clientId: project.clientId, actorType: 'SYSTEM', actorId: null, requestId: 'california-quote-repair-2026-11-27' }, { ...a, after: { ...(a.after as object), reason: REASON, ruleKey: rule.ruleKey } });
        await editRule(tx, { loadText: (dv) => loadVersionText(storage, dv) }, { clientId: project.clientId, projectId: PROJECT, ruleId: rule.id, actorId: ACTOR, expectedContentHash: v.contentHash, body: PolicyRuleBody.parse(v.body), citations }, audit);
      });
    } catch (e) {
      report.failed.push(`${rule.ruleKey}: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
  }
  if (reviewed) (left ? report.reviewedWithWarning : report.reviewedSentBack).push(label);
  else (left ? report.draftsWithWarning : report.draftsClean).push(label);
}
console.log(JSON.stringify({ mode: APPLY ? 'APPLIED' : 'DRY RUN', rules: affected.length, ...report, counts: Object.fromEntries(Object.entries(report).map(([k, v]) => [k, v.length])) }, null, 2));
await db.$disconnect();
