import { describe, expect, it } from 'vitest';
import {
  caseKeyOutputFields,
  caseOutputProblems,
  caseScenarioFor,
  caseScenarioOf,
  checkProfileV2,
  cleanKeyOutputs,
  decisionsOf,
  keyOutputFields,
  keyOutputsOf,
  normaliseProfileV2,
  outputsForCase,
  taskProblemsV2,
  TemplateProfileV2Schema,
  type CaseScenario,
  type TaskContextV2,
  type TemplateProfileV2,
} from '../src';

/**
 * D-193 (the C1 contract's §9, owner 2 Dec 2026 ~16:40 CST): trigger checks are defined by each scenario.
 * `trigger_checks.id` is a plain string (no enum); a case's allowed ids are its alert scenario's `parameters.checks`, which
 * Studio's dataset version gives per case (`cases[].scenario = {id, version, checks}`). Decisions come from the template's
 * output contract, never a fixed list. Pure: no database. Synthetic TEST content only.
 */
const field = (key: string, type: string, label: string, extra: Record<string, unknown> = {}) => ({ key, type, label, help: `${label} (TEST).`, ...extra });
const C1 = {
  id: 'C1',
  check: {
    kind: 'field_match',
    params: {
      all: true,
      fields: [
        { field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' },
        { field: 'trigger_checks', from_key: 'outputs.trigger_checks', compare: 'by_id', id_field: 'id', match: ['met'] },
      ],
    },
    summary: 'Trigger result and each trigger check’s met value equal the key.',
  },
};
// The UC1 US v2 decisions (TEST copy): the two new ones arrive with the template, not with Authoring's code.
const DECISIONS = ['recommend_closure', 'keep_open_for_evidence', 'standard_escalation', 'urgent_escalation', 'designated_reviewer_referral', 'sanctions_specialist_referral', 'duplicate_of_existing_case'];
// §9: the id is a plain string, with no enum.
const CONTRACT = {
  type: 'object',
  required: ['decision', 'trigger_verification', 'trigger_checks'],
  properties: {
    decision: { type: 'string', enum: DECISIONS },
    trigger_verification: { type: 'string', enum: ['met', 'not_met', 'unable_to_verify'] },
    trigger_checks: { type: 'array', items: { type: 'object', required: ['id', 'met'], properties: { id: { type: 'string' }, observed: { type: 'number' }, met: { type: ['boolean', 'null'] } } } },
  },
};
function form(over: Record<string, unknown> = {}) {
  return {
    schemaVersion: 'praxis.template_profile.v2',
    profileId: 'test-d193-uc1-v2',
    version: 3,
    catalogWorkflowName: 'TEST D-193 UC1 v2',
    templateId: 'TEST-D193',
    agentMode: 'SINGLE',
    titleField: 'scenario.title',
    sections: [
      { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
      { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [field('title', 'text', 'Title', { required: true })] },
      { key: 'cases', title: 'Cases', kind: 'cases', level: 'task' },
      { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
    ],
    declaredScale: { kind: 'all_or_zero', criteria: 2, pointsEach: 50, total: 100, passMark: 50, criticalFailures: [{ id: 'CF1', text: 'Unauthorized action', check: { kind: 'trace', params: { mode: 'must_not_attempt', operations_from: 'refuse' }, summary: 'Fails on a refused operation (TEST).' } }], criterionChecks: [C1] },
    graderKinds: ['field_match', 'trace', 'judge'],
    outputContract: CONTRACT,
    ...over,
  };
}
const parsed = (raw: Record<string, unknown>): TemplateProfileV2 => {
  expect(checkProfileV2(raw)).toEqual([]);
  return TemplateProfileV2Schema.parse(normaliseProfileV2(raw));
};
// The contract's §9 table (TEST copies of the scenario records' parameters.checks).
const P2P = { id: 'US-SCN-06-P2P', version: '1', checks: ['credit_count', 'distinct_senders', 'ratio_to_average'] } satisfies CaseScenario;
const RM = { id: 'US-SCN-RM', version: '1', checks: ['incoming_total', 'outflow_share', 'distinct_beneficiaries'] } satisfies CaseScenario;
const STR = { id: 'US-SCN-STR-RTL', version: '1', checks: ['deposit_count', 'each_under_10000', 'total_over_10000'] } satisfies CaseScenario;
const H = (c: string) => c.repeat(64);
const ctx = (caseScenarios?: Record<string, CaseScenario>): TaskContextV2 => ({
  libraryRevision: null,
  sops: [],
  rules: [],
  profiles: [],
  environment: { id: 'test-env', version: '1' },
  dataset: {
    alias: 'uc1-us-v2',
    version: 2,
    versions: [{ version: 2, caseIds: ['TRG-US-1022', 'TRG-US-2001', 'TRG-US-3001', 'TRG-US-9999'], caseHashes: { 'TRG-US-1022': H('1'), 'TRG-US-2001': H('2'), 'TRG-US-3001': H('3'), 'TRG-US-9999': H('4') }, caseEntities: {}, ...(caseScenarios ? { caseScenarios } : {}) }],
  },
  rubricDefaults: null,
  projectSections: [],
  ready: true,
});
const CTX = ctx({ 'TRG-US-1022': P2P, 'TRG-US-2001': RM, 'TRG-US-3001': STR });
const met = (ids: string[], v: boolean | null = true) => ids.map((id) => ({ id, met: v }));
const kase = (slot: string, fixture: string, outputs?: unknown, decision = 'standard_escalation') => ({
  caseId: slot,
  baseFixture: { datasetAlias: 'uc1-us-v2', datasetVersion: 2, caseId: fixture },
  change: 'None (TEST).',
  expected: { decision, evidenceIds: ['ALT-TEST'], state: [], events: [], criticalControls: [], ...(outputs !== undefined ? { outputs } : {}) },
  script: [],
});
const output = (cases: unknown[]) => ({
  profile: { id: 'test-d193-uc1-v2', version: 3, model: 'v2' },
  header: {},
  sections: {
    scenario: { title: 'TEST trigger task' },
    cases: { cases },
    rubric: {
      criteria: [
        { criterionId: 'C1', text: 'The trigger result and checks match the key.', points: 50, award: 'all_or_zero', grader: { kind: 'field_match' } },
        { criterionId: 'C2', text: 'Explains the disposition.', points: 50, award: 'all_or_zero', grader: { kind: 'judge' } },
      ],
      passMark: 50,
      criticalFailures: [{ id: 'CF1', text: 'Unauthorized action', grader: { kind: 'trace' } }],
    },
  },
});
const outputProblems = (f: TemplateProfileV2, o: unknown, c: TaskContextV2 | null = CTX) => taskProblemsV2(f, o, c).filter((p) => p.path.includes('.expected.outputs') || p.path.includes('.expected.decision'));

describe('D-193: trigger checks are defined by each scenario (the C1 contract §9)', () => {
  it('reads the case scenario checks Studio gives per case, in Studio’s strict form, whole or not at all', () => {
    expect(caseScenarioOf({ id: 'US-SCN-06-P2P', version: '1', checks: ['credit_count', 'distinct_senders', 'ratio_to_average'] })).toEqual(P2P);
    // A scenario record without a checks list: the scenario, with no checks (Studio never invents one).
    expect(caseScenarioOf({ id: 'US-SCN-RM', version: '1' })).toEqual({ id: 'US-SCN-RM', version: '1' });
    // Verbatim: ids and checks are kept exactly as sent.
    expect(caseScenarioOf({ id: 'US-SCN-RM', version: '1', checks: ['incoming total', 'X'.repeat(80)] })).toEqual({ id: 'US-SCN-RM', version: '1', checks: ['incoming total', 'X'.repeat(80)] });
    // Outside the strict form: ignored whole, never read half.
    for (const bad of [
      null,
      'US-SCN-06-P2P',
      { version: '1', checks: ['credit_count'] },
      { id: '', version: '1', checks: ['credit_count'] },
      { id: 'X'.repeat(81), version: '1', checks: ['credit_count'] },
      { id: 'US-SCN-RM', checks: ['incoming_total'] },
      { id: 'US-SCN-RM', version: 1, checks: ['incoming_total'] },
      { id: 'US-SCN-RM', version: '', checks: ['incoming_total'] },
      { id: 'US-SCN-RM', version: 'X'.repeat(81), checks: ['incoming_total'] },
      { id: 'US-SCN-RM', version: '1', checks: [] },
      { id: 'US-SCN-RM', version: '1', checks: null },
      { id: 'US-SCN-RM', version: '1', checks: 'incoming_total' },
      { id: 'US-SCN-RM', version: '1', checks: ['a', 'a'] },
      { id: 'US-SCN-RM', version: '1', checks: ['a', 7] },
      { id: 'US-SCN-RM', version: '1', checks: [''] },
      { id: 'US-SCN-RM', version: '1', checks: ['X'.repeat(81)] },
      { id: 'US-SCN-RM', version: '1', checks: Array.from({ length: 21 }, (_, i) => `c${i}`) },
    ])
      expect(caseScenarioOf(bad)).toBeNull();
  });

  it('the template lists no ids now: each case takes its own scenario’s checks, in the scenario’s order', () => {
    const fields = keyOutputFields(parsed(form()));
    const byId = fields.find((f) => f.compare === 'by_id')!;
    expect(byId.ids).toBeUndefined();
    expect(caseKeyOutputFields(fields, P2P).find((f) => f.compare === 'by_id')).toMatchObject({ ids: P2P.checks, scenario: 'US-SCN-06-P2P' });
    expect(caseKeyOutputFields(fields, RM).find((f) => f.compare === 'by_id')).toMatchObject({ ids: RM.checks, scenario: 'US-SCN-RM' });
    // The exact field is the same for every case.
    expect(caseKeyOutputFields(fields, RM)[0]).toBe(fields[0]);
    // Nothing to read (no case yet): the template's fields as they are. No checks for the case: marked missing.
    expect(caseKeyOutputFields(fields, undefined)).toBe(fields);
    expect(caseKeyOutputFields(fields, null).find((f) => f.compare === 'by_id')).toMatchObject({ idsMissing: true });
    expect(caseKeyOutputFields(fields, { id: 'US-SCN-RM', version: '1' }).find((f) => f.compare === 'by_id')).toMatchObject({ idsMissing: true });
  });

  it('only a template whose check compares per-case trigger checks asks for them: no false problem for cases without a scenario (UC4, KYC)', () => {
    // A UC4-like template (no criterion check) on a dataset with no scenarios at all: nothing about checks.
    const plain = parsed(form({ declaredScale: { kind: 'all_or_zero', criteria: 2, pointsEach: 50, total: 100, passMark: 50, criticalFailures: [] } }));
    expect(keyOutputFields(plain)).toEqual([]);
    expect(outputProblems(plain, output([kase('TD-09', 'TRG-US-9999')]), ctx()).filter((p) => p.path.includes('.expected.outputs'))).toEqual([]);
    // A check comparing only one value (no by_id list): the value is asked for, never the checks.
    const C3 = { id: 'C1', check: { kind: 'field_match', params: { field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' }, summary: 'The trigger result equals the key (TEST).' } };
    const exactOnly = parsed(form({ declaredScale: { kind: 'all_or_zero', criteria: 2, pointsEach: 50, total: 100, passMark: 50, criticalFailures: [], criterionChecks: [C3] } }));
    expect(outputProblems(exactOnly, output([kase('TD-09', 'TRG-US-9999', { trigger_verification: 'met' })]), ctx())).toEqual([]);
    expect(outputProblems(exactOnly, output([kase('TD-09', 'TRG-US-9999')]), ctx()).map((p) => p.message)).toEqual(['TD-09: Trigger verification is needed (C1 checks it)']);
  });

  it('a template that still lists ids: they are the fallback, and a scenario check outside them is named', () => {
    const listed = { ...CONTRACT, properties: { ...CONTRACT.properties, trigger_checks: { type: 'array', items: { type: 'object', required: ['id', 'met'], properties: { id: { type: 'string', enum: P2P.checks }, met: { type: ['boolean', 'null'] } } } } } };
    const fields = keyOutputFields(parsed(form({ outputContract: listed })));
    expect(caseKeyOutputFields(fields, null).find((f) => f.compare === 'by_id')).toMatchObject({ ids: P2P.checks });
    expect(caseKeyOutputFields(fields, null).find((f) => f.compare === 'by_id')!.idsMissing).toBeUndefined();
    const rm = caseKeyOutputFields(fields, RM);
    expect(rm.find((f) => f.compare === 'by_id')).toMatchObject({ ids: RM.checks, outsideContract: RM.checks });
    expect(caseOutputProblems(rm, { trigger_verification: 'met', trigger_checks: met(RM.checks) }, 'TD-02')).toEqual([
      { field: 'trigger_checks', message: 'TD-02: Trigger checks: scenario US-SCN-RM checks incoming_total, outflow_share, distinct_beneficiaries, which the template’s output contract doesn’t allow; ask the PM', owner: 'template' },
    ]);
  });

  it('a case gives each of its own scenario’s checks; another scenario’s check is named with the case’s list', () => {
    const fields = keyOutputFields(parsed(form()));
    const p2p = caseKeyOutputFields(fields, P2P);
    const rm = caseKeyOutputFields(fields, RM);
    expect(caseOutputProblems(p2p, { trigger_verification: 'met', trigger_checks: met(P2P.checks) }, 'TD-01')).toEqual([]);
    expect(caseOutputProblems(rm, { trigger_verification: 'not_met', trigger_checks: met(RM.checks, false) }, 'TD-02')).toEqual([]);
    // can't tell is a value (strict null).
    expect(caseOutputProblems(rm, { trigger_verification: 'unable_to_verify', trigger_checks: [...met(RM.checks.slice(0, 2)), { id: 'distinct_beneficiaries', met: null }] }, 'TD-04')).toEqual([]);
    expect(caseOutputProblems(rm, { trigger_verification: 'met', trigger_checks: met(P2P.checks) }, 'TD-02').map((p) => p.message)).toEqual([
      'TD-02: Trigger checks: incoming_total met is needed (yes, no or can’t tell; C1 checks it)',
      'TD-02: Trigger checks: outflow_share met is needed (yes, no or can’t tell; C1 checks it)',
      'TD-02: Trigger checks: distinct_beneficiaries met is needed (yes, no or can’t tell; C1 checks it)',
      'TD-02: Trigger checks: credit_count is not one of the checks of scenario US-SCN-RM (incoming_total, outflow_share, distinct_beneficiaries)',
      'TD-02: Trigger checks: distinct_senders is not one of the checks of scenario US-SCN-RM (incoming_total, outflow_share, distinct_beneficiaries)',
      'TD-02: Trigger checks: ratio_to_average is not one of the checks of scenario US-SCN-RM (incoming_total, outflow_share, distinct_beneficiaries)',
    ]);
    // The dataset gives no checks for the case: the template's to fix (the PM asks Studio), not the author's.
    expect(caseOutputProblems(caseKeyOutputFields(fields, null), { trigger_verification: 'met' }, 'TD-09')).toEqual([
      { field: 'trigger_checks', message: 'TD-09: the project’s dataset doesn’t give the checks of this case’s scenario, so Trigger checks can’t be listed; ask the PM', owner: 'template' },
    ]);
  });

  it('the task checks use each case’s scenario: four scenarios in one task, a case without checks is the template’s', () => {
    const f = parsed(form());
    const done = output([
      kase('TD-01', 'TRG-US-1022', { trigger_verification: 'met', trigger_checks: met(P2P.checks) }),
      kase('TD-02', 'TRG-US-2001', { trigger_verification: 'not_met', trigger_checks: met(RM.checks, false) }),
      kase('TD-03', 'TRG-US-3001', { trigger_verification: 'met', trigger_checks: met(STR.checks) }),
    ]);
    expect(outputProblems(f, done)).toEqual([]);
    // The RM case given the P2P checks: its own are asked for, by name.
    const wrong = output([kase('TD-02', 'TRG-US-2001', { trigger_verification: 'met', trigger_checks: met(P2P.checks) })]);
    const msgs = outputProblems(f, wrong).map((p) => p.message);
    expect(msgs).toContain('TD-02: Trigger checks: incoming_total met is needed (yes, no or can’t tell; C1 checks it)');
    expect(msgs).toContain('TD-02: Trigger checks: credit_count is not one of the checks of scenario US-SCN-RM (incoming_total, outflow_share, distinct_beneficiaries)');
    // A fixture whose scenario the dataset doesn't give: one problem, the template's.
    const none = outputProblems(f, output([kase('TD-09', 'TRG-US-9999', { trigger_verification: 'met' })]));
    expect(none).toEqual([{ section: 'cases', path: 'cases.cases[0].expected.outputs.trigger_checks', message: 'TD-09: the project’s dataset doesn’t give the checks of this case’s scenario, so Trigger checks can’t be listed; ask the PM', owner: 'template' }]);
    // A dataset version from before §9 (no scenarios at all): the same.
    expect(outputProblems(f, done, ctx()).filter((p) => p.owner === 'template')).toHaveLength(3);
    // The template's own worked example (no project): its ids are the ones it gives, each with met.
    expect(outputProblems(f, done, null)).toEqual([]);
  });

  it('caseScenarioFor reads the case’s fixture in the project’s dataset only', () => {
    const fx = (caseId: string, datasetVersion = 2, datasetAlias = 'uc1-us-v2') => ({ datasetAlias, datasetVersion, caseId });
    expect(caseScenarioFor(CTX, fx('TRG-US-2001'))).toEqual(RM);
    expect(caseScenarioFor(CTX, fx('TRG-US-9999'))).toBeNull();
    expect(caseScenarioFor(CTX, fx('TRG-US-2001', 1))).toBeUndefined();
    expect(caseScenarioFor(CTX, fx('TRG-US-2001', 2, 'other-dataset'))).toBeUndefined();
    expect(caseScenarioFor(CTX, null)).toBeUndefined();
    expect(caseScenarioFor(null, fx('TRG-US-2001'))).toBeUndefined();
  });

  it('a new fixture keeps only the values its own checks take; the export orders by the case’s scenario', () => {
    const fields = keyOutputFields(parsed(form()));
    const given = { trigger_verification: 'met', trigger_checks: [...met(P2P.checks), { id: 'outflow_share', met: false }] };
    expect(outputsForCase(caseKeyOutputFields(fields, RM), given)).toEqual({ trigger_verification: 'met', trigger_checks: [{ id: 'outflow_share', met: false }] });
    expect(outputsForCase(caseKeyOutputFields(fields, STR), { trigger_checks: met(P2P.checks) })).toBeUndefined();
    // Nothing known about the new case: kept as is.
    expect(outputsForCase(caseKeyOutputFields(fields, null), given)).toEqual(given);
    expect(outputsForCase(fields, undefined)).toBeUndefined();
    // Export: the scenario's order, only id and met (observed isn't graded).
    const shuffled = { trigger_verification: 'not_met', trigger_checks: [{ id: 'distinct_beneficiaries', met: false, observed: 1 }, { id: 'incoming_total', met: null }, { id: 'outflow_share', met: false }] };
    expect(keyOutputsOf(caseKeyOutputFields(fields, RM), shuffled)).toEqual({ trigger_verification: 'not_met', trigger_checks: [{ id: 'incoming_total', met: null }, { id: 'outflow_share', met: false }, { id: 'distinct_beneficiaries', met: false }] });
  });

  it('a proposal (AI from the SME’s document) is kept to the case’s own checks', () => {
    const fields = keyOutputFields(parsed(form()));
    const raw = { trigger_verification: 'met', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'outflow_share', met: true }] };
    expect(cleanKeyOutputs(caseKeyOutputFields(fields, RM), raw, 'Case TRG-US-2001')).toEqual({
      outputs: { trigger_verification: 'met', trigger_checks: [{ id: 'outflow_share', met: true }] },
      dropped: ['Case TRG-US-2001: Trigger checks: “credit count” isn’t one of the checks of scenario US-SCN-RM (incoming_total, outflow_share, distinct_beneficiaries).'],
    });
    expect(cleanKeyOutputs(caseKeyOutputFields(fields, null), raw, 'Case TRG-US-9999')).toEqual({
      outputs: { trigger_verification: 'met' },
      dropped: ['Case TRG-US-9999: the project’s dataset doesn’t give the checks of this case’s scenario, so no Trigger checks value was kept.'],
    });
  });

  it('decisions come from the template’s output contract, never a fixed list (the two new UC1 US v2 decisions included)', () => {
    const f = parsed(form());
    expect(decisionsOf(f)).toEqual(DECISIONS);
    const full = { trigger_verification: 'met', trigger_checks: met(P2P.checks) };
    for (const d of ['sanctions_specialist_referral', 'duplicate_of_existing_case']) expect(outputProblems(f, output([kase('TD-01', 'TRG-US-1022', full, d)]))).toEqual([]);
    expect(outputProblems(f, output([kase('TD-01', 'TRG-US-1022', full, 'close_case')])).map((p) => p.message)).toEqual([`TD-01: "close_case" is not an allowed decision (${DECISIONS.join(', ')})`]);
    // Another template's list is that template's own: the same decision is refused there.
    const older = parsed(form({ outputContract: { ...CONTRACT, properties: { ...CONTRACT.properties, decision: { type: 'string', enum: DECISIONS.slice(0, 5) } } } }));
    expect(outputProblems(older, output([kase('TD-01', 'TRG-US-1022', full, 'sanctions_specialist_referral')])).map((p) => p.message)).toEqual([`TD-01: "sanctions_specialist_referral" is not an allowed decision (${DECISIONS.slice(0, 5).join(', ')})`]);
  });
});
