import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import {
  associate, disassociate, emptyAuthoring, keptSituation, scenarioReady, situationFacts, SME_TABS, SmeAuthoringScreen,
  type AuthoringContext,
} from '../components/work/v4-sme-authoring';
import type { V4TaskView } from '../components/work/v4-task-screen';

/** 20 Dec 2026: the eight-tab SME screen when the project's Setup names a rule library. Neutral fixture names only. */
const task: V4TaskView = {
  id: 'fixture', studioV4: true, projectName: 'Fixture project', revision: 0, entries: {}, readOnly: false, savedAt: null,
  screen: { template: { template: { key: 'fixture', version: 1 } }, current: null, fit: [] },
  scoring: { steps: [{ name: 'Check the request', establishes: 'Whether it is complete', mandatory: true, finishing: false, needsFirst: [], parts: [] }], reviews: [], gates: [], parts: [], criticalFailures: [] },
  procedure: { items: [], values: {} },
};
const ctx: AuthoringContext = {
  usesLibrary: true,
  setup: {
    confirmed: true, caseKinds: ['standard request'], decisions: [], reviews: [],
    steps: [{ name: 'Check the request', goal: 'Whether it is complete', labels: [], meaning: '', findingValues: ['Complete', 'Incomplete'], values: [{ name: 'Limit', value: '30', unit: 'days', source: 'SOP 1.2' }], notInSop: false, sop: [{ document: 'sop.txt', section: '1.2', text: 'Check every request.' }] }],
  },
  library: { libraryId: 'fixture-library', rules: [
    { ruleKey: 'R-ONE', version: 2, title: 'Rule one', text: 'The request must name its party.', process: 'other', graded: true, kind: 'case', judged: null, condition: null, when: null, met: { fact: 'party_named', op: 'eq', value: true }, facts: ['party_named'], source: { document: 'policy.txt', quote: 'Name the party.', locator: '§1' } },
    { ruleKey: 'R-TWO', version: 1, title: 'Rule two', text: 'The channel is recorded.', process: 'other', graded: false, kind: null, judged: null, condition: null, when: null, met: null, facts: ['channel'], source: null },
  ] },
  facts: [
    { id: 'party_named', label: 'Party named', type: 'boolean', allowed: [], availability: 'case_data' },
    { id: 'channel', label: 'Channel', type: 'enum', allowed: ['branch', 'remote'], availability: 'case_data' },
  ],
  suggestions: { 'Check the request': ['R-TWO'] },
  environments: [{ id: 'env-1', key: 'fixture-env', version: 1, tools: ['record.read', 'note.write'], note: null }],
  failureChoices: [{ value: 'retry_once_could_not_complete', label: 'Retry once, then could not complete (graded on handling)' }, { value: 'retry_once_hand_to_human', label: 'Retry once, then hand to a person' }],
  outputParts: [{ id: 'decision', label: 'Final decision', help: '', locked: true }, { id: 'evidence', label: 'Evidence cited', help: '', locked: false }],
  whoChoices: [{ value: 'agent', label: 'The agent' }, { value: 'person', label: 'A person' }],
  toolRequests: [{ id: 't1', need: 'Read an image', environment: 'env-1', status: 'PENDING', requestedBy: 'SME', decidedBy: null, declineReason: null, push: null, at: '2026-12-20T00:00:00Z' }],
  authoring: null,
};

it('shows the eight tabs in order', () => {
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={ctx} />);
  const positions = SME_TABS.map((t) => html.indexOf(`data-tab="${t.id}"`));
  expect(SME_TABS.map((t) => t.label)).toEqual(['Assignment', 'Inputs and tools', 'Steps and rules', 'Decision rights and reviews', 'Coverage', 'Output', 'How it is scored', 'Provenance and submit']);
  expect(positions.every((p) => p >= 0)).toBe(true);
  expect(positions).toEqual([...positions].sort((a, b) => a - b));
  expect(html).toContain('data-author-from-document');
});

it('gives every tool of the environment, ticked and locked, with the request status and the failure default', () => {
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={ctx} startTab="inputs" />);
  const tools = html.slice(html.indexOf('data-tools-locked'));
  for (const t of ['record.read', 'note.write']) expect(tools).toMatch(new RegExp(`id="tool\\.${t.replace('.', '\\.')}"[^>]*disabled=""[^>]*checked=""`));
  expect(html).toContain('Locked: every tool of the environment version is given.');
  expect(html).toContain('Request a new tool');
  expect(html).toContain('With the PM or Admin');
  expect(html).toMatch(/checked="" value="retry_once_could_not_complete"/);
  expect(html).toContain('(default)');
});

it('associates and disassociates library rules on a step, once each, and shows Setup locked', () => {
  let a = emptyAuthoring(ctx);
  a = associate(a, 'Check the request', ctx.library.rules[0]!);
  a = associate(a, 'Check the request', ctx.library.rules[0]!);
  expect(a.steps['Check the request']!.rules.map((r) => r.ruleKey)).toEqual(['R-ONE']);
  expect(situationFacts(ctx, a).map((f) => f.id)).toEqual(['party_named']);
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={{ ...ctx, authoring: a }} startTab="steps" />);
  expect(html).toContain('data-associated="R-ONE"');
  expect(html).toContain('Disassociate');
  expect(html).toContain('data-suggested="R-TWO"');
  expect(html).toContain('data-setup-locked');
  expect(html).toContain('Complete · Incomplete');
  a = disassociate(a, 'Check the request', 'R-ONE');
  expect(a.steps['Check the request']!.rules).toEqual([]);
});

it('keeps a described scenario only when every fact is judged; Exclude drops it, Change uses the new value', () => {
  const facts = [{ fact: 'party_named', value: true, words: 'names the party' }, { fact: 'channel', value: 'remote', words: 'online' }];
  expect(scenarioReady(facts, {})).toBe(false);
  expect(scenarioReady(facts, { party_named: { choice: 'correct', reason: '' } })).toBe(false);
  expect(scenarioReady(facts, { party_named: { choice: 'correct', reason: '' }, channel: { choice: 'change', reason: '' } })).toBe(false);
  const j = { party_named: { choice: 'exclude', reason: 'Not needed.' }, channel: { choice: 'change', reason: '', value: 'branch' } };
  expect(scenarioReady(facts, j)).toBe(true);
  expect(keptSituation(facts, j, 3, 'note')).toEqual({ facts: [{ fact: 'channel', value: 'branch' }], cases: 3, note: 'note' });
});

it('builds the output from fixed parts, with no text box', () => {
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={ctx} startTab="output" />);
  const panel = html.slice(html.indexOf('data-sme-tab="output"'), html.indexOf('data-inclusion="save-submit"', html.indexOf('data-sme-tab="output"')));
  expect(panel).not.toMatch(/<textarea|type="text"/);
  expect(panel).toContain('Locked: always required.');
  expect(panel).toContain('Evidence cited');
});
