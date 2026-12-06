import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { a11yProblems } from './a11y';

/**
 * E-021 §3.5: the project Setup tab, built from the template's project-level sections (in its order), with the readiness
 * check and one screen per kind; a kind without a built-in screen is filled through its declared fields.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), useSearchParams: () => new URLSearchParams() }));
const calls: string[] = [];
vi.mock('@/lib/api', () => ({
  apiGet: async (path: string) => {
    calls.push(path);
    if (path.endsWith('/setup/profiles')) return { status: 200, data: { items: [{ key: 'next-bank-us', versions: [{ version: 2, bodySha256: 'a'.repeat(64), createdAt: '2026-11-30T10:00:00Z', confirmed: null, body: { name: 'Next Bank US (TEST)', entity: 'NB-US', jurisdiction: 'US', currency: 'USD', time_zone: 'America/New_York', calendar: { name: 'Fed holidays', weekend_days: [0, 6], holidays: [] }, queues: [{ queue_id: 'US-L2-FIU', purpose: 'Level 2', ack_target: { amount: 4, unit: 'business_hours' } }], internal_due_times: [], delegated_authority: [], source_hierarchy: [] } }] }] } };
    if (path.endsWith('/setup/sops')) return { status: 200, data: { latestRevision: 1, items: [{ documentId: 'd1', sopId: 'INV-01', title: 'Escalated investigation', jurisdiction: null, effectiveFrom: null, versions: [{ id: 'v2', version: 2, fileName: 'INV-01.md', sha256: 'b'.repeat(64), createdAt: '2026-11-30T10:00:00Z', approved: null, inRevision: null }, { id: 'v1', version: 1, fileName: 'INV-01.md', sha256: 'c'.repeat(64), createdAt: '2026-11-29T10:00:00Z', approved: { role: 'PM', at: '2026-11-29T11:00:00Z' }, inRevision: 1 }] }] } };
    if (path.endsWith('/setup/sections/environment')) return { status: 200, data: { section: { key: 'environment', title: 'Environment and data', kind: 'inputs', help: null, fields: [] }, declaredScale: null, environmentFamily: 'aml-uc2-env', datasets: [{ alias: 'uc2-cases', version: 2, sha256: 'd'.repeat(64), receivedAt: '2026-11-30T09:00:00Z' }], versions: [] } };
    if (path.endsWith('/setup/sections/review_policy')) return { status: 200, data: { section: { key: 'review_policy', title: 'Review policy', kind: 'constraints', help: null, fields: [{ key: 'approvalNote', type: 'long_text', label: 'Who signs', help: 'The signer.', required: true }] }, declaredScale: null, datasets: [], versions: [] } };
    return { status: 404, data: null };
  },
}));

const SETUP = {
  model: 'v2' as const,
  template: { id: 't', name: 'TEST Escalated AML Investigation', version: 1, profileId: 'test-aml-uc2-investigation', studioKey: 'AML-UC2-TEST' },
  sections: [
    { key: 'profiles', title: 'Profiles', kind: 'profile' as const, help: null, builtIn: true, done: false, summary: '0 of 1 profile confirmed', waitingFor: 'Confirm Next Bank US (TEST) (version 2).' },
    { key: 'rules', title: 'Rules', kind: 'rules' as const, help: null, builtIn: true, done: true, summary: 'Revision 1 published (12 rules)', waitingFor: null },
    { key: 'sops', title: 'SOPs', kind: 'sop' as const, help: null, builtIn: true, done: false, summary: '0 of 1 SOP approved · INV-01 is a draft', waitingFor: 'Approve INV-01.' },
    { key: 'environment', title: 'Environment and data', kind: 'inputs' as const, help: null, builtIn: true, done: false, summary: 'Not bound yet', waitingFor: 'Bind the environment and dataset versions released in Studio.' },
    { key: 'review_policy', title: 'Review policy', kind: 'constraints' as const, help: 'Who signs what (TEST).', builtIn: false, done: false, summary: 'Not filled in yet', waitingFor: 'Fill in Review policy and confirm it.' },
  ],
  taskSections: [
    { key: 'scenario', title: 'Scenario', kind: 'task' },
    { key: 'cases', title: 'Test cases', kind: 'cases' },
  ],
  templateSections: [],
  ready: false,
  waitingFor: ['Profiles: Confirm Next Bank US (TEST) (version 2).'],
};
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('E-021: the project Setup tab', () => {
  it('shows readiness and one tab per project-level section in the template’s order, each with its own screen', async () => {
    const { ProjectSetupTab } = await import('@/components/projects/setup/setup-tab');
    const m = renderToStaticMarkup(await ProjectSetupTab({ projectId: 'p1', setup: SETUP }));
    const t = text(m);
    expect(t).toContain('This project is built from TEST Escalated AML Investigation , version 1');
    expect(t).toContain('1 of 5 sections pass. Task authoring opens when all pass. Next: Profiles.');
    expect([...m.matchAll(/role="tab"[^>]*data-tab="([a-z_]+)"/g)].map((x) => x[1])).toEqual(['profiles', 'rules', 'sops', 'environment', 'review_policy']);
    // Profile kind: the form, with a confirm for the newest version.
    expect(t).toContain('Confirm version 2');
    expect(m).toContain('data-profile="next-bank-us"');
    // SOP kind: the library with the draft's approve button and the earlier approved version.
    expect(t).toContain('Approve v2');
    expect(t).toContain('v1 · approved · in revision 1');
    // Inputs kind: the binding, offering the dataset versions Studio sent.
    expect(t).toContain('Dataset versions received from Studio');
    expect(t).toContain('uc2-cases 2');
    // The environment is the template's own: shown, not typed.
    expect(t).toContain('The template’s own environment in Studio');
    expect(m).toMatch(/<input class="input mt-1 w-full font-mono" readOnly="" value="aml-uc2-env"\/>/);
    // A kind without a built-in screen: its declared fields, and the template's own help.
    expect(m).toContain('data-section-content="review_policy"');
    expect(t).toContain('Who signs *');
    expect(t).toContain('Help: Who signs what (TEST).');
    // Rules kind: the Policy page.
    expect(m).toContain('href="/projects/p1/policy"');
    expect(calls).toEqual(expect.arrayContaining(['/projects/p1/setup/profiles', '/projects/p1/setup/sops', '/projects/p1/setup/sections/environment', '/projects/p1/setup/sections/review_policy']));
    expect(calls).not.toContain('/projects/p1/setup/sections/rules');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('a profile’s working hours (needed when a target counts business hours), in the profile’s local time', async () => {
    const { ProfileForm } = await import('@/components/projects/setup/profiles-panel');
    const body = { name: 'Next Bank India (TEST)', entity: 'NB-IN', jurisdiction: 'IN', currency: 'INR', time_zone: 'Asia/Kolkata', calendar: { name: 'RBI (TEST)', weekend_days: [0], working_hours: { start: '09:30', end: '17:30' }, holidays: [] }, queues: [], internal_due_times: [], delegated_authority: [], source_hierarchy: [] };
    const m = renderToStaticMarkup(<ProfileForm projectId="p1" profileKey="next-bank-india" item={{ key: 'next-bank-india', versions: [{ version: 1, body, bodySha256: 'a'.repeat(64), createdAt: '2026-11-30T10:00:00Z', confirmed: null }] }} isNew={false} onDone={() => undefined} />);
    expect(m).toContain('data-working-hours');
    expect(m).toMatch(/aria-label="Working hours: from" value="09:30"/);
    expect(m).toMatch(/aria-label="Working hours: to" value="17:30"/);
    expect(text(m)).toContain('Needed when an acknowledgement target or due time counts business hours.');
    expect(a11yProblems(m)).toEqual([]);
  });

  it('opens on the first section not done, or the one named in the URL', async () => {
    const { ProjectSetupTab } = await import('@/components/projects/setup/setup-tab');
    const first = renderToStaticMarkup(await ProjectSetupTab({ projectId: 'p1', setup: SETUP }));
    expect(first).toMatch(/aria-selected="true"[^>]*data-tab="profiles"/);
    const named = renderToStaticMarkup(await ProjectSetupTab({ projectId: 'p1', setup: SETUP, section: 'sops' }));
    expect(named).toMatch(/aria-selected="true"[^>]*data-tab="sops"/);
  });
});
