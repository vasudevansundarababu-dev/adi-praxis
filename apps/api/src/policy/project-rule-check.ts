import { createHash } from 'node:crypto';
import { PolicyRuleBody } from '@praxis/shared';
import type { PolicyDocumentVersion } from '@prisma/client';
import type { Db, Tx } from '../db';
import { definedFacts, projectCheckPackage } from './fact-catalog';
import { projectDocs, ruleCheckFor } from './prepare';
import { conflictQuestions } from './rule-check';

/**
 * E-012 §3.4: the rule check over the whole project, for the PM (Review rules tab). Read-only.
 * - willFix: drafts with mechanical fixes the system makes when the rule opens, before the expert sees it.
 * - pm: fixes the system can't make with certainty (never shown to the expert as a task).
 * - questions: one batched list in plain language, one choice per question, to send to the expert in one sitting.
 */
export async function projectRuleCheck(tx: Db | Tx, clientId: string, projectId: string, loadText: (v: PolicyDocumentVersion) => Promise<{ text: string; pages: string[] }>) {
  // D-144, D-153: the package for the catalog the project's template binds, or its own catalog's.
  const { catalog, pkg } = await projectCheckPackage(tx, projectId);
  const rules = await tx.policyRule.findMany({
    where: { clientId, projectId },
    orderBy: { ruleKey: 'asc' },
    include: { versions: { orderBy: { version: 'desc' }, include: { citations: { select: { documentVersionId: true } } } } },
  });
  const docs = await projectDocs(tx, projectId, loadText);
  const defined = await definedFacts(tx, projectId);
  const willFix: { ruleId: string; ruleKey: string; title: string; fixes: string[] }[] = [];
  const pm: { ruleId: string; ruleKey: string; title: string; state: string; code: string; words: string; action: string }[] = [];
  const questions: { id: string; ruleIds: string[]; ruleKeys: string[]; code: string; question: string; choices: string[] }[] = [];
  const live: { ruleId: string; ruleKey: string; body: PolicyRuleBody }[] = [];
  let checked = 0;
  for (const r of rules) {
    const v = r.versions[0];
    if (!v || v.state === 'EXCLUDED') continue;
    checked++;
    const body = PolicyRuleBody.parse(v.body);
    live.push({ ruleId: r.id, ruleKey: r.ruleKey, body });
    const approvedBefore = r.versions.some((x) => x.state === 'REVIEWED' && x.id !== v.id);
    const res = await ruleCheckFor(tx, projectId, r.ruleKey, body, v.citations, docs, v.state !== 'REVIEWED' && approvedBefore, defined, pkg);
    const draft = v.state === 'DRAFT' || v.state === 'NEEDS_DEFINITION';
    if (res.fixed.length) {
      if (draft) willFix.push({ ruleId: r.id, ruleKey: r.ruleKey, title: body.title, fixes: res.fixed.map((f) => f.words) });
      // An approved version is never changed: its fix needs a new version, which is the PM's call.
      else for (const f of res.fixed) pm.push({ ruleId: r.id, ruleKey: r.ruleKey, title: body.title, state: v.state, code: `approved_${f.code}`, words: `Approved as written; ${f.words}`, action: 'Make a new version on the rule page (the fix is filled in) and send it for approval.' });
    }
    for (const p of res.pm) pm.push({ ruleId: r.id, ruleKey: r.ruleKey, title: body.title, state: v.state, ...p });
    for (const q of res.questions) questions.push({ id: qid(q.code, q.question), ruleIds: [r.id], ruleKeys: [r.ruleKey], ...q });
  }
  for (const c of conflictQuestions(live, pkg)) {
    const ids = c.ruleKeys.map((k) => live.find((l) => l.ruleKey === k)!.ruleId);
    questions.push({ id: qid(c.question.code, c.question.question), ruleIds: ids, ruleKeys: c.ruleKeys, ...c.question });
  }
  return {
    // projectCatalog: the project's catalog id (its stored version is the project's own counter, not Studio's).
    package: pkg ? { id: pkg.package_id, version: pkg.package_version, sha256: pkg.package_sha256, publisher: pkg.publisher ?? 'studio', catalog: `${pkg.fact_catalog.catalog_id}@${pkg.fact_catalog.version}`, catalogId: pkg.fact_catalog.catalog_id, projectCatalog: catalog?.catalog_id ?? null } : null,
    checked,
    willFix,
    pm,
    questions,
  };
}

const qid = (code: string, q: string) => `q-${createHash('sha256').update(`${code}\n${q}`).digest('hex').slice(0, 12)}`;

/**
 * What the rule check fixed on this version, in plain words, for the review screen ("Fixed for you"). From the system's
 * own audited edit; empty when a person edited the version after it.
 */
export async function checkFixesFor(tx: Db | Tx, clientId: string, versionId: string): Promise<string[]> {
  const e = await tx.auditEvent.findFirst({ where: { clientId, entityType: 'PolicyRuleVersion', entityId: versionId, action: 'policy.rule_edited' }, orderBy: { createdAt: 'desc' }, select: { after: true } });
  const after = e?.after as { preparedBy?: string; checkFixes?: { words?: string }[] } | null;
  if (after?.preparedBy !== 'system') return [];
  return (after.checkFixes ?? []).map((f) => f.words ?? '').filter(Boolean);
}
