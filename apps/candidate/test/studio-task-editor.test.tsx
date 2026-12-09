import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StudioTaskEditor, type StudioTaskView } from '@/components/work/studio-task-editor';

const bundle = 'a'.repeat(64);
const task: StudioTaskView = {
  id: 'task-fixture', revision: 2, status: 'IN_PROGRESS', studioV3: true,
  projectName: 'Fixture project', readOnly: false, authConsent: true,
  studio: {
    key: 'fixture-uc3', version: 4, bundle_sha256: bundle, review_only: true,
    releaseView: {
      bundle_sha256: bundle,
      common: [{ id: 'common-1', text: 'Compare the narrative with the supporting record.' }],
      types: ['investigation', 'reporting'],
      output: [{ name: 'recommendation', description: 'Record the officer referral.' }],
    },
  },
  output: {
    title: 'Procedure review', scenario: 'Synthetic fixture', coverage: ['routine'],
    type_sections: [{ type: 'reporting', recognise: 'Recognise reporting', decision_rule: 'Apply policy' }],
    procedure_rows: [
      { check: 'scope', clause: 'RPT-01', needs_first: [], result_type: 'field_value' },
      { check: 'deadline', clause: 'RPT-CLOCK', needs_first: ['scope'], result_type: 'date' },
      { check: 'amount', clause: 'RPT-01', needs_first: ['scope'], result_type: 'number' },
      { check: 'officer', clause: 'VERIFY', needs_first: ['deadline', 'amount'], result_type: 'human_review' },
    ],
    human_reviews: [{ role: 'officer', before_action: 'file', evidence_package: ['result'] }],
  },
};

describe('REQ-R5 REQ-O4 ADI Forge Studio task editor', () => {
  it('renders the governed fields and exact pinned instructions', () => {
    const page = renderToStaticMarkup(<StudioTaskEditor task={task} />);
    for (const text of ['ADI Forge task editor', 'Common procedure', 'Propose a Common procedure change', 'Application type', 'investigation', 'reporting', 'Needs first', 'Coverage', 'routine', 'Reviewer role', 'Before action', 'Output description', 'Record the officer referral.']) {
      expect(page).toContain(text);
    }
    expect(page).toContain('<option value="date" selected="">date</option>');
    expect(page).not.toMatch(/Case keys|Rubric|Scoring points|Bank values|Expected result|<option[^>]*>Praxis|Anvil/);
    expect(page).toMatch(/<button[^>]+disabled=""[^>]*>Submit task<\/button>/);
  });

  it('keeps the pinned draft closed when its release view is missing', () => {
    const page = renderToStaticMarkup(<StudioTaskEditor task={{ ...task, studio: { ...task.studio, releaseView: null } }} />);
    expect(page).toContain('The pinned Studio task view is unavailable');
    expect(page).not.toContain('Save draft');
    expect(page).not.toContain('Submit task');
  });

  it('resumes explicit sign-offs only for a supplied submission version', () => {
    const page = renderToStaticMarkup(<StudioTaskEditor task={{
      ...task, status: 'SUBMITTED', readOnly: true, submissionVersion: 3, signedScopes: ['procedure'], submittedCoverageSha256: 'b'.repeat(64),
    }} />);
    expect(page).toContain('Sign-off for submission 3');
    expect(page).toContain('Signed.');
    expect(page).toMatch(/<button[^>]+disabled=""[^>]*>Record coverage attestation<\/button>/);
    expect(page).not.toContain('Submit task');
  });
});

it('REQ-R5 REQ-I5 lists approved coverage for the bound bundle and leaves unverified selections visible', () => {
  const coverage = {
    sha256: 'b'.repeat(64), bundle_sha256: bundle,
    rows: [{ coverage_row_id: 'approved-row', label: 'Approved case-free coverage', type_section_key: 'reporting', check_ids: ['deadline'], approval_status: 'approved' as const, approval_revision: 2 }],
  };
  const ready = renderToStaticMarkup(<StudioTaskEditor task={{ ...task, studio: { ...task.studio, coverage } }} />);
  expect(ready).toContain('Approved case-free coverage');
  expect(ready).toContain('approval r2');
  expect(ready).toContain('saved selection awaiting verification');
  const unavailable = renderToStaticMarkup(<StudioTaskEditor task={{ ...task, status: 'SUBMITTED', submissionVersion: 2 }} />);
  expect(unavailable).toContain('Approved coverage rows are unavailable');
  expect(unavailable).not.toContain('Record coverage attestation');
});
