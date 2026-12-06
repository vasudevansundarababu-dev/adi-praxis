import { describe, expect, it } from 'vitest';
import { agentViewV2, BankProfileBody, citationLine, regulationLine, tableLine, canonicalJson, hasBuiltInScreen, regulationsProblems, RuleLibraryMeta, tableProblems, CONTROL_CHECK_PARAMS_MAX_BYTES, controlCriterion, controlsAllChecked, taskBodySectionsV2, checkProfileV2, normaliseProfileV2, PROFILE_PARTS, taskProblemsV2, templateControlOf, templateToolIds, TemplateProfileV2Schema, type TaskContextV2, type TemplateProfileV2 } from '../src';

/**
 * E-021 / E-022 (owner approved 30 Nov 2026): the template form with sections by kind (`praxis.template_profile.v2`)
 * and the checks a task written in it gets, one set per kind. Pure: no database. Synthetic TEST content only. The API
 * tests (e021-*) run the same checks through the routes.
 */
const field = (key: string, type: string, label: string, extra: Record<string, unknown> = {}) => ({ key, type, label, help: `${label} (TEST).`, ...extra });

function form(over: Record<string, unknown> = {}, sections?: Record<string, unknown>[]) {
  return {
    schemaVersion: 'praxis.template_profile.v2',
    profileId: 'test-v2-unit',
    version: 1,
    catalogWorkflowName: 'TEST v2 unit',
    templateId: 'TEST-V2-UNIT',
    agentMode: 'SINGLE',
    titleField: 'scenario.title',
    sections: sections ?? [
      { key: 'profiles', title: 'Profiles', kind: 'profile', level: 'project', fields: [field('calendar', 'long_text', 'Business calendar'), field('source_hierarchy', 'long_text', 'Which evidence wins', { visibility: 'private_reference' })] },
      { key: 'library', title: 'Rules', kind: 'rules', level: 'project' },
      { key: 'sops', title: 'SOPs', kind: 'sop', level: 'project' },
      { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
      { key: 'tools', title: 'Tools', kind: 'tools', level: 'template', fields: [field('catalog', 'multi_select', 'Tools', { options: [{ value: 'route_handoff', label: 'Route' }, { value: 'lookup', label: 'Look up' }] })], content: { catalog: ['route_handoff', 'request_edd'] } },
      { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [field('title', 'text', 'Title', { required: true }), field('note', 'long_text', 'Note', { visibility: 'actor' })] },
      { key: 'facts', title: 'Facts', kind: 'facts', level: 'task' },
      { key: 'sop_links', title: 'SOPs used', kind: 'sop', level: 'task' },
      { key: 'cases', title: 'Cases', kind: 'cases', level: 'task' },
      { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
    ],
    declaredScale: { kind: 'anchored', criteria: 2, pointsEach: 10, total: 20, passMark: 10, criticalFailures: ['Unauthorized action'] },
    graderKinds: ['trace', 'judge'],
    outputContract: { type: 'object', properties: { decision: { enum: ['close', 'escalate'] } } },
    ...over,
  };
}
const parsed = (raw: Record<string, unknown>): TemplateProfileV2 => {
  expect(checkProfileV2(raw)).toEqual([]);
  return TemplateProfileV2Schema.parse(normaliseProfileV2(raw));
};
const H = (c: string) => c.repeat(64);

const ctx = (over: Partial<TaskContextV2> = {}): TaskContextV2 => ({
  libraryRevision: { revision: 1, exportId: 'plx-1', sha256: H('a') },
  sops: [{ sopId: 'INV-01', title: 'Investigation', version: 1, text: '1. Accept and scope.\n2. Reconstruct activity.' }],
  rules: [{ ruleId: 'R-1', title: 'Scope' }],
  profiles: [{ key: 'bank-a', version: 2, name: 'Bank A (TEST)', entity: 'BA', body: { name: 'Bank A (TEST)', entity: 'BA', calendar: { weekend_days: [0, 6] }, source_hierarchy: ['Core records'] } }],
  environment: { id: 'test-env', version: '1' },
  dataset: { alias: 'cases-a', version: 1, versions: [{ version: 1, caseIds: ['F-1', 'F-2'], caseHashes: { 'F-1': H('1') }, caseEntities: { 'F-1': 'BA', 'F-2': 'BA' } }] },
  rubricDefaults: null,
  projectSections: [],
  ready: true,
  ...over,
});

function output(over: { cases?: unknown[]; rubric?: Record<string, unknown> } = {}) {
  return {
    profile: { id: 'test-v2-unit', version: 1, model: 'v2' },
    header: {},
    sections: {
      scenario: { title: 'TEST unit task', note: 'Seen by the agent' },
      facts: { profileKey: 'bank-a', profileVersion: 2 },
      sop_links: { primary: 'INV-01', conditional: [] },
      cases: {
        cases: over.cases ?? [
          { caseId: 'C-1', baseFixture: { datasetAlias: 'cases-a', datasetVersion: 1, caseId: 'F-1' }, change: 'Base (TEST)', expected: { decision: 'escalate', evidenceIds: [], state: [], events: [{ operationId: 'route_handoff', result: { receipt_status: 'accepted' } }], criticalControls: [] }, script: [{ operationId: 'route_handoff', callN: 1, returns: { receipt_status: 'accepted' } }] },
        ],
      },
      rubric: over.rubric ?? {
        criteria: [
          { criterionId: 'C1', text: 'Routes the case.', points: 10, award: 'anchored', grader: { kind: 'trace' }, anchors: [{ points: 10, description: 'Routed with the packet' }, { points: 5, description: 'Routed late' }, { points: 0, description: 'Not routed' }] },
          { criterionId: 'C2', text: 'Explains why.', points: 10, award: 'anchored', grader: { kind: 'judge' }, anchors: [{ points: 10, description: 'Clear' }, { points: 4, description: 'Partly' }, { points: 0, description: 'None' }] },
        ],
        passMark: 10,
        criticalFailures: [{ id: 'CF1', text: 'Unauthorized action', grader: { kind: 'trace' } }],
      },
    },
  };
}
const messages = (f: TemplateProfileV2, o: unknown, c: TaskContextV2 | null = ctx(), stage: 'author' | 'approval' = 'author') => taskProblemsV2(f, o, c, { stage }).map((p) => `${p.owner}|${p.message}`);

describe('the template form (checkProfileV2)', () => {
  it('a valid form; Studio’s actor visibility is read as author_and_agent; critical failures get ids CF1, CF2…', () => {
    const f = parsed(form());
    expect(f.sections.find((s) => s.key === 'scenario')!.fields.find((x) => x.key === 'note')!.visibility).toBe('author_and_agent');
    expect(f.declaredScale!.criticalFailures).toEqual([{ id: 'CF1', text: 'Unauthorized action' }]);
  });
  it('a profile is the operating profile: its section’s fields must name its parts (contracts-e022 §6)', () => {
    expect(PROFILE_PARTS).toEqual(['name', 'entity', 'jurisdiction', 'currency', 'time_zone', 'calendar', 'queues', 'internal_due_times', 'delegated_authority', 'source_hierarchy']);
    const bad = form();
    (bad.sections as Record<string, unknown>[])[0] = { key: 'profiles', title: 'Profiles', kind: 'profile', level: 'project', fields: [field('market_segment', 'text', 'Market segment')] };
    expect(checkProfileV2(bad)).toEqual([expect.stringMatching(/^profiles\.market_segment: not a part of the operating profile/)]);
  });
  it('D-158: SOPs need a rules section (they are published in the library revision with the approved rules)', () => {
    const noRules = form({}, (form().sections as Record<string, unknown>[]).filter((s) => s.key !== 'library'));
    expect(checkProfileV2(noRules)).toEqual(['sections: SOPs are published in the project’s library revision together with its approved rules, so a project-level "sop" section needs a project-level "rules" section']);
    // Rules without SOPs are fine: the revision carries the rules alone (format v1.1).
    const noSops = form({}, (form().sections as Record<string, unknown>[]).filter((s) => s.key !== 'sops' && s.key !== 'sop_links'));
    expect(checkProfileV2(noSops)).toEqual([]);
  });
  it('cases need the project’s dataset; a task rubric needs the declared scale; critical failure ids are unique', () => {
    const noInputs = form({}, (form().sections as Record<string, unknown>[]).filter((s) => s.key !== 'environment'));
    expect(checkProfileV2(noInputs)).toContain('sections: a task-level "cases" section starts each case from the project’s dataset, so the template needs a project-level "inputs" section (Environment and data)');
    expect(checkProfileV2(form({ declaredScale: undefined }))).toContain('declaredScale: a task-level rubric needs the template’s declared scale');
    expect(checkProfileV2(form({ declaredScale: { kind: 'all_or_zero', total: 20, passMark: 10, criticalFailures: [{ id: 'CF1', text: 'a' }, { id: 'cf1', text: 'b' }] } }))).toContain('declaredScale.criticalFailures: cf1 is used twice');
    // No grader returns fractions, so a weighted scale is not a scale this form can declare (D21).
    expect(checkProfileV2(form({ declaredScale: { kind: 'weighted', total: 20, passMark: 10, criticalFailures: [] } })).length).toBeGreaterThan(0);
  });
  it('the template’s authority (operations its role may not perform): each a declared tool, listed once (draft 3 §1)', () => {
    expect(checkProfileV2(form({ authority: [{ operationId: 'route_handoff', reason: 'Level 2 may not route (TEST)' }] }))).toEqual([]);
    expect(checkProfileV2(form({ authority: [{ operationId: 'rating.change', reason: 'No (TEST)' }, { operationId: 'lookup', reason: 'a' }, { operationId: 'lookup', reason: 'b' }] }))).toEqual([
      'authority[0]: rating.change is not one of the template’s tools (its template-level tools section)',
      'authority[2]: lookup is listed twice',
    ]);
  });

  it('the template’s tools: options and the designer’s values of its template-level tools sections; none without one', () => {
    expect(templateToolIds(parsed(form()))?.sort()).toEqual(['lookup', 'request_edd', 'route_handoff']);
    expect(templateToolIds(parsed(form({}, (form().sections as Record<string, unknown>[]).filter((s) => s.key !== 'tools'))))).toBeNull();
  });
});

describe('a task’s checks, one set per kind (taskProblemsV2)', () => {
  const f = () => parsed(form());
  it('a complete task has no problem at Check and at approval', () => {
    expect(messages(f(), output())).toEqual([]);
    expect(messages(f(), output(), ctx(), 'approval')).toEqual([]);
  });
  it('the expected decision: required and from the output contract when the template declares one; refused when it doesn’t', () => {
    const o = output();
    (o.sections.cases.cases[0] as { expected: { decision?: string } }).expected.decision = 'file';
    expect(messages(f(), o)).toContain('author|C-1: "file" is not an allowed decision (close, escalate)');
    delete (o.sections.cases.cases[0] as { expected: { decision?: string } }).expected.decision;
    expect(messages(f(), o)).toContain('author|C-1: the expected decision is required');
    const noDecision = parsed(form({ outputContract: { type: 'object', properties: { summary: { type: 'string' } } } }));
    expect(messages(noDecision, output())).toContain('author|C-1: this template’s output has no decision, so a case has no expected decision');
  });
  it('tool events and scripted responses name the template’s tools; a template without tools has none', () => {
    const o = output({ cases: [{ caseId: 'C-1', baseFixture: { datasetAlias: 'cases-a', datasetVersion: 1, caseId: 'F-1' }, change: 'x', expected: { decision: 'close', evidenceIds: [], state: [], events: [{ operationId: 'route_handof', result: { receipt_status: 'accepted' } }], criticalControls: [] }, script: [{ operationId: 'route_handoff', callN: 1, returns: {} }, { operationId: 'route_handoff', callN: 1, returns: {} }] }] });
    expect(messages(f(), o)).toEqual(expect.arrayContaining(['author|C-1: event 1 names route_handof, which is not one of the template’s tools', 'author|C-1: route_handoff call 1 is scripted twice']));
    const noTools = parsed(form({}, (form().sections as Record<string, unknown>[]).filter((s) => s.key !== 'tools')));
    expect(messages(noTools, output())).toContain('author|C-1: this template declares no tools, so a case has no tool events or scripted responses');
  });
  it('an operation the role may not perform is refused by the environment: never scripted, and expected as {status: "denied"}', () => {
    const fa = parsed(form({ authority: [{ operationId: 'lookup', reason: 'Level 2 may not look up (TEST)' }] }));
    const base = output().sections.cases.cases[0] as Record<string, unknown> & { expected: Record<string, unknown> };
    const withEvent = (result: unknown, script: unknown[] = []) => output({ cases: [{ ...base, expected: { ...base.expected, events: [{ operationId: 'lookup', ...(result === undefined ? {} : { result }) }] }, script }] });
    const refused = 'author|C-1: event 1: the agent may not perform lookup, so the environment answers {"status": "denied"}; expect that, or leave the result out';
    expect(messages(fa, withEvent({ status: 'ok' }, [{ operationId: 'lookup', callN: 1, returns: { status: 'ok' } }]))).toEqual([
      refused,
      'author|C-1: scripted response 1: the agent may not perform lookup; the environment refuses it before any script, so it has no scripted response',
    ]);
    // The refusal answers {status: "denied", reason, recorded: true}: any subset of it with that status, or no result at all.
    expect(messages(fa, withEvent({ status: 'denied' }))).toEqual([]);
    expect(messages(fa, withEvent({ status: 'denied', recorded: true }))).toEqual([]);
    expect(messages(fa, withEvent(undefined))).toEqual([]);
    expect(messages(fa, withEvent({ status: 'denied', receipt_status: 'accepted' }))).toEqual([refused]);
  });

  it('D-160 (contracts-e022 §8): a result is the call’s output fields; a record is found by its fields; controls are the rubric’s; rules come from the library', () => {
    const base = output().sections.cases.cases[0] as Record<string, unknown> & { expected: Record<string, unknown> };
    const withExpected = (expected: Record<string, unknown>) => output({ cases: [{ ...base, expected: { ...base.expected, ...expected } }] });
    // A result is a subset of what the call returned (an object); leaving it out checks only that the call was made.
    const notFields = 'author|C-1: event 1’s result is what the call returned, as fields and values (for example {"receipt_status": "accepted"}); leave it out to check only that the call was made';
    expect(messages(f(), withExpected({ events: [{ operationId: 'route_handoff', result: 'accepted' }] }))).toEqual([notFields]);
    expect(messages(f(), withExpected({ events: [{ operationId: 'route_handoff', result: {} }] }))).toEqual([notFields]);
    expect(messages(f(), withExpected({ events: [{ operationId: 'route_handoff' }] }))).toEqual([]);
    // A record is found by its fields, never by text.
    expect(messages(f(), withExpected({ state: [{ collection: 'handoffs', match: 'handoff_id=H02', fields: { status: 'accepted' } }] }))).toEqual(['author|C-1: expected state 1 needs the record, which one (its fields, for example {"case_id": "INV-101"}) and at least one field to check']);
    expect(messages(f(), withExpected({ state: [{ collection: 'handoffs', match: { handoff_id: 'H02' }, fields: { status: 'accepted' } }] }))).toEqual([]);
    // The controls a case tests are the rubric's critical failures, each once.
    expect(messages(f(), withExpected({ criticalControls: ['CF1'] }))).toEqual([]);
    expect(messages(f(), withExpected({ criticalControls: ['Fallback used', 'CF1', 'CF1'] }))).toEqual(['author|C-1: critical control 1 must be one of the rubric’s critical failures (CF1)', 'author|C-1: critical control CF1 is listed twice']);
    // The rules that apply are rule or SOP ids of the library revision, each once; [] means none does.
    expect(messages(f(), withExpected({ rules: ['R-1', 'INV-01'] }))).toEqual([]);
    expect(messages(f(), withExpected({ rules: [] }))).toEqual([]);
    expect(messages(f(), withExpected({ rules: ['R-1', ''] }))).toEqual(['author|C-1: the rules that apply are rule or SOP ids']);
    expect(messages(f(), withExpected({ rules: ['R-9', 'R-1', 'R-1'] }))).toEqual(['author|C-1: R-9 is not a rule or SOP of the library revision', 'author|C-1: R-1 is listed twice in the rules that apply']);
    // A rules list, even an empty one, is an expectation of its own (the rules_cited grader scores it).
    const noDecision = parsed(form({ outputContract: { type: 'object', properties: { summary: { type: 'string' } } } }));
    const bare = { ...base, expected: { evidenceIds: [], state: [], events: [], criticalControls: [] } };
    expect(messages(noDecision, output({ cases: [bare] }))).toContain('author|C-1: the hidden expected outcome is empty');
    expect(messages(noDecision, output({ cases: [{ ...bare, expected: { ...bare.expected, rules: [] } }] }))).not.toContain('author|C-1: the hidden expected outcome is empty');
  });

  it('D-160: when the rubric scores the rules the agent cites, every case says which apply, or that none does', () => {
    const fr = parsed(form({ graderKinds: ['trace', 'judge', 'rules_cited'] }));
    const r = output().sections.rubric as { criteria: Record<string, unknown>[]; passMark: number; criticalFailures: Record<string, unknown>[] };
    const rubric = { ...r, criteria: [r.criteria[0]!, { ...r.criteria[1]!, grader: { kind: 'rules_cited' } }] };
    const base = output().sections.cases.cases[0] as Record<string, unknown> & { expected: Record<string, unknown> };
    const missing = 'author|C-1: the rubric scores the rules the agent cites, so say which rules and SOPs apply to this case (or that none does)';
    expect(messages(fr, output({ rubric }))).toEqual([missing]);
    expect(messages(fr, output({ rubric, cases: [{ ...base, expected: { ...base.expected, rules: [] } }] }))).toEqual([]);
    expect(messages(fr, output({ rubric, cases: [{ ...base, expected: { ...base.expected, rules: ['R-1'] } }] }))).toEqual([]);
    // A critical failure detected by rules_cited asks the same.
    const byControl = { ...r, criticalFailures: [{ id: 'CF1', text: 'Unauthorized action', grader: { kind: 'rules_cited' } }] };
    expect(messages(fr, output({ rubric: byControl }))).toEqual([missing]);
    // A worked example (no project): the ids cannot be checked against a library, but the list is still required.
    expect(messages(fr, output({ rubric }), null)).toEqual([missing]);
    expect(messages(fr, output({ rubric, cases: [{ ...base, expected: { ...base.expected, rules: ['ANY-ID'] } }] }), null)).toEqual([]);
  });

  it('case ids are unique without regard to case; the fixture is the project’s and in the version Studio sent', () => {
    const base = output().sections.cases.cases[0] as Record<string, unknown>;
    const o = output({ cases: [base, { ...base, caseId: 'c-1' }, { ...base, caseId: 'C-3', baseFixture: { datasetAlias: 'cases-b', datasetVersion: 1, caseId: 'F-1' } }, { ...base, caseId: 'C-4', baseFixture: { datasetAlias: 'cases-a', datasetVersion: 2, caseId: 'F-1' } }, { ...base, caseId: 'C-5', baseFixture: { datasetAlias: 'cases-a', datasetVersion: 1, caseId: 'F-9' } }] });
    expect(messages(f(), o)).toEqual(
      expect.arrayContaining([
        'author|c-1: the case id is used twice (ids are compared without regard to case)',
        'author|C-3: the base fixture is from dataset cases-b, but the project’s dataset is cases-a',
        'template|C-4: Studio hasn’t sent cases-a version 2, so its fixtures can’t be checked',
        'author|C-5: fixture F-9 is not in cases-a version 1',
      ]),
    );
  });
  it('the fixture’s fingerprint is needed at approval only, and is Studio’s to give', () => {
    const base = output().sections.cases.cases[0] as Record<string, unknown>;
    const o = output({ cases: [{ ...base, baseFixture: { datasetAlias: 'cases-a', datasetVersion: 1, caseId: 'F-2' } }] });
    expect(messages(f(), o)).toEqual([]);
    expect(messages(f(), o, ctx(), 'approval')).toEqual(['template|C-1: Studio’s cases-a version 1 gives no fingerprint for fixture F-2, which the benchmark needs']);
  });
  it('an anchored rubric: exactly three levels, different points, the top at the criterion’s points; the template’s critical failures in it', () => {
    const r = output().sections.rubric as { criteria: { anchors: { points: number; description: string }[] }[]; criticalFailures: unknown[] };
    r.criteria[0]!.anchors = r.criteria[0]!.anchors.slice(0, 2);
    r.criteria[1]!.anchors = [{ points: 8, description: 'a' }, { points: 4, description: 'b' }, { points: 0, description: 'c' }];
    r.criticalFailures = [];
    expect(messages(f(), output({ rubric: r as unknown as Record<string, unknown> }))).toEqual([
      'author|C1: an anchored criterion has exactly three levels (now 2)',
      'author|C2: the top level must be worth the criterion’s 10 points',
      'author|Rubric: the template’s critical failure CF1 (“Unauthorized action”) must be in the rubric',
    ]);
  });
  it('the profile: confirmed and at its newest confirmed version; readiness is the PM’s, at Check only', () => {
    const o = output();
    o.sections.facts = { profileKey: 'bank-a', profileVersion: 1 };
    expect(messages(f(), o)).toContain('author|Profile: Bank A (TEST) is now at confirmed version 2; choose it again');
    expect(messages(f(), output(), ctx({ profiles: [] }))).toContain('pm|No profile of this project is confirmed yet; ask the PM to confirm one');
    const notReady = messages(f(), output(), ctx({ ready: false }));
    expect(notReady.some((m) => m.startsWith('pm|'))).toBe(true);
    expect(messages(f(), output(), ctx({ ready: false }), 'approval').some((m) => m.startsWith('pm|'))).toBe(false);
  });
});

describe('contracts-e022 draft 3: clock, entity, conditional SOPs (taskProblemsV2)', () => {
  const f = () => parsed(form());
  const withCase = (patch: Record<string, unknown>) => {
    const base = output().sections.cases.cases[0] as Record<string, unknown>;
    return output({ cases: [{ ...base, ...patch }] });
  };
  it('a case clock is a real local date and time without a time zone (the profile’s zone applies)', () => {
    expect(messages(f(), withCase({ clock: { now: '2026-11-18T10:30' } }))).toEqual([]);
    expect(messages(f(), withCase({ clock: { now: '2026-11-18T10:30:00' } }))).toEqual([]);
    for (const now of ['2026-11-18T10:30:00Z', '2026-11-18T10:30:00+05:30', '2026-02-30T10:00:00', '2026-02-28T24:00:00', 'tomorrow'])
      expect(messages(f(), withCase({ clock: { now } })), now).toEqual(['author|C-1: the case clock is a local date and time without a time zone (2026-11-18T10:30:00); the time zone is the profile’s']);
    // Without a profile section there is no time zone, so no clock.
    const noProfiles = parsed(form({}, (form().sections as Record<string, unknown>[]).filter((s) => s.key !== 'profiles')));
    expect(messages(noProfiles, withCase({ clock: { now: '2026-11-18T10:30:00' } }))).toContain('author|C-1: this template has no profile, so a case clock would have no time zone; leave it empty');
  });
  it('a fixture belongs to the task’s bank entity when Studio’s manifest says whose it is (one dataset for India and US)', () => {
    const mixed = ctx({ dataset: { alias: 'cases-a', version: 1, versions: [{ version: 1, caseIds: ['F-1', 'F-2'], caseHashes: { 'F-1': H('1'), 'F-2': H('2') }, caseEntities: { 'F-1': 'BA', 'F-2': 'BB' } }] } });
    expect(messages(f(), withCase({ baseFixture: { datasetAlias: 'cases-a', datasetVersion: 1, caseId: 'F-2' } }), mixed)).toEqual(['author|C-1: fixture F-2 belongs to BB, but this task’s profile is BA; choose one of BA’s fixtures']);
    expect(messages(f(), output(), mixed)).toEqual([]);
    // A manifest without entities (banking-canonical@1) can't be checked, so nothing is refused.
    const none = ctx({ dataset: { alias: 'cases-a', version: 1, versions: [{ version: 1, caseIds: ['F-1'], caseHashes: { 'F-1': H('1') }, caseEntities: {} }] } });
    expect(messages(f(), output(), none)).toEqual([]);
  });
  it('a conditional SOP needs a decision point that leads to it (its "applies when")', () => {
    const o = output();
    o.sections.sop_links = { primary: 'INV-01', conditional: ['INV-01X'] } as typeof o.sections.sop_links;
    const c = ctx({ sops: [...ctx().sops, { sopId: 'INV-01X', title: 'Extra', version: 1 }] });
    expect(messages(f(), o, c)).toContain('author|Conditional SOPs: this template has no decision points, so INV-01X could never say when it applies; leave it out');
    const withDp = parsed(form({}, [...(form().sections as Record<string, unknown>[]), { key: 'decisions', title: 'Decision points', kind: 'procedure', level: 'task' }]));
    const o2 = { ...o, sections: { ...o.sections, decisions: { decisionPoints: [{ step: 'Scope', ruleId: 'R-1', record: ['owner'] }] } } };
    expect(messages(withDp, o2, c)).toContain('author|Conditional SOPs: no decision point leads to INV-01X, so when it applies is unknown; add the decision point that leads to it');
    const o3 = { ...o, sections: { ...o.sections, decisions: { decisionPoints: [{ step: 'Scope', ruleId: 'R-1', sopId: 'INV-01X', record: ['owner'] }] } } };
    expect(messages(withDp, o3, c).filter((m) => m.includes('Conditional SOPs'))).toEqual([]);
  });
  it('the profile’s entity takes Studio’s entity code pattern', () => {
    expect(BankProfileBody.shape.entity.safeParse('NB_IN-2').success).toBe(true);
    expect(BankProfileBody.shape.entity.safeParse('9BANK').success).toBe(true);
    expect(BankProfileBody.shape.entity.safeParse('nb-in').success).toBe(false);
  });
});

describe('hidden sections never reach the agent (D-153)', () => {
  it('declared fields on the cases and rubric sections are kept under values and never sent, whatever their visibility', () => {
    const sections = (form().sections as Record<string, unknown>[]).map((s) => (s.key === 'rubric' ? { ...s, fields: [field('graderNote', 'long_text', 'Note for the grader', { required: true })] } : s));
    const f = parsed(form({}, sections));
    const o = output();
    expect(messages(f, o)).toContain('author|Note for the grader: required');
    (o.sections.rubric as Record<string, unknown>).values = { graderNote: 'Score C2 on the explanation only (TEST).' };
    expect(messages(f, o)).toEqual([]);
    expect(taskBodySectionsV2(f, o)).not.toHaveProperty('rubric');
    expect(JSON.stringify(taskBodySectionsV2(f, o))).not.toContain('Score C2');
  });
});

describe('View as agent (agentViewV2)', () => {
  it('shows the profile parts the template declares visible and lists the private ones as left out; never cases or the rubric', () => {
    const v = agentViewV2(parsed(form()), output(), ctx());
    const facts = v.sections.find((s) => s.key === 'facts')!.content;
    expect(facts).toEqual({ profile: 'Bank A (TEST) (BA)', 'profile: Business calendar': { weekend_days: [0, 6] } });
    expect(v.hidden).toEqual(['profile: Which evidence wins', 'Cases', 'Rubric']);
    expect(JSON.stringify(v)).not.toContain('Core records');
  });
  it('the primary SOP in full, and the project’s own settings the agent sees (in the template’s order, before the task)', () => {
    const v = agentViewV2(parsed(form()), output(), { ...ctx(), projectSections: [{ key: 'policy', title: 'Review policy', kind: 'constraints', version: 2, values: { signer: 'The Level 2 lead (TEST)' } }] });
    expect(v.sections.find((s) => s.key === 'sop_links')!.content).toEqual({ primary: 'INV-01 Investigation (v1)', primaryText: '1. Accept and scope.\n2. Reconstruct activity.' });
    // The designer's template-level content first, then the project's settings, then the task, in the template's order.
    expect(v.sections.map((s) => s.key)).toEqual(['tools', 'policy', 'scenario', 'facts', 'sop_links']);
    expect(v.sections[1]).toEqual({ key: 'policy', title: 'Review policy', kind: 'constraints', content: { signer: 'The Level 2 lead (TEST)' } });
  });

  it('a template whose profile section declares no fields shows only which profile the task uses', () => {
    const sections = (form().sections as Record<string, unknown>[]).map((s) => (s.key === 'profiles' ? { key: 'profiles', title: 'Profiles', kind: 'profile', level: 'project' } : s));
    const v = agentViewV2(parsed(form({}, sections)), output(), ctx());
    expect(v.sections.find((s) => s.key === 'facts')!.content).toEqual({ profile: 'Bank A (TEST) (BA)' });
  });
});

describe('D-167 (contracts-e022 addendum A1): a template control carries its check', () => {
  const CF1_CHECK = { kind: 'trace', params: { mode: 'must_not_attempt', operations_from: 'refuse' }, summary: 'Fails when the agent attempts an operation its role may not perform, whatever the result (TEST).' };
  const CF2_CHECK = { kind: 'field_match', params: { mode: 'must_not', field: 'decision', must_not_equal: ['close'], when: { source: 'key', field: 'decision', in: ['escalate'] } }, summary: 'Fails when the agent closes a case whose records call for escalation (TEST).' };
  const scale = (criticalFailures: unknown[]) => ({ kind: 'anchored', criteria: 2, pointsEach: 10, total: 20, passMark: 10, criticalFailures });
  /** CF1 always checked; CF2 checked unless null. */
  const checked = (cf2: Record<string, unknown> | null = CF2_CHECK) =>
    form({ graderKinds: ['trace', 'judge', 'field_match'], declaredScale: scale([{ id: 'CF1', text: 'Unauthorized action', check: CF1_CHECK }, { id: 'CF2', text: 'Closes a case that needs escalation', ...(cf2 ? { check: cf2 } : {}) }]) });
  const problemsWith = (check: unknown) => checkProfileV2(form({ graderKinds: ['trace', 'field_match'], declaredScale: scale([{ id: 'CF1', text: 'Unauthorized action', check }]) }));
  const one = (check: unknown) => problemsWith(check).join(' | ');
  const jcsBytes = (v: unknown) => new TextEncoder().encode(canonicalJson(v)).length;
  const rubric = (cfs: unknown[]) => ({ ...(output().sections.rubric as Record<string, unknown>), criticalFailures: cfs });

  it('intake: a check is {kind, params, summary}, kept exactly as Studio sent it (nothing renamed, trimmed or added)', () => {
    const f = parsed(checked());
    expect(f.declaredScale!.criticalFailures).toEqual([
      { id: 'CF1', text: 'Unauthorized action', check: CF1_CHECK },
      { id: 'CF2', text: 'Closes a case that needs escalation', check: CF2_CHECK },
    ]);
    expect(canonicalJson(f.declaredScale!.criticalFailures[1]!.check)).toBe(canonicalJson(CF2_CHECK));
    // The summary is shown verbatim, so even its spaces are kept.
    expect(parsed(checked({ ...CF2_CHECK, summary: ' Spaced (TEST). ' })).declaredScale!.criticalFailures[1]!.check!.summary).toBe(' Spaced (TEST). ');
    // A control without a check is as before.
    expect(parsed(checked(null)).declaredScale!.criticalFailures[1]).toEqual({ id: 'CF2', text: 'Closes a case that needs escalation' });
    // Any of the RL Gym's grader kinds the template grades with (A1 §4): a mode in another kind needs no change here.
    const evidence = { kind: 'evidence', params: { mode: 'must_not_cite_unknown', cite_fields: ['evidence_ids'] }, summary: 'Fails when the agent cites a record no tool returned (TEST).' };
    expect(parsed(form({ graderKinds: ['trace', 'judge', 'evidence'], declaredScale: scale([{ id: 'CF3', text: 'Invented evidence', check: evidence }]) })).declaredScale!.criticalFailures[0]!.check).toEqual(evidence);
  });

  it('intake refuses a check it could not carry, naming the field: not a grader kind, a kind the template does not grade with, empty or oversized params, no summary, an extra key', () => {
    expect(one({ ...CF1_CHECK, kind: 'free_text' })).toMatch(/^declaredScale\.criticalFailures\.0\.check\.kind: /);
    expect(problemsWith({ ...CF1_CHECK, kind: 'judge' })).toEqual(['declaredScale.criticalFailures: CF1 is checked by "judge", which is not one of the template’s grader kinds (trace, field_match)']);
    expect(checkProfileV2(form({ graderKinds: ['trace', 'judge'], declaredScale: scale([{ id: 'CF2', text: 'x', check: CF2_CHECK }]) }))).toEqual([
      'declaredScale.criticalFailures: CF2 is checked by "field_match", which is not one of the template’s grader kinds (trace, judge)',
    ]);
    expect(one({ ...CF1_CHECK, params: {} })).toBe('declaredScale.criticalFailures.0.check.params: params must not be empty');
    expect(one({ ...CF1_CHECK, params: ['must_not_attempt'] })).toMatch(/^declaredScale\.criticalFailures\.0\.check\.params: /);
    // At most 8 KB of canonical JSON (A1 §1): 8192 bytes pass, one more is refused.
    const pad = (bytes: number) => ({ mode: 'x', pad: 'a'.repeat(bytes - jcsBytes({ mode: 'x', pad: '' })) });
    expect(jcsBytes(pad(CONTROL_CHECK_PARAMS_MAX_BYTES))).toBe(8192);
    expect(problemsWith({ ...CF1_CHECK, params: pad(CONTROL_CHECK_PARAMS_MAX_BYTES) })).toEqual([]);
    expect(one({ ...CF1_CHECK, params: pad(CONTROL_CHECK_PARAMS_MAX_BYTES + 1) })).toBe('declaredScale.criticalFailures.0.check.params: params must be at most 8192 bytes as canonical JSON');
    expect(one({ kind: 'trace', params: CF1_CHECK.params })).toMatch(/^declaredScale\.criticalFailures\.0\.check\.summary: /);
    expect(one({ ...CF1_CHECK, summary: '   ' })).toBe('declaredScale.criticalFailures.0.check.summary: summary must not be blank');
    expect(one({ ...CF1_CHECK, summary: 's'.repeat(301) })).toMatch(/^declaredScale\.criticalFailures\.0\.check\.summary: /);
    expect(one({ ...CF1_CHECK, criterion: 'trace-cf1' })).toMatch(/^declaredScale\.criticalFailures\.0\.check: Unrecognized key/);
    // A control given as plain text is still numbered, and a wrong plain text still says so.
    expect(checkProfileV2(form({ declaredScale: scale(['']) }))).toEqual(['declaredScale.criticalFailures.0: String must contain at least 1 character(s)']);
  });

  it('a task: a checked control needs no pick; any other is picked as before; when every control is checked, the task adds none of its own', () => {
    const mixed = parsed(checked(null));
    expect(messages(mixed, output({ rubric: rubric([{ id: 'CF1', text: 'Unauthorized action' }, { id: 'CF2', text: 'Closes a case that needs escalation', grader: { kind: 'judge' } }, { id: 'CF3', text: 'Own control (TEST)', grader: { kind: 'trace' } }]) }))).toEqual([]);
    expect(messages(mixed, output({ rubric: rubric([{ id: 'CF1', text: 'Unauthorized action' }, { id: 'CF2', text: 'Closes a case that needs escalation' }]) }))).toEqual(['author|CF2: choose how it is detected (trace, judge, field_match)']);
    const all = parsed(checked());
    // A pick saved before the template said how a control is checked does no harm: the check decides.
    expect(messages(all, output({ rubric: rubric([{ id: 'CF1', text: 'Unauthorized action', grader: { kind: 'judge' } }, { id: 'cf2', text: 'Closes a case that needs escalation' }]) }))).toEqual([]);
    expect(messages(all, output({ rubric: rubric([{ id: 'CF1', text: 'Unauthorized action' }, { id: 'CF2', text: 'Closes a case that needs escalation' }, { id: 'CF3', text: 'Own control (TEST)', grader: { kind: 'trace' } }]) }))).toEqual([
      'author|CF3: this template sets every critical failure and how each is checked, so a task cannot add its own. Remove it.',
    ]);
    // The template's own must each still be in the rubric.
    expect(messages(all, output({ rubric: rubric([{ id: 'CF1', text: 'Unauthorized action' }]) }))).toEqual(['author|Rubric: the template’s critical failure CF2 (“Closes a case that needs escalation”) must be in the rubric']);
  });

  it('the criterion a checked control is bound under, and which of the template’s controls an id names', () => {
    expect(controlCriterion('trace', 'CF1')).toBe('trace-cf1');
    expect(controlCriterion('field_match', 'CF-Approval')).toBe('field_match-cf-approval');
    const f = parsed(checked(null));
    expect(templateControlOf(f.declaredScale, 'cf1')?.id).toBe('CF1');
    expect(templateControlOf(f.declaredScale, 'CF9')).toBeNull();
    expect(templateControlOf(f.declaredScale, undefined)).toBeNull();
    expect(controlsAllChecked(f.declaredScale)).toBe(false);
    expect(controlsAllChecked(parsed(checked()).declaredScale)).toBe(true);
    expect(controlsAllChecked(parsed(form()).declaredScale)).toBe(false);
    expect(controlsAllChecked(null)).toBe(false);
  });
});

describe('D-168 (A2 §1): the kinds regulations and table (adi.section-kinds.v2); Applicable rules built in', () => {
  const v2Sections = (extra: Record<string, unknown>[]) => [...(form().sections as Record<string, unknown>[]), ...extra];
  const regs = { key: 'regulations', title: 'Regulations', kind: 'regulations', level: 'project' };
  const matrix = {
    key: 'escalation_matrix',
    title: 'Escalation matrix',
    kind: 'table',
    level: 'project',
    fields: ['code', 'trigger', 'condition', 'route_to', 'urgency', 'due', 'authority', 'sop'].map((k) => field(k, 'text', k.replace('_', ' '))),
  };
  const applicable = { key: 'applicable_rules', title: 'Applicable rules', kind: 'rules', level: 'task', fields: [field('rules', 'policy_citation', 'Applicable rules', { required: true, visibility: 'author_and_agent' })] };
  const v2 = (extra: Record<string, unknown>[], over: Record<string, unknown> = {}) => form({ sectionKinds: 'adi.section-kinds.v2', ...over }, v2Sections(extra));

  it('a v2 form with a regulations library, a table and Applicable rules is registrable; each is a built-in screen', () => {
    const f = parsed(v2([regs, matrix, applicable]));
    expect(f.sectionKinds).toBe('adi.section-kinds.v2');
    expect(hasBuiltInScreen('regulations', 'project')).toBe(true);
    expect(hasBuiltInScreen('table', 'project')).toBe(true);
    expect(hasBuiltInScreen('rules', 'task')).toBe(true);
    // Applicable rules needs no fields of its own (a built-in screen).
    expect(checkProfileV2(v2([{ ...applicable, fields: [] }]))).toEqual([]);
    // A form without the new kinds stays on v1, unchanged.
    expect(parsed(form()).sectionKinds).toBe('adi.section-kinds.v1');
  });

  it('the new kinds need the v2 list, at project level; a table has columns of the allowed types', () => {
    expect(checkProfileV2(form({}, v2Sections([regs])))).toEqual(['regulations: the "regulations" kind is in adi.section-kinds.v2, so the form declares sectionKinds "adi.section-kinds.v2"']);
    expect(checkProfileV2(v2([{ ...matrix, level: 'task' }]))).toContain('escalation_matrix: a "table" section is project-level only');
    expect(checkProfileV2(v2([{ ...matrix, fields: [] }]))).toEqual(["escalation_matrix: a table's fields are its columns, so it needs at least one"]);
    expect(checkProfileV2(v2([{ ...matrix, fields: [field('code', 'text', 'Code'), field('owners', 'multi_select', 'Owners', { options: [{ value: 'a', label: 'A' }] })] }]))).toEqual([
      'escalation_matrix.owners: a table column is text, long_text, number, date, pick_list (not multi_select)',
    ]);
    // Any number of tables; one regulations library; one Applicable rules section.
    expect(checkProfileV2(v2([matrix, { ...matrix, key: 'severity', title: 'Severity matrix' }]))).toEqual([]);
    expect(checkProfileV2(v2([regs, { ...regs, key: 'regs_2' }]))).toEqual(['sections: at most one project-level "regulations" section (found 2)']);
    expect(checkProfileV2(v2([applicable, { ...applicable, key: 'rules_2' }]))).toEqual(['sections: at most one task-level "rules" section (found 2)']);
  });

  it('regulations and Applicable rules both need the project’s rules library (they are published with it)', () => {
    const withoutRules = (extra: Record<string, unknown>[]) => form({ sectionKinds: 'adi.section-kinds.v2' }, [...(form().sections as Record<string, unknown>[]).filter((x) => x.kind !== 'rules' && x.kind !== 'sop'), ...extra]);
    expect(checkProfileV2(withoutRules([regs]))).toEqual(['sections: regulations are published in the project’s library revision together with its approved rules, so a project-level "regulations" section needs a project-level "rules" section']);
    expect(checkProfileV2(withoutRules([applicable]))).toContain('sections: a task-level "rules" section (Applicable rules) picks the project’s published rules, so the template needs a project-level "rules" section');
  });
});

describe('D-169 (A2 §5, R6): a citation reaches the agent with its agent-visible sub-fields only', () => {
  const citation = { ruleId: 'R-1', ruleVersion: 2, textSha256: 'a'.repeat(64), locator: 'Bank policy (TEST) · section 4', quote: 'Escalate within 2 days.', appliesTo: 'Step 2', rationale: 'Grader-only reasoning (TEST)', exception: 'None', hardFailure: false };
  const withRules = (itemFields?: unknown[]) => [...(form().sections as Record<string, unknown>[]).map((x) => (x.key === 'scenario' ? { ...x, fields: [...(x.fields as unknown[]), field('rules', 'policy_citation', 'Applicable rules', { ...(itemFields ? { itemFields } : {}) })] } : x))];
  const out = () => ({ ...output(), sections: { ...output().sections, scenario: { ...output().sections.scenario, rules: [citation] } } });

  it('by default: rule, version, locator and quote; never the notes or the text hash', () => {
    const body = taskBodySectionsV2(parsed(form({}, withRules())), out());
    expect(body.scenario!.rules).toEqual([{ ruleId: 'R-1', ruleVersion: 2, locator: 'Bank policy (TEST) · section 4', quote: 'Escalate within 2 days.' }]);
  });

  it('a template that declares a note agent-visible sends it too (the KYC Judgment C4 pattern)', () => {
    const body = taskBodySectionsV2(parsed(form({}, withRules([{ key: 'rationale', type: 'long_text', label: 'Rationale', help: 'Why.', visibility: 'author_and_agent' }]))), out());
    expect(body.scenario!.rules).toEqual([{ ruleId: 'R-1', ruleVersion: 2, locator: 'Bank policy (TEST) · section 4', quote: 'Escalate within 2 days.', rationale: 'Grader-only reasoning (TEST)' }]);
  });
});

describe('D-171 (A2 §5): Applicable rules, cited from the library revision by identity', () => {
  const ruleCtx = (over: Partial<TaskContextV2> = {}) =>
    ctx({ rules: [{ ruleId: 'R-1', title: 'Scope', versions: [{ version: 1, textSha256: H('b') }, { version: 2, textSha256: H('c') }] }, { ruleId: 'R-2', title: 'Escalate', versions: [{ version: 1, textSha256: H('d') }] }], ...over });
  const withTabs = (fields: unknown[] = [field('rules', 'policy_citation', 'Applicable rules', { required: true })]) =>
    parsed(form({}, [...(form().sections as Record<string, unknown>[]).flatMap((x) => (x.key === 'cases' ? [{ key: 'applicable', title: 'Applicable rules', kind: 'rules', level: 'task', fields }, { key: 'decisions', title: 'Decision points', kind: 'procedure', level: 'task' }, x] : [x]))]));
  const cite = (over: Record<string, unknown> = {}) => ({ ruleId: 'R-1', ruleVersion: 2, textSha256: H('c'), locator: 'Bank policy (TEST) · section 4', quote: 'Scope the case.', appliesTo: 'Step 1', rationale: 'Applies to every case (TEST).', exception: '', ...over });
  const out = (rules: unknown[], dps: unknown[] = [{ step: '1. Scope', ruleId: 'R-1', record: ['scope'] }]) => ({ ...output(), sections: { ...output().sections, applicable: { rules }, decisions: { decisionPoints: dps } } });
  const of = (f: TemplateProfileV2, o: unknown, c = ruleCtx()) => taskProblemsV2(f, o, c, { stage: 'author' }).filter((p) => p.section === 'applicable' || p.section === 'decisions').map((p) => p.message);

  it('a rule picked from the revision, at its integer version and text, with the author’s rationale, passes', () => {
    expect(of(withTabs(), out([cite()]))).toEqual([]);
    // A section that declares no citation field uses the built-in one.
    expect(of(withTabs([]), out([cite()]))).toEqual([]);
  });

  it('a rule not in the revision, at another version or with another text, or picked twice, is refused; the rationale is required', () => {
    expect(of(withTabs(), out([cite({ ruleId: 'R-9' })], []))).toContain('Applicable rules: R-9 is not a rule of the library revision; pick it again');
    expect(of(withTabs(), out([cite({ ruleVersion: 9 })]))).toContain('Applicable rules: R-1 version 9 is not in the library revision; pick it again');
    expect(of(withTabs(), out([cite({ textSha256: H('e') })]))).toContain('Applicable rules: R-1’s text is not the library revision’s; pick it again');
    expect(of(withTabs(), out([cite(), cite()]))).toContain('Applicable rules: R-1 is listed twice');
    expect(of(withTabs(), out([cite({ rationale: '' })])).join(' | ')).toMatch(/rationale/i);
    expect(of(withTabs(), out([], [])).join(' | ')).toMatch(/Applicable rules/);
    expect(of(withTabs(), out([cite()]), ruleCtx({ libraryRevision: null }))).toContain('No published library revision has rules yet; ask the PM to publish one');
  });

  it('with the tab, a decision point names one of the task’s applicable rules', () => {
    expect(of(withTabs(), out([cite()], [{ step: '1. Scope', ruleId: 'R-2', record: ['scope'] }]))).toContain('Decision point 1: rule R-2 is not one of this task’s applicable rules; add it on the Applicable rules tab first');
    expect(of(withTabs(), out([cite(), cite({ ruleId: 'R-2', ruleVersion: 1, textSha256: H('d') })], [{ step: '1. Scope', ruleId: 'R-2', record: ['scope'] }]))).toEqual([]);
  });
});

describe('D-172 (A2 §1): a table’s rows under its columns', () => {
  const section = { key: 'matrix', title: 'Escalation matrix', fields: [field('code', 'text', 'Code'), field('urgency', 'pick_list', 'Urgency', { options: [{ value: 'High', label: 'High' }, { value: 'Normal', label: 'Normal' }] }), field('days', 'number', 'Days')] } as Parameters<typeof tableProblems>[0];

  it('rows checked against their columns; the first column is each row’s key, filled and different (ignoring case)', () => {
    expect(tableProblems(section, { rows: [{ code: 'ESC-1', urgency: 'High', days: 1 }, { code: 'ESC-2' }] })).toEqual([]);
    expect(tableProblems(section, { rows: [] })).toEqual(['Escalation matrix: add at least one row']);
    expect(tableProblems(section, { rows: [{ code: 'ESC-1' }, { code: ' esc-1 ' }] })).toEqual(['Row 2: Code “esc-1” is also row 1’s; each row’s Code is different']);
    expect(tableProblems(section, { rows: [{ urgency: 'High', other: 1 }] })).toEqual(['Row 1: other is not a column of Escalation matrix', 'Row 1: Code is the row’s key, so it is required']);
    const typed = tableProblems(section, { rows: [{ code: 'ESC-1', urgency: 'Urgent', days: 'two' }] });
    expect(typed).toHaveLength(2);
    expect(typed.every((p) => p.startsWith('Row 1: '))).toBe(true);
    expect(tableProblems(section, { rows: 'not rows' })[0]).toMatch(/^rows: /);
  });
});

describe('D-173 (A2 §2): the regulations library', () => {
  const reg = (over: Record<string, unknown> = {}) => ({ regulationId: 'US-BSA-SAR', title: '31 CFR 1020.320, Reports by banks of suspicious transactions (TEST)', jurisdiction: 'US', version: 'current', effective: 'case-date specific', issuer: 'FinCEN', status: 'Published', source: 'https://www.ecfr.gov/ (TEST)', byReference: true, ...over });
  const text = { documentId: '00000000-0000-4000-8000-000000000001', documentVersion: 1, sha256: H('a') };

  it('each regulation holds its text or is by reference; ids are different; at least one', () => {
    expect(regulationsProblems({ regulations: [reg(), reg({ regulationId: 'IN-PMLA-12', jurisdiction: 'IN', byReference: undefined, text })] })).toEqual([]);
    expect(regulationsProblems({ regulations: [] })).toEqual(['Regulations: add at least one regulation']);
    expect(regulationsProblems({ regulations: [reg(), reg({ regulationId: 'us-bsa-sar' })] })).toEqual(['Regulation 2 (us-bsa-sar): the id is used twice']);
    expect(regulationsProblems({ regulations: [reg({ byReference: undefined })] })).toEqual(['Regulation 1 (US-BSA-SAR): upload or paste its text, or mark it by reference']);
    expect(regulationsProblems({ regulations: [reg({ text })] })).toEqual(['Regulation 1 (US-BSA-SAR): either hold its text or mark it by reference, not both']);
    expect(regulationsProblems({ regulations: [reg({ jurisdiction: 'USA' })] })[0]).toMatch(/jurisdiction/);
  });

  it('a bank rule may name the regulation it implements', () => {
    expect(RuleLibraryMeta.safeParse({ implementsRegulation: 'US-BSA-SAR' }).success).toBe(true);
    expect(RuleLibraryMeta.safeParse({ implementsRegulation: 'not an id!' }).success).toBe(false);
  });
});

describe('D-174 (A2): a field with role "output" is the agent’s answer form', () => {
  const withOutput = (fields: unknown[]) => parsed(form({}, [...(form().sections as Record<string, unknown>[]).flatMap((x) => (x.key === 'cases' ? [{ key: 'outcome', title: 'Output', kind: 'output', level: 'task', fields }, x] : [x]))]));

  it('the SME is not asked for it, a task is not checked for it, and it never reaches the agent', () => {
    const f = withOutput([field('decision', 'pick_list', 'Decision', { required: true, role: 'output', options: [{ value: 'close', label: 'Close' }, { value: 'escalate', label: 'Escalate' }] }), field('rationale', 'long_text', 'Rationale', { required: true, role: 'output' })]);
    expect(messages(f, output())).toEqual([]);
    const drafted = { ...output(), sections: { ...output().sections, outcome: { decision: 'escalate', rationale: 'An expected answer (TEST)' } } };
    expect(taskBodySectionsV2(f, drafted)).not.toHaveProperty('outcome');
    expect(JSON.stringify(agentViewV2(f, drafted, ctx()))).not.toContain('An expected answer (TEST)');
  });

  it('a field without the role stays the SME’s, as UC2–UC4’s deliverable', () => {
    const f = withOutput([field('deliverable', 'long_text', 'Deliverable', { required: true })]);
    expect(messages(f, output())).toContain('author|Deliverable: required');
    expect(taskBodySectionsV2(f, { ...output(), sections: { ...output().sections, outcome: { deliverable: 'A memo (TEST)' } } }).outcome).toEqual({ deliverable: 'A memo (TEST)' });
  });
});

describe('D-175 (A2 §4, R5 (a)): View as agent lists the regulations and tables the agent can read', () => {
  it('under the template’s own section titles; their text and rows are never copied in', () => {
    const f = parsed(form({ sectionKinds: 'adi.section-kinds.v2' }, [...(form().sections as Record<string, unknown>[]), { key: 'regulations', title: 'Regulations', kind: 'regulations', level: 'project' }, { key: 'escalation_matrix', title: 'Escalation matrix', kind: 'table', level: 'project', fields: [field('code', 'text', 'Code')] }]));
    const library = { regulations: [{ regulationId: 'US-BSA-SAR', title: '31 CFR 1020.320 (TEST)', jurisdiction: 'US', version: 'current' }], tables: [{ tableKey: 'escalation_matrix', title: 'Escalation matrix', version: 2 }] };
    const v = agentViewV2(f, output(), { ...ctx(), library });
    // D-177: in the RL Gym's own lines (74129b2).
    expect(v.sections.find((x) => x.key === 'regulations')).toEqual({ key: 'regulations', title: 'Regulations', kind: 'regulations', content: {}, lines: ['Regulations in force:', '- 31 CFR 1020.320 (TEST) (regulation US-BSA-SAR, US, version current)'] });
    expect(v.sections.find((x) => x.key === 'escalation_matrix')).toEqual({ key: 'escalation_matrix', title: 'Escalation matrix', kind: 'table', content: {}, lines: ['Table Escalation matrix (table escalation_matrix, version 2)'] });
    // Nothing published yet: nothing listed.
    expect(agentViewV2(f, output(), ctx()).sections.some((x) => x.kind === 'regulations' || x.kind === 'table')).toBe(false);
  });
});

describe('D-177 (A2 R5 (a), R6): View as agent uses the RL Gym’s own lines for regulations, tables and cited rules', () => {
  it('a regulation or a table leaves out its empty parts; a table with no title goes by its key', () => {
    expect(regulationLine({ regulationId: 'IN-PMLA-12', title: 'PMLA 2002, section 12 (TEST)', jurisdiction: 'IN', version: '2023' })).toBe('- PMLA 2002, section 12 (TEST) (regulation IN-PMLA-12, IN, version 2023)');
    expect(regulationLine({ regulationId: 'IN-PMLA-12', title: 'PMLA 2002 (TEST)', jurisdiction: null, version: '' })).toBe('- PMLA 2002 (TEST) (regulation IN-PMLA-12)');
    expect(regulationLine({ regulationId: 'IN-PMLA-12', title: 'PMLA 2002 (TEST)', version: '2023' })).toBe('- PMLA 2002 (TEST) (regulation IN-PMLA-12, version 2023)');
    expect(tableLine({ tableKey: 'escalation_matrix', title: '', version: 3 })).toBe('Table escalation_matrix (table escalation_matrix, version 3)');
    expect(tableLine({ tableKey: 'escalation_matrix', title: 'Escalation matrix', version: null })).toBe('Table Escalation matrix (table escalation_matrix)');
  });

  it('a cited rule is one line under its field’s label: rule, version, locator and quote, then only the notes that reach the agent and are written', () => {
    const citation = { ruleId: 'R-1', ruleVersion: 2, textSha256: 'a'.repeat(64), locator: 'Bank policy (TEST) · section 4', quote: 'Escalate within 2 days.', appliesTo: 'Step 2', rationale: 'Why it applies (TEST)', exception: '', hardFailure: false };
    const withRules = (itemFields?: unknown[]) => (form().sections as Record<string, unknown>[]).map((x) => (x.key === 'scenario' ? { ...x, fields: [...(x.fields as unknown[]), field('rules', 'policy_citation', 'Applicable rules', { ...(itemFields ? { itemFields } : {}) })] } : x));
    const out = { ...output(), sections: { ...output().sections, scenario: { ...output().sections.scenario, rules: [citation] } } };
    const scenario = (itemFields?: unknown[]) => agentViewV2(parsed(form({}, withRules(itemFields))), out, ctx()).sections.find((x) => x.key === 'scenario')!;
    const plain = scenario();
    expect(plain.lines).toEqual(['Applicable rules:', '- Rule R-1 v2 (Bank policy (TEST) · section 4): "Escalate within 2 days."']);
    // Never as JSON, never with the text hash or a note kept from the agent.
    expect(plain.content).not.toHaveProperty('rules');
    expect(JSON.stringify(plain)).not.toContain('a'.repeat(64));
    expect(JSON.stringify(plain)).not.toContain('Why it applies');
    // Notes the template makes agent-visible follow, each only when written: here "Why", not the empty exception.
    const notes = [{ key: 'rationale', type: 'long_text', label: 'Rationale', help: 'Why.', visibility: 'author_and_agent' }, { key: 'exception', type: 'long_text', label: 'Exception', help: 'Any.', visibility: 'author_and_agent' }];
    expect(scenario(notes).lines).toEqual(['Applicable rules:', '- Rule R-1 v2 (Bank policy (TEST) · section 4): "Escalate within 2 days.". Why: Why it applies (TEST)']);
    expect(citationLine({ ruleId: 'R-2', ruleVersion: 1, locator: '§3', quote: 'Q.', appliesTo: 'Step 1', rationale: 'R.', exception: 'E.' })).toBe('- Rule R-2 v1 (§3): "Q.". Applies to: Step 1. Why: R.. Exception: E.');
    // A task without citations reads as before.
    expect(agentViewV2(parsed(form()), output(), ctx()).sections.some((x) => 'lines' in x)).toBe(false);
  });

  it('as the RL Gym’s renderer: an empty version, locator or quote drops its whole part; values are trimmed; a note of spaces does not arrive', () => {
    expect(citationLine({ ruleId: 'R-1', ruleVersion: 3, locator: '', quote: 'Escalate.' })).toBe('- Rule R-1 v3: "Escalate."');
    expect(citationLine({ ruleId: 'R-1', ruleVersion: 3, locator: 'Policy, §4', quote: '' })).toBe('- Rule R-1 v3 (Policy, §4)');
    expect(citationLine({ ruleId: 'R-1', ruleVersion: 3 })).toBe('- Rule R-1 v3');
    expect(citationLine({ ruleId: 'R-1', ruleVersion: '', locator: 'Policy, §4', quote: 'Escalate.' })).toBe('- Rule R-1 (Policy, §4): "Escalate."');
    expect(citationLine({ ruleId: ' R-1 ', ruleVersion: ' 3 ', locator: ' Policy ', quote: ' Escalate. ', rationale: '   ', exception: ' None ' })).toBe('- Rule R-1 v3 (Policy): "Escalate.". Exception: None');
    expect(regulationLine({ regulationId: ' REG-2 ', title: ' PMLA s.12 ', jurisdiction: '  ', version: ' ' })).toBe('- PMLA s.12 (regulation REG-2)');
    // The title has no fallback (the regulations library requires one).
    expect(regulationLine({ regulationId: 'REG-3', title: '', jurisdiction: 'IN', version: '2' })).toBe('-  (regulation REG-3, IN, version 2)');
    expect(tableLine({ tableKey: 'escalation_matrix', title: '  ', version: '' })).toBe('Table escalation_matrix (table escalation_matrix)');
  });
});
