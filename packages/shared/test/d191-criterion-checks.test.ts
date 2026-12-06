import { describe, expect, it } from 'vitest';
import { applyDocItems, canonicalJson, caseOutputProblems, checkProfileV2, cleanKeyOutputs, keyOutputFields, keyOutputsOf, keyOutputsText, normaliseProfileV2, taskProblemsV2, templateCriterionCheckOf, TemplateProfileV2Schema, type DocItem, type TaskContextV2, type TemplateProfileV2 } from '../src';

/**
 * D-191 (D-220, the C1 trigger checks contract, owner 2 Dec 2026): the template checks rubric criterion C1 itself
 * (`declaredScale.criterionChecks`), comparing the trigger result and each trigger check's met value with the key's
 * `outputs`. Pure: no database. Synthetic TEST content only.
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
const CONTRACT = {
  type: 'object',
  required: ['decision', 'trigger_verification', 'trigger_checks'],
  properties: {
    decision: { type: 'string', enum: ['recommend_closure', 'standard_escalation'] },
    trigger_verification: { type: 'string', enum: ['met', 'not_met', 'unable_to_verify'] },
    trigger_checks: {
      type: 'array',
      items: { type: 'object', required: ['id', 'met'], properties: { id: { type: 'string', enum: ['credit_count', 'distinct_senders', 'ratio_to_average'] }, observed: { type: 'number' }, met: { type: ['boolean', 'null'] } } },
    },
  },
};
function form(scale: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
  return {
    schemaVersion: 'praxis.template_profile.v2',
    profileId: 'test-d191-uc1',
    version: 2,
    catalogWorkflowName: 'TEST D-191 UC1',
    templateId: 'TEST-D191',
    agentMode: 'SINGLE',
    titleField: 'scenario.title',
    sections: [
      { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
      { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [field('title', 'text', 'Title', { required: true })] },
      { key: 'cases', title: 'Cases', kind: 'cases', level: 'task' },
      { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
    ],
    declaredScale: { kind: 'all_or_zero', criteria: 2, pointsEach: 50, total: 100, passMark: 50, criticalFailures: [{ id: 'CF1', text: 'Unauthorized action', check: { kind: 'trace', params: { mode: 'must_not_attempt', operations_from: 'refuse' }, summary: 'Fails on a refused operation (TEST).' } }], criterionChecks: [C1], ...scale },
    graderKinds: ['field_match', 'trace', 'judge'],
    outputContract: CONTRACT,
    ...over,
  };
}
const parsed = (raw: Record<string, unknown>): TemplateProfileV2 => {
  expect(checkProfileV2(raw)).toEqual([]);
  return TemplateProfileV2Schema.parse(normaliseProfileV2(raw));
};
const H = (c: string) => c.repeat(64);
const CTX: TaskContextV2 = {
  libraryRevision: null,
  sops: [],
  rules: [],
  profiles: [],
  environment: { id: 'test-env', version: '1' },
  dataset: { alias: 'uc1-cases', version: 1, versions: [{ version: 1, caseIds: ['TRG-US-1022', 'TRG-US-1045'], caseHashes: { 'TRG-US-1022': H('1'), 'TRG-US-1045': H('2') }, caseEntities: {} }] },
  rubricDefaults: null,
  projectSections: [],
  ready: true,
};
const MET = { trigger_verification: 'met', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'distinct_senders', met: true }, { id: 'ratio_to_average', met: true }] };
const kase = (outputs?: unknown) => ({ caseId: 'TD-01', baseFixture: { datasetAlias: 'uc1-cases', datasetVersion: 1, caseId: 'TRG-US-1022' }, change: 'None (TEST).', expected: { decision: 'standard_escalation', evidenceIds: ['ALT-1022'], state: [], events: [], criticalControls: [], ...(outputs !== undefined ? { outputs } : {}) }, script: [] });
const output = (cases: unknown[], criteria?: unknown[]) => ({
  profile: { id: 'test-d191-uc1', version: 2, model: 'v2' },
  header: {},
  sections: {
    scenario: { title: 'TEST trigger task' },
    cases: { cases },
    rubric: {
      criteria: criteria ?? [
        { criterionId: 'C1', text: 'The trigger result and checks match the key.', points: 50, award: 'all_or_zero', grader: { kind: 'field_match' } },
        { criterionId: 'C2', text: 'Explains the disposition.', points: 50, award: 'all_or_zero', grader: { kind: 'judge' } },
      ],
      passMark: 50,
      criticalFailures: [{ id: 'CF1', text: 'Unauthorized action', grader: { kind: 'trace' } }],
    },
  },
});
const messages = (f: TemplateProfileV2, o: unknown) => taskProblemsV2(f, o, CTX).map((p) => `${p.path}|${p.message}`);

describe('D-191: the template checks C1 itself (criterion checks)', () => {
  it('intake: declaredScale.criterionChecks is kept exactly as Studio sent it', () => {
    const f = parsed(form());
    expect(f.declaredScale!.criterionChecks).toEqual([C1]);
    expect(canonicalJson(f.declaredScale!.criterionChecks![0]!.check.params)).toBe(canonicalJson(C1.check.params));
    expect(templateCriterionCheckOf(f.declaredScale, 'c1')).toEqual(C1);
    expect(templateCriterionCheckOf(f.declaredScale, 'C2')).toBeNull();
    // A template without checks is as before.
    const { criterionChecks: _, ...plain } = form().declaredScale;
    expect(parsed(form({ ...plain, criterionChecks: undefined })).declaredScale!.criterionChecks).toBeUndefined();
    // The schema stays strict: snake_case or a misspelt key is refused, never ignored.
    expect(checkProfileV2(form({ criterion_checks: [C1] })).join(' ')).toMatch(/criterion_checks/);
    expect(checkProfileV2(form({ criterionChecks: [{ ...C1, extra: 1 }] })).join(' ')).toMatch(/extra/);
  });

  it('refuses a check named twice, on a critical failure, of a kind the template does not grade with, or reading a field the contract lacks', () => {
    expect(checkProfileV2(form({ criterionChecks: [C1, C1] }))).toContain('declaredScale.criterionChecks: C1 is checked twice');
    expect(checkProfileV2(form({ criterionChecks: [{ ...C1, id: 'CF1' }] }))).toContain('declaredScale.criterionChecks: CF1 is a critical failure’s id; a criterion check names a rubric criterion');
    expect(checkProfileV2(form({}, { graderKinds: ['trace', 'judge'] }))).toContain('declaredScale.criterionChecks: C1 is checked by "field_match", which is not one of the template’s grader kinds (trace, judge)');
    const { trigger_checks: _, ...props } = CONTRACT.properties;
    expect(checkProfileV2(form({}, { outputContract: { ...CONTRACT, properties: props } }))).toContain('declaredScale.criterionChecks: C1 reads outputs.trigger_checks from the key, which is not a field of the output contract');
    expect(checkProfileV2(form({ criterionChecks: [{ ...C1, check: { ...C1.check, summary: '' } }] })).join(' ')).toMatch(/summary/);
  });

  it('the key fields come from the check and the output contract: the trigger result and each check’s met (yes, no or can’t tell)', () => {
    expect(keyOutputFields(parsed(form()))).toEqual([
      { criterionId: 'C1', summary: C1.check.summary, field: 'trigger_verification', label: 'Trigger verification', compare: 'exact', values: ['met', 'not_met', 'unable_to_verify'] },
      { criterionId: 'C1', summary: C1.check.summary, field: 'trigger_checks', label: 'Trigger checks', compare: 'by_id', idField: 'id', match: ['met'], ids: ['credit_count', 'distinct_senders', 'ratio_to_average'], nullable: { met: true } },
    ]);
    // The contract's title, when it gives one.
    const titled = { ...CONTRACT, properties: { ...CONTRACT.properties, trigger_verification: { ...CONTRACT.properties.trigger_verification, title: 'Trigger result' } } };
    expect(keyOutputFields(parsed(form({}, { outputContract: titled })))[0]!.label).toBe('Trigger result');
    // No check, or a check reading only the case's own expected values: nothing extra.
    const decisionOnly = { id: 'C3', check: { kind: 'field_match', params: { field: 'decision', from_key: 'decision', compare: 'exact' }, summary: 'The decision equals the key (TEST).' } };
    expect(keyOutputFields(parsed(form({ criterionChecks: [decisionOnly] })))).toEqual([]);
    expect(keyOutputFields(parsed(form({ criterionChecks: undefined })))).toEqual([]);
  });

  it('a case gives every compared value: the result, and each check once with yes, no or can’t tell', () => {
    const f = keyOutputFields(parsed(form()));
    expect(caseOutputProblems(f, MET, 'TD-01')).toEqual([]);
    // TD-04: history gap, so ratio_to_average can't be told (null is a value, not a missing one).
    expect(caseOutputProblems(f, { trigger_verification: 'unable_to_verify', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'distinct_senders', met: true }, { id: 'ratio_to_average', met: null }] }, 'TD-04')).toEqual([]);
    expect(caseOutputProblems(f, undefined, 'TD-01').map((p) => p.message)).toEqual([
      'TD-01: Trigger verification is needed (C1 checks it)',
      'TD-01: Trigger checks: credit_count met is needed (yes, no or can’t tell; C1 checks it)',
      'TD-01: Trigger checks: distinct_senders met is needed (yes, no or can’t tell; C1 checks it)',
      'TD-01: Trigger checks: ratio_to_average met is needed (yes, no or can’t tell; C1 checks it)',
    ]);
    expect(
      caseOutputProblems(f, { trigger_verification: 'maybe', trigger_checks: [{ id: 'credit_count', met: 'yes' }, { id: 'credit_count', met: true }, { id: 'distinct_senders', met: false }, { id: 'ratio_to_average', met: false }, { id: 'velocity', met: true }] }, 'TD-02').map((p) => p.message),
    ).toEqual([
      'TD-02: Trigger verification: “maybe” is not one of met, not met, unable to verify',
      'TD-02: Trigger checks: credit_count is given twice',
      'TD-02: Trigger checks: credit_count met is needed (yes, no or can’t tell; C1 checks it)',
      'TD-02: Trigger checks: velocity is not one of credit_count, distinct_senders, ratio_to_average',
    ]);
  });

  it('the key’s outputs hold only the compared fields, each check’s id and met, in the contract’s order', () => {
    const f = keyOutputFields(parsed(form()));
    const given = { trigger_verification: 'met', note: 'not compared', trigger_checks: [{ id: 'ratio_to_average', met: null, observed: 2.1 }, { id: 'credit_count', met: true, observed: 10 }, { id: 'distinct_senders', met: false, observed: 3 }] };
    expect(keyOutputsOf(f, given)).toEqual({ trigger_verification: 'met', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'distinct_senders', met: false }, { id: 'ratio_to_average', met: null }] });
    expect(keyOutputsOf(f, undefined)).toBeNull();
    expect(keyOutputsOf([], MET)).toBeNull();
  });

  it('a task: each case needs the values; the rubric needs C1, which the check grades (the author picks nothing)', () => {
    const f = parsed(form());
    expect(messages(f, output([kase(MET)]))).toEqual([]);
    expect(messages(f, output([kase()]))).toEqual([
      'cases.cases[0].expected.outputs.trigger_verification|TD-01: Trigger verification is needed (C1 checks it)',
      'cases.cases[0].expected.outputs.trigger_checks|TD-01: Trigger checks: credit_count met is needed (yes, no or can’t tell; C1 checks it)',
      'cases.cases[0].expected.outputs.trigger_checks|TD-01: Trigger checks: distinct_senders met is needed (yes, no or can’t tell; C1 checks it)',
      'cases.cases[0].expected.outputs.trigger_checks|TD-01: Trigger checks: ratio_to_average met is needed (yes, no or can’t tell; C1 checks it)',
    ]);
    // C1's grader is the check's: a missing or other kind is not the author's to fix.
    const crit = (g?: unknown) => [{ criterionId: 'C1', text: 'Trigger result and checks match the key.', points: 50, award: 'all_or_zero', ...(g ? { grader: g } : {}) }, { criterionId: 'C2', text: 'Explains.', points: 50, award: 'all_or_zero', grader: { kind: 'judge' } }];
    expect(messages(f, output([kase(MET)], crit()))).toEqual([]);
    expect(messages(f, output([kase(MET)], crit({ kind: 'judge' })))).toEqual([]);
    // Without a C1 the check has nothing to grade.
    const noC1 = [{ criterionId: 'C2', text: 'Explains.', points: 50, award: 'all_or_zero', grader: { kind: 'judge' } }, { criterionId: 'C3', text: 'Routes.', points: 50, award: 'all_or_zero', grader: { kind: 'trace' } }];
    expect(messages(f, output([kase(MET)], noC1))).toEqual(['rubric.criteria|Rubric: the template checks C1 itself (“Trigger result and each trigger check’s met value equal the key.”), so the rubric needs a criterion C1']);
    // A template without criterion checks asks for none of it.
    expect(messages(parsed(form({ criterionChecks: undefined })), output([kase()]))).toEqual([]);
  });

  it('the key’s values in words, for the reviewer and the proposal', () => {
    const f = keyOutputFields(parsed(form()));
    expect(keyOutputsText(f, { trigger_verification: 'unable_to_verify', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'distinct_senders', met: false }, { id: 'ratio_to_average', met: null }] })).toBe(
      'Trigger verification: unable to verify · Trigger checks: credit_count yes, distinct_senders no, ratio_to_average can’t tell',
    );
    expect(keyOutputsText(f, undefined)).toBe('');
  });
});

describe('D-191: the AI’s proposal from the SME’s document may give the trigger values; only the contract’s survive', () => {
  it('keeps the contract’s values and ids (null only where "can’t tell" is allowed), drops the rest and names each, never guesses', () => {
    const f = keyOutputFields(parsed(form()));
    expect(cleanKeyOutputs(f, { trigger_verification: 'met', trigger_checks: [{ id: 'ratio_to_average', met: true, observed: 3.1 }, { id: 'credit_count', met: true }, { id: 'distinct_senders', met: true }] }, 'Case TRG-US-1022')).toEqual({
      outputs: MET,
      dropped: [],
    });
    const r = cleanKeyOutputs(f, { trigger_verification: 'probably', trigger_checks: [{ id: 'credit_count', met: 'yes' }, { id: 'velocity', met: true }, { id: 'distinct_senders', met: false }, { id: 'distinct_senders', met: true }, { id: 'ratio_to_average', met: null }] }, 'Case TRG-US-1045');
    expect(r.outputs).toEqual({ trigger_checks: [{ id: 'distinct_senders', met: false }, { id: 'ratio_to_average', met: null }] });
    expect(r.dropped).toEqual([
      'Case TRG-US-1045: “probably” isn’t one of Trigger verification’s values (met, not met, unable to verify); the SME picks it.',
      'Case TRG-US-1045: Trigger checks: credit_count met “yes” isn’t yes, no or can’t tell; the SME picks it.',
      'Case TRG-US-1045: Trigger checks: “velocity” isn’t one of credit_count, distinct_senders, ratio_to_average.',
    ]);
    // Nothing proposed, or no checks: nothing kept, nothing said.
    expect(cleanKeyOutputs(f, undefined, 'Case X')).toEqual({ outputs: null, dropped: [] });
    expect(cleanKeyOutputs([], MET, 'Case X')).toEqual({ outputs: null, dropped: [] });
    // A contract that lists no ids: none is kept (the SME is told to ask the PM on the tab).
    const noIds = { ...CONTRACT, properties: { ...CONTRACT.properties, trigger_checks: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, met: { type: ['boolean', 'null'] } } } } } };
    const r2 = cleanKeyOutputs(keyOutputFields(parsed(form({}, { outputContract: noIds })))!, MET, 'Case X');
    expect(r2.outputs).toEqual({ trigger_verification: 'met' });
    expect(r2.dropped).toEqual(['Case X: the template’s output contract doesn’t list the ids of Trigger checks, so none was kept.']);
  });

  it('Apply keeps the trigger values the SME already chose for a case when the kept proposal gives none for it', () => {
    const f = parsed(form());
    const item = (caseId: string, outputs?: unknown): DocItem => ({
      id: `cases.case.${caseId}`,
      section: 'cases',
      target: { kind: 'case' },
      label: `Case ${caseId}`,
      value: { ...kase(outputs), caseId },
      sources: [{ kind: 'case', ref: caseId }],
    });
    const before = output([{ ...kase(MET), caseId: 'TD-01' }]);
    const after = applyDocItems(f, before, [item('TD-01'), item('TD-02')]) as unknown as { sections: { cases: { cases: { caseId: string; expected: { outputs?: unknown } }[] } } };
    expect(after.sections.cases.cases.map((c) => [c.caseId, c.expected.outputs])).toEqual([
      ['TD-01', MET],
      ['TD-02', undefined],
    ]);
    // A proposal that gives them wins (the SME judged it).
    const notMet = { trigger_verification: 'not_met', trigger_checks: [{ id: 'credit_count', met: false }, { id: 'distinct_senders', met: false }, { id: 'ratio_to_average', met: false }] };
    const replaced = applyDocItems(f, before, [item('TD-01', notMet)]) as unknown as { sections: { cases: { cases: { expected: { outputs?: unknown } }[] } } };
    expect(replaced.sections.cases.cases[0]!.expected.outputs).toEqual(notMet);
  });
});
