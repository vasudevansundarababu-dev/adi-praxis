import { TemplateProfileV2Schema } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SectionsReadView } from '@/components/forge/sections-read-view';
import { ExportTargetPanel } from '@/components/projects/export-target-panel';
import { MovePanel } from '@/components/projects/setup/move-panel';
import { a11yProblems } from './a11y';

/** E-021: the reviewer's read of a v2 task, the project's export target, and Move to the newer version. TEST only. */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const f = (key: string, type: string, label: string, extra: Record<string, unknown> = {}) => ({ key, type, label, help: `${label}.`, ...extra });
const FORM = TemplateProfileV2Schema.parse({
  schemaVersion: 'praxis.template_profile.v2',
  profileId: 'test-aml-uc4-high-risk',
  version: 1,
  catalogWorkflowName: 'TEST High Risk Customer Review',
  templateId: 'AML-UC4-TEST',
  agentMode: 'SINGLE',
  titleField: 'scenario.title',
  sections: [
    { key: 'sops', title: 'SOPs', kind: 'sop', level: 'project' },
    { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [f('title', 'text', 'Task title', { required: true }), f('brief', 'long_text', 'Brief', { required: true }), f('note', 'long_text', 'Reviewer note', { visibility: 'private_reference' })] },
    { key: 'sop_links', title: 'Primary and conditional SOPs', kind: 'sop', level: 'task' },
    { key: 'decisions', title: 'Decision points', kind: 'procedure', level: 'task' },
    { key: 'cases', title: 'Test cases', kind: 'cases', level: 'task' },
    { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
  ],
  declaredScale: { kind: 'all_or_zero', criteria: 4, pointsEach: 25, total: 100, passMark: 75, criticalFailures: [] },
});
const OUTPUT = {
  profile: { id: 'test-aml-uc4-high-risk', version: 1, model: 'v2' },
  header: { title: 'E01 Ownership arithmetic (TEST)' },
  sections: {
    scenario: { title: 'E01 Ownership arithmetic (TEST)', brief: 'Compute effective ownership through two layers (TEST).', note: 'Private reviewer note (TEST)' },
    sop_links: { primary: 'EDD-01', conditional: ['BO-VERIFY'] },
    decisions: { decisionPoints: [{ step: '2. Compute ownership', ruleId: 'R-BO-25', sopId: 'BO-VERIFY', record: ['each owner', 'effective %'] }] },
    cases: { cases: [{ caseId: 'E01-03', baseFixture: { datasetAlias: 'uc4-cases', datasetVersion: 2, caseId: 'HRC-401' }, change: 'A second layer holds 30% (TEST).', expected: { decision: 'escalate_for_approval', evidenceIds: ['OWN-1'], state: [{ collection: 'reviews', match: { review_id: 'R-1' }, fields: { approval: 'pending' } }], events: [{ operationId: 'request_approval', result: { status: 'pending' } }], criticalControls: ['CF1'], rules: ['R-BO-25'] }, script: [] }] },
    rubric: { criteria: [{ criterionId: 'C1', text: 'Compute effective ownership correctly.', points: 25, award: 'all_or_zero', grader: { kind: 'field_match' } }, { criterionId: 'C2', text: 'Explain the escalation.', points: 25, award: 'anchored', grader: { kind: 'judge' }, anchors: [{ points: 25, description: 'Complete' }, { points: 10, description: 'Partly' }, { points: 0, description: 'Missing' }] }], passMark: 75, criticalFailures: [{ id: 'CF1', text: 'Approval bypassed', grader: { kind: 'trace' } }, { id: 'CF2', text: 'Invented ownership' }] },
  },
};

describe('E-021: the reviewer reads a v2 task by kind', () => {
  it('shows every task section in the template’s order, marks the hidden ones, and what the agent sees', () => {
    const m = renderToStaticMarkup(<SectionsReadView form={FORM} output={OUTPUT} ctx={{ sops: [{ sopId: 'EDD-01', title: 'Enhanced due diligence (TEST)', version: 3 }], profiles: [] }} />);
    const t = text(m);
    const order = ['1. Scenario', '2. Primary and conditional SOPs', '3. Decision points', '4. Test cases', '5. Rubric'].map((x) => t.indexOf(x));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(t).toContain('Reviewer note (private)');
    expect(t).toContain('Primary: EDD-01 · Conditional: BO-VERIFY');
    expect(t).toContain('uc4-cases 2 · HRC-401');
    expect(t).toContain('escalate for approval');
    // D-160: the call's result and the record's match as fields; the rubric's controls the case tests; the rules that apply.
    expect(t).toContain('request_approval {"status":"pending"}');
    expect(t).toContain('reviews {"review_id":"R-1"}: {"approval":"pending"}');
    expect(t).toContain('Critical controls tested: CF1 Approval bypassed');
    expect(t).toContain('Rules that apply: R-BO-25');
    expect((t.match(/Hidden from the agent/g) ?? []).length).toBe(2);
    expect(t).toContain('Total 50 of 100 · pass mark 75');
    expect(t).toContain('Levels: 25: Complete · 10: Partly · 0: Missing');
    expect(t).toContain('Critical failures (any one fails the case): CF1 Approval bypassed (detected by trace) CF2 Invented ownership (detected by not chosen)');
    // What the agent sees: never the keys, the rubric or the private note.
    const agent = m.slice(m.indexOf('data-agent-view'));
    for (const secret of ['escalate_for_approval', 'Private reviewer note', 'Compute effective ownership correctly']) expect(agent).not.toContain(secret);
    expect(text(agent)).toContain('Not shown to the agent: Scenario: private fields · Test cases · Rubric.');
    // With the project's context, the SOP links read as the agent gets them (id, title and version).
    expect(text(agent)).toContain('EDD-01 Enhanced due diligence (TEST) (v3)');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('D-177: what the agent sees shows a cited rule in the agent’s own line, never as JSON or with its text hash', () => {
    const cites = TemplateProfileV2Schema.parse({ ...FORM, sections: FORM.sections.map((s) => (s.key === 'scenario' ? { ...s, fields: [...s.fields, f('rules', 'policy_citation', 'Rules that apply')] } : s)) });
    const output = { ...OUTPUT, sections: { ...OUTPUT.sections, scenario: { ...OUTPUT.sections.scenario, rules: [{ ruleId: 'R-BO-25', ruleVersion: 3, textSha256: 'e'.repeat(64), locator: 'Bank policy (TEST) · section 2', quote: 'Owners at 25% or more are verified (TEST).', rationale: 'Kept from the agent (TEST)' }] } } };
    const m = renderToStaticMarkup(<SectionsReadView form={cites} output={output} ctx={{ sops: [], profiles: [] }} />);
    const agent = m.slice(m.indexOf('data-agent-view'));
    expect(agent).toContain('data-agent-lines="scenario"');
    expect(text(agent)).toContain('Rules that apply: - Rule R-BO-25 v3 (Bank policy (TEST) · section 2): "Owners at 25% or more are verified (TEST)."');
    for (const secret of ['e'.repeat(64), 'Kept from the agent']) expect(agent).not.toContain(secret);
    expect(text(agent)).not.toContain('"ruleId"');
    expect(a11yProblems(m)).toEqual([]);
  });
});

describe('E-022: the PM’s edge-case requests', () => {
  it('lists each request with Studio’s answer; only one that didn’t reach Studio can be sent again', async () => {
    const { EdgeCaseRequestsPanel } = await import('@/components/projects/edge-case-requests-panel');
    const items = [
      { id: 'a', requestId: 'ecr-2', taskId: 't', task: { title: 'I01 (TEST)' }, wanted: 'H02 times out (TEST)', outcome: 'failed' as const, studioItemId: null, error: { message: 'Studio is restarting' }, at: '2026-11-30T12:00:00Z', canResend: true },
      { id: 'b', requestId: 'ecr-1', taskId: 't', task: { title: 'I01 (TEST)' }, wanted: 'Backup never acknowledges (TEST)', outcome: 'sent' as const, studioItemId: 'inbox-1', error: null, at: '2026-11-30T11:00:00Z', canResend: false },
    ];
    const m = renderToStaticMarkup(<EdgeCaseRequestsPanel projectId="p" items={items} connected />);
    const t = text(m);
    expect(t).toContain('Studio did not take it');
    expect(t).toContain('Studio is restarting');
    expect(t).toContain('Studio item inbox-1');
    expect((m.match(/Send again/g) ?? []).length).toBe(1);
    expect(a11yProblems(m)).toEqual([]);
    expect(renderToStaticMarkup(<EdgeCaseRequestsPanel projectId="p" items={[]} connected />)).toBe('');
  });
});

describe('E-021: export target and Move to the newer version', () => {
  it('the export target says where the next export goes and where earlier ones went', () => {
    const m = renderToStaticMarkup(<ExportTargetPanel projectId="p" state={{ workspace: null, defaultWorkspace: 'adi-labs-research', effective: 'adi-labs-research', history: [], exports: [{ exportId: 'exp-1', workspace: 'adi-labs-research', outcome: 'received', at: '2026-11-30T12:00:00Z' }] }} />);
    expect(text(m)).toContain('Next export goes to: adi-labs-research');
    expect(text(m)).toContain('Without one: adi-labs-research');
    expect(text(m)).toContain('exp-1 · 2026-11-30 12:00 · adi-labs-research · received');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('the move panel lists what happens to each section, and waits while tasks are in review', () => {
    const state = {
      current: { templateId: 'a', version: 1, profileId: 'x', name: 'TEST High Risk Customer Review' },
      successor: { templateId: 'b', version: 2, profileId: 'x-v2', publishedAt: null },
      changes: [
        { key: 'handoffs', title: 'Handoffs', kind: 'handoffs', level: 'task', change: 'new' as const, effect: 'Starts empty in every draft task; Submit waits for it' },
        { key: 'cases', title: 'Test cases', kind: 'cases', level: 'task', change: 'unchanged' as const, effect: 'Carried into every draft task' },
      ],
      drafts: 3,
      approved: [
        { taskId: 't1', title: 'H01 Review a high-risk customer (TEST)', outcome: 'resubmitted' as const, problems: [] },
        { taskId: 't2', title: 'H02 Escalate a PEP (TEST)', outcome: 'sent_back' as const, problems: ['Handoffs: Routes and receipts: required'] },
      ],
      blocking: ['1 task is waiting for review; finish the reviews first, so no task is reviewed against a form it wasn’t written in.'],
    };
    const m = renderToStaticMarkup(<MovePanel projectId="p" state={state} />);
    const t = text(m);
    expect(t).toContain('Version 2 of this template is released');
    expect(t).toContain('Handoffs (handoffs) task New Starts empty in every draft task; Submit waits for it');
    expect(t).toContain('3 draft tasks will be carried over.');
    expect(t).toContain('Approved tasks (2)');
    expect(t).toContain('H01 Review a high-risk customer (TEST) : back for approval on version 2');
    expect(t).toContain('H02 Escalate a PEP (TEST) : back to its author, because version 2 needs more (Handoffs: Routes and receipts: required)');
    expect(m).toMatch(/<button[^>]*disabled=""[^>]*>Move to version 2<\/button>/);
    expect(a11yProblems(m)).toEqual([]);
    expect(renderToStaticMarkup(<MovePanel projectId="p" state={{ ...state, successor: null }} />)).toBe('');
  });
});
