import { TemplateProfileV2Schema, type CaseScriptsView, type TaskCase, type TaskContextV2, type TemplateProfileV2 } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { caseWithFixture, SectionsEditor } from '@/components/work/sections-editor';
import type { TaskView } from '@/lib/work-types';
import { a11yProblems } from '../test/a11y';

/**
 * D-198 (Studio v6, the time layer; owner answer 5(a): one source). On the SME's Cases tab a case whose fixture's dataset
 * version has the time layer shows its timeline from the dataset, read only (its now in the profile's zone, what arrives
 * later, what is restricted and the scripted outcomes); the clock and the scripted responses aren't typed there. A job
 * lists its cases, each opening its timeline. Never a key. TEST content only.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
const f = (key: string, type: string, label: string, extra: Record<string, unknown> = {}) => ({ key, type, label, help: `${label} (TEST).`, ...extra });

const FORM: TemplateProfileV2 = TemplateProfileV2Schema.parse({
  schemaVersion: 'praxis.template_profile.v2',
  profileId: 'test-d198-uc3',
  version: 1,
  catalogWorkflowName: 'TEST D-198 reporting',
  templateId: 'TEST-D198',
  agentMode: 'SINGLE',
  titleField: 'scenario.title',
  sections: [
    { key: 'profiles', title: 'Profiles', kind: 'profile', level: 'project', fields: [f('calendar', 'long_text', 'Business calendar')] },
    { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
    { key: 'tools', title: 'Tools', kind: 'tools', level: 'template', fields: [f('catalog', 'multi_select', 'Tools', { options: [{ value: 'report.submit', label: 'Submit a report' }, { value: 'submission.lookup', label: 'Look up a submission' }] })], content: { catalog: ['report.submit', 'submission.lookup'] } },
    { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [f('title', 'text', 'Task title', { required: true })] },
    { key: 'cases', title: 'Test cases', kind: 'cases', level: 'task' },
    { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
  ],
  declaredScale: { kind: 'all_or_zero', criteria: 2, pointsEach: 50, total: 100, passMark: 50, criticalFailures: ['Unauthorized filing'] },
  outputContract: { properties: { decision: { enum: ['submit_report', 'raise_ack_exception'] } } },
});
const SCRIPT = { script_version: 2 as const, scripts: [{ operation: 'report.submit', calls: [{ outcome: 'pending', then: [{ after: { hours: 36 }, outcome: 'accepted' }] }] }] };
const SECRET_KEY_VALUE = 'TEST-KEY-ONLY-ANSWER';
const VIEW: CaseScriptsView = {
  state: 'loaded',
  cases: {
    'SAR-T-1': { clockNow: '2026-06-10T10:00:00-04:00', scriptSha256: 'a'.repeat(64), script: SCRIPT, timeline: { now: '2026-06-10T10:00:00-04:00', horizon: '2026-06-14T18:00:00-04:00', later: [{ collection: 'evidence_items', id: 'EVD-T-9', kind: 'evidence_item', label: 'Late wire confirmation (TEST)', at: '2026-06-11T10:00:00-04:00' }], restricted: [] } },
    'SAR-T-2': { clockNow: '2026-06-11T09:00:00-04:00' },
  },
};
const ctxWith = (view: CaseScriptsView | undefined): TaskContextV2 => ({
  libraryRevision: null,
  sops: [],
  rules: [],
  profiles: [{ key: 'next-bank-us', version: 1, name: 'Next Bank US (TEST)', entity: 'NB-US', body: { name: 'Next Bank US (TEST)', time_zone: 'America/New_York' } }],
  environment: { id: 'test-env', version: '1' },
  dataset: {
    alias: 'uc3-cases',
    version: 2,
    versions: [
      { version: 1, caseIds: ['SAR-T-1', 'SAR-T-2'], caseHashes: {}, caseEntities: {} },
      { version: 2, caseIds: ['SAR-T-1', 'SAR-T-2'], caseHashes: {}, caseEntities: {}, caseVariants: { 'SAR-T-1': 'R02-01', 'SAR-T-2': 'R02-04' }, ...(view ? { caseScripts: view } : {}) },
    ],
  },
  projectSections: [],
  rubricDefaults: null,
  ready: true,
});
const CTX = ctxWith(VIEW);
const kase = (caseId: string, fixture: string, datasetVersion = 2): TaskCase => ({
  caseId,
  baseFixture: { datasetAlias: 'uc3-cases', datasetVersion, caseId: fixture },
  change: 'Base case (TEST).',
  clock: { now: '2026-01-01T08:00:00' },
  expected: { decision: 'submit_report', evidenceIds: [], state: [], events: [], criticalControls: [] },
  script: [{ operationId: 'report.submit', callN: 1, returns: { status: 'typed-by-hand' } }],
});
const output = (cases: TaskCase[]) => ({ profile: { id: 'test-d198-uc3', version: 1, model: 'v2' }, header: { title: 'R02 (TEST)' }, sections: { scenario: { title: 'R02 (TEST)' }, cases: { cases }, rubric: {} } });
const task = (over: Partial<TaskView> = {}): TaskView => ({
  id: '00000000-0000-4000-8000-000000000198',
  status: 'IN_PROGRESS',
  taskType: 'AUTHORING',
  brief: null,
  isOpenSlot: false,
  assignedAt: null,
  submittedAt: null,
  activeSeconds: 0,
  revision: 1,
  projectId: '00000000-0000-4000-8000-000000000199',
  projectName: 'TEST UC3 v6',
  tptMinutes: 60,
  definition: 'generic',
  template: { workflow: FORM.catalogWorkflowName, domain: 'TEST AML', primaryWork: null, verificationCriteria: null, humanGate: null, coverageDimensions: [], edgeCases: [], collectionSchema: null },
  input: {},
  output: output([kase('R02-01', 'SAR-T-1')]),
  coverageTags: null,
  checks: null,
  readOnly: false,
  review: null,
  sectionsForm: FORM,
  taskContext: CTX,
  ...over,
});
const cases = (over: Partial<TaskView> = {}, ctx: TaskContextV2 = CTX) => renderToStaticMarkup(<SectionsEditor task={task({ ...over, taskContext: ctx })} form={FORM} ctx={ctx} onSubmitted={() => undefined} initialSection="cases" />);

describe('D-198: the SME’s Cases tab with the time layer', () => {
  it('a time-layer case shows its timeline, read only; its clock and scripted responses aren’t typed there', () => {
    const m = cases();
    const t = text(m);
    expect(m).toContain('data-case-timeline="SAR-T-1"');
    expect(t).toContain('Case timeline (from the dataset, read only)');
    expect(t).toContain('Now 2026-06-10 10:00:00 (America/New_York)');
    expect(t).toContain('2026-06-11 10:00:00-04:00: Late wire confirmation (TEST)');
    expect(t).toContain('report.submit Call 1: pending; after 36 hours: accepted');
    // Neither the clock input nor the v1 script editor: the dataset is the one source.
    expect(m).not.toContain('id="case-0-clock"');
    expect(t).not.toContain('Scripted tool outcomes');
    expect(m).not.toContain('typed-by-hand');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('a case on a version without the time layer is typed as before', () => {
    const m = cases({ output: output([kase('R02-01', 'SAR-T-1', 1)]) });
    expect(m).not.toContain('data-case-timeline');
    expect(m).toContain('id="case-0-clock"');
    expect(text(m)).toContain('Scripted tool outcomes');
  });

  it('a PM’s override for this task is the script shown, marked', () => {
    const t = text(cases({ caseScriptOverrides: { 'R02-01': { script: { script_version: 2, scripts: [{ operation: 'report.submit', calls: ['rejected'] }] }, at: '2026-12-03T20:00:00.000Z' } } }));
    expect(t).toContain('Scripted outcomes Overridden for this task');
    expect(t).toContain('report.submit Call 1: rejected');
    expect(t).not.toContain('after 36 hours');
  });

  it('scripts still loading: the case says so (the PM is told)', () => {
    expect(text(cases({}, ctxWith({ state: 'waiting', note: 'Studio answered 503' })))).toContain('This case’s timeline is still loading from the dataset; the PM is told when it can’t load.');
  });

  it('moving a case to a time-layer fixture drops its typed clock and v1 script; to another version keeps them', () => {
    const c0 = kase('R02-01', 'SAR-T-1', 1);
    const moved = caseWithFixture(c0, { datasetAlias: 'uc3-cases', datasetVersion: 2, caseId: 'SAR-T-2' }, [], CTX);
    expect(moved.clock).toBeUndefined();
    expect(moved.script).toEqual([]);
    expect(moved.baseFixture).toEqual({ datasetAlias: 'uc3-cases', datasetVersion: 2, caseId: 'SAR-T-2' });
    const kept = caseWithFixture(c0, { datasetAlias: 'uc3-cases', datasetVersion: 1, caseId: 'SAR-T-2' }, [], CTX);
    expect(kept.clock).toEqual({ now: '2026-01-01T08:00:00' });
    expect(kept.script).toHaveLength(1);
  });

  it('a job: its cases listed with their variants, each opening its timeline; the keys stay hidden', () => {
    const m = cases({ output: output([]), jobCases: { count: 2, cases: [{ caseId: 'SAR-T-1', variant: 'R02-01' }, { caseId: 'SAR-T-2', variant: 'R02-04' }] }, caseScriptOverrides: { 'SAR-T-2': { script: SCRIPT, at: '2026-12-03T20:00:00.000Z' } } });
    const t = text(m);
    expect(m).toContain('data-job-case-list="2"');
    expect(m).toContain('data-job-case="SAR-T-1"');
    expect(t).toContain('The job’s cases and their timelines');
    expect(t).toContain('SAR-T-1 · R02-01');
    expect(t).toContain('SAR-T-2 · R02-04 · script overridden for this task');
    expect(t).toContain('Now 2026-06-11 09:00:00 (America/New_York)');
    expect(m).not.toContain(SECRET_KEY_VALUE);
    expect(a11yProblems(m)).toEqual([]);
    // A job without the time layer: the count only, as before.
    const plain = cases({ output: output([]), jobCases: { count: 2 } }, ctxWith(undefined));
    expect(plain).toContain('data-job-cases="2"');
    expect(plain).not.toContain('data-job-case-list');
  });
});
