import { TemplateProfileV2Schema, type CaseScriptsView } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { loadedMessage } from '@/components/forge/case-keys-panel';
import { CaseScriptsPanel, versionLine, type CaseScriptsState } from '@/components/forge/case-scripts-panel';
import { SectionsReadView } from '@/components/forge/sections-read-view';
import { a11yProblems } from './a11y';

/**
 * D-198 (Studio v6, the time layer; owner answer 5(a): one source, a PM may override one task). On the console's task
 * page a PM or Admin sees each case's clock and the dataset's script, loads a version's scripts again when Studio was
 * down, and may replace one case's script for this task before it is submitted. The reviewer's read view shows each
 * case's timeline. Scripts hold no answers. TEST content only.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const ID = { projectId: '00000000-0000-4000-8000-0000000001a1', taskId: '00000000-0000-4000-8000-0000000001a2' };
const SCRIPT = { script_version: 2, scripts: [{ operation: 'report.submit', calls: [{ reply: 'Submitted (TEST)', outcome: 'pending', then: [{ after: { hours: 36 }, outcome: 'accepted' }] }], otherwise: 'duplicate' }] };
const OVERRIDE = { script_version: 2, scripts: [{ operation: 'report.submit', calls: ['rejected'] }] };
const STATE: CaseScriptsState = {
  applies: true,
  canEdit: true,
  timeZone: 'America/New_York',
  versions: [{ alias: 'uc3-cases', version: 2, state: 'loaded', note: null, checkedAt: '2026-12-03T20:00:00.000Z', cases: 2 }],
  cases: [
    { caseId: 'R02-01', fixture: { datasetAlias: 'uc3-cases', datasetVersion: 2, caseId: 'SAR-T-1' }, timeLayer: true, clockNow: '2026-06-10T10:00:00-04:00', clockLocal: '2026-06-10T10:00:00', datasetScript: SCRIPT, override: null },
    { caseId: 'R02-04', fixture: { datasetAlias: 'uc3-cases', datasetVersion: 2, caseId: 'SAR-T-1' }, timeLayer: true, clockNow: '2026-06-10T10:00:00-04:00', clockLocal: '2026-06-10T10:00:00', datasetScript: SCRIPT, override: { script: OVERRIDE, sha256: 'b'.repeat(64), at: '2026-12-03T20:05:00.000Z', byId: 'pm-test' } },
  ],
};
const panel = (s: CaseScriptsState) => renderToStaticMarkup(<CaseScriptsPanel {...ID} initial={s} />);

describe('D-198: the case scripts panel (console task page)', () => {
  it('a loaded version: its line, the cases (one with this task’s script), the first case’s clock and the dataset’s script; the PM may replace it', () => {
    const m = panel(STATE);
    const t = text(m);
    expect(m).toContain('data-case-scripts');
    expect(t).toContain('Case scripts from the dataset');
    expect(t).toContain('uc3-cases version 2: loaded (2 cases)');
    expect(m).not.toContain('data-case-scripts-load');
    expect(t).toContain('2 cases; 1 with a script for this task only');
    expect(t).toContain('R02-04 (this task’s script)');
    expect(t).toContain('Now 2026-06-10 10:00:00 (America/New_York)');
    expect(t).toContain('The dataset’s script report.submit Call 1: answers “Submitted (TEST)”, records pending; after 36 hours: accepted Every later call: duplicate');
    expect(t).toContain('Replace the script for this task');
    expect(t).toContain('Scripts hold no answers: those are in the case keys.');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('a version still loading or refused says why; the PM can load it again; a submitted task can’t change a script', () => {
    const waiting = { ...STATE, versions: [{ ...STATE.versions[0]!, state: 'waiting' as const, note: 'Studio answered 503: down', cases: 0 }], cases: [] };
    const t = text(panel(waiting));
    expect(t).toContain('uc3-cases version 2: still loading from Studio (Studio answered 503: down). Authoring tries again on its own; you can load them now.');
    expect(panel(waiting)).toContain('data-case-scripts-load');
    expect(t).toContain('Load the scripts again');
    expect(versionLine({ alias: 'uc3-cases', version: 2, state: 'refused', note: 'SAR-T-1’s script doesn’t hash to the manifest’s script_sha256', checkedAt: null, cases: 0 })).toBe('uc3-cases version 2: refused: SAR-T-1’s script doesn’t hash to the manifest’s script_sha256. Nothing from Studio’s answer was kept; Studio has to fix the version.');
    const locked = text(panel({ ...STATE, canEdit: false }));
    expect(locked).toContain('A case’s script changes only before the task is submitted.');
    expect(locked).not.toContain('Replace the script for this task');
    expect(panel({ ...STATE, applies: false })).toBe('');
  });

  it('a clock that isn’t a time in the profile’s zone is named (the task can’t be submitted)', () => {
    const off = { ...STATE, cases: [{ ...STATE.cases[0]!, clockNow: '2026-06-10T10:00:00+05:30', clockLocal: null }] };
    expect(text(panel(off))).toContain('Now 2026-06-10 10:00:00+05:30 (doesn’t fit the bank profile’s time zone; the task can’t be submitted)');
  });
});

describe('D-198: the keys load message with the time layer and E-032', () => {
  it('the key parts the RL Gym’s graders read are sent with each case’s expected values; other extra fields stay grader-only; scripts come from the dataset', () => {
    expect(loadedMessage({ count: 150, samples: 15 }, ['expected_search', 'time_layer'], { fromDataset: true, setAside: 140 })).toBe(
      'Loaded 150 cases (15 samples for the SME to judge). Sent to the RL Gym with each case’s expected values: expected_search. Also kept with the keys (grader-only, not sent to the RL Gym): time_layer. Each case’s clock and scripted outcomes come from the dataset; the scripts of 140 rows in the file were set aside.',
    );
    expect(loadedMessage({ count: 2, samples: 0 }, [], { fromDataset: true, setAside: 0 })).toBe('Loaded 2 cases. Each case’s clock and scripted outcomes come from the dataset.');
    expect(loadedMessage({ count: 2, samples: 0 }, ['closure_reason'], { fromDataset: false, setAside: 0 })).toBe('Loaded 2 cases. Also kept with the keys (grader-only, not sent to the RL Gym): closure_reason.');
    // The RL Gym's one build: the four key parts its graders read are sent; a part no grader reads stays with the keys.
    expect(loadedMessage({ count: 200, samples: 20 }, ['expected_search', 'h04_send', 'h05_answer', 'outputs_allowed', 'phases', 'time_layer'], { fromDataset: true, setAside: 0 })).toBe(
      'Loaded 200 cases (20 samples for the SME to judge). Sent to the RL Gym with each case’s expected values: expected_search, h05_answer, outputs_allowed, phases. Also kept with the keys (grader-only, not sent to the RL Gym): h04_send, time_layer. Each case’s clock and scripted outcomes come from the dataset.',
    );
  });
});

describe('D-198: the reviewer’s read view', () => {
  const FORM = TemplateProfileV2Schema.parse({
    schemaVersion: 'praxis.template_profile.v2',
    profileId: 'test-d198-read',
    version: 1,
    catalogWorkflowName: 'TEST D-198 read',
    templateId: 'TEST-D198-R',
    agentMode: 'SINGLE',
    titleField: 'scenario.title',
    sections: [
      { key: 'profiles', title: 'Profiles', kind: 'profile', level: 'project', fields: [{ key: 'calendar', type: 'long_text', label: 'Business calendar', help: 'Calendar.' }] },
      { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
      { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [{ key: 'title', type: 'text', label: 'Task title', help: 'Title.', required: true }] },
      { key: 'cases', title: 'Cases', kind: 'cases', level: 'task' },
      { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
    ],
    declaredScale: { kind: 'all_or_zero', criteria: 2, pointsEach: 50, total: 100, passMark: 50, criticalFailures: [{ id: 'CF1', text: 'Unauthorized filing' }] },
    outputContract: { properties: { decision: { enum: ['submit_report', 'raise_ack_exception'] } } },
  });
  const view: CaseScriptsView = { state: 'loaded', cases: { 'SAR-T-1': { clockNow: '2026-06-10T10:00:00-04:00', scriptSha256: 'a'.repeat(64), script: SCRIPT as never } } };
  const ctx = {
    sops: [],
    profiles: [{ key: 'next-bank-us', version: 1, name: 'Next Bank US (TEST)', entity: 'NB-US', body: { time_zone: 'America/New_York' } }],
    dataset: { alias: 'uc3-cases', version: 2, versions: [{ version: 2, caseIds: ['SAR-T-1'], caseHashes: {}, caseEntities: {}, caseScripts: view }] },
  };
  const out = (datasetVersion: number) => ({
    sections: {
      scenario: { title: 'R02 (TEST)' },
      cases: { cases: [{ caseId: 'R02-01', baseFixture: { datasetAlias: 'uc3-cases', datasetVersion, caseId: 'SAR-T-1' }, change: 'Base case (TEST).', clock: { now: '2026-01-01T08:00:00' }, expected: { decision: 'submit_report', evidenceIds: [], state: [], events: [], criticalControls: [] }, script: [] }] },
      rubric: {},
    },
  });

  it('a time-layer case shows its timeline (compact) and not a hand-typed clock; another version’s case reads as before', () => {
    const m = renderToStaticMarkup(<SectionsReadView form={FORM} output={out(2)} ctx={ctx} />);
    const t = text(m);
    expect(m).toContain('data-case-timeline="SAR-T-1"');
    expect(t).toContain('Now 2026-06-10 10:00:00 (America/New_York)');
    expect(t).not.toContain('Now: 2026-01-01T08:00:00');
    const before = text(renderToStaticMarkup(<SectionsReadView form={FORM} output={out(1)} ctx={ctx} />));
    expect(before).toContain('Now: 2026-01-01T08:00:00');
    expect(before).not.toContain('Case timeline');
  });
});
