import { TemplateProfileV2Schema, type DocItem, type TaskContextV2, type TemplateProfileV2 } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { applyAndRecord, changeControlOf, changedValueOf, disagreesWithKey, DocumentDraftCard, itemsLeft, previewOf, sourceChip, type DocDraftLatest, type DocDraftRun } from '@/components/work/document-draft';
import { SectionsEditor } from '@/components/work/sections-editor';
import type { TaskView } from '@/lib/work-types';
import { a11yProblems } from '../test/a11y';

/**
 * E-027 §7 (owner, 2 Dec 2026): "Author with AI from my document" on the SME task screen. The fit check comes first,
 * then a proposal for every tab with where each value came from; the SME marks each item Correct, Change or Exclude and
 * applies the kept ones. The screen never calls it a "skill". TEST content only.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
const f = (key: string, type: string, label: string, extra: Record<string, unknown> = {}) => ({ key, type, label, help: `${label} (TEST).`, ...extra });

const FORM: TemplateProfileV2 = TemplateProfileV2Schema.parse({
  schemaVersion: 'praxis.template_profile.v2',
  profileId: 'test-aml-uc1-trigger',
  version: 1,
  catalogWorkflowName: 'TEST Transaction Monitoring',
  templateId: 'AML-UC1-TEST',
  agentMode: 'SINGLE',
  titleField: 'scenario.title',
  sections: [
    { key: 'sops', title: 'SOPs', kind: 'sop', level: 'project' },
    { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
    { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [f('title', 'text', 'Task title', { required: true }), f('brief', 'long_text', 'What the agent is asked to do', { required: true }), f('channel', 'pick_list', 'Channel', { options: [{ value: 'wire', label: 'Wire' }, { value: 'ach', label: 'ACH' }] })] },
    { key: 'sop_links', title: 'Primary and conditional SOPs', kind: 'sop', level: 'task' },
    { key: 'decisions', title: 'Decision points', kind: 'procedure', level: 'task' },
    { key: 'cases', title: 'Test cases', kind: 'cases', level: 'task' },
    { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
  ],
  declaredScale: { kind: 'all_or_zero', criteria: 4, pointsEach: 25, total: 100, passMark: 75, criticalFailures: ['Unauthorized action'] },
  outputContract: { properties: { decision: { enum: ['escalate', 'close', 'unable_to_verify'] } } },
});
const CTX: TaskContextV2 = {
  libraryRevision: { revision: 1, exportId: 'plx-r1', sha256: 'a'.repeat(64) },
  sops: [{ sopId: 'TM-01', title: 'Alert review (TEST)', version: 1 }, { sopId: 'TM-ESC', title: 'Escalation (TEST)', version: 1 }],
  rules: [{ ruleId: 'R-TM-A2', title: 'Rapid movement (TEST)' }],
  profiles: [{ key: 'next-bank-us', version: 1, name: 'Next Bank US (TEST)', entity: 'NB-US', body: {} }],
  environment: { id: 'aml-uc1-env', version: '1' },
  dataset: {
    alias: 'uc1-cases',
    version: 2,
    versions: [
      { version: 1, caseIds: ['TRG-US-0001'], caseHashes: {}, caseEntities: { 'TRG-US-0001': 'NB-US' } },
      { version: 2, caseIds: ['TRG-US-1022', 'TRG-IN-9'], caseHashes: {}, caseEntities: { 'TRG-US-1022': 'NB-US', 'TRG-IN-9': 'NB-IN' }, workItems: { 'TRG-US-1022': [{ label: 'Alert', value: 'ALT-1022 (TEST)' }] } },
    ],
  },
  projectSections: [],
  rubricDefaults: { passMark: 75, criticalFailures: [] },
  ready: true,
};

const ITEMS: DocItem[] = [
  { id: 'scenario.title', section: 'scenario', target: { kind: 'field', field: 'title' }, label: 'Task title', value: 'Rapid inbound credits on a personal account (TEST)', sources: [{ kind: 'document', ref: 'line 2', quote: 'Task title: Rapid inbound credits' }] },
  { id: 'scenario.channel', section: 'scenario', target: { kind: 'field', field: 'channel' }, label: 'Channel', value: 'wire', sources: [{ kind: 'document', ref: 'line 1' }] },
  { id: 'sop_links.sop', section: 'sop_links', target: { kind: 'sop' }, label: 'Primary and conditional SOPs', value: { primary: 'TM-01', conditional: ['TM-ESC'] }, sources: [{ kind: 'sop', ref: 'TM-01' }] },
  { id: 'decisions.decision_point.0', section: 'decisions', target: { kind: 'decision_point' }, label: 'Decision point 1', value: { step: 'Test the trigger against the A2 thresholds', sopId: 'TM-ESC', record: ['the counts'] }, sources: [{ kind: 'document', ref: 'line 4' }] },
  { id: 'cases.case.0', section: 'cases', target: { kind: 'case' }, label: 'Case TRG-US-1022', value: { caseId: 'TRG-US-1022', baseFixture: { datasetAlias: 'uc1-cases', datasetVersion: 2, caseId: 'TRG-US-1022' }, change: 'None. The fixture as generated.', expected: { decision: 'escalate', evidenceIds: [], state: [], events: [], criticalControls: ['CF1'] }, script: [] }, sources: [{ kind: 'case', ref: 'TRG-US-1022' }, { kind: 'record', ref: 'ALT-1022' }], key: { path: 'expected.decision', value: 'escalate' } },
  { id: 'rubric.criterion.0', section: 'rubric', target: { kind: 'criterion' }, label: 'Criterion C1', value: { criterionId: 'C1', text: 'The trigger result matches the key.', points: 25, award: 'all_or_zero', grader: { kind: 'field_match' } }, sources: [{ kind: 'document', ref: 'line 6' }] },
];
const run = (over: Partial<DocDraftRun> = {}): DocDraftRun => ({
  id: '00000000-0000-4000-8000-0000000000d1',
  sourceId: '00000000-0000-4000-8000-0000000000d2',
  sourceIds: ['00000000-0000-4000-8000-0000000000d2', '00000000-0000-4000-8000-0000000000d3'],
  caseId: 'TRG-US-1022',
  status: 'READY',
  stage: 'proposal',
  model: 'gemini-test',
  fit: { fits: true, summary: 'A transaction monitoring procedure (TEST).', reasons: ['It covers the A2 trigger.'], covers: [{ section: 'scenario', covered: true, note: '' }], part: { label: 'Case 2 of 3', caseId: 'TRG-US-1022', where: 'pages 4–6' }, gaps: [] },
  items: ITEMS,
  problems: [
    { section: 'rubric', path: 'rubric.criteria', message: 'Rubric: 4 criteria are needed (now 1)', level: 'problem' },
    { section: 'scenario', path: 'scenario.brief', message: 'What the agent is asked to do: the agent sees this, and it names escalate, which gives the answer away. Describe the work item only.', level: 'warning' },
  ],
  notes: 'Left out: Case TRG-IN-9: not a case of the project’s dataset for NB-US.',
  judgements: null,
  error: null,
  startedAt: '2026-12-02T20:00:00.000Z',
  finishedAt: '2026-12-02T20:01:00.000Z',
  judgedAt: null,
  ...over,
});
const SOURCES = [
  { id: '00000000-0000-4000-8000-0000000000d2', fileName: 'uc1-write-up (TEST).docx', sizeBytes: 15 * 1024 * 1024, textChars: 9000 },
  { id: '00000000-0000-4000-8000-0000000000d3', fileName: 'uc1-notes (TEST).pdf', sizeBytes: 2048, textChars: 800 },
];
const card = (latest: DocDraftLatest | undefined, open = true, defaultCaseId: string | null = 'TRG-US-1022') =>
  renderToStaticMarkup(<DocumentDraftCard taskId="00000000-0000-4000-8000-000000000021" form={FORM} ctx={CTX} apply={async () => true} defaultCaseId={defaultCaseId} initial={latest} initialOpen={open} />);

describe('D-194: the card on a job task (its cases are the queue)', () => {
  it('asks for no case: the AI reads the document’s job-level content', () => {
    const m = renderToStaticMarkup(<DocumentDraftCard taskId="00000000-0000-4000-8000-000000000021" form={FORM} ctx={CTX} apply={async () => true} defaultCaseId={null} job={{ count: 240 }} initial={{ run: null, sources: [] }} initialOpen />);
    const t = text(m);
    expect(m).toContain('data-doc-upload');
    expect(t).not.toContain('Which case is this task about?');
    expect(m).not.toContain('id="doc-draft-case"');
    expect(t).toContain('This task is the job, not one case: the AI uses what your documents say about the work itself.');
    expect(a11yProblems(m)).toEqual([]);
  });
});

describe('E-027 §7: Author with AI from my document (SME screen)', () => {
  it('starts closed with what it does; never says "skill"', () => {
    const m = card({ run: null, sources: [] }, false);
    expect(text(m)).toContain('Author with AI from my document');
    expect(text(m)).toContain('You mark each one Correct, Change or Exclude. Nothing is saved until you press Apply, and only you can Submit.');
    expect(m).not.toContain('data-doc-upload');
    expect(m).not.toMatch(/skill/i);
    expect(a11yProblems(m)).toEqual([]);
    const opened = card({ run: null, sources: [] });
    expect(opened).toContain('data-doc-upload');
    expect(opened).toMatch(/<input[^>]*type="file"[^>]*multiple=""[^>]*accept="\.docx,\.pdf"/);
    const t = text(opened);
    expect(t).toContain('Word (.docx) or PDF, up to 5 files of 20 MB each.');
    expect(t).toContain('the AI uses the part about this task’s case');
    expect(t).toContain('Read my documents');
    // The case slot: the newest dataset version's cases for this bank only; the task's case is picked to start with.
    expect(t).toContain('Which case is this task about?');
    expect([...opened.matchAll(/<option value="([^"]*)"/g)].map((x) => x[1])).toEqual(['', 'TRG-US-1022']);
    expect(opened).toMatch(/<option value="TRG-US-1022" selected="">TRG-US-1022 \(Alert: ALT-1022 \(TEST\)\)<\/option>/);
    expect(t).toContain('Let the AI find it in my document');
    expect(card({ run: null, sources: [] }, true, null)).toMatch(/<option value="" selected="">Let the AI find it in my document/);
    expect(opened).not.toMatch(/skill/i);
    expect(a11yProblems(opened)).toEqual([]);
  });

  it('shows the proposal by tab with source chips and Correct / Change / Exclude, what is still needed, and what was left out', () => {
    const m = card({ run: run(), sources: SOURCES });
    const t = text(m);
    // Which files were read and which part of them was used for this task's case.
    expect(t).toContain('Read: uc1-write-up (TEST).docx, uc1-notes (TEST).pdf. Used: Case 2 of 3 (case TRG-US-1022), pages 4–6.');
    expect([...m.matchAll(/data-doc-tab="([a-z_]+)"/g)].map((x) => x[1])).toEqual(['scenario', 'sop_links', 'decisions', 'cases', 'rubric']);
    expect(t).toContain('A transaction monitoring procedure (TEST).');
    expect(t).toContain('Your document, line 2');
    expect(t).toContain('“Task title: Rapid inbound credits”');
    expect(t).toContain('SOP TM-01');
    expect(t).toContain('Case TRG-US-1022');
    expect(t).toContain('Record ALT-1022');
    // The computed key: a chip and the expected result beside the proposal.
    expect(m).toMatch(/data-doc-item="cases\.case\.0"[\s\S]*data-source-kind="key"[^>]*>Computed key/);
    expect(t).toContain('The expected result worked out from the rules: escalate');
    expect((m.match(/data-doc-key/g) ?? []).length).toBe(1);
    expect(t).toContain('Primary: TM-01. Conditional: TM-ESC.');
    expect(t).toContain('Fixture: uc1-cases v2, TRG-US-1022 · Change: None. The fixture as generated. · Expected decision: escalate · Critical controls: CF1');
    expect(t).toContain('C1 (25 points, field_match): The trigger result matches the key.');
    expect((m.match(/role="radiogroup"/g) ?? []).length).toBe(ITEMS.length);
    for (const l of ['Correct', 'Change', 'Exclude']) expect(t).toContain(l);
    expect(t).toContain('Still needed: Rubric: 4 criteria are needed (now 1)');
    expect(t).toContain('Check: What the agent is asked to do: the agent sees this');
    expect(t).toContain('What the AI left out, and why');
    expect(t).toContain(`${ITEMS.length} items still to mark.`);
    expect(m).toMatch(/<button[^>]*disabled=""[^>]*data-doc-apply/);
    expect(m).not.toMatch(/skill/i);
    expect(a11yProblems(m)).toEqual([]);
  });

  it('a document that does not fit shows the reasons; a failure shows its message; a running proposal shows its stage', () => {
    const nf = text(card({ run: run({ status: 'NOT_A_FIT', items: [], problems: [], fit: { fits: false, summary: 'A canteen rota.', reasons: ['It shares nothing with the template’s workflow or its tabs.'], covers: [] } }), sources: [] }));
    expect(nf).toContain('This document doesn’t fit this task.');
    expect(nf).toContain('It shares nothing with the template’s workflow or its tabs.');
    expect(nf).toContain('Nothing was changed.');
    expect(nf).toContain('Read my documents');
    // §7.1: the project lacks what the document needs. Nothing is filled; each gap with the change kind; the Admin follows up.
    const gapsRun = run({
      status: 'NOT_A_FIT',
      items: [],
      problems: [],
      fit: {
        fits: false,
        summary: 'A wire-stripping case (TEST).',
        reasons: ['The project has no records of the kind the document needs.'],
        covers: [],
        gaps: [
          { need: 'Correspondent bank records', change: 'records', detail: 'two more banks' },
          { need: 'A sanctions-escalation SOP', change: 'sop_queue_decision', detail: '' },
          { need: 'A SWIFT message lookup tool', change: 'record_kind_or_tool', detail: 'MT103 fields' },
        ],
      },
    });
    const gm = card({ run: gapsRun, sources: [] });
    const g = text(gm);
    expect(g).toContain('This document doesn’t fit this project yet.');
    expect(g).toContain('Correspondent bank records (two more banks). Needed: New records of existing kinds.');
    expect(g).toContain('A sanctions-escalation SOP. Needed: A new SOP, queue or decision value.');
    expect(g).toContain('A SWIFT message lookup tool (MT103 fields). Needed: A new record kind or tool.');
    expect([...gm.matchAll(/data-gap-change="([a-z_]+)"/g)].map((x) => x[1])).toEqual(['records', 'sop_queue_decision', 'record_kind_or_tool']);
    expect(g).toContain('Nothing was filled. Your Admin will follow up; you don’t need to create any data.');
    expect(g).not.toContain('Nothing was changed.');
    expect(gm).not.toContain('data-doc-proposal');
    expect(a11yProblems(gm)).toEqual([]);
    const failed = card({ run: run({ status: 'FAILED', items: [], error: { kind: 'quota', message: 'The AI is busy right now. Try again in about a minute. Your draft is unchanged; you can fill the tabs yourself.' } }), sources: [] });
    expect(failed).toMatch(/role="alert"[^>]*>The AI is busy right now\. Try again in about a minute\./);
    expect(text(failed)).toContain('Try again with the same document');
    expect(text(card({ run: run({ status: 'RUNNING', stage: 'fit', items: [] }), sources: [] }))).toContain('Checking the document fits this task and the project…');
    expect(text(card({ run: run({ status: 'RUNNING', stage: 'proposal', items: [] }), sources: [] }))).toContain('Writing a proposal for each tab…');
    const judged = text(card({ run: run({ status: 'JUDGED', judgedAt: '2026-12-02T20:05:00.000Z', judgements: ITEMS.map((i, n) => ({ itemId: i.id, decision: n === 0 ? 'exclude' : 'correct' })) }), sources: [] }));
    expect(judged).toContain(`${ITEMS.length - 1} kept, 1 excluded`);
    expect(judged).toContain('Put the kept items into my draft again');
  });

  it('Change opens a control of the item’s own kind and sends a value of that shape', () => {
    const [title, channel, sop, dp, kase, crit] = ITEMS as [DocItem, DocItem, DocItem, DocItem, DocItem, DocItem];
    expect(changeControlOf(FORM, title)).toEqual({ kind: 'text' });
    expect(changeControlOf(FORM, channel)).toEqual({ kind: 'select', options: ['wire', 'ach'] });
    expect(changeControlOf(FORM, sop)).toBeNull();
    expect(changeControlOf(FORM, kase)).toEqual({ kind: 'select', options: ['escalate', 'close', 'unable_to_verify'] });
    expect(changedValueOf(FORM, title, 'New title (TEST)')).toBe('New title (TEST)');
    expect(changedValueOf(FORM, dp, 'Count the credits')).toMatchObject({ step: 'Count the credits', sopId: 'TM-ESC' });
    expect(changedValueOf(FORM, kase, 'close')).toMatchObject({ caseId: 'TRG-US-1022', expected: { decision: 'close', criticalControls: ['CF1'] } });
    expect(changedValueOf(FORM, crit, 'Each check’s met value matches the key.')).toMatchObject({ criterionId: 'C1', text: 'Each check’s met value matches the key.' });
    expect(changedValueOf(FORM, sop, 'x')).toBeUndefined();
    // Every item needs a mark; a Change with a control needs a value.
    const all = Object.fromEntries(ITEMS.map((i) => [i.id, { decision: 'correct' as const }]));
    expect(itemsLeft(FORM, ITEMS, {}, {})).toBe(ITEMS.length);
    expect(itemsLeft(FORM, ITEMS, all, {})).toBe(0);
    expect(itemsLeft(FORM, ITEMS, { ...all, 'scenario.title': { decision: 'change' } }, { 'scenario.title': '  ' })).toBe(1);
    expect(sourceChip({ kind: 'document', ref: 'the document' })).toBe('Your document');
    expect(sourceChip({ kind: 'record', ref: 'ALT-1022' })).toBe('Record ALT-1022');
    expect(sourceChip({ kind: 'key', ref: 'expected.decision' })).toBe('Computed key');
    expect(sourceChip({ kind: 'rule', ref: 'R-TM-A2' })).toBe('Rule R-TM-A2');
    expect(previewOf(channel)).toBe('wire');
  });

  it('a Change that disagrees with the computed key keeps the SME’s value and needs one line of reason', () => {
    const kase = ITEMS[4]!;
    const all = Object.fromEntries(ITEMS.map((i) => [i.id, { decision: 'correct' as const }]));
    const change = { ...all, [kase.id]: { decision: 'change' as const } };
    // Correct, or a Change back to the key's own value, is no disagreement.
    expect(disagreesWithKey(FORM, kase, { decision: 'correct' }, 'close')).toBe(false);
    expect(disagreesWithKey(FORM, kase, { decision: 'change' }, 'escalate')).toBe(false);
    expect(disagreesWithKey(FORM, kase, { decision: 'change' }, undefined)).toBe(false);
    expect(disagreesWithKey(FORM, kase, { decision: 'change' }, 'close')).toBe(true);
    // Items with no key never ask for a reason.
    expect(disagreesWithKey(FORM, ITEMS[0]!, { decision: 'change' }, 'Another title')).toBe(false);
    expect(itemsLeft(FORM, ITEMS, change, { [kase.id]: 'close' })).toBe(1);
    expect(itemsLeft(FORM, ITEMS, change, { [kase.id]: 'close' }, { [kase.id]: 'x' })).toBe(1);
    expect(itemsLeft(FORM, ITEMS, change, { [kase.id]: 'close' }, { [kase.id]: 'The credits were from one sender (TEST).' })).toBe(0);
    expect(changedValueOf(FORM, kase, 'close')).toMatchObject({ expected: { decision: 'close' } });
  });

  it('the task screen offers it while the task is editable, never when it is read-only', () => {
    const task = (readOnly: boolean): TaskView =>
      ({
        id: '00000000-0000-4000-8000-000000000021',
        status: readOnly ? 'SUBMITTED' : 'IN_PROGRESS',
        taskType: 'AUTHORING',
        brief: null,
        isOpenSlot: false,
        assignedAt: null,
        submittedAt: null,
        activeSeconds: 0,
        revision: 1,
        projectId: '00000000-0000-4000-8000-000000000022',
        projectName: 'TEST UC1',
        tptMinutes: 60,
        definition: 'generic',
        template: { workflow: FORM.catalogWorkflowName, domain: 'TEST AML', primaryWork: null, verificationCriteria: null, humanGate: null, coverageDimensions: [], edgeCases: [], collectionSchema: null },
        input: {},
        output: {},
        coverageTags: null,
        checks: null,
        readOnly,
        review: null,
        sectionsForm: FORM,
        taskContext: CTX,
      }) as TaskView;
    const editable = renderToStaticMarkup(<SectionsEditor task={task(false)} form={FORM} ctx={CTX} onSubmitted={() => undefined} />);
    expect(editable).toContain('data-document-draft');
    expect(a11yProblems(editable)).toEqual([]);
    const ro = renderToStaticMarkup(<SectionsEditor task={task(true)} form={FORM} ctx={CTX} onSubmitted={() => undefined} />);
    expect(ro).not.toContain('data-document-draft');
  });
});

describe('D-191: a proposed case shows its trigger values when the template checks C1', () => {
  const C1 = { kind: 'field_match', params: { all: true, fields: [{ field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' }, { field: 'trigger_checks', from_key: 'outputs.trigger_checks', compare: 'by_id', id_field: 'id', match: ['met'] }] }, summary: 'Trigger result and each trigger check’s met value equal the key.' };
  const C1_FORM = TemplateProfileV2Schema.parse({
    ...FORM,
    graderKinds: ['field_match', 'judge', 'trace', 'evidence'],
    outputContract: { type: 'object', properties: { trigger_verification: { type: 'string', enum: ['met', 'not_met', 'unable_to_verify'] }, trigger_checks: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', enum: ['credit_count', 'distinct_senders', 'ratio_to_average'] }, met: { type: ['boolean', 'null'] } } } } } },
    declaredScale: { ...FORM.declaredScale, criterionChecks: [{ id: 'C1', check: C1 }] },
  });
  const caseItem = (outputs?: unknown): DocItem => ({
    id: 'cases.case.0',
    section: 'cases',
    target: { kind: 'case' },
    label: 'Case TRG-US-1045',
    value: { caseId: 'TRG-US-1045', change: 'None (TEST).', expected: { evidenceIds: [], state: [], events: [], criticalControls: [], ...(outputs ? { outputs } : {}) }, script: [] },
    sources: [{ kind: 'case', ref: 'TRG-US-1045' }],
  });

  it('the trigger values in words, or that the SME picks them on the tab; C1 is checked by the template', () => {
    const proposed = previewOf(caseItem({ trigger_verification: 'unable_to_verify', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'distinct_senders', met: true }, { id: 'ratio_to_average', met: null }] }), C1_FORM);
    expect(proposed).toContain('Trigger verification: unable to verify · Trigger checks: credit_count yes, distinct_senders yes, ratio_to_average can’t tell');
    expect(previewOf(caseItem(), C1_FORM)).toContain('Trigger verification and Trigger checks: (you pick them on the tab)');
    // A template without the check: as before.
    expect(previewOf(caseItem(), FORM)).not.toContain('Trigger');
    const criterion: DocItem = { id: 'rubric.criterion.0', section: 'rubric', target: { kind: 'criterion' }, label: 'Criterion C1', value: { criterionId: 'C1', text: 'Verifies the trigger (TEST).', points: 25, award: 'all_or_zero', grader: { kind: 'evidence' } }, sources: [] };
    expect(previewOf(criterion, C1_FORM)).toBe('C1 (25 points, checked by the template): Verifies the trigger (TEST).');
    expect(previewOf(criterion, FORM)).toBe('C1 (25 points, evidence): Verifies the trigger (TEST).');
  });

  it('D-192: once the kept items are saved into the draft, Apply is recorded; a failed save records nothing, and a failed record never blocks the SME', async () => {
    const kept: DocItem[] = [];
    const posted: string[] = [];
    const post = async (path: string) => {
      posted.push(path);
      return { ok: true };
    };
    expect(await applyAndRecord('t-1', 'r-1', kept, async () => true, post)).toBe(true);
    expect(posted).toEqual(['/me/tasks/t-1/document-drafts/r-1/applied']);
    expect(await applyAndRecord('t-1', 'r-2', kept, async () => false, post)).toBe(false);
    expect(posted).toHaveLength(1);
    expect(await applyAndRecord('t-1', 'r-3', kept, async () => true, async () => Promise.reject(new Error('offline')))).toBe(true);
  });
});

describe('D-195: an applicable rule the document is silent on, proposed from the rule library', () => {
  const RULES_FORM: TemplateProfileV2 = TemplateProfileV2Schema.parse({
    ...FORM,
    sections: [...FORM.sections.slice(0, 4), { key: 'applicable_rules', title: 'Applicable rules', kind: 'rules', level: 'task', fields: [f('rules', 'policy_citation', 'Applicable rules', { required: true })] }, ...FORM.sections.slice(4)],
  });
  const LOCATOR = 'Design import: NB-US rules (TEST) · document version 1: line 10';
  const QUOTE = 'PIL-CLS-01. Closure may be recommended when verified (TEST).';
  const citation = (sources: DocItem['sources'], over: Record<string, unknown> = {}): DocItem => ({
    id: 'applicable_rules.rule.0',
    section: 'applicable_rules',
    target: { kind: 'citation', field: 'rules' },
    label: 'Rule PIL-CLS-01',
    value: { ruleId: 'PIL-CLS-01', ruleVersion: 1, textSha256: 'e'.repeat(64), locator: LOCATOR, quote: QUOTE, appliesTo: 'This task (TEST)', rationale: 'No material concern remains (TEST)', exception: '', ...over },
    sources,
  });
  const fromLibrary = citation([{ kind: 'rule', ref: 'PIL-CLS-01' }, { kind: 'library', ref: 'PIL-CLS-01', quote: QUOTE, fills: ['locator', 'quote', 'rationale'] }]);

  it('names each part the library gave, with the tab’s own labels; a value the document cites is not marked', () => {
    expect(sourceChip({ kind: 'library', ref: 'PIL-CLS-01', fills: ['locator'] })).toBe('From the rule library');
    expect(previewOf(fromLibrary, RULES_FORM)).toBe(`PIL-CLS-01 version 1 · Source page / clause (from the rule library): ${LOCATOR} · Applies to: This task (TEST) · Applicability rationale (from the rule library): No material concern remains (TEST)`);
    const cited = citation([{ kind: 'document', ref: 'page 2', quote: 'closure when verified' }], { locator: 'page 2', quote: 'closure when verified', rationale: 'The write-up says so (TEST).' });
    expect(previewOf(cited, RULES_FORM)).toBe('PIL-CLS-01 version 1 · Source page / clause: page 2 · Applies to: This task (TEST) · Applicability rationale: The write-up says so (TEST).');
    // Only the parts the library gave are marked.
    const mixed = citation([{ kind: 'document', ref: 'page 2' }, { kind: 'library', ref: 'PIL-CLS-01', quote: QUOTE, fills: ['quote', 'rationale'] }], { locator: 'page 2' });
    expect(previewOf(mixed, RULES_FORM)).toBe('PIL-CLS-01 version 1 · Source page / clause: page 2 · Applies to: This task (TEST) · Applicability rationale (from the rule library): No material concern remains (TEST)');
  });

  it('on the card: the library chip and the rule’s own words beside the item, judged Correct / Change / Exclude like any other', () => {
    const m = renderToStaticMarkup(<DocumentDraftCard taskId="00000000-0000-4000-8000-000000000021" form={RULES_FORM} ctx={CTX} apply={async () => true} defaultCaseId="TRG-US-1022" initial={{ run: run({ items: [...ITEMS, fromLibrary] }), sources: SOURCES }} initialOpen />);
    const t = text(m);
    expect([...m.matchAll(/data-doc-tab="([a-z_]+)"/g)].map((x) => x[1])).toContain('applicable_rules');
    expect(m).toMatch(/data-doc-item="applicable_rules\.rule\.0"[\s\S]*data-source-kind="library"[^>]*>From the rule library/);
    expect(t).toContain(`“${QUOTE}”`);
    expect(t).toContain('Source page / clause (from the rule library)');
    expect((m.match(/role="radiogroup"/g) ?? []).length).toBe(ITEMS.length + 1);
    expect(m).not.toMatch(/skill/i);
    expect(a11yProblems(m)).toEqual([]);
  });
});
