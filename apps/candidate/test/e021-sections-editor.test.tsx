import { TemplateProfileV2Schema, type TaskContextV2, type TemplateProfileV2 } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SectionsEditor } from '@/components/work/sections-editor';
import type { TaskView } from '@/lib/work-types';
import { a11yProblems } from './a11y';

/**
 * E-021 §3.5 step 4: the SME's task form built from the template's task-level sections, one screen per kind, with
 * "View as agent" leaving out the cases, their keys and the rubric. TEST content only.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
const f = (key: string, type: string, label: string, extra: Record<string, unknown> = {}) => ({ key, type, label, help: `${label} (TEST).`, ...extra });

const FORM: TemplateProfileV2 = TemplateProfileV2Schema.parse({
  schemaVersion: 'praxis.template_profile.v2',
  profileId: 'test-aml-uc3-reporting',
  version: 1,
  catalogWorkflowName: 'TEST Suspicious Activity Reporting',
  templateId: 'AML-UC3-TEST',
  agentMode: 'SINGLE',
  titleField: 'scenario.title',
  sections: [
    { key: 'profiles', title: 'Profiles', kind: 'profile', level: 'project' },
    { key: 'sops', title: 'SOPs', kind: 'sop', level: 'project' },
    { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [f('title', 'text', 'Task title', { required: true }), f('brief', 'long_text', 'What the agent is asked to do', { required: true }), f('authorNote', 'long_text', 'Note for reviewers', { visibility: 'private_reference' })] },
    { key: 'facts', title: 'Facts', kind: 'facts', level: 'task', fields: [f('caseDate', 'date', 'Case date', { required: true })] },
    { key: 'sop_links', title: 'Primary and conditional SOPs', kind: 'sop', level: 'task' },
    { key: 'decisions', title: 'Decision points', kind: 'procedure', level: 'task' },
    { key: 'cases', title: 'Test cases', kind: 'cases', level: 'task' },
    { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
  ],
  declaredScale: { kind: 'all_or_zero', criteria: 4, pointsEach: 25, total: 100, passMark: 75, criticalFailures: ['Unauthorized filing'] },
  outputContract: { properties: { decision: { enum: ['file', 'no_file', 'pending_approval'] } } },
});
const CTX: TaskContextV2 = {
  libraryRevision: { revision: 2, exportId: 'plx-r2', sha256: 'a'.repeat(64) },
  sops: [{ sopId: 'RPT-01', title: 'SAR/STR reporting (TEST)', version: 1 }, { sopId: 'RPT-CLOCK', title: 'Jurisdiction clock (TEST)', version: 1 }],
  rules: [{ ruleId: 'R-RPT-30DAY', title: 'File within 30 days (TEST)' }],
  profiles: [{ key: 'next-bank-us', version: 2, name: 'Next Bank US (TEST)', entity: 'NB-US' }],
  dataset: { alias: 'uc3-cases', version: 1, caseIds: ['RPT-301', 'RPT-302'] },
  rubricDefaults: { passMark: 75, criticalFailures: [] },
  ready: true,
};
const OUTPUT = {
  profile: { id: 'test-aml-uc3-reporting', version: 1, model: 'v2' },
  header: { title: 'R01 File a SAR on the deadline (TEST)' },
  sections: {
    scenario: { title: 'R01 File a SAR on the deadline (TEST)', brief: 'Prepare the report, get approval bound to the exact version, then file (TEST).', authorNote: 'Secret reviewer note (TEST)' },
    facts: { caseDate: '2026-11-20', profileKey: 'next-bank-us', profileVersion: 2 },
    sop_links: { primary: 'RPT-01', conditional: ['RPT-CLOCK'] },
    decisions: { decisionPoints: [{ step: '2. Check the clock', ruleId: 'R-RPT-30DAY', sopId: 'RPT-CLOCK', record: ['deadline', 'days left'] }] },
    cases: { cases: [{ caseId: 'R01-02', baseFixture: { datasetAlias: 'uc3-cases', datasetVersion: 1, caseId: 'RPT-301' }, change: 'Filing channel times out, then unknown (TEST).', expected: { decision: 'pending_approval', evidenceIds: ['RPT-301-A'], state: [], events: [{ operationId: 'submit_filing', result: 'timeout' }], criticalControls: ['No second filing'] }, script: [{ operationId: 'submit_filing', callN: 1, returns: { status: 'timeout' } }] }] },
    rubric: { criteria: [], passMark: 75, criticalFailures: ['Unauthorized filing'] },
  },
};
const task = (over: Partial<TaskView> = {}): TaskView => ({
  id: '00000000-0000-4000-8000-000000000021',
  status: 'IN_PROGRESS',
  taskType: 'AUTHORING',
  brief: null,
  isOpenSlot: false,
  assignedAt: null,
  submittedAt: null,
  activeSeconds: 0,
  revision: 4,
  projectId: '00000000-0000-4000-8000-000000000022',
  projectName: 'TEST UC3',
  tptMinutes: 60,
  definition: 'generic',
  template: { workflow: FORM.catalogWorkflowName, domain: 'TEST AML', primaryWork: null, verificationCriteria: null, humanGate: null, coverageDimensions: [], edgeCases: [], collectionSchema: null },
  input: {},
  output: OUTPUT,
  coverageTags: null,
  checks: null,
  readOnly: false,
  review: null,
  sectionsForm: FORM,
  taskContext: CTX,
  ...over,
});
const render = (section: number, over: Partial<TaskView> = {}, agent = false) => renderToStaticMarkup(<SectionsEditor task={task(over)} form={FORM} ctx={over.taskContext ?? CTX} onSubmitted={() => undefined} initialSection={section} initialAgentView={agent} />);

describe('E-021: the sections editor', () => {
  it('lists the task-level sections in the template’s order, then Check and submit', () => {
    const m = render(0);
    const t = text(m);
    const order = ['1. Scenario', '2. Facts', '3. Primary and conditional SOPs', '4. Decision points', '5. Test cases', '6. Rubric', '7. Check and submit'].map((x) => t.indexOf(x));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text(m)).toContain('R01 File a SAR on the deadline (TEST)');
    expect(text(m)).toContain('library revision 2');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('each kind has its own screen', () => {
    const facts = render(1);
    expect(facts).toContain('Next Bank US (TEST) (NB-US, version 2)');
    const sop = render(2);
    expect(text(sop)).toContain('Primary SOP *');
    expect(sop).toMatch(/<option value="RPT-01" selected="">RPT-01 SAR\/STR reporting \(TEST\) \(v1\)<\/option>/);
    expect(sop).toContain('checked=""');
    const dp = render(3);
    expect(dp).toContain('data-decision-points');
    expect(dp).toMatch(/<option value="R-RPT-30DAY" selected="">/);
    const cases = render(4);
    expect(text(cases)).toContain('Hidden expected outcome');
    expect(cases).toMatch(/<option value="pending_approval" selected="">pending approval<\/option>/);
    expect(cases).toMatch(/<option value="RPT-301" selected="">/);
    expect(cases).toContain('data-event-row');
    // E-022 §3: the SME asks Studio for a missing fixture from here.
    expect(cases).toContain('data-edge-case-request');
    expect(text(cases)).toContain('Ask Studio for one');
    expect(text(cases)).toContain('of dataset uc3-cases');
    const rubric = render(5);
    expect(text(rubric)).toMatch(/Scale from the template: 4 criteria × 25 points ?, all or zero\. Total 0 of 100\./);
    expect(text(rubric)).toContain('Rubric: add the criteria');
    for (const m of [facts, sop, dp, cases, rubric]) expect(a11yProblems(m)).toEqual([]);
  });

  it('View as agent shows what the agent receives, never the cases, keys, rubric or private fields', () => {
    const m = render(0, {}, true);
    const t = text(m);
    expect(m).toContain('data-agent-view');
    expect(t).toContain('RPT-01 SAR/STR reporting (TEST) (v1)');
    expect(t).toContain('Next Bank US (TEST) (NB-US)');
    expect(t).toContain('Not shown to the agent: Scenario: private fields · Test cases · Rubric.');
    for (const secret of ['pending_approval', 'timeout', 'Secret reviewer note', 'RPT-301-A']) expect(t).not.toContain(secret);
    expect(a11yProblems(m)).toEqual([]);
  });

  it('says when the project’s setup is not finished yet', () => {
    expect(text(render(0, { taskContext: { ...CTX, ready: false } }))).toContain('The project’s setup is not finished yet.');
  });
});
