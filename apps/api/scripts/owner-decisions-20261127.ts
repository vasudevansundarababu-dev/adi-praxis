import { readFileSync } from 'node:fs';
import type { PolicyRuleBody } from '@praxis/shared';
import { defaultStorage } from '../src/app';
import { loadConfig } from '../src/config';
import { createDb, type Tx } from '../src/db';
import { writeAudit, type AuditInput } from '../src/platform/audit';
import { loadVersionText } from '../src/policy/documents';
import { editRule, markExcluded, ruleVersionFull, setApplied, type CitationEdit } from '../src/policy/rules';

/**
 * The owner's decisions 1, 2 and 6 on project 605fed3e's KYC Judgment library (27 Nov 2026; owner's words relayed by the
 * coordinator: "1. Yes 2. Yes … 6 Ok"). Every change goes through the same audited rule commands as the screens, is
 * additive (approved versions are never changed or deleted; a change is a new draft version) and is recorded as the
 * owner's decision. Nothing is approved here: the new drafts wait for the owner on the one-rule screen. Re-running is a
 * no-op.
 *   --now     decision 1 (in-force dates), decision 6 (AB 60 rules, the California compliance statement), and the three
 *             rules folded by decision 2 that need no fix first
 *   --merge   decision 2: RC-1…RC-4, each v2 rule as the scenario-only next version of its v1 rule. Runs only after the
 *             owner has corrected the conditions of the rules it copies (an in-force version can't be fixed once a
 *             scenario version follows it)
 *   --decision3  decision 3: the owner's corrected conditions as drafts (only body.condition changes)
 *   --catalog-values <plans.json>  mechanical condition-value corrections from the allowed-value scan (drafts)
 *   --residency-ca  proposed drafts: residency eq "CA" (Canada) → governing_state eq "CA" on four California rules
 *   --expert-answers  the owner's answers to the KYC Judgment expert questions (28 Nov), as drafts
 *   --fold-school-record  expert answer 3: R-SCHOOL-RECORD-CASE-UPDATE folded into the RC-3 version (draft) and excluded
 *   --d193-conditions  D-193 (owner, 29 Nov): conditions, from the rule's own words, for rules that had none (drafts)
 *   --dry     any mode, in a transaction that is rolled back
 */
const args = process.argv.slice(2);
const P = '605fed3e-57d5-46b4-914f-0ba58d8cf91f';
const ACTOR = 'system:owner-decision';
const OWNER = { decidedBy: 'owner', ownerWords: '1. Yes 2. Yes … 6 Ok', decidedOn: '2026-11-27', relayedBy: 'coordinator session' };
const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const storage = defaultStorage(config);
const loadText = (v: { textStorageKey: string }) => loadVersionText(storage, v);
const project = await db.project.findUniqueOrThrow({ where: { id: P }, select: { clientId: true } });
const clientId = project.clientId;
/** What every audit row records about who decided: the owner's decisions, or (--catalog-values) a mechanical correction awaiting the owner. */
let decidedBy: Record<string, string> = OWNER;
let requestId = 'owner-decisions-20261127';
const audit = (tx: Tx, decision: string) => (a: AuditInput) => writeAudit(tx, { clientId, actorType: 'SYSTEM', actorId: null, requestId }, { ...a, after: { ...(a.after as object), ...decidedBy, decision } });
const log: string[] = [];

const ruleOf = async (tx: Tx, key: string) => {
  const r = await tx.policyRule.findUniqueOrThrow({ where: { projectId_ruleKey: { projectId: P, ruleKey: key } }, include: { versions: { orderBy: { version: 'desc' } } } });
  return { rule: r, latest: r.versions[0]!, approved: r.versions.find((v) => v.state === 'REVIEWED') ?? null };
};
const citationsOf = async (tx: Tx, versionId: string): Promise<CitationEdit[]> =>
  (await ruleVersionFull(tx, clientId, versionId)).citations.map((c) => ({ documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role as CitationEdit['role'], quote: c.quote, section: (c.locator as { section?: string | null })?.section ?? null }));

/** A new draft of the rule from its latest approved version with `change` applied (no-op when that draft exists). */
async function draftFrom(tx: Tx, key: string, decision: string, change: (b: PolicyRuleBody) => PolicyRuleBody, quotesFrom?: string, dropQuote?: (c: CitationEdit) => boolean) {
  const { rule, latest, approved } = await ruleOf(tx, key);
  if (!approved) throw new Error(`${key}: no approved version`);
  if (latest.state === 'EXCLUDED') throw new Error(`${key}: excluded`);
  const body = change(approved.body as PolicyRuleBody);
  const citations = (await citationsOf(tx, quotesFrom ?? approved.id)).filter((c) => !dropQuote?.(c));
  const v = await editRule(tx, { loadText: loadText as never }, { clientId, projectId: P, ruleId: rule.id, actorId: ACTOR, expectedContentHash: latest.contentHash, body, citations }, audit(tx, decision));
  log.push(`${key}: v${v.version} ${v.state}${v.id === latest.id ? ' (already there)' : ''}`);
  return { rule, version: v };
}

/** Excludes the rule: an approved latest version first gets a draft copy (the approved one stays), then that is excluded. */
async function exclude(tx: Tx, key: string, reason: string, decision: string) {
  let { rule, latest } = await ruleOf(tx, key);
  if (latest.state === 'EXCLUDED') return log.push(`${key}: already excluded`);
  if (latest.state === 'REVIEWED') {
    const r = await setApplied(tx, { clientId, projectId: P, ruleId: rule.id, actorId: ACTOR, roles: ['SYSTEM'], applied: false, expectedContentHash: latest.contentHash }, audit(tx, decision));
    latest = r.version as typeof latest;
  }
  const out = await markExcluded(tx, { clientId, projectId: P, ruleVersionId: latest.id, actorId: ACTOR, expectedContentHash: latest.contentHash, reason }, audit(tx, decision));
  log.push(`${key}: v${out.version} EXCLUDED`);
}

const CA = { op: 'eq', fact: 'governing_state', value: 'CA' } as const;
const D1 = 'owner decision 1 (27 Nov): in force from 2026-01-01';
const D2 = 'owner decision 2 (27 Nov): rule changes RC-1…RC-4 as scenario-only next versions';
const D6 = 'owner decision 6 (27 Nov): AB 60 rules apply when California governs';
const lib = (b: PolicyRuleBody, extra: NonNullable<PolicyRuleBody['library']>) => ({ ...b, library: { ...(b.library ?? {}), ...extra } }) as PolicyRuleBody;

async function now(tx: Tx) {
  // Decision 1: the four documents in force from 2026-01-01 (an approved version takes its document's date in the export).
  for (const d of await tx.policyDocument.findMany({ where: { projectId: P, clientId }, orderBy: { title: 'asc' } })) {
    const before = d.effectiveFrom?.toISOString().slice(0, 10) ?? null;
    if (before === '2026-01-01') { log.push(`${d.title}: already 2026-01-01`); continue; }
    await tx.policyDocument.update({ where: { id: d.id }, data: { effectiveFrom: new Date('2026-01-01T00:00:00Z') } });
    await audit(tx, D1)({ entityType: 'PolicyDocument', entityId: d.id, action: 'policy.document_library_set', before: { effectiveFrom: before }, after: { effectiveFrom: '2026-01-01' } });
    log.push(`${d.title}: ${before} -> 2026-01-01`);
  }
  // Decision 1: the two approved versions dated 2026-11-27 on the rule itself. R-ACCEPT-AB-60-LICENSE also takes decision 6.
  await draftFrom(tx, 'R-ACCOUNT-TYPE-ROUTING', D1, (b) => lib({ ...b, effective: { ...b.effective, from: '2026-01-01' } }, { change: { kind: 'clarifies', summary: 'In force from 2026-01-01, not 2026-11-27 (owner decision, 27 Nov).' } }));
  await draftFrom(tx, 'R-ACCEPT-AB-60-LICENSE', `${D1}; ${D6}`, (b) => lib({ ...b, condition: CA, effective: { ...b.effective, from: '2026-01-01' } }, { change: { kind: 'narrows', summary: 'Applies when California governs; in force from 2026-01-01 (owner decision, 27 Nov).' } }));
  // Decision 6: the other two AB 60 rules apply when California governs; the compliance statement is excluded.
  for (const key of ['R-AB-60-LICENSE-ISSUANCE', 'R-AB-60-LICENCE-ALONE-DOES-NOT-SATISFY-1-3'])
    await draftFrom(tx, key, D6, (b) => lib({ ...b, condition: CA }, { change: { kind: 'narrows', summary: 'Applies when California governs (owner decision, 27 Nov).' } }));
  await exclude(tx, 'R-CALIFORNIA-FEDERAL-KYC-COMPLIANCE', 'general compliance statement, not a decision (owner decision, 27 Nov)', D6);
  // Decision 2: the rules that exist only after the bulletin fold into the changed rule's next version.
  await exclude(tx, 'R-OTHER-ADULT-CUSTODIAN-EXCLUSION', 'merged into R-CUSTODIAN-ELIGIBILITY as a next version (owner decision, 27 Nov)', D2);
  for (const key of ['R-OLDER-PROOF-OF-ADDRESS-UPDATE', 'R-RC-4-INFORMATION-REQUEST'])
    await exclude(tx, key, 'merged into R-PROOF-OF-ADDRESS-OPTIONS-AND-AGE as a next version (owner decision, 27 Nov)', D2);
}

/** RC table "Kind" column of BANK-OPERATING-RULES-DRAFT: RC-1 loosens (contradicts v1), RC-2…RC-4 tighten. */
const MERGES = [
  { rc: 'RC-1', v1: 'R-VERSION-1-PHYSICAL-IDENTITY-DOCUMENTS', v2: 'R-MOBILE-DRIVER-S-LICENCE-ACCEPTANCE', kind: 'contradicts', summary: 'After the digital-ID bulletin a verified mobile driver’s licence is accepted in place of a physical licence (RC-1).' },
  { rc: 'RC-2', v1: 'R-CUSTODIAN-ELIGIBILITY', v2: 'R-VERSION-2-CUSTODIAN-ELIGIBILITY', kind: 'tightens', summary: 'Only a parent or legal guardian may be custodian; other adults are no longer accepted (RC-2).' },
  { rc: 'RC-3', v1: 'R-RELATIONSHIP-PROOF-OPTIONS', v2: 'R-VERSION-2-RELATIONSHIP-PROOF-OPTIONS', kind: 'tightens', summary: 'Only a birth certificate or a government record proves the relationship (RC-3).' },
  { rc: 'RC-3', v1: 'R-MINOR-PASSPORT-RELATIONSHIP-PROOF-EXCLUS', v2: 'R-VERSION-2-RELATIONSHIP-PROOF-EXCLUSION', kind: 'tightens', summary: 'School records are no longer accepted as proof of relationship (RC-3).' },
  { rc: 'RC-4', v1: 'R-PROOF-OF-ADDRESS-OPTIONS-AND-AGE', v2: 'R-VERSION-2-PROOF-OF-ADDRESS-AGE', kind: 'tightens', summary: 'Proof of address must be dated within the last 30 days, for all account types (RC-4).', addText: ' Request a newer document when it is 31–90 days old.' },
] as const;
/** The rules whose approved condition the owner corrects first (before their content is copied or followed). */
const FIX_FIRST = ['R-VERSION-1-PHYSICAL-IDENTITY-DOCUMENTS', 'R-VERSION-2-CUSTODIAN-ELIGIBILITY', 'R-VERSION-2-RELATIONSHIP-PROOF-OPTIONS', 'R-VERSION-2-PROOF-OF-ADDRESS-AGE', 'R-PROOF-OF-ADDRESS-OPTIONS-AND-AGE'];

async function merge(tx: Tx) {
  const waiting: string[] = [];
  for (const key of FIX_FIRST) {
    const { latest, rule } = await ruleOf(tx, key);
    const merged = latest.state === 'DRAFT' && (latest.body as PolicyRuleBody).library?.effectiveMode === 'scenario_only';
    if (!merged && (latest.state !== 'REVIEWED' || latest.version < 2) && !(latest.state === 'EXCLUDED')) waiting.push(`${key} (v${latest.version} ${latest.state}, rule ${rule.id})`);
  }
  if (waiting.length) throw new Error(`Not merged: the owner hasn't corrected and approved these conditions yet: ${waiting.join('; ')}`);
  for (const m of MERGES) {
    const src = await ruleOf(tx, m.v2);
    if (src.latest.state === 'EXCLUDED') { log.push(`${m.rc} ${m.v1}: already merged (${m.v2} excluded)`); continue; }
    const from = src.approved!;
    const v2 = from.body as PolicyRuleBody;
    // The v2 rule's content and quotes; the v1 rule keeps its title and its rule-level library details.
    const { version: v } = await draftFrom(tx, m.v1, D2, (b1) => {
      const keep = { kind: b1.library?.kind, issuer: b1.library?.issuer, jurisdiction: b1.library?.jurisdiction, subject: b1.library?.subject, scope: b1.library?.scope };
      const library = { ...(v2.library ?? {}), ...Object.fromEntries(Object.entries(keep).filter(([, x]) => x !== undefined)), effectiveMode: 'scenario_only' as const, change: { kind: m.kind, summary: m.summary } };
      return { ...v2, title: b1.title, requirement: `${v2.requirement}${'addText' in m ? m.addText : ''}`, library } as PolicyRuleBody;
    }, from.id);
    log.push(`${m.rc} ${m.v1}: v${v.version} scenario_only from ${m.v2} v${from.version}`);
    await exclude(tx, m.v2, `merged into ${m.v1} as a next version (owner decision, 27 Nov)`, D2);
  }
}

/**
 * Decision 3 (owner, 27 Nov: "3. Yes"): the conditions the owner corrected in words on the one-rule screen, whose JSON
 * condition was not regenerated by "Change something" (the old, inverted condition was approved). Only body.condition
 * changes (and, for R-PROOF-OF-ADDRESS-OPTIONS-AND-AGE, the words of where it applies); the requirement stays.
 */
const D3 = 'owner decision 3 (27 Nov): corrected conditions ("3. Yes")';
const CUSTODIAN = { all: [{ op: 'eq', fact: 'product', value: 'custodial' }, { op: 'eq', fact: 'party_role', value: 'custodian' }] };
const POA = { op: 'eq', fact: 'document_kinds', value: 'proof_of_address' };
const D3_FIXES: { key: string; condition: unknown; appliesText?: string }[] = [
  { key: 'R-VERSION-2-CUSTODIAN-ELIGIBILITY', condition: CUSTODIAN },
  { key: 'R-VERSION-2-RELATIONSHIP-PROOF-OPTIONS', condition: CUSTODIAN },
  { key: 'R-VERSION-2-PROOF-OF-ADDRESS-AGE', condition: POA },
  { key: 'R-PROOF-OF-ADDRESS-OPTIONS-AND-AGE', condition: POA, appliesText: 'Applies when a proof of address is presented.' },
  { key: 'R-ACCEPT-RECENT-UTILITY-BILL', condition: POA },
];
async function decision3(tx: Tx) {
  for (const f of D3_FIXES)
    await draftFrom(tx, f.key, D3, (b) =>
      lib(
        { ...b, condition: f.condition as PolicyRuleBody['condition'], ...(f.appliesText ? { applicability: { ...b.applicability, conditionText: f.appliesText } } : {}) },
        { change: { kind: 'clarifies', summary: 'Condition corrected to when the rule applies (owner decision 3, 27 Nov).' } },
      ),
    );
}

/**
 * Overnight 27→28 Nov (coordinator; the owner approves in the morning): approved conditions whose value is spelled
 * differently from the code the cases use ("California" for governing_state, whose cases carry "CA"), found by the
 * allowed-value scan. One draft per rule; only body.condition changes; nothing is approved. Reads the scan's plan file
 * (--catalog-values <plans.json>) and refuses a plan whose rule changed since the scan.
 */
async function catalogValues(tx: Tx) {
  decidedBy = { decidedBy: 'system (mechanical correction)', note: "value corrected to the fact catalog's code; awaiting owner approval" };
  requestId = 'catalog-values-20261128';
  const file = args[args.indexOf('--catalog-values') + 1]!;
  const plans = JSON.parse(readFileSync(file, 'utf8')) as { ruleKey: string; version: number; condition: unknown }[];
  for (const pl of plans) {
    const { approved, latest } = await ruleOf(tx, pl.ruleKey);
    if (latest.state === 'DRAFT' && JSON.stringify((latest.body as PolicyRuleBody).condition) === JSON.stringify(pl.condition)) { log.push(`${pl.ruleKey}: v${latest.version} DRAFT (already there)`); continue; }
    if (approved?.version !== pl.version || latest.id !== approved.id) throw new Error(`${pl.ruleKey}: changed since the scan (scanned v${pl.version}); re-run the scan`);
    await draftFrom(tx, pl.ruleKey, "value corrected to the fact catalog's code; awaiting owner approval", (b) =>
      lib({ ...b, condition: pl.condition as PolicyRuleBody['condition'] }, { change: { kind: 'clarifies', summary: 'Condition value corrected to the fact catalog’s code ("California" → "CA"); awaiting owner approval.' } }),
    );
  }
}

/**
 * Overnight 27→28 Nov (coordinator; the owner decides, not mechanical): four California rules test residency eq "CA",
 * but residency is the party's country, so "CA" is Canada. Proposed: residency eq "CA" becomes governing_state eq
 * "CA", and a duplicate governing_state term is removed (all four already had one). Only body.condition changes; one
 * draft per rule; nothing is approved.
 */
const RESIDENCY_CA_RULES = ['R-CALFIPA-THIRD-PARTY-SHARING-OPT-IN', 'R-CALIFORNIA-PRIVACY-DISCLOSURES-AT-SIGNIN', 'R-CALIFORNIA-PROOF-OF-ADDRESS-AGE', 'R-CALIFORNIA-TEEN-JOINT-ACCOUNT-AGE'];
type Pred = Record<string, unknown>;
/** residency eq "CA" → governing_state eq "CA"; then equal terms in an all/any appear once, and a one-term all/any is that term. */
export function residencyToState(c: unknown): unknown {
  if (!c || typeof c !== 'object') return c;
  const o = c as Pred;
  if (o.fact === 'residency' && o.op === 'eq' && o.value === 'CA') return { op: 'eq', fact: 'governing_state', value: 'CA' };
  for (const k of ['all', 'any'] as const) {
    if (!Array.isArray(o[k])) continue;
    const seen = new Set<string>();
    const parts = (o[k] as unknown[]).map(residencyToState).filter((x) => { const key = JSON.stringify(x); if (seen.has(key)) return false; seen.add(key); return true; });
    return parts.length === 1 ? parts[0] : { ...o, [k]: parts };
  }
  if (o.not) return { ...o, not: residencyToState(o.not) };
  return o;
}
async function residencyCa(tx: Tx) {
  decidedBy = { decidedBy: 'proposed by the system', note: 'residency is a country; the rule is about California; proposed, awaiting owner decision' };
  requestId = 'residency-ca-20261128';
  for (const key of RESIDENCY_CA_RULES) {
    const { latest, approved } = await ruleOf(tx, key);
    if (!approved) throw new Error(`${key}: no approved version`);
    const next = residencyToState((approved.body as PolicyRuleBody).condition);
    if (JSON.stringify(next) === JSON.stringify((approved.body as PolicyRuleBody).condition)) { log.push(`${key}: no residency eq "CA" (v${approved.version}); skipped`); continue; }
    if (latest.id !== approved.id && !(latest.state === 'DRAFT' && JSON.stringify((latest.body as PolicyRuleBody).condition) === JSON.stringify(next))) throw new Error(`${key}: has a newer version (v${latest.version} ${latest.state}); not drafted`);
    await draftFrom(tx, key, 'residency is a country; the rule is about California; proposed, awaiting owner decision', (b) =>
      lib({ ...b, condition: next as PolicyRuleBody['condition'] }, { change: { kind: 'clarifies', summary: 'Tests the governing state (California), not residency (a country: "CA" is Canada); proposed, awaiting owner decision.' } }),
    );
  }
}

/**
 * The owner's answers to the KYC Judgment expert questions (28 Nov 2026, the owner as the expert; relayed by the
 * coordinator from SME-QUESTIONS-KYC-JUDGMENT-28NOV.md, "Answers"). One draft per rule from its latest approved version;
 * nothing is approved, and a rule whose latest version is already a different draft is refused, not overwritten.
 *   1 + 2  R-TEEN-JOINT-ACCOUNT-ADULT-ELIGIBILITY: applies to the adult labelled "primary" (as well as "joint"), and a
 *          school record naming the adult as guardian is valid proof. Answer 2 goes here, not into
 *          R-RELATIONSHIP-PROOF-OPTIONS: that rule's in-force v1 can't be corrected once its RC-3 scenario version follows
 *          it (D-130 order), and its v1 is about custodial accounts.
 *   3      no change (R-SCHOOL-RECORD-CASE-UPDATE).
 *   4      R-BANK-SPECIFIC-RISK-WEIGHTS: the bank's count of listed factors, and the separate High criteria.
 *   5      R-CUSTOMER-RISK-FACTORS: "several minor accounts" is three or more, counting the one being opened.
 *   6      R-MARRIED-NAME-AND-MAIDEN-NAME-PROOF: either proof of the name change or a new ID in the current name.
 */
const EXPERT = 'owner as the expert, answers to the KYC Judgment questions (28 Nov); draft, awaiting owner approval';
const ANSWER = (n: string) => `Expert answer ${n} (owner, 28 Nov)`;
/** The lines whose words the answer changes lose their copied quote, so on approval they read as backed by the expert
 * (C1 backing expert_confirmed), not by a document quote that doesn't say the new words. */
const onLines = (...prefixes: string[]) => (c: CitationEdit) => prefixes.some((p) => c.fieldPath.startsWith(p));
const EXPERT_DRAFTS: { key: string; answer: string; change: (b: PolicyRuleBody) => PolicyRuleBody; dropQuote: (c: CitationEdit) => boolean }[] = [
  {
    key: 'R-TEEN-JOINT-ACCOUNT-ADULT-ELIGIBILITY',
    answer: '1, 2',
    dropQuote: onLines('requirement', 'applicability', 'condition'),
    change: (b) =>
      lib(
        {
          ...b,
          requirement: "The adult on a teen joint account must be the minor's parent or guardian. A school record naming the adult as guardian is valid proof of guardianship.",
          condition: { all: [{ op: 'eq', fact: 'product', value: 'teen_joint' }, { op: 'in', fact: 'party_role', value: ['primary', 'joint'] }] } as PolicyRuleBody['condition'],
          applicability: { ...b.applicability, conditionText: 'For the adult on a teen joint account (the party labelled primary or joint).' },
        },
        { change: { kind: 'clarifies', summary: `Applies to the adult on a teen joint account, labelled primary; a school record naming the adult as guardian is valid proof. ${ANSWER('1, 2')}.` } },
      ),
  },
  {
    key: 'R-BANK-SPECIFIC-RISK-WEIGHTS',
    answer: '4',
    dropQuote: onLines('requirement'),
    change: (b) =>
      lib(
        {
          ...b,
          requirement:
            "This bank rates a customer by the number of listed customer risk factors: 0 or 1 factor is Low, 2 factors is Medium, and 3 or more is High. A customer who meets a separate High criterion (a politically exposed person, a cash-intensive business, a high-risk country, more than two ownership layers, or negative news) is High on that alone.",
        },
        { change: { kind: 'clarifies', summary: `The bank's weights: 0–1 listed factors Low, 2 Medium, 3 or more High; a separate High criterion makes the customer High on its own. ${ANSWER('4')}.` } },
      ),
  },
  {
    key: 'R-CUSTOMER-RISK-FACTORS',
    answer: '5',
    dropQuote: (c) => c.fieldPath.startsWith('requirement') || (c.fieldPath.startsWith('exceptions') && /several minor accounts/i.test(c.quote)),
    change: (b) => {
      const several = 'Several minor accounts opened by one custodian';
      const items = b.exceptions.kind === 'listed' ? b.exceptions.items.map((e) => (e.statement === several ? { ...e, statement: 'Three or more minor accounts opened by one custodian, counting the one being opened' } : e)) : null;
      if (!b.requirement.includes('several minor accounts opened by one custodian') || !items?.some((e) => e.statement.startsWith('Three or more'))) throw new Error('R-CUSTOMER-RISK-FACTORS: the "several minor accounts" wording was not found');
      return lib(
        { ...b, requirement: b.requirement.replace('several minor accounts opened by one custodian', 'three or more minor accounts opened by one custodian, counting the one being opened'), exceptions: { ...b.exceptions, items } },
        { change: { kind: 'clarifies', summary: `"Several minor accounts" is three or more by one custodian, counting the one being opened. ${ANSWER('5')}.` } },
      );
    },
  },
  {
    key: 'R-MARRIED-NAME-AND-MAIDEN-NAME-PROOF',
    answer: '6',
    dropQuote: onLines('requirement', 'exceptions'),
    change: (b) =>
      lib(
        {
          ...b,
          requirement:
            'When the application shows a married name and the identity document shows a maiden name, or the reverse, the officer requests either proof of the name change (for example, a marriage certificate) or a new identity document in the current name. Either one satisfies the request.',
          exceptions: { kind: 'listed', items: [{ statement: 'Proof of the name change, for example a marriage certificate', conditions: null }, { statement: 'A new identity document in the current name', conditions: null }] } as PolicyRuleBody['exceptions'],
        },
        { change: { kind: 'clarifies', summary: `Either proof of the name change (e.g. a marriage certificate) or a new ID in the current name satisfies it. ${ANSWER('6')}.` } },
      ),
  },
];
async function expertAnswers(tx: Tx) {
  decidedBy = { decidedBy: 'owner, as the expert', answers: 'SME-QUESTIONS-KYC-JUDGMENT-28NOV.md, Answers 1–6', decidedOn: '2026-11-28', relayedBy: 'coordinator session', note: 'drafts; awaiting owner approval' };
  requestId = 'expert-answers-20261128';
  for (const d of EXPERT_DRAFTS) {
    const { latest, approved } = await ruleOf(tx, d.key);
    if (!approved) throw new Error(`${d.key}: no approved version`);
    if (latest.id !== approved.id) {
      const planned = d.change(approved.body as PolicyRuleBody);
      const b = latest.body as PolicyRuleBody;
      if (latest.state === 'DRAFT' && b.requirement === planned.requirement && JSON.stringify(b.condition) === JSON.stringify(planned.condition)) { log.push(`${d.key}: v${latest.version} DRAFT (already there)`); continue; }
      throw new Error(`${d.key}: has a newer version (v${latest.version} ${latest.state}); not drafted`);
    }
    await draftFrom(tx, d.key, `${EXPERT}; answer ${d.answer}`, d.change, undefined, d.dropQuote);
  }
}

/**
 * Expert answer 3 (owner, 28 Nov: "Only after RC-3", then "Yes, fold the school-record rule into the RC-3 version"):
 * R-SCHOOL-RECORD-CASE-UPDATE was a first version in force from 2026-01-01, and a first version can't be scenario-only.
 * As in decision 2, its sentence becomes part of the RC-3 scenario version of R-MINOR-PASSPORT-RELATIONSHIP-PROOF-EXCLUS
 * (a v3 draft, with both rules' quotes and the wider of the two conditions), and R-SCHOOL-RECORD-CASE-UPDATE is excluded.
 */
const FOLD_INTO = 'R-MINOR-PASSPORT-RELATIONSHIP-PROOF-EXCLUS';
const FOLDED = 'R-SCHOOL-RECORD-CASE-UPDATE';
async function foldSchoolRecord(tx: Tx) {
  decidedBy = { decidedBy: 'owner, as the expert', ownerWords: 'Only after RC-3 … Yes, fold the school-record rule into the RC-3 version', decidedOn: '2026-11-28', relayedBy: 'Authoring session (owner typed it there)' };
  requestId = 'expert-answer-3-fold-20261128';
  const D = 'expert answer 3 (28 Nov): school-record rule folded into the RC-3 version';
  const into = await ruleOf(tx, FOLD_INTO);
  const folded = await ruleOf(tx, FOLDED);
  if (folded.latest.state === 'EXCLUDED' && into.latest.state === 'DRAFT') return log.push(`${FOLD_INTO}: v${into.latest.version} DRAFT; ${FOLDED}: already excluded (already there)`);
  if (!into.approved || into.latest.id !== into.approved.id || (into.approved.body as PolicyRuleBody).library?.effectiveMode !== 'scenario_only') throw new Error(`${FOLD_INTO}: latest is not its approved RC-3 scenario version (v${into.latest.version} ${into.latest.state}); not folded`);
  if (!folded.approved || folded.latest.id !== folded.approved.id) throw new Error(`${FOLDED}: latest is not approved (v${folded.latest.version} ${folded.latest.state}); not folded`);
  const fb = folded.approved.body as PolicyRuleBody;
  const extra = (await citationsOf(tx, folded.approved.id)).filter((c) => c.fieldPath.startsWith('requirement'));
  const base = await citationsOf(tx, into.approved.id);
  const { rule, latest } = into;
  const body = lib(
    { ...(into.approved.body as PolicyRuleBody), requirement: `${(into.approved.body as PolicyRuleBody).requirement} A case relying on school records must obtain a government record.`, condition: fb.condition, applicability: { ...(into.approved.body as PolicyRuleBody).applicability, conditionText: 'After the RC-3 bulletin, when the case relies on school records.' } },
    { change: { kind: 'tightens', summary: 'School records are no longer accepted as proof of relationship, and a case relying on them must obtain a government record (RC-3; expert answer 3, 28 Nov).' } },
  );
  const v = await editRule(tx, { loadText: loadText as never }, { clientId, projectId: P, ruleId: rule.id, actorId: ACTOR, expectedContentHash: latest.contentHash, body, citations: [...base, ...extra] }, audit(tx, D));
  log.push(`${FOLD_INTO}: v${v.version} ${v.state} (scenario_only, from ${FOLDED} v${folded.approved.version})`);
  await exclude(tx, FOLDED, `merged into ${FOLD_INTO} as its RC-3 version (expert answer 3, 28 Nov)`, D);
}

/**
 * D-193 (owner, 29 Nov: "Yes, go with your recommendation for D-193"): a rule with no condition applies to every case.
 * These rules' own words limit them to one situation that a catalog fact already expresses, so each gets that condition
 * as a draft. The requirement and its quotes are unchanged. Rules whose situation no catalog fact expresses (the name
 * variants, screening hits, risk outcomes) are not drafted here: see authoring-d193-conditions.md.
 */
const D193 = 'owner decision D-193 (29 Nov): condition from the rule\'s own words ("Yes, go with your recommendation for D-193")';
const D193_FIXES: { key: string; condition: unknown; appliesText: string }[] = [
  { key: 'R-REMOTE-ACCOUNT-NON-DOCUMENTARY-CHECK', condition: { op: 'eq', fact: 'opening_channel', value: 'remote' }, appliesText: 'When the account is opened remotely.' },
  { key: 'R-US-PERSON-IDENTIFICATION-NUMBER', condition: { op: 'eq', fact: 'citizenship', value: 'US' }, appliesText: 'When the customer is a US person.' },
  { key: 'R-NON-US-PERSON-IDENTIFICATION-NUMBER', condition: { op: 'ne', fact: 'citizenship', value: 'US' }, appliesText: 'When the customer is not a US person.' },
  { key: 'R-INDIVIDUAL-ADDRESS-TYPES', condition: { op: 'eq', fact: 'customer_type', value: 'individual' }, appliesText: 'Before an account is opened for an individual customer.' },
  { key: 'R-INDIVIDUAL-ACCOUNT-REQUIRED-DATA', condition: { op: 'eq', fact: 'product', value: 'individual' }, appliesText: 'For a standard individual account.' },
];
async function d193Conditions(tx: Tx) {
  decidedBy = { decidedBy: 'owner', ownerWords: 'Yes, go with your recommendation for D-193', decidedOn: '2026-11-29', relayedBy: 'coordinator session', note: 'drafts; awaiting owner approval' };
  requestId = 'd193-conditions-20261129';
  for (const f of D193_FIXES) {
    const { latest, approved } = await ruleOf(tx, f.key);
    if (!approved) throw new Error(`${f.key}: no approved version`);
    if (latest.id !== approved.id) {
      const b = latest.body as PolicyRuleBody;
      if (latest.state === 'DRAFT' && JSON.stringify(b.condition) === JSON.stringify(f.condition)) { log.push(`${f.key}: v${latest.version} DRAFT (already there)`); continue; }
      throw new Error(`${f.key}: has a newer version (v${latest.version} ${latest.state}); not drafted`);
    }
    if ((approved.body as PolicyRuleBody).condition != null) throw new Error(`${f.key}: already has a condition; not drafted`);
    await draftFrom(tx, f.key, D193, (b) =>
      lib(
        { ...b, condition: f.condition as PolicyRuleBody['condition'], applicability: { ...b.applicability, universal: false, conditionText: f.appliesText } },
        { change: { kind: 'clarifies', summary: "Condition added from the rule's own words; it applied to every case before (owner decision D-193, 29 Nov)." } },
      ),
    );
  }
}

const mode = args.includes('--merge') ? merge : args.includes('--now') ? now : args.includes('--decision3') ? decision3 : args.includes('--catalog-values') ? catalogValues : args.includes('--residency-ca') ? residencyCa : args.includes('--expert-answers') ? expertAnswers : args.includes('--fold-school-record') ? foldSchoolRecord : args.includes('--d193-conditions') ? d193Conditions : null;
if (!mode) throw new Error('Pass --now or --merge (with --dry to roll back).');
const ROLLBACK = new Error('dry run: rolled back');
try {
  await db.$transaction(async (tx) => { await mode(tx); if (args.includes('--dry')) throw ROLLBACK; }, { timeout: 120_000 });
} catch (e) {
  if (e !== ROLLBACK) { console.log(JSON.stringify({ db: new URL(config.DATABASE_URL).pathname.slice(1), error: (e as Error).message, log }, null, 1)); process.exit(1); }
}
console.log(JSON.stringify({ db: new URL(config.DATABASE_URL).pathname.slice(1), dry: args.includes('--dry'), log }, null, 1));
await db.$disconnect();
