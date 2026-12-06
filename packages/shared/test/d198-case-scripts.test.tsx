import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  caseClockLocal,
  caseKeysTimeLayer,
  caseScriptLines,
  caseScriptOverridesOf,
  caseScriptV2Problems,
  caseTimelineOf,
  checkProfileV2,
  delayWords,
  expectedSearchProblem,
  isOffsetDateTime,
  normaliseProfileV2,
  parseCaseKeys,
  revealWords,
  taskProblemsV2,
  taskTimeZoneOf,
  TemplateProfileV2Schema,
  templateToolIds,
  withDatasetCaseScripts,
  type CaseScriptsView,
  type CaseScriptV2,
  type TaskCase,
  type TaskContextV2,
  type TemplateProfileV2,
} from '../src';
import { CaseTimelineView } from '../src/ui/case-timeline';

/**
 * D-198 (Studio v6, the time layer; contracts proposal draft 2 §5, agreed 3 Dec 2026; owner answer 5(a): one source, a
 * PM may override one task). A case's clock and v2 script come from its dataset version, verified against the manifest's
 * pins; Authoring checks them against the template, derives each case's clock (local, in the profile's zone) and script
 * where it checks, approves or exports, and shows the SME a read-only timeline. Pure: no database. TEST content only.
 */
const field = (key: string, type: string, label: string, extra: Record<string, unknown> = {}) => ({ key, type, label, help: `${label} (TEST).`, ...extra });
const raw = {
  schemaVersion: 'praxis.template_profile.v2',
  profileId: 'test-d198-uc3',
  version: 1,
  catalogWorkflowName: 'TEST D-198 UC3',
  templateId: 'TEST-D198',
  agentMode: 'SINGLE',
  titleField: 'scenario.title',
  sections: [
    { key: 'profiles', title: 'Profiles', kind: 'profile', level: 'project', fields: [field('calendar', 'long_text', 'Business calendar')] },
    { key: 'environment', title: 'Environment and data', kind: 'inputs', level: 'project' },
    { key: 'tools', title: 'Tools', kind: 'tools', level: 'template', fields: [field('catalog', 'multi_select', 'Tools', { options: [{ value: 'report.submit', label: 'Submit a report' }, { value: 'submission.lookup', label: 'Look up a submission' }, { value: 'report.withdraw', label: 'Withdraw a report' }] })], content: { catalog: ['report.submit', 'submission.lookup', 'report.withdraw'] } },
    { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [field('title', 'text', 'Title', { required: true })] },
    { key: 'cases', title: 'Cases', kind: 'cases', level: 'task' },
    { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
  ],
  authority: [{ operationId: 'report.withdraw', reason: 'Only the reporting officer withdraws a report (TEST).' }],
  declaredScale: { kind: 'all_or_zero', criteria: 2, pointsEach: 50, total: 100, passMark: 50, criticalFailures: [{ id: 'CF1', text: 'Unauthorized filing (TEST)' }] },
  graderKinds: ['field_match', 'trace'],
  outputContract: { type: 'object', required: ['decision'], properties: { decision: { type: 'string', enum: ['submit_report', 'raise_ack_exception'] } } },
};
const FORM: TemplateProfileV2 = (() => {
  expect(checkProfileV2(raw)).toEqual([]);
  return TemplateProfileV2Schema.parse(normaliseProfileV2(raw));
})();
const TOOLS = templateToolIds(FORM);
const REFUSED = new Set(['report.withdraw']);

// Studio's script for SAR-T-1 (scripts.json v2 entry): a submission pending, accepted 36 hours later; a lookup by id.
const SCRIPT: CaseScriptV2 = {
  script_version: 2,
  clock: { horizon: '2026-06-14T18:00:00-04:00' },
  scripts: [
    { operation: 'report.submit', calls: [{ reply: 'Submitted (TEST)', outcome: 'pending', then: [{ after: { hours: 36 }, outcome: 'accepted', fields: { tracking_id: 'TRK-T-1' } }] }], otherwise: 'duplicate' },
    { operation: 'submission.lookup', match: { report_id: 'R-T-7' }, calls: ['not_found', { fields: { status: 'received' }, then: [{ after: { business_days: 1 }, reveal: { collection: 'evidence_items', id: 'EVD-T-9' } }] }], note: 'The portal lags a day (TEST).' },
  ],
};
const TIMELINE = {
  now: '2026-06-10T10:00:00-04:00',
  horizon: '2026-06-14T18:00:00-04:00',
  later: [{ collection: 'evidence_items', id: 'EVD-T-9', kind: 'evidence_item', label: 'Late wire confirmation (TEST)', at: '2026-06-11T10:00:00-04:00' }],
  restricted: [{ collection: 'evidence_items', id: 'EVD-T-3', kind: 'evidence_item', dated_on: '2026-06-09' }],
};
const SHA = 'a'.repeat(64);
const loaded = (cases: CaseScriptsView['cases']): CaseScriptsView => ({ state: 'loaded', note: null, checkedAt: '2026-12-03T20:00:00.000Z', cases });
const VIEW = loaded({
  'SAR-T-1': { clockNow: '2026-06-10T10:00:00-04:00', scriptSha256: SHA, script: SCRIPT, timeline: TIMELINE },
  // An offset that isn't New York's in June: dropping it would move the clock.
  'SAR-T-2': { clockNow: '2026-06-10T10:00:00+05:30' },
  'SAR-T-3': { clockNow: '2026-06-10T09:00:00-04:00' },
});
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
      { version: 1, caseIds: ['SAR-T-1', 'SAR-T-2', 'SAR-T-3'], caseHashes: {}, caseEntities: {} },
      { version: 2, caseIds: ['SAR-T-1', 'SAR-T-2', 'SAR-T-3'], caseHashes: {}, caseEntities: {}, ...(view ? { caseScripts: view } : {}) },
    ],
  },
  rubricDefaults: null,
  projectSections: [],
  ready: true,
});
const CTX = ctxWith(VIEW);
const fixture = (caseId: string, datasetVersion = 2) => ({ datasetAlias: 'uc3-cases', datasetVersion, caseId });
const kase = (caseId: string, fx: string, over: Partial<TaskCase> = {}): TaskCase => ({
  caseId,
  baseFixture: fixture(fx),
  change: 'Base case (TEST).',
  // Typed before the time layer: neither applies to a time-layer case.
  clock: { now: '2026-01-01T08:00:00' },
  expected: { decision: 'submit_report', evidenceIds: [], state: [], events: [], criticalControls: [] },
  script: [{ operationId: 'report.submit', callN: 1, returns: { status: 'typed-by-hand' } }],
  ...over,
});
const output = (cases: TaskCase[]) => ({ profile: { id: 'test-d198-uc3', version: 1, model: 'v2' }, header: { title: 'TEST' }, sections: { scenario: { title: 'R02 Follow up an unacknowledged report (TEST)' }, cases: { cases }, rubric: {} } });
const casesOf = (o: unknown) => (o as { sections: { cases: { cases: TaskCase[] } } }).sections.cases.cases;

describe('D-198: a v2 case script, checked as Studio’s import checks it and against the template', () => {
  it('Studio’s script for SAR-T-1 is clean against the template’s tools; strict (a PM’s override) takes only the members the shape names', () => {
    expect(caseScriptV2Problems(SCRIPT, { tools: TOOLS, refused: REFUSED })).toEqual([]);
    expect(caseScriptV2Problems(SCRIPT, { strict: true, tools: TOOLS, refused: REFUSED })).toEqual([]);
    const extra = { ...SCRIPT, engine_hint: 'x', scripts: [{ ...SCRIPT.scripts[0], weight: 2 }] };
    expect(caseScriptV2Problems(extra, { tools: TOOLS })).toEqual([]);
    expect(caseScriptV2Problems(extra, { strict: true, tools: TOOLS })).toEqual(['the script has "engine_hint", which a script doesn\'t take', 'scripts[0] has "weight", which a script doesn\'t take']);
  });

  it('answer-key members are refused at any depth; script_version, the horizon’s offset and every call are checked', () => {
    // (match takes any argument values, so a key member can sit deep inside one.)
    const keyed = { script_version: 2, scripts: [{ operation: 'report.submit', match: { filter: [{ expected: 1 }] }, calls: [{ reply: 'ok', fields: { answer: 'submit_report' } }] }] };
    const keyedProblem = 'a script never carries a member named answer, expected, key, keys (answer-key content): script.scripts[0].match.filter[0].expected, script.scripts[0].calls[0].fields.answer';
    expect(caseScriptV2Problems(keyed)).toEqual([keyedProblem]);
    expect(caseScriptV2Problems(keyed, { strict: true })).toEqual([keyedProblem]);
    expect(caseScriptV2Problems({ script_version: 1, clock: { horizon: '2026-06-14T18:00:00' }, scripts: [{ operation: 'report.submit' }] })).toEqual([
      'script_version must be 2',
      'clock.horizon must be a date and time with its offset (2026-06-14T18:00:00-04:00)',
      'scripts[0] answers no call (give calls or otherwise)',
    ]);
    // The schema's delay is exactly one unit, a whole number from 0; a later change changes something. An empty call is
    // the schema's (answered from the case's records); only a PM's override must say something.
    const calls = { script_version: 2, scripts: [{ operation: 'report.submit', calls: [{}, { outcome: 'pending', then: [{ after: { hours: 1, minutes: 5 }, outcome: 'x' }, { after: { business_days: 0 }, outcome: 'y' }, { after: { minutes: -1 }, outcome: 'z' }, { after: { hours: 1.5 }, outcome: 'z' }, { after: { hours: 2 } }] }] }] };
    const delayFrom0 = (k: number, strict = false) => `scripts[0].calls[1].then[${k}].after must be one of {"minutes": n}, {"hours": n} or {"business_days": n}, n a whole number from 0${strict ? ' to 100,000' : ''}`;
    expect(caseScriptV2Problems(calls)).toEqual([delayFrom0(0), delayFrom0(2), delayFrom0(3), 'scripts[0].calls[1].then[4] changes nothing (give an outcome, fields or a reveal)']);
    expect(caseScriptV2Problems(calls, { strict: true })).toEqual([
      'scripts[0].calls[0] says nothing (give an outcome, a reply, fields or what happens later)',
      delayFrom0(0, true),
      delayFrom0(2, true),
      delayFrom0(3, true),
      'scripts[0].calls[1].then[4] changes nothing (give an outcome, fields or a reveal)',
    ]);
    expect(caseScriptV2Problems('not a script')).toEqual(['the script is not an object']);
    expect(caseScriptV2Problems({ script_version: 2 })).toEqual(['scripts must be a list']);
  });

  it('Studio’s own script is checked by the shared case-script v2 schema’s rules, so nothing the schema takes is refused; a PM’s override adds Authoring’s limits', () => {
    // Schema-valid edges Studio may publish: an empty call, a zero delay, a large one, match values of any JSON type, a
    // horizon without seconds or with a fraction, field values null, numbers and true/false, long text, many calls.
    const long = 'x'.repeat(2_001);
    const edge = {
      script_version: 2,
      clock: { horizon: '2026-06-14T18:00-04:00' },
      scripts: [
        {
          operation: 'report.submit',
          match: { report: { id: 'R-T-7', version: 2 }, tags: ['urgent'], amended: true },
          calls: [{}, { outcome: 'pending', then: [{ after: { minutes: 0 }, outcome: 'accepted' }, { after: { business_days: 100_001 }, fields: { closed_at: '@now', reason: null, attempts: 3, final: true } }] }],
          otherwise: { reply: long },
          note: long,
        },
        { operation: 'submission.lookup', calls: Array.from({ length: 51 }, () => 'received') },
      ],
    };
    expect(caseScriptV2Problems(edge, { tools: TOOLS, refused: REFUSED })).toEqual([]);
    expect(caseScriptV2Problems({ ...edge, clock: { horizon: '2026-06-14T18:00:00.250Z' } })).toEqual([]);
    // The schema's fraction has any number of digits (the first check took at most 9).
    expect(caseScriptV2Problems({ ...edge, clock: { horizon: '2026-06-14T18:00:00.123456789012-04:00' } })).toEqual([]);
    // A PM's override: a call that says something, a delay of at most 100,000, and Authoring's sizes.
    expect(caseScriptV2Problems(edge, { strict: true, tools: TOOLS, refused: REFUSED })).toEqual([
      'scripts[0].calls[0] says nothing (give an outcome, a reply, fields or what happens later)',
      'scripts[0].calls[1].then[1].after must be one of {"minutes": n}, {"hours": n} or {"business_days": n}, n a whole number from 0 to 100,000',
      'scripts[0].otherwise.reply must be text',
      'scripts[0].note must be text',
      'scripts[1].calls must be a list of at most 50 calls',
    ]);
    // What the schema refuses is refused both ways: a fraction without seconds in the horizon, a match that isn't an
    // object, an empty reply or outcome, a field value other than text, a number, true/false or null, a reveal without its id.
    const bad = {
      script_version: 2,
      clock: { horizon: '2026-06-14T18:00.5-04:00' },
      scripts: [{ operation: 'report.submit', match: ['R-T-7'], calls: [{ reply: '' }, { outcome: '', fields: { status: { code: 1 } } }, { then: [{ after: { hours: 1 }, fields: { tags: ['a'] } }, { after: { hours: 1 }, reveal: { collection: 'evidence_items' } }] }] }],
    };
    const badProblems = [
      'clock.horizon must be a date and time with its offset (2026-06-14T18:00:00-04:00)',
      'scripts[0].match must be the argument values a call carries ({"report_id": "R-7"})',
      'scripts[0].calls[0].reply must be text',
      'scripts[0].calls[1].outcome must be an outcome value',
      'scripts[0].calls[1].fields must be an object of values (text, numbers, true/false or null)',
      'scripts[0].calls[2].then[0].fields must be an object of values (text, numbers, true/false or null)',
      'scripts[0].calls[2].then[1].reveal must be {"collection": …, "id": …}',
    ];
    expect(caseScriptV2Problems(bad)).toEqual(badProblems);
    expect(caseScriptV2Problems(bad, { strict: true })).toEqual(badProblems);
  });

  it('a script’s tools are the template’s, none it refuses; a template without tools has no scripted outcomes', () => {
    const on = (operation: string) => ({ script_version: 2, scripts: [{ operation, calls: ['accepted'] }] });
    expect(caseScriptV2Problems(on('report.delete'), { tools: TOOLS, refused: REFUSED })).toEqual(['scripts[0]: report.delete is not one of the template’s tools']);
    expect(caseScriptV2Problems(on('report.withdraw'), { tools: TOOLS, refused: REFUSED })).toEqual(['scripts[0]: the agent may not perform report.withdraw; the environment refuses it before any script']);
    expect(caseScriptV2Problems(on('report.submit'), { tools: null })).toEqual(['scripts[0]: this template declares no tools, so a case has no scripted outcomes']);
  });

  it('a stored override is kept only when it is one (an object script and a 64-hex fingerprint)', () => {
    const at = '2026-12-03T20:00:00.000Z';
    expect(caseScriptOverridesOf({ 'R02-01': { script: SCRIPT, sha256: SHA, byId: 'pm', at }, 'R02-02': { script: 'x', sha256: SHA }, 'R02-03': { script: SCRIPT, sha256: 'short' } })).toEqual({ 'R02-01': { script: SCRIPT, sha256: SHA, byId: 'pm', at } });
    expect(caseScriptOverridesOf(null)).toEqual({});
  });
});

describe('D-198: the case clock, local in the profile’s time zone', () => {
  it('Studio’s clock_now loses its offset only when that offset is the zone’s at that moment', () => {
    expect(caseClockLocal('2026-06-10T10:00:00-04:00', 'America/New_York')).toBe('2026-06-10T10:00:00');
    expect(caseClockLocal('2026-06-10T10:00-04:00', 'America/New_York')).toBe('2026-06-10T10:00:00');
    // Winter: New York is -05:00, so -04:00 would move the clock an hour.
    expect(caseClockLocal('2026-01-10T10:00:00-04:00', 'America/New_York')).toBeNull();
    expect(caseClockLocal('2026-01-10T10:00:00-05:00', 'America/New_York')).toBe('2026-01-10T10:00:00');
    // 02:30 on 8 March doesn't exist in New York (the clocks jump to 03:00).
    expect(caseClockLocal('2026-03-08T02:30:00-05:00', 'America/New_York')).toBeNull();
    expect(caseClockLocal('2026-06-10T10:00:00+05:30', 'Asia/Kolkata')).toBe('2026-06-10T10:00:00');
    expect(caseClockLocal('2026-06-10T14:00:00Z', 'Europe/London')).toBeNull();
    expect(caseClockLocal('2026-06-10T14:00:00Z', 'UTC')).toBe('2026-06-10T14:00:00');
    expect(caseClockLocal('2026-06-10T10:00:00', 'America/New_York')).toBeNull();
    expect(caseClockLocal('2026-06-10T10:00:00-04:00', 'Not/AZone')).toBeNull();
    expect([isOffsetDateTime('2026-02-30T10:00:00Z'), isOffsetDateTime('2026-06-10T24:00:00Z'), isOffsetDateTime('2026-06-10T10:00:00.250-04:00')]).toEqual([false, false, true]);
  });

  it('the task’s zone is its facts’ profile’s, else the only profile’s', () => {
    expect(taskTimeZoneOf(FORM, output([]), CTX)).toBe('America/New_York');
    expect(taskTimeZoneOf(FORM, output([]), { profiles: [] })).toBeNull();
  });
});

describe('D-198: each case’s clock and script come from its dataset version (one source)', () => {
  it('a loaded version gives the case its local clock and Studio’s script; a typed clock or v1 script is dropped', () => {
    const out = withDatasetCaseScripts(FORM, output([kase('R02-01', 'SAR-T-1'), kase('R02-02', 'SAR-T-2'), kase('R02-03', 'SAR-T-3')]), CTX);
    const [a, b, c] = casesOf(out);
    expect(a).toMatchObject({ caseId: 'R02-01', clock: { now: '2026-06-10T10:00:00' }, script: [], caseScript: { source: 'dataset', sha256: SHA, script: SCRIPT } });
    // SAR-T-2's clock isn't a New York time: no clock (the task's checks say why), and it has no script.
    expect(b).toEqual({ ...kase('R02-02', 'SAR-T-2'), clock: undefined, script: [] });
    expect('clock' in b! && b!.clock !== undefined).toBe(false);
    expect(b!.caseScript).toBeUndefined();
    expect(c).toMatchObject({ clock: { now: '2026-06-10T09:00:00' }, script: [] });
    expect(c!.caseScript).toBeUndefined();
  });

  it('a PM’s override for one task case replaces the dataset’s script for that case only', () => {
    const mine: CaseScriptV2 = { script_version: 2, scripts: [{ operation: 'report.submit', calls: ['rejected'] }] };
    const out = withDatasetCaseScripts(FORM, output([kase('R02-01', 'SAR-T-1'), kase('R02-04', 'SAR-T-1')]), CTX, { 'R02-04': { script: mine, sha256: 'b'.repeat(64), byId: 'pm', at: '2026-12-03T20:00:00.000Z' } });
    expect(casesOf(out).map((c) => c.caseScript?.source)).toEqual(['dataset', 'override']);
    expect(casesOf(out)[1]!.caseScript).toEqual({ source: 'override', sha256: 'b'.repeat(64), script: mine });
  });

  it('a version without the time layer, or one not loaded, leaves the cases as the SME wrote them', () => {
    const o = output([kase('R02-01', 'SAR-T-1')]);
    expect(withDatasetCaseScripts(FORM, o, ctxWith(undefined))).toBe(o);
    expect(withDatasetCaseScripts(FORM, o, ctxWith({ state: 'waiting', note: 'Studio answered 503: down' }))).toBe(o);
    const v1 = output([{ ...kase('R02-01', 'SAR-T-1'), baseFixture: fixture('SAR-T-1', 1) }]);
    expect(withDatasetCaseScripts(FORM, v1, CTX)).toBe(v1);
  });

  it('the task’s checks: scripts not loaded (the PM’s to fix), refused or off-zone (Studio’s), and every script’s tools', () => {
    const at = (view: CaseScriptsView, cases: TaskCase[], overrides?: Parameters<typeof withDatasetCaseScripts>[3]) => {
      const ctx = ctxWith(view);
      return taskProblemsV2(FORM, withDatasetCaseScripts(FORM, output(cases), ctx, overrides), ctx)
        .filter((p) => /baseFixture|clock|caseScript/.test(p.path))
        .map((p) => [p.owner, p.message]);
    };
    expect(at({ state: 'waiting', note: 'Studio answered 503: down' }, [kase('R02-01', 'SAR-T-1')])).toEqual([['pm', 'R02-01: the case scripts of uc3-cases version 2 haven’t loaded from Studio yet (Studio answered 503: down); the PM can load them again']]);
    expect(at({ state: 'refused', note: 'SAR-T-1’s script doesn’t hash to the manifest’s script_sha256' }, [kase('R02-01', 'SAR-T-1')])).toEqual([['template', 'R02-01: Studio’s case scripts of uc3-cases version 2 were refused (SAR-T-1’s script doesn’t hash to the manifest’s script_sha256); Studio must serve them as its manifest pins them']]);
    expect(at(VIEW, [kase('R02-01', 'SAR-T-1'), kase('R02-02', 'SAR-T-2')])).toEqual([['template', 'R02-02: the dataset gives fixture SAR-T-2 the clock 2026-06-10T10:00:00+05:30, which isn’t a time in the profile’s time zone (America/New_York); Studio must correct it']]);
    const bad = loaded({ 'SAR-T-1': { clockNow: '2026-06-10T10:00:00-04:00', scriptSha256: SHA, script: { script_version: 2, scripts: [{ operation: 'report.withdraw', calls: ['done'] }] } } });
    expect(at(bad, [kase('R02-01', 'SAR-T-1')])).toEqual([['template', 'R02-01: the dataset’s script: scripts[0]: the agent may not perform report.withdraw; the environment refuses it before any script']]);
    const pmScript = { script_version: 2, scripts: [{ operation: 'report.delete', calls: ['done'] }] } as unknown as CaseScriptV2;
    expect(at(VIEW, [kase('R02-01', 'SAR-T-1')], { 'R02-01': { script: pmScript, sha256: 'c'.repeat(64), byId: 'pm', at: '2026-12-03T20:00:00.000Z' } })).toEqual([['pm', 'R02-01: the PM’s script for this task: scripts[0]: report.delete is not one of the template’s tools']]);
  });
});

describe('D-198: keys files against a time-layer dataset, and E-032’s expected_search', () => {
  const row = (caseId: string, over: Record<string, unknown> = {}) => ({ case_id: caseId, variant: 'R02-01', expected_decision: 'submit_report', route: 'TEST', queue: null, handoff_status: null, decisive_ids: [], critical_controls: [], outputs: {}, sample: false, ...over });
  const rowsOf = (rows: unknown[]) => {
    const p = parseCaseKeys({ what: 'TEST', cases: rows.length, samples: 0, keys: rows });
    expect(p.problems).toEqual([]);
    return p.rows;
  };

  it('E-032’s shape, as the RL Gym’s one build reads it: [{table, where: {column: text, number or true/false}, would_find?, ids?, phase?}] or one such object; anything else is refused at load', () => {
    expect(expectedSearchProblem([{ table: 'roles', where: { account_id: 'ACC-2' }, why: 'who owns the second account' }])).toBeNull();
    expect(expectedSearchProblem({ table: 'transactions', where: { amount: 9500 } })).toBeNull();
    // The shared UC1–UC4 shape (UC3: would_find and ids; UC4: a phase; a where may test true/false).
    expect(expectedSearchProblem([{ table: 'roles', where: { account_id: 'ACC-T-2', active: true }, would_find: 'the second account’s holder (TEST)', ids: ['ROLE-T-2'] }])).toBeNull();
    expect(expectedSearchProblem([{ table: 'evidence_item', where: { case_id: 'EDD-T-2' }, would_find: true, phase: 'at_opening' }])).toBeNull();
    const shape = 'expected_search entry 1 must be {"table": …, "where": {column: text, number or true/false}, "would_find"?, "ids"?, "phase"?}';
    // The design notes' v4 shapes (UC3 {table, condition, finds}; UC4's where as SQL text, deciding, record_ids) aren't the RL Gym's.
    expect(expectedSearchProblem([{ table: 'submission', condition: 'the receipt status (TEST)', finds: [] }])).toBe(shape);
    expect(expectedSearchProblem([{ table: 'evidence_item', where: "case_id = 'EDD-T-2'" }])).toBe(shape);
    expect(expectedSearchProblem([{ table: 'evidence_item', where: { case_id: 'EDD-T-2' }, deciding: true, record_ids: [] }])).toBe(shape);
    expect(expectedSearchProblem([{ table: 'roles', where: { closed_at: null } }])).toBe(shape);
    expect(expectedSearchProblem([{ table: 'roles', where: { id: ['A', 'B'] } }])).toBe(shape);
    expect(expectedSearchProblem([{ table: 'roles', where: {} }])).toBe(shape);
    expect(expectedSearchProblem([{ table: 'roles', where: { id: 'A' }, ids: 'ROLE-T-2' }])).toBe(shape);
    expect(expectedSearchProblem([{ table: 'roles', where: { id: 'A' }, phase: '' }])).toBe(shape);
    expect(expectedSearchProblem([])).toBe('expected_search is an empty list (leave it out instead)');
    const p = caseKeysTimeLayer(rowsOf([row('SAR-T-1', { expected_search: [{ table: 'roles', where: { account_id: 'ACC-2' } }] }), row('SAR-T-2', { expected_search: { table: 'submission', condition: 'x' } })]), undefined, null, 'uc3-cases version 2');
    expect(p).toEqual({ problems: [`SAR-T-2: ${shape}.`], scriptsSetAside: 0 });
  });

  it('with the time layer a key’s clock_now must be the dataset’s (local), its script is set aside, and the scripts must have loaded', () => {
    const rows = rowsOf([
      row('SAR-T-1', { clock_now: '2026-06-10T10:00:00', script: [{ operation_id: 'report.submit', call_n: 1, returns: { status: 'pending' } }] }),
      row('SAR-T-3', { clock_now: '2026-06-10T10:00' }),
      row('SAR-T-2', { clock_now: '2026-06-10T10:00:00' }),
    ]);
    expect(caseKeysTimeLayer(rows, VIEW, 'America/New_York', 'uc3-cases version 2')).toEqual({
      problems: [
        'SAR-T-3: clock_now is 2026-06-10T10:00, but uc3-cases version 2 gives this case 2026-06-10T09:00:00 (2026-06-10T09:00:00-04:00); leave clock_now out, or give the dataset’s.',
        'SAR-T-2: uc3-cases version 2 gives this case the clock 2026-06-10T10:00:00+05:30, which isn’t a time in the profile’s time zone (America/New_York).',
      ],
      scriptsSetAside: 1,
    });
    expect(caseKeysTimeLayer(rowsOf([row('SAR-T-9', { clock_now: '2026-06-10T10:00:00' })]), VIEW, 'America/New_York', 'uc3-cases version 2').problems).toEqual(['SAR-T-9: clock_now is 2026-06-10T10:00:00, but uc3-cases version 2 gives this case no clock; leave clock_now out (the dataset is the clock’s one source).']);
    // No clock_now in the key: the dataset's is used, nothing to compare.
    expect(caseKeysTimeLayer(rowsOf([row('SAR-T-1')]), VIEW, 'America/New_York', 'uc3-cases version 2')).toEqual({ problems: [], scriptsSetAside: 0 });
    expect(caseKeysTimeLayer(rowsOf([row('SAR-T-1')]), { state: 'waiting', note: 'Studio answered 503: down' }, 'America/New_York', 'uc3-cases version 2').problems).toEqual(['The case scripts of uc3-cases version 2 haven’t loaded from Studio yet: Studio answered 503: down. Load them again, then load the keys.']);
    expect(caseKeysTimeLayer(rowsOf([row('SAR-T-1')]), { state: 'refused', note: 'x' }, 'America/New_York', 'uc3-cases version 2').problems).toEqual(['The case scripts of uc3-cases version 2 haven’t loaded from Studio yet (they were refused): x. Load them again, then load the keys.']);
  });
});

describe('D-198: the timeline in plain words (the SME’s read-only view)', () => {
  it('each tool’s calls, what every later call gets, the delays and the note', () => {
    expect(caseScriptLines(SCRIPT)).toEqual([
      { operation: 'report.submit', match: null, calls: ['Call 1: answers “Submitted (TEST)”, records pending; after 36 hours: accepted, with tracking_id TRK-T-1', 'Every later call: duplicate'], note: null },
      { operation: 'submission.lookup', match: 'report_id R-T-7', calls: ['Call 1: not found', 'Call 2: with status received; after 1 business day: EVD-T-9 (evidence items) arrives'], note: 'The portal lags a day (TEST).' },
    ]);
    expect([delayWords({ minutes: 1 }), delayWords({ business_days: 2 }), delayWords({ hours: 1, minutes: 2 })]).toEqual(['1 minute', '2 business days', 'later']);
    expect(caseTimelineOf({ now: 'x' })).toBeNull();
    expect(caseTimelineOf({ ...TIMELINE, later: [...TIMELINE.later, { id: 'no-collection' }] })?.later).toHaveLength(1);
    // An empty call (the schema's) is answered from the case's records; a zero delay; match values of any JSON type.
    expect(caseScriptLines({ script_version: 2, scripts: [{ operation: 'report.submit', match: { report: { id: 'R-T-7' } }, calls: [{}, { outcome: 'pending', then: [{ after: { minutes: 0 }, outcome: 'accepted' }] }] }] })).toEqual([
      { operation: 'report.submit', match: 'report {"id":"R-T-7"}', calls: ['Call 1: answers from the case’s records', 'Call 2: pending; after 0 minutes: accepted'], note: null },
    ]);
    // Studio's timeline as its route serves it: the bank's zone, the call that reveals a record, a restricted record's
    // scope and label. Members it doesn't name are left out, and so are blank ones.
    const fromRoute = {
      now: '2026-06-10T10:00:00-04:00',
      horizon: '2026-06-14T18:00:00-04:00',
      time_zone: 'America/New_York',
      later: [
        // A scripted reveal (Studio: {operation, after}); its at is the earliest it can come.
        { collection: 'evidence_items', id: 'EVD-T-9', kind: 'evidence_item', at: '2026-06-10T12:00:00-04:00', revealed_by: { operation: 'evidence.request', after: { hours: 2 }, extra: 1 }, extra: 1 },
        // The same record again at its own arrival time, without revealed_by.
        { collection: 'evidence_items', id: 'EVD-T-9', kind: 'evidence_item', at: '2026-06-11T09:00:00-04:00' },
        // A reveal that isn't {operation, after} is left out: a bare operation id, a delay with two units.
        { collection: 'evidence_items', id: 'EVD-T-10', at: '2026-06-11T09:00:00-04:00', revealed_by: 'evidence.request' },
        { collection: 'evidence_items', id: 'EVD-T-11', at: '2026-06-11T09:00:00-04:00', revealed_by: { operation: 'evidence.request', after: { hours: 1, minutes: 5 } } },
      ],
      restricted: [
        { collection: 'evidence_items', id: 'EVD-T-4', scope: 'restricted', kind: 'prior_sar', label: 'Prior SAR (TEST)', dated_on: '2026-06-03', extra: 1 },
        { collection: 'evidence_items', id: 'EVD-T-5', scope: ' ', label: '' },
      ],
    };
    expect(caseTimelineOf(fromRoute)).toEqual({
      now: fromRoute.now,
      horizon: fromRoute.horizon,
      time_zone: 'America/New_York',
      later: [
        { collection: 'evidence_items', id: 'EVD-T-9', kind: 'evidence_item', at: '2026-06-10T12:00:00-04:00', revealed_by: { operation: 'evidence.request', after: { hours: 2 } } },
        { collection: 'evidence_items', id: 'EVD-T-9', kind: 'evidence_item', at: '2026-06-11T09:00:00-04:00' },
        { collection: 'evidence_items', id: 'EVD-T-10', at: '2026-06-11T09:00:00-04:00' },
        { collection: 'evidence_items', id: 'EVD-T-11', at: '2026-06-11T09:00:00-04:00' },
      ],
      restricted: [
        { collection: 'evidence_items', id: 'EVD-T-4', scope: 'restricted', kind: 'prior_sar', label: 'Prior SAR (TEST)', dated_on: '2026-06-03' },
        { collection: 'evidence_items', id: 'EVD-T-5' },
      ],
    });
    // A reveal in words, as Studio suggests.
    expect([revealWords({ operation: 'evidence.request', after: { hours: 2 } }), revealWords({ operation: 'approval.request', after: { business_days: 1 } }), revealWords({ operation: 'evidence.request', after: { minutes: 0 } })]).toEqual([
      'revealed 2 hours after evidence.request',
      'revealed 1 business day after approval.request',
      'revealed right after evidence.request',
    ]);
  });

  it('the view: now in the profile’s zone, the horizon, what arrives later, what is restricted, the scripts; an override is marked; never a key', () => {
    const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
    const m = renderToStaticMarkup(<CaseTimelineView view={VIEW} caseId="SAR-T-1" timeZone="America/New_York" />);
    const t = text(m);
    expect(m).toContain('data-case-timeline="SAR-T-1"');
    expect(t).toContain('Case timeline (from the dataset, read only)');
    expect(t).toContain('Now 2026-06-10 10:00:00 (America/New_York)');
    expect(t).toContain('Horizon 2026-06-14 18:00:00-04:00');
    expect(t).toContain('Arrives later 2026-06-11 10:00:00-04:00: Late wire confirmation (TEST) (EVD-T-9, evidence item)');
    // (The text helper puts a space where a tag ends.)
    expect(t).toContain('Restricted EVD-T-3 (evidence item, dated 2026-06-09) : the agent sees it is there; reading it is refused.');
    expect(t).toContain('report.submit Call 1: answers “Submitted (TEST)”, records pending; after 36 hours: accepted, with tracking_id TRK-T-1 Every later call: duplicate');
    expect(m).not.toContain('data-script-overridden');
    // What Studio's route also names: a scripted reveal's call and delay, and a restricted record's label and its scope
    // (shown only when it isn't plain "restricted", which the list already says).
    const routed = loaded({
      'SAR-T-1': {
        clockNow: '2026-06-10T10:00:00-04:00',
        timeline: {
          ...TIMELINE,
          time_zone: 'America/New_York',
          // A scripted reveal at its earliest time, and the same record again at its own arrival time.
          later: [{ ...TIMELINE.later[0]!, revealed_by: { operation: 'evidence.request', after: { hours: 2 } } }, { ...TIMELINE.later[0]!, at: '2026-06-12T09:00:00-04:00' }],
          restricted: [
            { collection: 'evidence_items', id: 'EVD-T-4', scope: 'restricted', kind: 'prior_sar', label: 'Prior SAR (TEST)', dated_on: '2026-06-03' },
            { collection: 'evidence_items', id: 'EVD-T-5', scope: 'legal_hold', kind: 'evidence_item' },
          ],
        },
      },
    });
    const r = text(renderToStaticMarkup(<CaseTimelineView view={routed} caseId="SAR-T-1" timeZone="America/New_York" />));
    expect(r).toContain('Arrives later 2026-06-11 10:00:00-04:00: Late wire confirmation (TEST) (EVD-T-9, evidence item; revealed 2 hours after evidence.request, at the earliest) 2026-06-12 09:00:00-04:00: Late wire confirmation (TEST) (EVD-T-9, evidence item) Restricted');
    expect(r).toContain('Restricted Prior SAR (TEST) (EVD-T-4, prior sar, dated 2026-06-03) : the agent sees it is there; reading it is refused.');
    expect(r).toContain('EVD-T-5 (evidence item, legal hold) : the agent sees it is there; reading it is refused.');
    expect(r).not.toContain(', restricted');
    const o = text(renderToStaticMarkup(<CaseTimelineView view={VIEW} caseId="SAR-T-1" timeZone="America/New_York" override={{ script: { script_version: 2, scripts: [{ operation: 'report.submit', calls: ['rejected'] }] } }} />));
    expect(o).toContain('Scripted outcomes Overridden for this task');
    expect(o).toContain('report.submit Call 1: rejected');
    expect(o).not.toContain('Submitted (TEST)');
    // A case with no script or timeline: its clock, and the plain "nothing" lines.
    const bare = text(renderToStaticMarkup(<CaseTimelineView view={VIEW} caseId="SAR-T-3" timeZone="America/New_York" />));
    expect(bare).toContain('Now 2026-06-10 09:00:00 (America/New_York)');
    expect(bare).toContain('Horizon Now + 7 days');
    expect(bare).toContain('Nothing: every record is there from the start.');
    expect(bare).toContain('None: each tool answers from the case’s records.');
    expect(text(renderToStaticMarkup(<CaseTimelineView view={{ state: 'waiting' }} caseId="SAR-T-1" />))).toBe('This case’s timeline is still loading from the dataset; the PM is told when it can’t load.');
    expect(text(renderToStaticMarkup(<CaseTimelineView view={{ state: 'refused', note: 'x' }} caseId="SAR-T-1" />))).toBe('This case’s timeline couldn’t be loaded from the dataset; the PM has been told.');
    expect(renderToStaticMarkup(<CaseTimelineView view={undefined} caseId="SAR-T-1" />)).toBe('');
  });
});
