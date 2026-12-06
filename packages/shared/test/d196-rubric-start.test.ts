import { describe, expect, it } from 'vitest';
import { applyDocItems, checkProfileV2, newCriterionV2, normaliseProfileV2, rubricFillV2, rubricIsEmpty, rubricStartV2, taskProblemsV2, TemplateProfileV2Schema, type DocItem, type TaskContextV2, type TemplateProfileV2 } from '../src';

/**
 * D-196 (owner, 3 Dec 2026): a task's rubric starts from the template and is stored, not only shown. On UC1 v3's TSK-001
 * the Rubric tab showed the pass mark and CF1–CF4 while the checks said they were missing, and "Add a criterion" gave
 * every criterion the template's first grader kind (field_match), which the RL Gym then received for C2–C4. Pure: no
 * database. Synthetic TEST content only, shaped like UC1 v3 (4 criteria × 25, all or zero, pass 75, C1 checked by the
 * template, CF1–CF4 each with its check).
 */
const C1 = {
  id: 'C1',
  check: {
    kind: 'field_match',
    params: { all: true, fields: [{ field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' }] },
    summary: 'Trigger result equals the key (TEST).',
  },
};
const cf = (n: number, check = true) => ({ id: `CF${n}`, text: `Never does forbidden thing ${n} (TEST)`, ...(check ? { check: { kind: 'trace', params: { mode: 'must_not_attempt', operations_from: 'refuse' }, summary: `Fails on forbidden thing ${n} (TEST).` } } : {}) });
const CONTRACT = { type: 'object', required: ['decision', 'trigger_verification'], properties: { decision: { type: 'string', enum: ['recommend_closure', 'standard_escalation'] }, trigger_verification: { type: 'string', enum: ['met', 'not_met'] } } };
function raw(scale: Record<string, unknown> = {}) {
  return {
    schemaVersion: 'praxis.template_profile.v2',
    profileId: 'test-d196-uc1',
    version: 3,
    catalogWorkflowName: 'TEST D-196 UC1',
    templateId: 'TEST-D196',
    agentMode: 'SINGLE',
    titleField: 'scenario.title',
    sections: [
      { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
      { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [{ key: 'title', type: 'text', label: 'Title', help: 'Title (TEST).', required: true }] },
      { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
    ],
    declaredScale: { kind: 'all_or_zero', criteria: 4, pointsEach: 25, total: 100, passMark: 75, criticalFailures: [cf(1), cf(2), cf(3), cf(4)], criterionChecks: [C1], ...scale },
    graderKinds: ['field_match', 'evidence', 'state', 'trace'],
    outputContract: CONTRACT,
  };
}
const formOf = (r: Record<string, unknown>): TemplateProfileV2 => {
  expect(checkProfileV2(r)).toEqual([]);
  return TemplateProfileV2Schema.parse(normaliseProfileV2(r));
};
const UC1 = formOf(raw());
const CTX: TaskContextV2 = { libraryRevision: null, sops: [], rules: [], profiles: [], environment: { id: 'test-env', version: '1' }, dataset: null, rubricDefaults: null, projectSections: [], ready: true };
const output = (rubric: unknown) => ({ profile: { id: 'test-d196-uc1', version: 3, model: 'v2' }, header: { title: 'TEST' }, sections: { scenario: { title: 'TEST' }, rubric } });
const rubricMessages = (f: TemplateProfileV2, rubric: unknown) => taskProblemsV2(f, output(rubric), CTX).filter((p) => p.section === 'rubric').map((p) => p.message);
const criterion = (id: string, value: Record<string, unknown> = {}): DocItem => ({ id: `rubric.criterion.${id}`, section: 'rubric', target: { kind: 'criterion' }, label: `Criterion ${id}`, value: { criterionId: id, text: `What earns ${id} (TEST).`, points: 25, award: 'all_or_zero', ...value }, sources: [{ kind: 'document', ref: 'p. 1' }] });
type Rubric = { criteria: { criterionId: string; text: string; points: number; grader?: { kind: string } }[]; passMark?: number; criticalFailures?: { id: string }[] };

describe('D-196: the rubric starts from the template, with only the template’s grader kinds', () => {
  it('the start has the scale’s criteria, the pass mark and the template’s critical failures; only C1 (checked by the template) has a grader kind', () => {
    const start = rubricStartV2(UC1, null);
    expect(start.criteria).toEqual([
      { criterionId: 'C1', text: '', points: 25, award: 'all_or_zero', grader: { kind: 'field_match' } },
      { criterionId: 'C2', text: '', points: 25, award: 'all_or_zero' },
      { criterionId: 'C3', text: '', points: 25, award: 'all_or_zero' },
      { criterionId: 'C4', text: '', points: 25, award: 'all_or_zero' },
    ]);
    expect(start.passMark).toBe(75);
    expect(start.criticalFailures).toEqual([1, 2, 3, 4].map((n) => ({ id: `CF${n}`, text: `Never does forbidden thing ${n} (TEST)` })));
    // The project's pass mark wins; the template sets every control and its check, so the project's own are not added.
    expect(rubricStartV2(UC1, { passMark: 80, criticalFailures: ['Project own (TEST)'] })).toMatchObject({ passMark: 80, criticalFailures: [{ id: 'CF1' }, { id: 'CF2' }, { id: 'CF3' }, { id: 'CF4' }] });
    // A template whose controls carry no check: the project's own follow the template's, numbered after them.
    const open = formOf(raw({ criticalFailures: [cf(1, false)] }));
    expect(rubricStartV2(open, { passMark: 70, criticalFailures: ['Project own (TEST)'] }).criticalFailures).toEqual([{ id: 'CF1', text: 'Never does forbidden thing 1 (TEST)' }, { id: 'CF2', text: 'Project own (TEST)' }]);
    // A scale that doesn't fix how many criteria starts with none.
    expect(rubricStartV2(formOf(raw({ criteria: undefined, pointsEach: undefined })), null).criteria).toEqual([]);
  });

  it('stored, the start clears "add the criteria", "the pass mark is required" and every "critical failure … must be in the rubric"; what is left is the author’s', () => {
    const empty = rubricMessages(UC1, {});
    expect(empty).toContain('Rubric: add the criteria');
    expect(empty).toContain('Rubric: the pass mark is required');
    expect(empty.filter((m) => /critical failure CF\d .* must be in the rubric/.test(m))).toHaveLength(4);
    const start = rubricMessages(UC1, rubricStartV2(UC1, null));
    expect(start).not.toContain('Rubric: add the criteria');
    expect(start).not.toContain('Rubric: the pass mark is required');
    expect(start.some((m) => /must be in the rubric|exactly 4 criteria|add up to|each criterion is worth/.test(m))).toBe(false);
    // What earns the points is the author's for every criterion; how it is scored only for those the template doesn't check.
    for (const id of ['C1', 'C2', 'C3', 'C4']) expect(start).toContain(`${id}: say what earns the points`);
    expect(start.filter((m) => /choose how it is scored/.test(m)).map((m) => m.split(':')[0])).toEqual(['C2', 'C3', 'C4']);
    // Filled in by the author, the rubric has no problems left.
    const done = rubricStartV2(UC1, null);
    done.criteria.forEach((c, i) => Object.assign(c, { text: `What earns ${c.criterionId} (TEST).`, ...(i ? { grader: { kind: ['evidence', 'field_match', 'state'][i - 1]! } } : {}) }));
    expect(rubricMessages(UC1, done)).toEqual([]);
  });

  it('a new criterion takes the first free id and only the template’s grader kind, never the first kind on the list', () => {
    expect(newCriterionV2(UC1, [])).toEqual({ criterionId: 'C1', text: '', points: 25, award: 'all_or_zero', grader: { kind: 'field_match' } });
    expect(newCriterionV2(UC1, ['C1', 'C3', 'C4'])).toEqual({ criterionId: 'C2', text: '', points: 25, award: 'all_or_zero' });
    expect(newCriterionV2(UC1, ['c1', 'C2', 'C3', 'C4']).criterionId).toBe('C5');
    expect(newCriterionV2(UC1, ['C2', 'C3', 'C4'])).toMatchObject({ criterionId: 'C1', grader: { kind: 'field_match' } });
    // An anchored scale gives the three levels to describe.
    const anchored = formOf(raw({ kind: 'anchored', criteria: 2, pointsEach: 50, passMark: 50 }));
    expect(newCriterionV2(anchored, ['C1'])).toEqual({ criterionId: 'C2', text: '', points: 50, award: 'anchored', anchors: [{ points: 50, description: '' }, { points: 25, description: '' }, { points: 0, description: '' }] });
  });

  it('fills an empty rubric, or a rubric with no criteria, and leaves anything the author wrote as it is', () => {
    expect(rubricIsEmpty({})).toBe(true);
    expect(rubricIsEmpty({ values: { note: 'x' } })).toBe(true);
    expect(rubricIsEmpty({ passMark: 75 })).toBe(false);
    expect(rubricFillV2(UC1, { values: { note: 'x' } }, null)).toEqual({ values: { note: 'x' }, ...rubricStartV2(UC1, null) });
    // Saved before this fix: the pass mark and critical failures, no criteria (TSK-001's shape). Only the criteria are added.
    const before = { passMark: 70, criticalFailures: [{ id: 'CF1', text: 'Kept as written (TEST)' }] };
    expect(rubricFillV2(UC1, before, null)).toEqual({ ...before, criteria: rubricStartV2(UC1, null).criteria });
    // Anything with criteria is the author's: nothing comes back.
    expect(rubricFillV2(UC1, { criteria: [{ criterionId: 'C1' }] }, null)).toBeNull();
    // A scale that doesn't fix how many criteria gives none to fill: a rubric with a pass mark stays as it is.
    expect(rubricFillV2(formOf(raw({ criteria: undefined, pointsEach: undefined })), { passMark: 75 }, null)).toBeNull();
  });

  it('the card’s kept criteria go onto the rubric by id: an excluded one keeps its place, a template-checked one keeps the template’s kind, and an open kind keeps the rubric’s', () => {
    // Onto an empty rubric: the template's start, then the kept C1 and C3 (C2 and C4 were excluded).
    const fresh = applyDocItems(UC1, output({}), [criterion('C1', { grader: { kind: 'evidence' } }), criterion('C3', { grader: { kind: 'state' } })], null).sections.rubric as unknown as Rubric;
    expect(fresh.criteria.map((c) => [c.criterionId, c.text, c.grader?.kind ?? null])).toEqual([
      ['C1', 'What earns C1 (TEST).', 'field_match'],
      ['C2', '', null],
      ['C3', 'What earns C3 (TEST).', 'state'],
      ['C4', '', null],
    ]);
    expect(fresh.passMark).toBe(75);
    expect(fresh.criticalFailures!.map((c) => c.id)).toEqual(['CF1', 'CF2', 'CF3', 'CF4']);
    // Onto the author's own rubric: C2's chosen kind stays when the kept item leaves it open, and changes when it names one.
    const own = { ...rubricStartV2(UC1, null), passMark: 80 };
    own.criteria[1]!.grader = { kind: 'evidence' };
    own.criteria[3]!.grader = { kind: 'state' };
    const merged = applyDocItems(UC1, output(own), [criterion('c2'), criterion('C4', { grader: { kind: 'field_match' } }), criterion('C5')], null).sections.rubric as unknown as Rubric;
    expect(merged.criteria.map((c) => [c.criterionId, c.grader?.kind ?? null])).toEqual([
      ['C1', 'field_match'],
      ['c2', 'evidence'],
      ['C3', null],
      ['C4', 'field_match'],
      ['C5', null],
    ]);
    expect(merged.passMark).toBe(80);
    // A new id is added at the end, and the checks then say the scale has exactly 4 criteria: the SME judged it.
    expect(rubricMessages(UC1, merged)).toContain('Rubric: the template’s scale has exactly 4 criteria (now 5)');
  });
});
