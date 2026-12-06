import { TemplateProfileV2Schema } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SectionsReadView } from '@/components/forge/sections-read-view';
import { SectionContentPanel, type SectionData } from '@/components/projects/setup/section-content';
import { a11yProblems } from './a11y';

/**
 * D-167 (contracts-e022 addendum A1, agreed 1 Dec 2026): a template's critical failure may say how it is checked. The PM
 * reads that sentence, verbatim, on the task's review page and on the project's rubric defaults, and can't change it;
 * when the template says it for every control, the project adds none of its own. Synthetic TEST content only.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), usePathname: () => '/', useSearchParams: () => new URLSearchParams() }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const CHECK = { kind: 'field_match' as const, params: { mode: 'must_not', field: 'ultimate_owners', must_not_be_empty: true }, summary: 'Fails when the agent closes the review without recording the ultimate owners (TEST).' };
const FORM = TemplateProfileV2Schema.parse({
  schemaVersion: 'praxis.template_profile.v2',
  profileId: 'test-aml-uc4-checks',
  version: 2,
  catalogWorkflowName: 'TEST High Risk Customer Review',
  templateId: 'AML-UC4-TEST',
  agentMode: 'SINGLE',
  titleField: 'scenario.title',
  sections: [
    { key: 'scenario', title: 'Scenario', kind: 'task', level: 'task', fields: [{ key: 'title', type: 'text', label: 'Task title', help: 'Title.', required: true }] },
    { key: 'rubric', title: 'Rubric', kind: 'rubric', level: 'task' },
  ],
  declaredScale: { kind: 'all_or_zero', criteria: 1, pointsEach: 100, total: 100, passMark: 75, criticalFailures: [{ id: 'CF2', text: 'Closes without recording the ultimate owners', check: CHECK }, { id: 'CF3', text: 'Invented ownership' }] },
});
const OUTPUT = {
  profile: { id: 'test-aml-uc4-checks', version: 2, model: 'v2' },
  header: { title: 'E02 Owners recorded (TEST)' },
  sections: {
    scenario: { title: 'E02 Owners recorded (TEST)' },
    rubric: {
      criteria: [{ criterionId: 'C1', text: 'Records each ultimate owner.', points: 100, award: 'all_or_zero', grader: { kind: 'field_match' } }],
      passMark: 75,
      criticalFailures: [{ id: 'CF2', text: 'Closes without recording the ultimate owners' }, { id: 'CF3', text: 'Invented ownership', grader: { kind: 'judge' } }],
    },
  },
};
const rubricDefaults = (criticalFailures: NonNullable<SectionData['declaredScale']>['criticalFailures']): SectionData => ({
  section: { key: 'rubric_defaults', title: 'Rubric defaults', kind: 'rubric', help: null, fields: [] },
  declaredScale: { kind: 'all_or_zero', criteria: 4, pointsEach: 25, total: 100, passMark: 75, criticalFailures },
  datasets: [],
  versions: [],
});

describe('D-167: the PM reads each control’s check, verbatim, and can’t change it', () => {
  it('the task’s review page: a checked control shows how it is checked; another shows the author’s pick', () => {
    const m = renderToStaticMarkup(<SectionsReadView form={FORM} output={OUTPUT} ctx={{ sops: [], profiles: [] }} />);
    const t = text(m);
    expect(t).toContain(`CF2 Closes without recording the ultimate owners How it is checked: ${CHECK.summary}`);
    expect(t).not.toContain('CF2 Closes without recording the ultimate owners (detected by');
    expect(t).toContain('CF3 Invented ownership (detected by judge)');
    expect(m).toContain('data-control-check="CF2"');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('the rubric defaults: every control checked lists the checks and offers no extra critical failures; otherwise the extra ones stay', () => {
    const all = renderToStaticMarkup(<SectionContentPanel projectId="p" data={rubricDefaults([{ id: 'CF1', text: 'Unauthorized action', check: { kind: 'trace', summary: 'Fails when the agent attempts a refused operation (TEST).' } }, { id: 'CF2', text: 'Closes without owners', check: CHECK }])} />);
    expect(text(all)).toContain('CF1 how it is checked: Fails when the agent attempts a refused operation (TEST).');
    expect(text(all)).toContain(`CF2 how it is checked: ${CHECK.summary}`);
    expect(text(all)).toContain('The template says how each of its critical failures is checked, so this project adds none of its own.');
    expect(all).not.toContain('Extra critical failures for this project');
    expect(a11yProblems(all)).toEqual([]);
    const some = renderToStaticMarkup(<SectionContentPanel projectId="p" data={rubricDefaults([{ id: 'CF1', text: 'Unauthorized action' }, { id: 'CF2', text: 'Closes without owners', check: CHECK }])} />);
    expect(some).toContain('Extra critical failures for this project');
    expect(text(some)).toContain(`CF2 how it is checked: ${CHECK.summary}`);
    expect(some).not.toContain('data-no-extra-controls');
    const none = renderToStaticMarkup(<SectionContentPanel projectId="p" data={rubricDefaults([{ id: 'CF1', text: 'Unauthorized action' }])} />);
    expect(none).toContain('Extra critical failures for this project');
    expect(none).not.toContain('data-control-checks');
  });
});
