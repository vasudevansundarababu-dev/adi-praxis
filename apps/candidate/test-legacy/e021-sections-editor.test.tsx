import { GRADER_KIND_HELP, keyOutputFields, SECTION_KIND_HELP, TemplateProfileV2Schema, type TaskContextV2, type TemplateProfileV2 } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AgentView, caseWithFixture, contentEmpty, SectionsEditor, tabStatus, taskTabsOf } from '@/components/work/sections-editor';
import { HelpDrawer } from '@/components/forge/task-aids';
import { checkSectionLabel } from '@/components/work/submit-panel';
import { TaskPage } from '@/components/work/task-page';
import { ReviewPage, type ReviewView } from '@/components/forge/review-page';
import type { TaskView } from '@/lib/work-types';
import { a11yProblems } from '../test/a11y';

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
    { key: 'profiles', title: 'Profiles', kind: 'profile', level: 'project', fields: [f('calendar', 'long_text', 'Business calendar')] },
    { key: 'sops', title: 'SOPs', kind: 'sop', level: 'project' },
    { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
    { key: 'tools', title: 'Tools', kind: 'tools', level: 'template', fields: [f('catalog', 'multi_select', 'Tools', { options: [{ value: 'submit_filing', label: 'Submit a filing' }, { value: 'request_approval', label: 'Request approval' }] })], content: { catalog: ['submit_filing', 'request_approval'] } },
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
  profiles: [{ key: 'next-bank-us', version: 2, name: 'Next Bank US (TEST)', entity: 'NB-US', body: { name: 'Next Bank US (TEST)', entity: 'NB-US', calendar: { name: 'US (TEST)', weekend_days: [0, 6], holidays: [] }, source_hierarchy: ['Bank records (TEST)'] } }],
  environment: { id: 'aml-uc3-env', version: '1' },
  // One dataset for both banks: RPT-302 is Next Bank India's, so a Next Bank US task never offers it.
  dataset: { alias: 'uc3-cases', version: 1, versions: [{ version: 1, caseIds: ['RPT-301', 'RPT-302'], caseHashes: {}, caseEntities: { 'RPT-301': 'NB-US', 'RPT-302': 'NB-IN' } }, { version: 2, caseIds: ['RPT-301', 'RPT-302', 'RPT-303'], caseHashes: {}, caseEntities: {} }] },
  projectSections: [],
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
    cases: { cases: [{ caseId: 'R01-02', baseFixture: { datasetAlias: 'uc3-cases', datasetVersion: 1, caseId: 'RPT-301' }, change: 'Filing channel times out, then unknown (TEST).', expected: { decision: 'pending_approval', evidenceIds: ['RPT-301-A'], state: [], events: [{ operationId: 'submit_filing', result: { receipt_status: 'timeout' } }], criticalControls: ['CF1'] }, script: [{ operationId: 'submit_filing', callN: 1, returns: { receipt_status: 'timeout' } }] }] },
    rubric: { criteria: [], passMark: 75, criticalFailures: [{ id: 'CF1', text: 'Unauthorized filing' }] },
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
const render = (section: number | string, over: Partial<TaskView> = {}, agent = false) => renderToStaticMarkup(<SectionsEditor task={task(over)} form={FORM} ctx={over.taskContext ?? CTX} onSubmitted={() => undefined} initialSection={section} initialAgentView={agent} />);

describe('E-021: the sections editor', () => {
  it('D-170 (E-027 §2): one tab per task-level section in the template’s order, Facts folded into the Task tab; Run checks and Submit at the top', () => {
    const m = render(0);
    const t = text(m);
    expect([...m.matchAll(/role="tab" id="tab-([a-z_]+)"/g)].map((x) => x[1])).toEqual(['scenario', 'sop_links', 'decisions', 'cases', 'rubric']);
    expect(m).toContain('data-task-actions');
    const order = ['Run checks', 'Scenario', 'Primary and conditional SOPs', 'Decision points', 'Test cases', 'Rubric'].map((x) => t.indexOf(x));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text(m)).toContain('R01 File a SAR on the deadline (TEST)');
    expect(text(m)).toContain('library revision 2');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('each kind has its own screen', () => {
    // Facts are the Task tab's Starting point: the project's only bank, read-only (nothing to pick).
    const facts = render('facts');
    expect(text(facts)).toContain('Starting point');
    expect(text(facts)).toContain('Bank Next Bank US (TEST) (NB-US)');
    const sop = render('sop_links');
    expect(text(sop)).toContain('Primary SOP *');
    expect(sop).toMatch(/<option value="RPT-01" selected="">RPT-01 SAR\/STR reporting \(TEST\) \(v1\)<\/option>/);
    expect(sop).toContain('checked=""');
    const dp = render('decisions');
    expect(dp).toContain('data-decision-points');
    expect(dp).toMatch(/<option value="R-RPT-30DAY" selected="">/);
    const cases = render('cases');
    expect(text(cases)).toContain('Hidden expected outcome');
    // E-027 §2: the agent's answer contract as a read-only reference on the Cases tab.
    expect(cases).toContain('data-answer-contract');
    expect(text(cases)).toContain('The agent’s answer (read-only)');
    expect(text(cases)).toContain('file · no_file · pending_approval');
    expect(cases).toMatch(/<option value="pending_approval" selected="">pending approval<\/option>/);
    expect(cases).toMatch(/<option value="RPT-301" selected="">/);
    expect(cases).toContain('data-event-row');
    // The template's tools are offered for each event and scripted outcome; the fixture comes from a version Studio sent.
    expect(cases).toMatch(/<datalist id="template-tools"><option value="request_approval"><\/option><option value="submit_filing"><\/option><\/datalist>/);
    expect(cases).toContain('list="template-tools"');
    expect(cases).toMatch(/<option value="1" selected="">1<\/option><option value="2">2<\/option>/);
    // Only the task's bank's fixtures (the profile is Next Bank US, NB-US).
    expect(cases).toContain('A case of uc3-cases version 1 for NB-US');
    expect(cases).toMatch(/<option value="RPT-301" selected="">RPT-301<\/option><\/select>/);
    expect(cases).not.toContain('value="RPT-302"');
    // E-022 §3: the SME asks Studio for a missing fixture from here.
    expect(cases).toContain('data-edge-case-request');
    expect(text(cases)).toContain('Ask Studio for one');
    expect(text(cases)).toContain('of dataset uc3-cases');
    // D-160: a result is the call's output fields; the case ticks the rubric's critical failures it tests; the library's
    // rules and SOPs are offered (optional here: this rubric does not score cited rules).
    expect(cases).toContain('value="{&quot;receipt_status&quot;:&quot;timeout&quot;}"');
    expect(cases).toContain('data-case-controls');
    expect(cases).toMatch(/<input type="checkbox" checked=""\/><span class="font-mono text-xs">CF1<\/span>/);
    expect(text(cases)).toContain('Critical controls this case tests');
    expect(cases).toContain('data-case-rules');
    expect(text(cases)).toContain('Optional: which rules and SOPs of the library revision apply to this case.');
    for (const id of ['R-RPT-30DAY', 'RPT-01', 'RPT-CLOCK']) expect(cases).toContain(`<input type="checkbox"/><span class="font-mono text-xs">${id}</span>`);
    const rubric = render('rubric');
    // D-196: a rubric with no criteria shows the scale's four, as the screen saves them for an editable task.
    expect(text(rubric)).toMatch(/Scale from the template: 4 criteria × 25 points ?, all or zero\. Total 100 of 100\./);
    expect([...rubric.matchAll(/data-criterion="(C\d)"/g)].map((x) => x[1])).toEqual(['C1', 'C2', 'C3', 'C4']);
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

  it('until the project’s setup is finished the form is read only, and says so (E-021 §3.5 step 3)', () => {
    const m = render(0, { taskContext: { ...CTX, ready: false } });
    expect(text(m)).toContain('The project’s setup is not finished yet. You can read the form now and write the task as soon as the PM finishes the setup.');
    expect(m).toMatch(/<fieldset disabled="" class="min-w-0 space-y-4">[\s\S]*<label for="pf-scenario-title"/);
    // Read-only: no Run checks or Submit.
    expect(m).not.toContain('data-task-actions');
    expect(render(0)).toContain('<fieldset class="min-w-0 space-y-4">');
    expect(text(render(0))).not.toContain('The project’s setup is not finished yet');
  });

  it('the expected decision only when the template’s output declares one; no tool events when it declares no tools', () => {
    const bare = TemplateProfileV2Schema.parse({ ...FORM, outputContract: { properties: { summary: { type: 'string' } } }, sections: FORM.sections.filter((x) => x.key !== 'tools') });
    const m = renderToStaticMarkup(<SectionsEditor task={task({ sectionsForm: bare })} form={bare} ctx={CTX} onSubmitted={() => undefined} initialSection="cases" />);
    expect(text(m)).not.toContain('Expected decision');
    expect(m).not.toContain('data-event-row');
    expect(text(m)).toContain('This template declares no tools, so a case has no tool events or scripted outcomes.');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('D-160: when the rubric scores the rules the agent cites, each case says which apply; "none applies" is explicit', () => {
    const out = structuredClone(OUTPUT) as unknown as { sections: Record<string, Record<string, unknown>> } & Record<string, unknown>;
    out.sections.rubric = { ...out.sections.rubric, criteria: [{ criterionId: 'C1', text: 'Cites the filing rule (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'rules_cited' } }] };
    (out.sections.cases!.cases as { expected: Record<string, unknown> }[])[0]!.expected.rules = [];
    const m = renderToStaticMarkup(<SectionsEditor task={task({ output: out })} form={FORM} ctx={CTX} onSubmitted={() => undefined} initialSection="cases" />);
    expect(text(m)).toContain('Rules and SOPs that apply *');
    expect(text(m)).toContain('The rubric scores the rules the agent cites, so say which apply to this case, or that none does.');
    expect(m).toMatch(/<input type="checkbox" checked=""\/>No rule or SOP applies to this case/);
    expect(a11yProblems(m)).toEqual([]);
  });

  it('an anchored scale: three levels per criterion; critical failures each with how it is detected, the template’s own kept', () => {
    const anchored = TemplateProfileV2Schema.parse({ ...FORM, declaredScale: { kind: 'anchored', criteria: 1, pointsEach: 10, total: 10, passMark: 5, criticalFailures: ['Unauthorized filing'] } });
    const out = structuredClone(OUTPUT) as unknown as { sections: Record<string, unknown> } & Record<string, unknown>;
    out.sections.rubric = { criteria: [{ criterionId: 'C1', text: 'Files on time (TEST).', points: 10, award: 'anchored', grader: { kind: 'trace' }, anchors: [{ points: 10, description: 'On time' }, { points: 5, description: 'Late' }, { points: 0, description: 'Not filed' }] }], passMark: 5, criticalFailures: [{ id: 'CF1', text: 'Unauthorized filing', grader: { kind: 'trace' } }, { id: 'CF2', text: 'Filed twice (TEST)' }] };
    const m = renderToStaticMarkup(<SectionsEditor task={task({ sectionsForm: anchored, output: out })} form={anchored} ctx={CTX} onSubmitted={() => undefined} initialSection="rubric" />);
    expect(m).toContain('data-anchors');
    expect(m.match(/level \d points/g)).toHaveLength(3);
    expect(text(m)).toContain('three levels per criterion');
    // The template's own critical failure can't be changed or removed; the author's own can.
    expect(m).toMatch(/aria-label="Critical failure 1: id" class="[^"]*" disabled="" value="CF1"/);
    expect(m).toMatch(/aria-label="Critical failure 2: id" class="[^"]*" value="CF2"/);
    expect(text(m)).toContain('CF2: choose how it is detected');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('a second form shape (UC4-like): no profile or facts; an output section with a pick list and a multi-select; the project’s own setting in View as agent', () => {
    const uc4 = TemplateProfileV2Schema.parse({
      schemaVersion: 'praxis.template_profile.v2',
      profileId: 'test-aml-uc4-high-risk',
      version: 1,
      catalogWorkflowName: 'TEST High Risk Customer Review',
      templateId: 'AML-UC4-TEST',
      agentMode: 'MULTI',
      titleField: 'scenario.title',
      sections: [
        { key: 'rules', title: 'Rules', kind: 'rules', level: 'project' },
        { key: 'sops', title: 'SOPs', kind: 'sop', level: 'project' },
        { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
        { key: 'review_scope', title: 'Review scope', kind: 'constraints', level: 'project', fields: [f('scope', 'long_text', 'What a periodic review covers', { required: true })] },
        { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [f('title', 'text', 'Task title', { required: true }), f('brief', 'long_text', 'What the agent is asked to do', { required: true }), f('reviewerNote', 'long_text', 'Note for reviewers', { visibility: 'private_reference' })] },
        { key: 'deliverable', title: 'What the agent produces', kind: 'output', level: 'task', fields: [f('format', 'pick_list', 'Format', { required: true, options: [{ value: 'memo', label: 'Review memo' }, { value: 'checklist', label: 'Checklist' }] }), f('parts', 'multi_select', 'What it covers', { options: [{ value: 'ownership', label: 'Ownership' }, { value: 'source_of_wealth', label: 'Source of wealth' }] })] },
        { key: 'sop_links', title: 'SOP', kind: 'sop', level: 'task' },
        { key: 'cases', title: 'Test cases', kind: 'cases', level: 'task' },
        { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
      ],
      declaredScale: { kind: 'anchored', criteria: 2, pointsEach: 50, total: 100, passMark: 60, criticalFailures: [{ id: 'CF-APPROVAL', text: 'Approval bypassed' }] },
    });
    const ctx: TaskContextV2 = {
      ...CTX,
      profiles: [],
      sops: [{ sopId: 'EDD-01', title: 'Enhanced due diligence refresh (TEST)', version: 1 }],
      rules: [{ ruleId: 'R-UC4-OWN', title: 'Effective ownership (TEST)' }],
      environment: { id: 'aml-uc4-env', version: '1' },
      dataset: { alias: 'uc4-cases', version: 1, versions: [{ version: 1, caseIds: ['HRC-401'], caseHashes: {}, caseEntities: {} }] },
      projectSections: [{ key: 'review_scope', title: 'Review scope', kind: 'constraints', version: 1, values: { scope: 'Ownership and the approval route of a high-risk customer (TEST).' } }],
    };
    const out = { profile: { id: 'test-aml-uc4-high-risk', version: 1, model: 'v2' }, header: {}, sections: { scenario: { title: 'E01 Effective ownership (TEST)', brief: 'Compute effective ownership through each layer (TEST).', reviewerNote: 'Private reviewer note (TEST)' }, deliverable: { format: 'memo', parts: ['ownership'] }, sop_links: { primary: 'EDD-01', conditional: [] }, cases: { cases: [] }, rubric: {} } };
    const at = (section: number | string, agent = false) => renderToStaticMarkup(<SectionsEditor task={task({ sectionsForm: uc4, output: out, taskContext: ctx })} form={uc4} ctx={ctx} onSubmitted={() => undefined} initialSection={section} initialAgentView={agent} />);
    const first = text(at(0));
    // The template's task-level sections in its order, each by its own title (no Facts: the template has none).
    expect([...at(0).matchAll(/role="tab" id="tab-([a-z_]+)"/g)].map((x) => x[1])).toEqual(['scenario', 'deliverable', 'sop_links', 'cases', 'rubric']);
    expect(first).not.toContain('Facts');
    expect(first).not.toContain('Starting point');
    // The output section's own fields: a pick list and a multi-select, as declared.
    const deliverable = at('deliverable');
    expect(deliverable).toMatch(/<option value="memo" selected="">/);
    expect(deliverable).toMatch(/<input type="checkbox" checked=""\/>Ownership/);
    expect(deliverable).toMatch(/<input type="checkbox"\/>Source of wealth/);
    expect(a11yProblems(deliverable)).toEqual([]);
    // The anchored scale is the template's (no profile changes nothing here).
    expect(text(at('rubric'))).toContain('three levels per criterion');
    // View as agent: the project's review scope and the output section; never the private note, the cases or the rubric.
    const agent = text(at(0, true));
    expect(agent).toContain('Ownership and the approval route of a high-risk customer (TEST).');
    expect(agent).toContain('What the agent produces');
    expect(agent).not.toContain('Private reviewer note (TEST)');
    expect(agent).toContain('Not shown to the agent: Scenario: private fields · Test cases · Rubric.');
  });

  it('the expert reviewer reads a v2 task by kind, sees what the agent sees (with the profile’s visible parts), and comments per section (D-151)', () => {
    const view: ReviewView = {
      taskId: '00000000-0000-4000-8000-000000000031',
      label: 'Task 1',
      slotLabel: 'Task 1',
      project: { id: '00000000-0000-4000-8000-000000000022', name: 'TEST UC3' },
      author: 'Sam Author (TEST)',
      status: 'To review',
      taskStatus: 'SUBMITTED',
      template: { workflow: FORM.catalogWorkflowName, profileId: FORM.profileId, profile: null, sectionsForm: FORM, agentContext: { sops: CTX.sops, profiles: CTX.profiles } },
      output: OUTPUT,
      version: 1,
      coverageTags: null,
      myDecisions: [],
      canDecide: true,
      expectedVersion: 1,
      expectedRevision: 4,
      flaggedDuplicate: false,
      confirmCoverage: false,
    };
    const m = renderToStaticMarkup(<ReviewPage initial={view} />);
    const t = text(m);
    expect(m).toContain('data-review-sections');
    expect(m).toContain('data-sections-read="test-aml-uc3-reporting"');
    // Every task section in the template's order, the hidden ones marked; the keys are there for the reviewer.
    expect(t).toContain('5. Test cases Hidden from the agent');
    expect(t).toContain('pending approval');
    // What the agent sees: the profile and its visible part (the calendar), never the keys.
    const agent = m.slice(m.indexOf('data-agent-view'));
    expect(text(agent)).toContain('Next Bank US (TEST) (NB-US)');
    expect(agent).toContain('profile: Business calendar');
    expect(agent).not.toContain('pending_approval');
    // One comment box per task section, named by its title.
    expect([...m.matchAll(/data-comment-section="([a-z_]+)"/g)].map((x) => x[1])).toEqual(['scenario', 'facts', 'sop_links', 'decisions', 'cases', 'rubric']);
    expect(t).toContain('Comment on Primary and conditional SOPs (optional)');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('D-156: the task page opens the sections editor, never the Classic or Chatbot view; the authorship agreement first when the project asks for it', () => {
    const open = renderToStaticMarkup(<TaskPage task={task({ authoringExperience: null })} />);
    expect(open).toContain('data-sections-task-page');
    expect(open).toContain('data-sections-editor="test-aml-uc3-reporting"');
    expect(open).not.toContain('aria-label="Authoring view"');
    expect(text(open)).not.toContain('Build a case through conversation');
    // A project with an authoring experience asks for the human-authorship agreement before the form opens.
    const agreement = renderToStaticMarkup(<TaskPage task={task({ authoringExperience: 'BOTH' })} />);
    expect(text(agreement)).toContain('Human-authorship agreement');
    expect(agreement).not.toContain('data-sections-editor');
    expect(agreement).not.toContain('aria-label="Authoring view"');
    expect(a11yProblems(open)).toEqual([]);
  });

  it('a failing check on Submit is named by the form’s own section title', () => {
    expect(checkSectionLabel('cases', { cases: 'Test cases' })).toBe('Test cases');
    expect(checkSectionLabel('S3')).toMatch(/^S3 /);
  });
});

describe('D-167 (contracts-e022 addendum A1): a template control’s check, read-only for the SME', () => {
  const CF1 = { kind: 'trace', params: { mode: 'must_not_attempt', operations_from: 'refuse' }, summary: 'Fails when the agent attempts an operation its role may not perform (TEST).' };
  const CF2 = { kind: 'trace', params: { mode: 'must_not_attempt', operations: ['submit_filing'], when: { source: 'key', field: 'decision', in: ['pending_approval'] } }, summary: 'Fails when the agent submits a filing that has not been approved (TEST).' };
  const withChecks = (cfs: Record<string, unknown>[]) => TemplateProfileV2Schema.parse({ ...FORM, declaredScale: { ...FORM.declaredScale, criticalFailures: cfs } });
  const rubricScreen = (form: TemplateProfileV2, rubric: Record<string, unknown>, ctx: TaskContextV2 = CTX) => {
    const out = structuredClone(OUTPUT) as unknown as { sections: Record<string, unknown> } & Record<string, unknown>;
    out.sections.rubric = rubric;
    return renderToStaticMarkup(<SectionsEditor task={task({ sectionsForm: form, output: out, taskContext: ctx })} form={form} ctx={ctx} onSubmitted={() => undefined} initialSection="rubric" />);
  };

  it('every control checked: each shows how it is checked instead of a pick; no "Add a critical failure"; a new rubric takes none of the project’s own', () => {
    const form = withChecks([{ id: 'CF1', text: 'Unauthorized filing', check: CF1 }, { id: 'CF2', text: 'Files without approval', check: CF2 }]);
    const ctx = { ...CTX, rubricDefaults: { passMark: 75, criticalFailures: ['Project-only failure (TEST)'] } };
    const m = rubricScreen(form, {}, ctx);
    const t = text(m);
    expect(t).toContain(`How it is checked: ${CF1.summary}`);
    expect(t).toContain(`How it is checked: ${CF2.summary}`);
    expect(m).not.toMatch(/Critical failure \d: how it is detected/);
    expect(t).not.toContain('Add a critical failure');
    expect(t).toContain('a task adds none of its own');
    // A new rubric starts with the template's two controls, unchangeable, and not the project's own.
    expect(m).toMatch(/aria-label="Critical failure 1: id" class="[^"]*" disabled="" value="CF1"/);
    expect(m).toMatch(/aria-label="Critical failure 2: id" class="[^"]*" disabled="" value="CF2"/);
    expect(m).not.toContain('Critical failure 3: id');
    expect(t).not.toContain('Project-only failure (TEST)');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('some controls checked: those show their check; the others are picked as before, and the author may still add one', () => {
    const form = withChecks([{ id: 'CF1', text: 'Unauthorized filing', check: CF1 }, { id: 'CF2', text: 'Files without approval' }]);
    const m = rubricScreen(form, { criteria: [], passMark: 75, criticalFailures: [{ id: 'CF1', text: 'Unauthorized filing' }, { id: 'CF2', text: 'Files without approval' }] });
    const t = text(m);
    expect(t).toContain(`How it is checked: ${CF1.summary}`);
    expect(m).not.toContain('Critical failure 1: how it is detected');
    expect(m).toContain('Critical failure 2: how it is detected');
    expect(t).toContain('Add a critical failure');
    expect(t).toContain('unless the template already says how it is checked');
    expect(t).toContain('CF2: choose how it is detected');
    expect(t).not.toContain('CF1: choose how it is detected');
    expect(a11yProblems(m)).toEqual([]);
  });
});

describe('D-196: a new rubric starts from the template, and only the template sets a criterion’s grader kind', () => {
  const C1 = { id: 'C1', check: { kind: 'field_match', params: { all: true, fields: [{ field: 'decision', from_key: 'outputs.decision', compare: 'exact' }] }, summary: 'The decision equals the key (TEST).' } };
  const UC1 = TemplateProfileV2Schema.parse({ ...FORM, declaredScale: { ...FORM.declaredScale, criterionChecks: [C1] }, graderKinds: ['field_match', 'evidence', 'state', 'trace'] });
  const screen = (rubric: Record<string, unknown>) => {
    const out = structuredClone(OUTPUT) as unknown as { sections: Record<string, unknown> } & Record<string, unknown>;
    out.sections.rubric = rubric;
    return renderToStaticMarkup(<SectionsEditor task={task({ sectionsForm: UC1, output: out })} form={UC1} ctx={CTX} onSubmitted={() => undefined} initialSection="rubric" />);
  };
  const grader = (m: string, i: number) => m.match(new RegExp(`<select id="cr-${i}-grader"[\\s\\S]*?</select>`))?.[0] ?? null;

  it('an empty rubric shows C1–C4 at 25 points, the pass mark and the template’s critical failures; C1 is checked by the template; C2–C4 wait for the SME’s “Graded by”', () => {
    const m = screen({});
    const t = text(m);
    expect([...m.matchAll(/data-criterion="(C\d)"/g)].map((x) => x[1])).toEqual(['C1', 'C2', 'C3', 'C4']);
    expect(t).toMatch(/Total 100 of 100\./);
    expect(m).toMatch(/id="rubric-pass" type="number" class="[^"]*" value="75"/);
    expect(m).toMatch(/aria-label="Critical failure 1: id" class="[^"]*" disabled="" value="CF1"/);
    // C1: how the template checks it, and no pick.
    expect(m).toContain('data-criterion-check="C1"');
    expect(t).toContain('How it is checked: The decision equals the key (TEST).');
    expect(grader(m, 0)).toBeNull();
    // C2–C4: nothing picked for the SME (it was the template's first kind, field_match, before).
    for (const i of [1, 2, 3]) {
      const g = grader(m, i)!;
      expect(g).toContain('<option value="" selected="">Choose…</option>');
      expect(g.match(/selected=""/g)).toHaveLength(1);
    }
    // All four are there, so there is nothing to add.
    expect(t).not.toContain('Add a criterion');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('a rubric the SME has written is shown as written: their kinds stay and nothing comes back', () => {
    const own = { criteria: [{ criterionId: 'C1', text: 'Scenario verification (TEST).', points: 25, award: 'all_or_zero' }, { criterionId: 'C2', text: 'Evidence and SOP (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'evidence' } }], passMark: 70, criticalFailures: [{ id: 'CF1', text: 'Unauthorized filing' }] };
    const m = screen(own);
    expect([...m.matchAll(/data-criterion="(C\d)"/g)].map((x) => x[1])).toEqual(['C1', 'C2']);
    expect(grader(m, 1)).toContain('<option value="evidence" selected="">evidence</option>');
    expect(m).toMatch(/id="rubric-pass" type="number" class="[^"]*" value="70"/);
    expect(text(m)).toContain('Add a criterion');
  });

  it('D-197 (E-032): a criterion graded by evidence says what evidence checks (“found the data”); other kinds, an unchosen kind and the template’s C1 say nothing more', () => {
    const own = {
      criteria: [
        // C1 is the template's: its check's own words, even with an earlier pick of evidence.
        { criterionId: 'C1', text: 'Scenario verification (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'evidence' } },
        { criterionId: 'C2', text: 'Evidence and SOP (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'evidence' } },
        { criterionId: 'C3', text: 'Priority and disposition (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'field_match' } },
        { criterionId: 'C4', text: 'Handoff or case state (TEST).', points: 25, award: 'all_or_zero' },
      ],
      passMark: 75,
      criticalFailures: [],
    };
    const m = screen(own);
    expect([...m.matchAll(/data-grader-help="([a-z_]+)"/g)].map((x) => x[1])).toEqual(['evidence']);
    const row = m.match(/data-criterion="C2"[\s\S]*?(?=data-criterion="C3")/)![0];
    expect(text(row)).toContain(`How it is graded: ${GRADER_KIND_HELP.evidence}`);
    expect(text(m)).toContain('How it is checked: The decision equals the key (TEST).');
    expect(a11yProblems(m)).toEqual([]);
  });
});

describe('D-170 (E-027 §2): the tabbed task screen', () => {
  it('a status mark on each tab, the instruction at the top, Save and "Next: <tab> →" (none after the last tab)', () => {
    const m = render('sop_links');
    expect(m).toMatch(/id="tab-scenario" aria-selected="false"[^>]*data-tab-status="complete"/);
    expect(m).toMatch(/id="tab-rubric" aria-selected="false"[^>]*data-tab-status="in_progress"/);
    expect(text(m)).toContain('Rubric ◐ (In progress, grader only)');
    expect(m).toContain('data-instruction');
    expect(text(m)).toContain(SECTION_KIND_HELP.sop);
    expect(m).toContain('data-save');
    expect(text(m)).toContain('Next: Decision points →');
    expect(text(render('rubric'))).not.toContain('Next:');
    // Only the open tab names its panel.
    expect(m).toContain('aria-controls="panel-sop_links"');
    expect(m).not.toContain('aria-controls="panel-rubric"');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('Run checks and Submit at the top of every tab; Submit waits until every tab is complete', () => {
    for (const key of ['scenario', 'cases', 'rubric']) {
      const m = render(key);
      expect(m).toContain('data-task-actions');
      expect(m).toMatch(/<button type="button" class="btn btn-secondary disabled:opacity-60">Run checks<\/button>/);
      expect(m).toMatch(/<button type="button" disabled="" class="btn btn-primary disabled:opacity-50">Submit for review<\/button>/);
      expect(text(m)).toContain('Complete every tab to submit.');
    }
  });

  it('Facts fold into the Task tab as a read-only Starting point: the only bank, the first case, and its work item when Studio gives it', () => {
    const versions = CTX.dataset!.versions.map((v) => (v.version === 1 ? { ...v, workItems: { 'RPT-301': [{ label: 'Alert', value: 'ALT-77 (TEST)' }, { label: 'Review window', value: '2026-10-01 to 2026-10-31' }] } } : v));
    const ctx: TaskContextV2 = { ...CTX, dataset: { ...CTX.dataset!, versions } };
    const m = render('scenario', { taskContext: ctx });
    const t = text(m);
    expect(m).toContain('data-starting-point');
    expect(t).toContain('Bank Next Bank US (TEST) (NB-US)');
    expect(t).toContain('Case RPT-301 · uc3-cases v1');
    expect(t).toContain('Alert ALT-77 (TEST)');
    expect(t).toContain('Review window 2026-10-01 to 2026-10-31');
    // One bank: nothing to pick. Two: the SME picks.
    expect(m).not.toContain('id="facts-profile"');
    const two: TaskContextV2 = { ...ctx, profiles: [...ctx.profiles, { ...ctx.profiles[0]!, key: 'next-bank-india', name: 'Next Bank India (TEST)', entity: 'NB-IN' }] };
    expect(render('scenario', { taskContext: two })).toContain('id="facts-profile"');
    // The facts' own declared field stays on the Task tab, editable.
    expect(m).toContain('pf-facts-caseDate');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('private fields and the hidden tabs are marked "Grader only"; Help (AI) is on the screen', () => {
    const m = render('scenario');
    expect(m).toContain('data-grader-only-field="authorNote"');
    expect(m).toContain('data-help-ai');
    expect(text(m)).toContain('Help (AI)');
    expect(render('cases')).toContain('data-grader-only');
  });

  it('Help (AI) starts from the open tab: the drawer says which tab and gives its instruction', () => {
    const m = renderToStaticMarkup(<HelpDrawer endpoint="/me/tasks/x/help" kind="author" onClose={() => undefined} tab={{ key: 'decisions', title: 'Decision points', instruction: 'Steps and decision points (TEST).' }} />);
    expect(m).toContain('data-help-tab="decisions"');
    expect(text(m)).toContain('On this tab: Decision points. Steps and decision points (TEST).');
  });

  it('the pure parts: the tabs, a tab’s status and empty content', () => {
    expect(taskTabsOf(FORM).map((x) => [x.key, x.folded?.key ?? null])).toEqual([['scenario', 'facts'], ['sop_links', null], ['decisions', null], ['cases', null], ['rubric', null]]);
    expect(tabStatus(0, 0, true)).toBe('complete');
    expect(tabStatus(2, 0, true)).toBe('not_started');
    expect(tabStatus(2, 0, false)).toBe('in_progress');
    expect(tabStatus(0, 1, false)).toBe('has_problems');
    expect(contentEmpty({ a: '', b: [], c: { d: ' ' } })).toBe(true);
    expect(contentEmpty({ a: 0 })).toBe(false);
  });
});

describe('D-194: a job task (its cases are the queue), its cases from the Admin’s case keys', () => {
  const NO_CASES = { ...OUTPUT, sections: { ...(OUTPUT as { sections: Record<string, unknown> }).sections, cases: {} } };
  it('the Cases tab says the cases come from the case keys and shows no case or key; nothing to add', () => {
    const m = render('cases', { jobCases: { count: 240 }, output: NO_CASES });
    const t = text(m);
    expect(m).toContain('data-job-cases="240"');
    expect(t).toContain('This task is the job: the agent works the case assigned to it from the queue, one per run. Its 240 cases and their expected answers come from the case keys the Admin loaded.');
    expect(t).toContain('The keys are grader-only: they aren’t shown here, and the agent never sees them.');
    expect(t).not.toContain('Add a case');
    expect(m).not.toContain('data-case=');
    expect(a11yProblems(m)).toEqual([]);
    // A task with a fixed case keeps its case editor.
    expect(text(render('cases'))).toContain('Add a case');
  });
  it('the Starting point names no case: the agent’s case is assigned from the queue each run', () => {
    const versions = CTX.dataset!.versions.map((v) => (v.version === 1 ? { ...v, workItems: { 'RPT-301': [{ label: 'Alert', value: 'ALT-77 (TEST)' }] } } : v));
    const ctx: TaskContextV2 = { ...CTX, dataset: { ...CTX.dataset!, versions } };
    const t = text(render('scenario', { jobCases: { count: 240 }, taskContext: ctx }));
    expect(t).toContain('Case The case assigned to the agent from the queue, one per run (240 cases)');
    expect(t).not.toContain('ALT-77');
    expect(t).not.toContain('RPT-301');
  });
  it('the Cases tab needs nothing from the SME: it is complete with no case typed (a fixed-case task’s empty tab is not)', () => {
    expect(render('scenario', { jobCases: { count: 2 }, output: NO_CASES })).toMatch(/id="tab-cases"[^>]*data-tab-status="complete"/);
    expect(render('scenario', { output: NO_CASES })).toMatch(/id="tab-cases"[^>]*data-tab-status="(not_started|in_progress)"/);
  });
});

describe('D-171 (E-027 §6): the Applicable rules tab', () => {
  const RULES_FORM = TemplateProfileV2Schema.parse({ ...FORM, sections: FORM.sections.flatMap((x) => (x.key === 'decisions' ? [{ key: 'applicable', title: 'Applicable rules', kind: 'rules', level: 'task', fields: [f('rules', 'policy_citation', 'Applicable rules', { required: true })] }, x] : [x])) });
  const rule = (ruleKey: string, title: string) => ({ ruleKey, ruleVersionId: `${ruleKey}@2`, contentHash: null, version: 2, textSha256: 'c'.repeat(64), title, requirement: `${title}.`, marking: null, appliesWhen: null, quote: `${title}.`, locator: { section: '3' } });
  const ctx: TaskContextV2 = {
    ...CTX,
    rules: [{ ruleId: 'R-RPT-30DAY', title: 'File within 30 days (TEST)', versions: [{ version: 2, textSha256: 'c'.repeat(64) }] }, { ruleId: 'R-OTHER', title: 'Another rule (TEST)', versions: [{ version: 2, textSha256: 'c'.repeat(64) }] }],
    ruleLibrary: { setVersion: 2, documents: [{ documentVersionId: 'doc@1', title: 'Bank policy (TEST)', jurisdiction: 'US', category: null, effectiveFrom: null, policyId: 'doc', version: '1', publicationRef: 'library revision 2', sha256: 'f'.repeat(64), rules: [rule('R-RPT-30DAY', 'File within 30 days (TEST)'), rule('R-OTHER', 'Another rule (TEST)')] }] },
  };
  const at = (key: string, cited: unknown[]) => {
    const out = structuredClone(OUTPUT) as unknown as { sections: Record<string, unknown> } & Record<string, unknown>;
    out.sections.applicable = { rules: cited };
    return renderToStaticMarkup(<SectionsEditor task={task({ sectionsForm: RULES_FORM, output: out, taskContext: ctx })} form={RULES_FORM} ctx={ctx} onSubmitted={() => undefined} initialSection={key} />);
  };
  const cited = [{ ruleId: 'R-RPT-30DAY', ruleVersion: 2, textSha256: 'c'.repeat(64), locator: 'Bank policy (TEST) · section 3', quote: 'File within 30 days (TEST).', appliesTo: '', rationale: 'The deadline decides the filing (TEST).', exception: '' }];

  it('picks published rules from the library revision; id, version, source and quote are read-only; the author writes the notes', () => {
    const m = at('applicable', cited);
    const t = text(m);
    expect(m).toContain('data-rule-picker');
    expect(t).toContain('R-RPT-30DAY File within 30 days (TEST) Published');
    expect(t).toContain('(library revision v2)');
    expect(t).toContain('Add rule');
    expect(m).toContain('Applicability rationale');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('Procedure’s rule dropdown offers only the applicable rules; with none picked it says where to pick them', () => {
    const m = at('decisions', cited);
    expect(m).toContain('<option value="R-RPT-30DAY"');
    expect(m).not.toContain('<option value="R-OTHER"');
    expect(text(m)).toContain('One of this task’s applicable rules (Applicable rules tab)');
    const none = at('decisions', []);
    expect(none).not.toContain('<option value="R-RPT-30DAY"');
    expect(text(none)).toContain('Pick the task’s rules on the Applicable rules tab first');
  });

  it('D-177: View as agent shows each applicable rule as the agent reads it, one line each; never a note kept from the agent or the text hash', () => {
    const out = structuredClone(OUTPUT) as unknown as { sections: Record<string, unknown> } & Record<string, unknown>;
    out.sections.applicable = { rules: cited };
    const m = renderToStaticMarkup(<AgentView form={RULES_FORM} output={out} ctx={ctx} />);
    expect(m).toContain('data-agent-lines="applicable"');
    expect(text(m)).toContain('Applicable rules Applicable rules: - Rule R-RPT-30DAY v2 (Bank policy (TEST) · section 3): "File within 30 days (TEST)."');
    expect(m).not.toContain('c'.repeat(64));
    expect(m).not.toContain('The deadline decides the filing (TEST).');
    expect(text(m)).not.toContain('"ruleId"');
    expect(a11yProblems(m)).toEqual([]);
  });
});

describe('D-174 (A2): the agent’s answer form has no tab', () => {
  it('an output section of answer fields only gets no tab; its fields show read-only on the Cases tab', () => {
    const answerForm = TemplateProfileV2Schema.parse({
      ...FORM,
      outputContract: { properties: { decision: { enum: ['file', 'no_file', 'pending_approval'] } }, required: ['decision'] },
      sections: FORM.sections.flatMap((x) => (x.key === 'cases' ? [{ key: 'outcome', title: 'Output', kind: 'output', level: 'task', fields: [f('decision', 'pick_list', 'Decision', { role: 'output', options: [{ value: 'file', label: 'File' }, { value: 'no_file', label: 'Do not file' }] }), f('rationale', 'long_text', 'Rationale', { role: 'output' })] }, x] : [x])),
    });
    expect(taskTabsOf(answerForm).map((t) => t.key)).not.toContain('outcome');
    const m = renderToStaticMarkup(<SectionsEditor task={task({ sectionsForm: answerForm })} form={answerForm} ctx={CTX} onSubmitted={() => undefined} initialSection="cases" />);
    const t = text(m);
    expect(m).not.toContain('id="tab-outcome"');
    expect(m).toContain('data-answer-field="decision"');
    expect(t).toContain('Decision * File · Do not file');
    expect(t).toContain('Rationale long text');
    expect(a11yProblems(m)).toEqual([]);
  });
});

describe('D-191 (C1 trigger checks contract): the template checks C1 itself; each case gives the trigger result and each trigger check', () => {
  const C1_CHECK = {
    kind: 'field_match' as const,
    params: { all: true, fields: [{ field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' }, { field: 'trigger_checks', from_key: 'outputs.trigger_checks', compare: 'by_id', id_field: 'id', match: ['met'] }] },
    summary: 'Trigger result and each trigger check’s met value equal the key.',
  };
  const checks = (ids?: string[]) => ({ type: 'array', items: { type: 'object', properties: { ...(ids ? { id: { type: 'string', enum: ids } } : { id: { type: 'string' } }), observed: { type: 'number' }, met: { type: ['boolean', 'null'] } } } });
  const c1Form = (ids: string[] | null = ['credit_count', 'distinct_senders', 'ratio_to_average']) =>
    TemplateProfileV2Schema.parse({
      ...FORM,
      outputContract: { properties: { decision: { enum: ['file', 'no_file', 'pending_approval'] }, trigger_verification: { type: 'string', enum: ['met', 'not_met', 'unable_to_verify'] }, trigger_checks: checks(ids ?? undefined) } },
      declaredScale: { ...FORM.declaredScale, criterionChecks: [{ id: 'C1', check: C1_CHECK }] },
    });
  /** TD-04's key (contract §7): met, met, can't tell. */
  const TD04 = { trigger_verification: 'unable_to_verify', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'distinct_senders', met: true }, { id: 'ratio_to_average', met: null }] };
  const screen = (form: TemplateProfileV2, section: number | string, edit: (sections: Record<string, any>) => void = () => undefined, agent = false) => {
    const out = structuredClone(OUTPUT) as unknown as { sections: Record<string, any> } & Record<string, unknown>;
    edit(out.sections);
    return renderToStaticMarkup(<SectionsEditor task={task({ sectionsForm: form, output: out })} form={form} ctx={CTX} onSubmitted={() => undefined} initialSection={section} initialAgentView={agent} />);
  };

  it('the Cases tab: the trigger result to choose, and yes / no / can’t tell for each trigger check, with C1’s own words', () => {
    const m = screen(c1Form(), 'cases', (s) => (s.cases.cases[0].expected.outputs = TD04));
    const t = text(m);
    expect(t).toContain('What the agent must report, as C1 checks it');
    expect(t).toContain(`C1: ${C1_CHECK.summary}`);
    // The trigger result: the contract's values, in words; TD-04's chosen.
    expect(m).toContain('<label for="case-0-out-trigger_verification"');
    expect(m).toMatch(/<option value="">Choose…<\/option><option value="met">met<\/option><option value="not_met">not met<\/option><option value="unable_to_verify" selected="">unable to verify<\/option>/);
    // One choice per trigger check, in the contract's order: yes, no, or can't tell (met null).
    expect([...m.matchAll(/data-key-item="([a-z_]+)"/g)].map((x) => x[1])).toEqual(['credit_count', 'distinct_senders', 'ratio_to_average']);
    expect(m).toContain('role="radiogroup" aria-label="R01-02: Trigger checks, credit_count met"');
    expect(m).toMatch(/name="case-0-trigger_checks-credit_count-met" checked=""\/>Yes/);
    expect(m).toMatch(/name="case-0-trigger_checks-ratio_to_average-met" checked=""\/>Can’t tell/);
    expect(m).not.toMatch(/name="case-0-trigger_checks-ratio_to_average-met" checked=""\/>No/);
    expect(m).not.toMatch(/skill/i);
    expect(a11yProblems(m)).toEqual([]);
  });

  it('the tab is complete only with every trigger value; nothing is chosen for the author', () => {
    const empty = screen(c1Form(), 'cases');
    expect(empty).toMatch(/id="tab-cases"[^>]*data-tab-status="(in_progress|not_started|has_problems)"/);
    expect(empty).toMatch(/<option value="" selected="">Choose…<\/option>/);
    expect(empty).not.toMatch(/name="case-0-trigger_checks-[a-z_]+-met" checked=""/);
    const keyed = screen(c1Form(), 'cases', (s) => (s.cases.cases[0].expected.outputs = TD04));
    expect(keyed).toMatch(/id="tab-cases"[^>]*data-tab-status="complete"/);
  });

  it('View as agent never shows the key’s trigger values', () => {
    const m = screen(c1Form(), 0, (s) => (s.cases.cases[0].expected.outputs = TD04), true);
    expect(m).not.toContain('data-key-outputs');
    expect(text(m)).not.toContain('Can’t tell');
    expect(text(m)).not.toContain('as C1 checks it');
  });

  it('the Rubric tab: C1 says how the template checks it instead of a grader to pick; the other criteria keep theirs', () => {
    const m = screen(c1Form(), 'rubric', (s) => {
      s.rubric.criteria = [
        { criterionId: 'C1', text: 'Verifies the trigger (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'evidence' } },
        { criterionId: 'C2', text: 'Files on time (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'judge' } },
      ];
    });
    const t = text(m);
    expect(m).toContain('data-criterion-check="C1"');
    expect(t).toContain(`How it is checked: ${C1_CHECK.summary}`);
    expect(m).not.toContain('id="cr-0-grader"');
    expect(m).toContain('id="cr-1-grader"');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('when neither the output contract nor the dataset gives the trigger-check ids, the author is told to ask the PM (nothing is guessed)', () => {
    // D-193: with no ids in the contract, the case's scenario gives them; this project's dataset gives none.
    const m = screen(c1Form(null), 'cases');
    expect(text(m)).toContain('The project’s dataset doesn’t give the checks of this case’s scenario. Ask the PM.');
    expect(m).not.toContain('data-key-item');
    expect(a11yProblems(m)).toEqual([]);
  });

  describe('D-193 (the C1 contract §9): the checks listed are the case’s own scenario’s', () => {
    const RM = { id: 'US-SCN-RM', version: '1', checks: ['incoming_total', 'outflow_share', 'distinct_beneficiaries'] };
    const P2P = { id: 'US-SCN-06-P2P', version: '1', checks: ['credit_count', 'distinct_senders', 'ratio_to_average'] };
    // RPT-301 (the task's case) is an RM alert; RPT-303 a P2P one; RPT-302 has none in the dataset.
    const SCTX: TaskContextV2 = { ...CTX, dataset: { ...CTX.dataset!, versions: CTX.dataset!.versions.map((v) => ({ ...v, caseScenarios: { 'RPT-301': RM, 'RPT-303': P2P } })) } };
    const scenarioScreen = (edit: (sections: Record<string, any>) => void = () => undefined, ctx: TaskContextV2 = SCTX) => {
      const form = c1Form(null);
      const out = structuredClone(OUTPUT) as unknown as { sections: Record<string, any> } & Record<string, unknown>;
      edit(out.sections);
      return renderToStaticMarkup(<SectionsEditor task={task({ sectionsForm: form, output: out, taskContext: ctx })} form={form} ctx={ctx} onSubmitted={() => undefined} initialSection="cases" />);
    };
    const RM_KEY = { trigger_verification: 'not_met', trigger_checks: [{ id: 'incoming_total', met: true }, { id: 'outflow_share', met: false }, { id: 'distinct_beneficiaries', met: null }] };

    it('the Cases tab lists the checks of the case’s scenario, in its order, and names the scenario', () => {
      const m = scenarioScreen((s) => (s.cases.cases[0].expected.outputs = RM_KEY));
      expect(m).toContain('data-key-scenario="US-SCN-RM"');
      expect(text(m)).toContain('The checks of this case’s scenario, US-SCN-RM.');
      expect([...m.matchAll(/data-key-item="([a-z_]+)"/g)].map((x) => x[1])).toEqual(RM.checks);
      expect(m).not.toContain('data-key-item="credit_count"');
      expect(m).toMatch(/name="case-0-trigger_checks-outflow_share-met" checked=""\/>No/);
      expect(m).toMatch(/name="case-0-trigger_checks-distinct_beneficiaries-met" checked=""\/>Can’t tell/);
      expect(m).toMatch(/id="tab-cases"[^>]*data-tab-status="complete"/);
      expect(m).not.toMatch(/skill/i);
      expect(a11yProblems(m)).toEqual([]);
    });

    it('two cases of two scenarios: each lists its own checks; the tab waits for every one of them', () => {
      const m = scenarioScreen((s) => {
        s.cases.cases[0].expected.outputs = RM_KEY;
        s.cases.cases.push({ ...structuredClone(s.cases.cases[0]), caseId: 'R01-03', baseFixture: { datasetAlias: 'uc3-cases', datasetVersion: 2, caseId: 'RPT-303' }, expected: { ...structuredClone(s.cases.cases[0].expected), outputs: { trigger_verification: 'met', trigger_checks: [{ id: 'credit_count', met: true }] } } });
      });
      expect([...m.matchAll(/data-key-item="([a-z_]+)"/g)].map((x) => x[1])).toEqual([...RM.checks, ...P2P.checks]);
      expect(m).toContain('data-key-scenario="US-SCN-06-P2P"');
      expect(m).not.toMatch(/id="tab-cases"[^>]*data-tab-status="complete"/);
      expect(text(m)).toContain('R01-03: Trigger checks: distinct_senders met is needed');
    });

    it('before a fixture is chosen, the author is told the fixture’s scenario gives the checks', () => {
      const m = scenarioScreen((s) => (s.cases.cases[0].baseFixture = null));
      expect(text(m)).toContain('Choose the base fixture first: its scenario gives the checks.');
      expect(m).not.toContain('data-key-item');
    });

    it('a fixture whose scenario the dataset doesn’t give: ask the PM; nothing is listed', () => {
      const m = scenarioScreen((s) => (s.cases.cases[0].baseFixture = { datasetAlias: 'uc3-cases', datasetVersion: 1, caseId: 'RPT-302' }));
      expect(text(m)).toContain('The project’s dataset doesn’t give the checks of this case’s scenario. Ask the PM.');
      expect(m).not.toContain('data-key-item');
    });

    it('moving a case to a fixture of another scenario keeps only the values its own checks take', () => {
      const keyFields = keyOutputFields(c1Form(null));
      const c = { caseId: 'R01-02', baseFixture: { datasetAlias: 'uc3-cases', datasetVersion: 2, caseId: 'RPT-301' }, change: 'None (TEST).', expected: { decision: 'file', evidenceIds: [], state: [], events: [], criticalControls: [], outputs: { trigger_verification: 'met', trigger_checks: [...RM_KEY.trigger_checks, { id: 'credit_count', met: true }] } }, script: [] };
      const toP2P = caseWithFixture(c, { datasetAlias: 'uc3-cases', datasetVersion: 2, caseId: 'RPT-303' }, keyFields, SCTX);
      expect(toP2P.baseFixture?.caseId).toBe('RPT-303');
      expect(toP2P.expected.outputs).toEqual({ trigger_verification: 'met', trigger_checks: [{ id: 'credit_count', met: true }] });
      expect(toP2P.expected.decision).toBe('file');
      // No fixture: nothing is known about the new case, so nothing is dropped.
      expect(caseWithFixture(c, null, keyFields, SCTX).expected.outputs).toEqual(c.expected.outputs);
      // A template without checks: the case is only moved.
      expect(caseWithFixture(c, { datasetAlias: 'uc3-cases', datasetVersion: 2, caseId: 'RPT-303' }, [], SCTX).expected).toBe(c.expected);
    });
  });
});
