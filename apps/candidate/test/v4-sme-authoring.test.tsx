import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SaveSubmit } from '@praxis/screen-parts';
import {
  associate, disassociate, emptyAuthoring, environmentProblem, whatIsLeft, rulePickerMatches, updateRuleVersion, withKept, keptSituation, scenarioReady, situationFacts, SME_TABS, SmeAuthoringScreen,
  type AuthoringContext,
} from '../components/work/v4-sme-authoring';
import { captureSaveErrors, saveProblems, SaveProblemList, type V4TaskView } from '../components/work/v4-task-screen';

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

// 20 Dec 2026: a template that declares capture fields gets one more tab, drawn by the standard renderer; no code per template.
import { readFileSync } from 'node:fs';
import { smeTabs } from '../components/work/v4-sme-authoring';
import type { C1ScreenDefinition, C1Template } from '@praxis/screen-parts';

it('draws a template\'s own capture fields in a "Template fields" tab, with the standard renderer and no save bar of its own', () => {
  const handoff = JSON.parse(readFileSync(new URL('../../../contracts/studio-shared/fixtures/shared/release-handoff/valid/valid.json', import.meta.url), 'utf8'));
  const tpl = handoff.compiled.template;
  const template: C1Template = { template: tpl.template, capture: tpl.capture, setup_needs: tpl.setup_needs };
  const definition: C1ScreenDefinition = {
    schema_version: 'adi.utility.screen-definition.v1', template: { key: tpl.template.key, version: tpl.template.version }, screen: 'sme_task', version: 1, default: true,
    tabs: (['understand', 'author', 'how_it_is_scored', 'check_and_submit'] as const).map((g) => ({ id: g, group: g, label: g.replace(/_/g, ' '), what_to_do: 'Do this tab.' })),
    fields: tpl.capture.map((c: { id: string }, i: number) => ({ field: c.id, tab: 'author', order: i + 1, label: c.id.replace(/_/g, ' ') })),
  } as C1ScreenDefinition;
  const withFields: V4TaskView = { ...task, screen: { template, current: { definition }, fit: [] } };
  expect(smeTabs(withFields).map((t) => t.id)).toEqual(['assignment', 'fields', ...SME_TABS.slice(1).map((t) => t.id)]);
  expect(smeTabs(task).map((t) => t.id)).toEqual(SME_TABS.map((t) => t.id));
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={{ ...withFields, entries: { notes: 'Saved note.' } }} ctx={ctx} startTab="fields" />);
  expect(html).toContain('data-sme-tab="fields"');
  expect(html).toContain('data-renderer');
  for (const id of ['review_needed_when', 'notes']) expect(html).toContain(`id="${id}"`);
  expect(html).toContain('Saved note.');
  // One Save and Submit bar pair for the whole screen (the embedded renderer draws none).
  const fieldsPart = html.slice(html.indexOf('data-sme-tab="fields"'));
  expect(fieldsPart.slice(0, fieldsPart.indexOf('</div></div></div>'))).not.toContain('data-save-submit');
});

it('shows the senior SME\'s meaning from Setup as the step\'s goal, with the template\'s tag beside it', () => {
  const withMeaning: AuthoringContext = { ...ctx, setup: { ...ctx.setup, steps: [{ ...ctx.setup.steps[0]!, goal: 'Scope confirmed', meaning: 'Is the request complete for its kind, under the bank\'s SOP?' }] } };
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={withMeaning} startTab="steps" />);
  const goal = html.slice(html.indexOf('data-step-goal'));
  expect(goal).toMatch(/^data-step-goal="true">Is the request complete for its kind, under the bank&#x27;s SOP\?/);
  expect(goal).toContain('data-template-goal="true"');
  expect(goal).toMatch(/Template: (<!-- -->)?Scope confirmed/);
});

it('shows every finding value Setup gives for the step, in order', () => {
  const three: AuthoringContext = { ...ctx, setup: { ...ctx.setup, steps: [{ ...ctx.setup.steps[0]!, findingValues: ['Decisive for', 'Decisive against', 'Insufficient (items needed)'] }] } };
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={three} startTab="steps" />);
  expect(html).toContain('Decisive for · Decisive against · Insufficient (items needed)');
});

it('flags steps whose Setup was corrected since the task was saved, and changes nothing (owner, 20 Dec)', () => {
  const name = ctx.setup.steps[0]!.name;
  const flagged: AuthoringContext = { ...ctx, setupFlags: [{ step: name, parts: ['finding_values', 'meaning'] }] };
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={flagged} startTab="steps" />);
  expect(html).toContain('data-setup-flags');
  expect(html).toContain(`data-setup-flag="${name}"`);
  expect(html).toContain('Setup changed for this step: finding values, meaning.');
  expect(html).not.toContain('finding_values');
  expect(renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={ctx} startTab="steps" />)).not.toContain('data-setup-flag');
});

it('coverage takes typed values only: a fact with no type or values is named and can\'t be added; Save is off when read-only (review of PR #163)', () => {
  const rule = ctx.library.rules[0]!;
  const free = { id: 'free_words', label: 'Free words', type: 'string', allowed: [], availability: 'case_data' };
  const when = { id: 'opened_between', label: 'Opened between', type: 'date', allowed: [], availability: 'case_data' };
  const withFacts: AuthoringContext = {
    ...ctx, facts: [...ctx.facts, free, when] as AuthoringContext['facts'],
    library: { ...ctx.library, rules: [{ ...rule, facts: [...rule.facts, 'free_words', 'opened_between'] }, ...ctx.library.rules.slice(1)] },
  };
  const a = { ...emptyAuthoring(withFacts), steps: { [withFacts.setup.steps[0]!.name]: { rules: [{ ruleKey: rule.ruleKey, version: rule.version, appliesTo: '', rationale: '', exception: '' }], duties: [] } } };
  expect(situationFacts(withFacts, a).map((f) => f.id)).toContain('opened_between');
  expect(situationFacts(withFacts, a).map((f) => f.id)).not.toContain('free_words');
  const situated = { ...a, situations: [{ facts: [{ fact: 'opened_between', value: { from: '2026-01-01', to: '2026-03-31' } }], cases: 3, note: '' }] };
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={{ ...withFacts, authoring: situated }} startTab="coverage" />);
  expect(html).toContain('data-unusable-facts');
  expect(html).toContain('Free words');
  expect(html).toContain('Value: from');
  expect(html).toContain('Value: to');
  expect(html).toContain('only the facts go to the RL Gym');
  const ro = renderToStaticMarkup(<SmeAuthoringScreen task={{ ...task, readOnly: true }} ctx={ctx} />);
  expect(ro).toMatch(/<button[^>]*data-action="save"[^>]*disabled/);
});

it('puts the parts kept from a document into the Assignment and Inputs tabs, and nothing else (owner, 20 Dec)', () => {
  const a = emptyAuthoring(ctx);
  const out = withKept(a, {
    'assignment.title': 'Review a new account', 'assignment.trigger': 'An application arrives', 'assignment.businessContext': 'Why it matters.',
    'assignment.deliverable': 'A recommendation.', 'assignment.scope': 'Individuals only.', 'inputs.inputContract': 'The application id.',
    'assignment.caseKinds': 'not a text part', 'steps.x': 'ignored',
  });
  expect(out.assignment).toMatchObject({ title: 'Review a new account', trigger: 'An application arrives', businessContext: 'Why it matters.', deliverable: 'A recommendation.', scope: 'Individuals only.', caseKinds: a.assignment.caseKinds });
  expect(out.inputs.inputContract).toBe('The application id.');
  expect(out.steps).toEqual(a.steps);
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={{ ...ctx, authoring: out }} startTab="assignment" />);
  expect(html).toContain('Review a new account');
  expect(html).toContain('data-author-from-document');
});

it('marks a critical library rule as critical (owner, 20 Dec: critical failures come from library rules)', () => {
  const crit: AuthoringContext = { ...ctx, library: { ...ctx.library, rules: [{ ...ctx.library.rules[0]!, critical: true }, ...ctx.library.rules.slice(1)] } };
  const a = associate(emptyAuthoring(crit), 'Check the request', crit.library.rules[0]!);
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={{ ...crit, authoring: a }} startTab="steps" />);
  expect(html).toContain('data-critical');
  expect(html).toContain('Critical');
  expect(renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={{ ...ctx, authoring: associate(emptyAuthoring(ctx), 'Check the request', ctx.library.rules[0]!) }} startTab="steps" />)).not.toContain('data-critical');
});

it('lists what is left on the Provenance and submit tab, tab by tab; a source is needed, notes are not (readiness gap 6)', () => {
  const withDocs: AuthoringContext = { ...ctx, setup: { ...ctx.setup, documents: [{ id: 'doc-sop-0001', name: 'Fixture SOP', kind: 'sop' }] }, environments: [{ ...ctx.environments[0]!, tools: ['record.read', 'step.record'] }] };
  let a = emptyAuthoring(withDocs);
  const where = (x: ReturnType<typeof whatIsLeft>) => [...new Set(x.map((p) => p.where))];
  expect(where(whatIsLeft(a, withDocs))).toEqual(['Assignment', 'Inputs and tools', 'Steps and rules', 'Coverage', 'Provenance and submit']);
  let html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={{ ...withDocs, authoring: a }} startTab="submit" />);
  const left = html.slice(html.indexOf('data-what-is-left'));
  expect(left).toContain('What is left before you can submit');
  expect(left).toContain('Cite at least one source: a Setup document you relied on, or the source in words.');
  expect(html).toContain('id="provenance.documents"');
  expect(html).toContain('Fixture SOP');
  a = {
    ...associate(a, 'Check the request', ctx.library.rules[0]!),
    assignment: { ...a.assignment, title: 'T', trigger: 'A request', caseKinds: ['standard request'] },
    inputs: { ...a.inputs, inputContract: 'The request id.' },
    situations: [{ facts: [{ fact: 'channel', value: 'remote' }], cases: 3, note: '' }],
  };
  expect(whatIsLeft(a, withDocs).map((p) => p.where)).toEqual(['Provenance and submit']);
  // A Setup document is enough; so is the source in words. Private and reviewer notes are never needed.
  expect(whatIsLeft({ ...a, provenance: { ...a.provenance, documents: ['doc-sop-0001'] } }, withDocs)).toEqual([]);
  expect(whatIsLeft({ ...a, provenance: { ...a.provenance, sources: 'SOP section 2' } }, withDocs)).toEqual([]);
  html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={{ ...withDocs, authoring: { ...a, provenance: { ...a.provenance, sources: 'SOP section 2' } } }} startTab="submit" />);
  expect(html).toContain('Nothing is left on the tabs.');
});

it('says when the chosen environment version has no step.record, or is not fitted (readiness gap 6)', () => {
  const a = emptyAuthoring(ctx);
  expect(environmentProblem(a, ctx)).toBe('fixture-env version 1 has no step.record tool, so the agent\'s step records can\'t be graded. Choose a version that has it, or request the tool.');
  expect(environmentProblem({ ...a, inputs: { ...a.inputs, environment: 'env-other' } }, ctx)).toMatch(/^The environment version env-other is not one this template is fitted to/);
  expect(environmentProblem(a, { environments: [{ ...ctx.environments[0]!, tools: ['step.record'] }] })).toBeNull();
  const html = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={ctx} startTab="inputs" />);
  expect(html).toContain('data-no-step-record');
});

it('Submit takes Save\'s main look once it can be pressed, and keeps the plain greyed look while it is off (owner, 20 Dec)', () => {
  const submitButton = (html: string) => html.match(/<button[^>]*data-action="submit"[^>]*>/g) ?? [];
  // The SME screen before the check is run: Submit is off in both bars and does not look like Save.
  const screen = submitButton(renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={ctx} />));
  expect(screen).toHaveLength(2);
  for (const b of screen) { expect(b).toMatch(/ disabled=""/); expect(b).not.toContain('bg-action'); }
  // The same standard bar, ready to submit: Submit carries the same main classes as Save.
  for (const place of ['top', 'bottom'] as const) {
    const html = renderToStaticMarkup(<SaveSubmit place={place} state="saved" onSave={() => {}} onSubmit={() => {}} />);
    const [ready] = submitButton(html);
    expect(ready).not.toMatch(/ disabled=""/);
    expect(ready).toContain('bg-action');
    expect(ready).toContain('text-on-action');
    const off = submitButton(renderToStaticMarkup(<SaveSubmit place={place} state="unsaved" onSave={() => {}} onSubmit={() => {}} submitOffReason="Run the check first." />))[0];
    expect(off).toMatch(/ disabled=""/);
    expect(off).not.toContain('bg-action');
  }
});

it('A-501 shows only template record kinds in the Scope checklist and preserves the Scope note', () => {
  const authoring = emptyAuthoring(ctx);
  authoring.assignment.scope = 'Read only the submitted form.';
  const html = renderToStaticMarkup(<SmeAuthoringScreen
    task={{ ...task, scopeChoices: ['env.form_field', 'public.customer'], scopeRecordKinds: ['env.form_field'] }}
    ctx={{ ...ctx, authoring }} />);
  expect(html).toContain('env.form_field');
  expect(html).toContain('public.customer');
  expect(html).toContain('Scope note');
  expect(html).toContain('Read only the submitted form.');
});

it('keeps stale associations visible and updates only the confirmed step', () => {
  const step = ctx.setup.steps[0]!.name;
  const approved = ctx.library.rules[0]!;
  const saved = { ...approved, version: 1, text: 'Previous rule wording.' };
  const a = associate(associate(emptyAuthoring(ctx), step, saved), 'Other step', approved);
  a.steps[step]!.rules[0]!.rationale = 'Keep this note.';
  const context = { ...ctx, authoring: a, savedRuleTexts: [saved] };
  const card = renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={context} startTab="steps" />);
  expect(card).toContain('saved v1, the library');
  expect(card).toContain('Previous rule wording.');
  expect(card).toContain('Update to version 2');
  expect(renderToStaticMarkup(<SmeAuthoringScreen task={task} ctx={context} startTab="submit" />)).toContain('saved v1, the library');
  expect(rulePickerMatches(ctx.library.rules, a.steps[step]!.rules, approved.ruleKey)).toEqual([approved]);
  expect(rulePickerMatches(ctx.library.rules, a.steps['Other step']!.rules, approved.ruleKey)).toEqual([]);
  const catalog = [...Array.from({ length: 51 }, (_, index) => ({ ...approved, ruleKey: `OTHER-${index}` })), approved];
  expect(rulePickerMatches(catalog, [], '')).toHaveLength(52);
  expect(rulePickerMatches(catalog, [], approved.ruleKey)).toEqual([approved]);
  const changed = updateRuleVersion(a, step, saved, approved);
  expect(changed.steps[step]!.rules[0]).toMatchObject({ version: 2, rationale: 'Keep this note.' });
  expect(changed.steps['Other step']).toEqual(a.steps['Other step']);
  expect(a.steps[step]!.rules[0]!.version).toBe(1);
});

it('preserves every save problem and also assigns known capture errors to their fields', () => {
  const problems = ['The value for "notes" does not match its field kind.', 'Step A: R-ONE saved v1.', 'Provenance: remove the old citation.'];
  const parsed = saveProblems({ code: 'SCREEN_ENTRIES_INVALID', details: { problems } });
  expect(parsed).toEqual(problems);
  expect(captureSaveErrors(parsed, [{ fieldId: 'notes' }])).toEqual({ notes: problems[0] });
  const html = renderToStaticMarkup(<SaveProblemList problems={parsed} />);
  expect(html.match(/<li>/g)).toHaveLength(problems.length);
  expect(html).toContain(problems[1]);
  expect(html).toContain(problems[2]);
});
