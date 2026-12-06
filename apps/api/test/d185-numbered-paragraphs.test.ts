import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CandidateRule } from '@praxis/shared';
import { buildApp } from '../src/app';
import { MemoryStorage } from '../src/candidate/storage';
import { stubSelectionGate } from '../src/staffing/selection-gate';
import { findSpan } from '../src/policy/extraction/normalise';
import { numberedParagraphs, oneRulePerNumberedParagraph } from '../src/policy/extraction/numbered-paragraphs';
import { processExtractionJob, type Adapters } from '../src/policy/extraction/service';
import type { ExtractionAdapter, ProviderResult } from '../src/policy/extraction/types';
import { createClient, createUser, db, idem, login, resetDb, testConfig } from './helpers';

/**
 * D-185 (A1; design D-201; 2 Dec 2026): a bank's numbered paragraph ("PIL-TRG-US-01. …") is one rule keyed by its number
 * exactly, however many rules the extractor read in it. Synthetic TEST text; the provider is a test double.
 */
const POLICY = [
  'TEST bank policy: US-SCN-06 alert triage (synthetic).',
  '',
  "PIL-TRG-US-01. For scenario US-SCN-06-P2P, the trigger is met when, in the alert's 24-hour window (local midnight to midnight,",
  'America/New_York), there are at least 8 qualifying incoming P2P payments, at least 3 times the 30-day daily average, from at least',
  '5 verified senders. Reversed or duplicated payments do not qualify.',
  '',
  'PIL-EVD-01. The analyst records the trigger as unable to verify, and requests evidence, when the account history is incomplete, the baseline is zero, or rail or sender data could change the result.',
  '**PIL-CLS-01.** The analyst may recommend closure only when the closure criteria of the approved SOP are satisfied and no material concern remains.',
  '',
  'Records of each alert are kept for five years.',
].join('\n');
/** The trigger paragraph exactly as in the document: three lines, with an id holding an underscore (America/New_York). */
const TRG_TEXT = POLICY.split('\n').slice(2, 5).join('\n');
const TRG_BODY = "For scenario US-SCN-06-P2P, the trigger is met when, in the alert's 24-hour window (local midnight to midnight, America/New_York), there are at least 8 qualifying incoming P2P payments, at least 3 times the 30-day daily average, from at least 5 verified senders. Reversed or duplicated payments do not qualify.";
const EVD_BODY = 'The analyst records the trigger as unable to verify, and requests evidence, when the account history is incomplete, the baseline is zero, or rail or sender data could change the result.';

const cite = (fieldPath: string, quote: string, role: 'supports' | 'qualifies' = 'supports') => ({ fieldPath, role, quote, page: null, chunkId: null, lineStart: null, lineEnd: null, confidence: 0.8 });
const candidate = (c: Partial<CandidateRule> & Pick<CandidateRule, 'title' | 'requirement'>): CandidateRule => ({
  ruleKey: null,
  requirementType: 'obligation',
  visibility: 'agent_visible',
  applicability: { universal: false, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: null },
  prerequisites: [],
  precedence: [],
  exceptions: { kind: 'none', items: [] },
  effective: { from: null, to: null, conditionText: null },
  evidenceNeeds: [],
  verificationHint: null,
  uncertainty: [],
  citations: [],
  ...c,
});
/** What an extractor read: the trigger paragraph as three rules, the evidence paragraph as one (with a broken quote), and the unnumbered retention line. */
const EXTRACTED: CandidateRule[] = [
  candidate({ title: 'PIL-TRG-US-01 Count to baseline threshold', requirement: 'At least 8 qualifying incoming P2P payments, at least 3 times the 30-day daily average.', requirementType: 'definition', applicability: { universal: false, actors: ['analyst'], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: null }, evidenceNeeds: ['payment history'], citations: [cite('requirement', 'there are at least 8 qualifying incoming P2P payments, at least 3 times the 30-day daily average')] }),
  candidate({ title: 'Distinct verified sender threshold', requirement: 'From at least 5 verified senders.', requirementType: 'definition', applicability: { universal: false, actors: ['Analyst'], actions: [], entities: ['P2P payment'], channels: [], locales: [], jurisdictions: [], conditionText: 'scenario US-SCN-06-P2P' }, evidenceNeeds: ['sender verification'], citations: [cite('requirement', 'from at least 5 verified senders'), cite('applicability.conditionText', 'For scenario US-SCN-06-P2P', 'qualifies'), cite('applicability.entities.0', 'incoming P2P payments')] }),
  candidate({ title: 'Exclusion of reversed or duplicated payments', requirement: 'Reversed or duplicated payments do not qualify.', requirementType: 'prohibition', evidenceNeeds: ['sender verification', 'payment history'], uncertainty: ['Which rails count as P2P?'], citations: [cite('requirement', 'Reversed or duplicated payments do not qualify.'), cite('evidenceNeeds.1', 'Reversed or duplicated payments')] }),
  candidate({ title: 'Record unable to verify', requirement: 'The analyst records the trigger as unable to verify, and requests evidence', citations: [cite('requirement', 'rules.4.requirement')] }),
  candidate({ title: 'Record retention', requirement: 'Keep alert records for five years.', citations: [cite('requirement', 'Records of each alert are kept for five years.')] }),
];

describe('D-185: one rule per numbered paragraph (pure)', () => {
  it('finds the numbered paragraphs: a numbered line up to the next blank line or numbered line, Markdown marks allowed', () => {
    const ps = numberedParagraphs(POLICY);
    expect(ps.map((p) => p.number)).toEqual(['PIL-TRG-US-01', 'PIL-EVD-01', 'PIL-CLS-01']);
    expect(ps[0]!.body).toBe(TRG_BODY);
    expect(POLICY.slice(ps[0]!.start, ps[0]!.end)).toBe(ps[0]!.text);
    expect(ps[2]!.body).toBe('The analyst may recommend closure only when the closure criteria of the approved SOP are satisfied and no material concern remains.');
    // Not a rule number: plain section numbers, an id without a full stop, or one in the middle of a line.
    expect(numberedParagraphs('1.2. Scope.\nSOP-L1 covers triage.\nSee PIL-EVD-01. for evidence.')).toEqual([]);
    expect(numberedParagraphs('PIL-A-01.\r\nThe text on the next line.\r\n\r\nAfter.').map((p) => [p.number, p.body])).toEqual([['PIL-A-01', 'The text on the next line.']]);
  });

  it('puts the candidates of one numbered paragraph together as one rule keyed by its number; others pass through', () => {
    const rules = oneRulePerNumberedParagraph(POLICY, EXTRACTED);
    expect(rules.map((r) => [r.ruleKey, r.parts])).toEqual([
      ['PIL-TRG-US-01', 3],
      ['PIL-EVD-01', 1],
      [null, 1],
    ]);
    const trg = rules[0]!.candidate;
    expect(trg).toMatchObject({
      ruleKey: 'PIL-TRG-US-01',
      title: 'Count to baseline threshold; Distinct verified sender threshold; Exclusion of reversed or duplicated payments',
      requirement: TRG_BODY,
      // The parts disagree on the kind of rule: the PM chooses it (the rule needs definition until then).
      requirementType: 'unknown',
      applicability: { universal: false, actors: ['analyst'], entities: ['P2P payment'], conditionText: 'scenario US-SCN-06-P2P' },
      evidenceNeeds: ['payment history', 'sender verification'],
      uncertainty: ['One numbered paragraph (PIL-TRG-US-01) the extractor read as 3 rules; it is one rule here.', 'Its parts were read as different kinds of rule (definition, prohibition); choose one.', 'Which rails count as P2P?'],
    });
    // The requirement quotes the whole paragraph with single spaces: since D-188 the resolver finds "America/New_York"
    // once the lines are joined. Each part's other quotes follow its items to where they landed.
    expect(trg.citations.map((c) => [c.fieldPath, c.role, c.quote])).toEqual([
      ['requirement', 'supports', `PIL-TRG-US-01. ${TRG_BODY}`],
      ['applicability.conditionText', 'qualifies', 'For scenario US-SCN-06-P2P'],
      ['applicability.entities.0', 'supports', 'incoming P2P payments'],
      ['evidenceNeeds.0', 'supports', 'Reversed or duplicated payments'],
    ]);
    // It is found at the paragraph's three lines exactly.
    const [start, end] = findSpan(POLICY, `PIL-TRG-US-01. ${TRG_BODY}`)!;
    expect(POLICY.slice(start, end)).toBe(TRG_TEXT);
    // A part whose own quote isn't in the document is placed by its requirement; one part keeps its title and kind.
    // Its paragraph is one line, so its quote is the paragraph with single spaces.
    expect(rules[1]!.candidate).toMatchObject({ ruleKey: 'PIL-EVD-01', title: 'Record unable to verify', requirement: EVD_BODY, requirementType: 'obligation', uncertainty: [] });
    expect(rules[1]!.candidate.citations.map((c) => c.quote)).toEqual([`PIL-EVD-01. ${EVD_BODY}`]);
    expect(rules[2]!.candidate).toBe(EXTRACTED[4]);
    // A document without numbered paragraphs: every candidate as the extractor gave it.
    expect(oneRulePerNumberedParagraph('No numbers here.', EXTRACTED).map((r) => r.candidate)).toEqual(EXTRACTED);
  });
});

class NumberedProvider implements ExtractionAdapter {
  constructor(readonly provider: 'llamaextract' | 'google') {}
  availability() {
    return [];
  }
  async submit() {
    return { operationId: `op-${randomUUID()}` };
  }
  async getStatus() {
    return { status: 'succeeded' as const };
  }
  async getResult(): Promise<ProviderResult> {
    return { raw: { ok: true }, candidates: structuredClone(EXTRACTED), partial: false, usage: { pages: 1, credits: 40, inputTokens: null, outputTokens: null, actualUsd: 0.05 } };
  }
  async cleanup() {
    return 'deleted' as const;
  }
}

describe('D-185: extraction saves one rule per numbered paragraph', () => {
  let app: FastifyInstance;
  const storage = new MemoryStorage();
  let projectId: string;
  let pm: string;
  let admin: string;
  const adapters = (): Adapters => ({ llamaextract: new NumberedProvider('llamaextract'), google: new NumberedProvider('google') });
  const worker = (jobId: string) => processExtractionJob({ db, storage, adapters: adapters(), sleep: async () => undefined }, jobId);

  beforeAll(async () => {
    app = await buildApp({ config: testConfig({ POLICY_BUDGET_LLAMA_USD: '20', POLICY_BUDGET_GOOGLE_USD: '30' }), db, pingRedis: async () => true, selectionGate: stubSelectionGate, storage, policyAdapters: adapters() });
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDb();
    const c = await createClient();
    const owner = await createUser(c.id, ['PM']);
    const domain = await db.domain.create({ data: { clientId: c.id, name: 'TEST AML' } });
    const template = await db.template.create({ data: { clientId: c.id, domainId: domain.id, lineageId: randomUUID(), workflowName: 'TEST alert triage' } });
    projectId = (await db.project.create({ data: { clientId: c.id, ownerId: owner.id, templateId: template.id, templateVersion: 1, name: 'TEST UC1 US' } })).id;
    pm = await login(app, owner.email);
    admin = await login(app, (await createUser(c.id, ['ADMIN'])).email);
  });

  const post = (cookie: string, url: string, payload: unknown) => app.inject({ method: 'POST', url: `/api/v1${url}`, headers: { cookie, ...idem() }, payload: payload as object });
  async function extract(versionId: string) {
    const r = await post(pm, `/projects/${projectId}/policy/extraction`, { documentVersionIds: [versionId] });
    expect(r.statusCode, r.body).toBe(202);
    await worker(r.json().jobs[0].id);
    return r.json().jobs[0].id as string;
  }

  it('the trigger paragraph read as three rules is saved as one, keyed PIL-TRG-US-01; a second run of the same text gets -2', async () => {
    await app.inject({ method: 'GET', url: `/api/v1/projects/${projectId}/policy/extraction`, headers: { cookie: admin } });
    expect((await app.inject({ method: 'PATCH', url: '/api/v1/policy/extraction-profiles/llama-agentic-v1', headers: { cookie: admin, ...idem() }, payload: { enabled: true } })).statusCode).toBe(200);
    const d = await post(pm, `/projects/${projectId}/policy/documents/text`, { title: 'TEST bank policy (synthetic)', text: POLICY, format: 'txt', granularity: 'line', jurisdiction: 'US' });
    expect(d.statusCode, d.body).toBe(201);
    const jobId = await extract(d.json().version.id);

    const rules = await db.policyRule.findMany({ where: { projectId }, include: { versions: { include: { citations: true } } }, orderBy: { ruleKey: 'asc' } });
    expect(rules.map((r) => [r.ruleKey, r.sourceKey])).toEqual([
      ['PIL-EVD-01', 'PIL-EVD-01'],
      ['PIL-TRG-US-01', 'PIL-TRG-US-01'],
      ['R-RECORD-RETENTION', null],
    ]);
    const trg = rules[1]!.versions[0]!;
    expect(trg).toMatchObject({ state: 'NEEDS_DEFINITION', origin: 'extraction:llamaextract' });
    expect(trg.body).toMatchObject({ requirement: TRG_BODY, requirementType: 'unknown' });
    expect(trg.citations.find((c) => c.fieldPath === 'requirement')).toMatchObject({ quote: `PIL-TRG-US-01. ${TRG_BODY}`, resolution: 'RESOLVED' });
    expect(rules[0]!.versions[0]!.citations.map((c) => c.resolution)).toEqual(['RESOLVED']);
    expect(await db.extractionJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ status: 'SUCCEEDED', candidateCount: 3 });
    expect(await db.auditEvent.findFirstOrThrow({ where: { action: 'policy.extraction_completed', entityId: jobId } })).toMatchObject({ after: { candidates: 3, read: 5, numberedParagraphs: 2 } });

    // Nothing existing is rewritten: a second run adds new rules under the next free id.
    const v2 = await post(pm, `/projects/${projectId}/policy/documents/text`, { documentId: d.json().documentId, title: 'TEST bank policy (synthetic)', text: `${POLICY}\n`, format: 'txt', granularity: 'line', jurisdiction: 'US' });
    expect(v2.statusCode, v2.body).toBe(201);
    await extract(v2.json().version.id);
    expect((await db.policyRule.findMany({ where: { projectId }, orderBy: { ruleKey: 'asc' } })).map((r) => r.ruleKey)).toEqual(['PIL-EVD-01', 'PIL-EVD-01-2', 'PIL-TRG-US-01', 'PIL-TRG-US-01-2', 'R-RECORD-RETENTION', 'R-RECORD-RETENTION-2']);
    expect(await db.policyRuleVersion.count({ where: { rule: { projectId, ruleKey: 'PIL-TRG-US-01' } } })).toBe(1);
  });
});
