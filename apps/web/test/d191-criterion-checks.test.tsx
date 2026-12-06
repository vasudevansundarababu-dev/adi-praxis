import { GRADER_KIND_HELP, TemplateProfileV2Schema } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SectionsReadView } from '@/components/forge/sections-read-view';
import { SectionContentPanel, type SectionData } from '@/components/projects/setup/section-content';
import { a11yProblems } from './a11y';

/**
 * D-191 (the C1 trigger checks contract, owner 2 Dec 2026): the template checks rubric criterion C1 itself, comparing
 * the trigger result and each trigger check's met value with the key. The PM reads, on the task's review page, each
 * case's trigger values and that C1 is graded by the template's check (whatever the author picked before), and, on the
 * project's rubric defaults, the check's own words. Synthetic TEST content only.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const C1_CHECK = {
  kind: 'field_match' as const,
  params: { all: true, fields: [{ field: 'trigger_verification', from_key: 'outputs.trigger_verification', compare: 'exact' }, { field: 'trigger_checks', from_key: 'outputs.trigger_checks', compare: 'by_id', id_field: 'id', match: ['met'] }] },
  summary: 'Trigger result and each trigger check’s met value equal the key.',
};
const FORM = TemplateProfileV2Schema.parse({
  schemaVersion: 'praxis.template_profile.v2',
  profileId: 'test-aml-uc1-c1',
  version: 2,
  catalogWorkflowName: 'TEST Alert Triage',
  templateId: 'AML-UC1-TEST',
  agentMode: 'SINGLE',
  titleField: 'scenario.title',
  sections: [
    { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [{ key: 'title', type: 'text', label: 'Task title', help: 'Title.', required: true }] },
    { key: 'cases', title: 'Cases', kind: 'cases', level: 'task' },
    { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
  ],
  declaredScale: { kind: 'all_or_zero', criteria: 2, pointsEach: 50, total: 100, passMark: 50, criticalFailures: [{ id: 'CF1', text: 'Unauthorized action' }], criterionChecks: [{ id: 'C1', check: C1_CHECK }] },
  outputContract: {
    type: 'object',
    properties: {
      trigger_verification: { type: 'string', enum: ['met', 'not_met', 'unable_to_verify'] },
      trigger_checks: { type: 'array', items: { type: 'object', properties: { id: { type: 'string', enum: ['credit_count', 'distinct_senders', 'ratio_to_average'] }, observed: { type: 'number' }, met: { type: ['boolean', 'null'] } } } },
    },
  },
});
const OUTPUT = {
  profile: { id: 'test-aml-uc1-c1', version: 2, model: 'v2' },
  header: { title: 'TD-04 Ratio can’t be told (TEST)' },
  sections: {
    scenario: { title: 'TD-04 Ratio can’t be told (TEST)' },
    cases: {
      cases: [
        {
          caseId: 'TD-04',
          baseFixture: { datasetAlias: 'uc1-cases', datasetVersion: 1, caseId: 'TRG-US-1045' },
          change: 'The 90-day history has a gap (TEST).',
          expected: { evidenceIds: ['TX1'], state: [], events: [], criticalControls: [], outputs: { trigger_verification: 'unable_to_verify', trigger_checks: [{ id: 'credit_count', met: true }, { id: 'distinct_senders', met: true }, { id: 'ratio_to_average', met: null }] } },
          script: [],
        },
      ],
    },
    rubric: {
      criteria: [
        // The author's pick from before the template checked C1: the template's check grades it.
        { criterionId: 'C1', text: 'Verifies the trigger (TEST).', points: 50, award: 'all_or_zero', grader: { kind: 'evidence' } },
        { criterionId: 'C2', text: 'Writes the disposition (TEST).', points: 50, award: 'all_or_zero', grader: { kind: 'judge' } },
      ],
      passMark: 50,
      criticalFailures: [{ id: 'CF1', text: 'Unauthorized action', grader: { kind: 'trace' } }],
    },
  },
};

describe('D-191: the PM reads C1’s trigger values and the template’s check', () => {
  it('the task’s review page: each case’s trigger result and checks in words; C1 graded by the template’s check', () => {
    const m = renderToStaticMarkup(<SectionsReadView form={FORM} output={OUTPUT} ctx={{ sops: [], profiles: [] }} />);
    const t = text(m);
    expect(m).toContain('data-key-outputs');
    expect(t).toContain('Trigger verification: unable to verify · Trigger checks: credit_count yes, distinct_senders yes, ratio_to_average can’t tell');
    expect(m).toContain('data-criterion-check="C1"');
    expect(t).toContain(`field match Checked by the template: ${C1_CHECK.summary}`);
    expect(t).not.toMatch(/evidence Checked by the template/);
    // Another criterion keeps the author's pick.
    expect(t).toMatch(/Writes the disposition \(TEST\)\. 50 judge/);
    expect(a11yProblems(m)).toEqual([]);
  });

  it('the rubric defaults: the criteria the template checks itself, in its own words', () => {
    const data: SectionData = {
      section: { key: 'rubric_defaults', title: 'Rubric defaults', kind: 'rubric', help: null, fields: [] },
      declaredScale: { kind: 'all_or_zero', criteria: 4, pointsEach: 25, total: 100, passMark: 75, criticalFailures: [{ id: 'CF1', text: 'Unauthorized action' }], criterionChecks: [{ id: 'C1', check: C1_CHECK }] },
      datasets: [],
      versions: [],
    };
    const m = renderToStaticMarkup(<SectionContentPanel projectId="p" data={data} />);
    expect(m).toContain('data-criterion-checks');
    expect(text(m)).toContain(`C1 is checked by the template: ${C1_CHECK.summary}`);
    expect(a11yProblems(m)).toEqual([]);
    const without = renderToStaticMarkup(<SectionContentPanel projectId="p" data={{ ...data, declaredScale: { ...data.declaredScale!, criterionChecks: undefined } }} />);
    expect(without).not.toContain('data-criterion-checks');
  });
});

describe('D-197 (E-032): the reviewer reads what the evidence criterion checks', () => {
  it('a criterion the author grades by evidence carries “found the data”; the template’s C1 and other kinds don’t', () => {
    const out = structuredClone(OUTPUT);
    out.sections.rubric.criteria[1] = { criterionId: 'C2', text: 'Evidence and SOP (TEST).', points: 50, award: 'all_or_zero', grader: { kind: 'evidence' } };
    const m = renderToStaticMarkup(<SectionsReadView form={FORM} output={out} ctx={{ sops: [], profiles: [] }} />);
    // One help, on C2's row; C1 (an earlier pick of evidence) is graded by the template's check, in its words.
    expect([...m.matchAll(/data-grader-help="([a-z_]+)"/g)].map((x) => x[1])).toEqual(['evidence']);
    expect(text(m)).toContain(`Evidence and SOP (TEST). 50 evidence ${GRADER_KIND_HELP.evidence}`);
    expect(text(m)).toContain(`field match Checked by the template: ${C1_CHECK.summary}`);
    expect(a11yProblems(m)).toEqual([]);
    // judge has no help yet.
    expect(renderToStaticMarkup(<SectionsReadView form={FORM} output={OUTPUT} ctx={{ sops: [], profiles: [] }} />)).not.toContain('data-grader-help');
  });
});
