import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { originLabel } from '@/components/policy/origin-logic';
import { DesignImport, DesignImportReview } from '@/components/projects/setup/design-import';
import { afterImport, importAction, initialTicks, MAX_DESIGN_FILE_BYTES, partBlocked, partsInWords, readDesignFile, type DesignImportPart, type DesignImportPlan } from '@/components/projects/setup/design-import-logic';
import { a11yProblems } from './a11y';

/**
 * E-030 "Import from design" on the Setup tab (the owner's "both, start with B", 2 Dec 2026): the review per part, what
 * the PM can tick, and "From design run …" on what an import saved. Synthetic TEST values only.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }), useSearchParams: () => new URLSearchParams() }));
const RUN = 'uc1-design-20261201-1743';
const PROFILE = { name: 'NB US, N.A. (TEST)', entity: 'NB-US', jurisdiction: 'US', currency: 'USD', time_zone: 'America/New_York', calendar: { name: 'NB-US calendar', weekend_days: [0, 6], working_hours: { start: '09:00', end: '17:00' }, holidays: [] }, queues: [], internal_due_times: [], delegated_authority: [], source_hierarchy: [] };
vi.mock('@/lib/api', () => ({
  apiGet: async (path: string) => {
    if (path.endsWith('/setup/profiles')) return { status: 200, data: { items: [{ key: 'nb-us', versions: [{ version: 1, bodySha256: 'a'.repeat(64), createdAt: '2026-12-02T10:00:00Z', confirmed: null, fromDesignRun: RUN, body: PROFILE }] }] } };
    if (path.endsWith('/setup/sops')) return { status: 200, data: { latestRevision: null, items: [], textNeeded: [{ sopId: 'SOP-L1-TRIAGE', title: 'Level 1 alert triage (steps 1–7)', kind: 'Primary', version: 'pilot v0.1', steps: 7, designRun: RUN }, { sopId: 'ESC-02', title: 'Level 2 escalation', kind: 'Conditional', version: 'pilot v0.1', steps: null, designRun: RUN }] } };
    if (path.endsWith('/setup/sections/escalation'))
      return {
        status: 200,
        data: {
          section: { key: 'escalation', title: 'Escalation matrix', kind: 'table', help: null, fields: [{ key: 'code', type: 'text', label: 'Code (e.g. ESC-02)', required: true }, { key: 'trigger', type: 'text', label: 'Trigger' }] },
          declaredScale: null,
          datasets: [],
          versions: [{ version: 1, content: { rows: [{ code: 'ESC-03', trigger: 'Authenticated referral (TEST)' }] }, contentSha256: 'c'.repeat(64), createdAt: '2026-12-02T10:00:00Z', confirmed: null, problems: [], fromDesignRun: RUN }],
        },
      };
    if (path.endsWith('/setup/design-imports')) return { status: 200, data: { items: [{ id: 'i1', designRun: RUN, bank: null, fileSha256: 'f'.repeat(64), createdAt: '2026-12-02T10:00:00Z', summary: { parts: ['profile', 'rules', 'sops', 'tables'] } }] } };
    return { status: 404, data: null };
  },
}));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => `${m[1]}${/disabled=""/.test(m[0]) ? ' (disabled)' : ''}`);
const checkboxes = (html: string) => [...html.matchAll(/data-design-part="([a-z]+)"[\s\S]*?<input type="checkbox"([^>]*)\/>/g)].map((m) => `${m[1]}${/checked=""/.test(m[2]!) ? ' ticked' : ''}${/disabled=""/.test(m[2]!) ? ' (disabled)' : ''}`);

const part = (p: Partial<DesignImportPart> & Pick<DesignImportPart, 'part' | 'title'>): DesignImportPart => ({ sections: [], willChange: false, suggested: false, changes: [], keeps: [], notes: [], problems: [], ...p });
const PLAN: DesignImportPlan = {
  designRun: RUN,
  bank: null,
  banks: [],
  fileSha256: 'f'.repeat(64),
  parts: [
    part({ part: 'profile', title: 'Bank profile', willChange: true, suggested: true, changes: ['Adds the bank profile NB US, N.A. (TEST) (NB-US) as nb-us, version 1.', 'You confirm it on the Bank profile tab.'], notes: ['Holidays: the design says “11 in 2026” but lists no dates; add them on the bank profile.'] }),
    part({ part: 'regulations', title: 'Regulations', willChange: true, suggested: false, changes: ['Adds 1 regulation by reference: US-FFIEC (FFIEC manual (TEST)).'], notes: ['Version 1 is confirmed; tasks keep using it until you confirm the new version.'] }),
    part({ part: 'rules', title: 'Bank rules', willChange: true, suggested: true, changes: ['Adds 3 rules, not ticked: PIL-TRG-US-01, PIL-CLS-01, PIL-EVD-01. Each keeps its id exactly as the design gives it.'], keeps: [] }),
    part({ part: 'sops', title: 'SOPs', willChange: false, keeps: ['SOP-L1-TRIAGE: already in the SOP library.'] }),
    part({ part: 'tables', title: 'Escalation matrix', willChange: false, problems: ['Escalation matrix: row 2: Code (e.g. ESC-02) is required'] }),
    part({ part: 'data', title: 'Environment and data', keeps: ['Environment and data stays as it is: it is bound only to versions Studio has released.'], notes: ['The environment has no released version yet (the design says “(released after Environment Studio)”).'] }),
  ],
};

describe('E-030: Import from design (the review)', () => {
  it('reads the chosen file: JSON only, up to 2 MB, and a bundle’s banks', () => {
    expect(readDesignFile('{"design_run":"r","values":{}}', 40)).toEqual({ ok: true, file: { design_run: 'r', values: {} }, banks: [] });
    expect(readDesignFile(JSON.stringify({ setup_values: { 'NB-US': {}, 'NB-IN': {} } }), 60)).toMatchObject({ ok: true, banks: ['NB-US', 'NB-IN'] });
    expect(readDesignFile('not json', 8)).toEqual({ ok: false, error: 'This file isn’t JSON. Choose the setup values file (…-setup-values.json) or the design bundle (bundle.json).' });
    expect(readDesignFile('{}', MAX_DESIGN_FILE_BYTES + 1)).toMatchObject({ ok: false, error: expect.stringContaining('larger than 2 MB') });
  });

  it('ticks what the review suggests; a part with problems or nothing to add can’t be ticked, and says why', () => {
    expect(initialTicks(PLAN.parts)).toEqual(['profile', 'rules']);
    expect(partBlocked(PLAN.parts[0]!)).toBeNull();
    expect(partBlocked(PLAN.parts[3]!)).toBe('Nothing to import from this part; the lines below say why.');
    expect(partBlocked(PLAN.parts[4]!)).toBe('Can’t be imported until the problems below are fixed in the design file.');
    expect(importAction(PLAN, ['profile', 'rules'])).toEqual({ label: 'Import 2 parts', count: 2, disabledReason: null });
    // A blocked part never counts, even if it was ticked before.
    expect(importAction(PLAN, ['tables', 'profile'])).toMatchObject({ label: 'Import 1 part', count: 1 });
    expect(importAction(PLAN, [])).toEqual({ label: 'Import', count: 0, disabledReason: 'Tick at least one part to import.' });
    expect(importAction({ ...PLAN, parts: PLAN.parts.slice(3) }, [])).toMatchObject({ disabledReason: 'Nothing in this file can be imported into this project.' });
    expect(afterImport(PLAN, ['profile', 'rules'])).toEqual(['Bank profile: check the new version, then confirm it.', 'Bank rules: on the Policy page, choose each rule’s kind, review and tick it, then publish a library revision.']);
    expect(partsInWords(['profile', 'rules', 'tables'])).toBe('bank profile, bank rules, tables');
  });

  it('shows each part with what it adds, keeps and leaves out, and the import button says what is missing', () => {
    const m = renderToStaticMarkup(<DesignImportReview plan={PLAN} ticked={initialTicks(PLAN.parts)} busy={false} onToggle={() => undefined} onImport={() => undefined} onCancel={() => undefined} />);
    const t = text(m);
    expect(checkboxes(m)).toEqual(['profile ticked', 'regulations', 'rules ticked', 'sops (disabled)', 'tables (disabled)', 'data (disabled)']);
    expect(t).toContain(`Design run ${RUN} . Tick the parts to import. What the project already holds stays as it is, and nothing is confirmed, ticked or published for you.`);
    expect(t).toContain('Adds the bank profile NB US, N.A. (TEST) (NB-US) as nb-us, version 1.');
    expect(t).toContain('Notes Holidays: the design says “11 in 2026” but lists no dates; add them on the bank profile.');
    expect(t).toContain('Already in the project, kept as it is SOP-L1-TRIAGE: already in the SOP library.');
    expect(t).toContain('Problems Escalation matrix: row 2: Code (e.g. ESC-02) is required');
    expect(buttons(m)).toEqual(['Import 2 parts', 'Cancel']);
    const none = renderToStaticMarkup(<DesignImportReview plan={PLAN} ticked={[]} busy={false} onToggle={() => undefined} onImport={() => undefined} onCancel={() => undefined} />);
    expect(buttons(none)).toEqual(['Import (disabled)', 'Cancel']);
    expect(text(none)).toContain('Tick at least one part to import.');
    expect(none).toContain('aria-describedby="design-import-why"');
    expect(a11yProblems(m)).toEqual([]);
    expect(a11yProblems(none)).toEqual([]);
  });

  it('before a file is chosen: the card says what it fills and lists earlier imports', () => {
    const m = renderToStaticMarkup(<DesignImport projectId="p1" history={[{ id: 'i1', designRun: RUN, bank: 'NB-US', fileSha256: 'f'.repeat(64), createdAt: '2026-12-02T10:00:00Z', summary: { parts: ['profile', 'rules'] } }]} />);
    const t = text(m);
    expect(t).toContain('Import from design');
    expect(t).toContain('Choose the setup values file (…-setup-values.json) or the design bundle (bundle.json).');
    expect(m).toContain('accept=".json,application/json"');
    expect(t).toContain(`Earlier imports (1) 2026-12-02 10:00 · design run ${RUN} (NB-US) · bank profile, bank rules`);
    expect(a11yProblems(m)).toEqual([]);
  });
});

describe('E-030: what an import saved says which design run it came from', () => {
  it('the Setup tab: the import card, “From design run” on the profile and the table, and SOPs whose text is needed', async () => {
    const { ProjectSetupTab } = await import('@/components/projects/setup/setup-tab');
    const setup = {
      model: 'v2' as const,
      template: { id: 't', name: 'TEST UC1 alert triage', version: 1, profileId: 'test-aml-uc1', studioKey: 'AML-UC1-TEST' },
      sections: [
        { key: 'bank', title: 'Bank profile', kind: 'profile' as const, help: null, builtIn: true, done: false, summary: '0 of 1 profile confirmed', waitingFor: 'Confirm NB US, N.A. (TEST) (version 1).' },
        { key: 'sops', title: 'SOPs', kind: 'sop' as const, help: null, builtIn: true, done: false, summary: 'No SOP yet', waitingFor: 'Upload the bank’s SOPs and approve them.' },
        { key: 'escalation', title: 'Escalation matrix', kind: 'table' as const, help: null, builtIn: false, done: false, summary: 'Version 1 is not confirmed', waitingFor: 'Confirm version 1.' },
      ],
      taskSections: [{ key: 'scenario', title: 'Scenario', kind: 'task' }],
      templateSections: [],
      ready: false,
      waitingFor: ['Bank profile: Confirm NB US, N.A. (TEST) (version 1).'],
    };
    const m = renderToStaticMarkup(await ProjectSetupTab({ projectId: 'p1', setup }));
    const t = text(m);
    expect(m).toContain('data-design-import');
    expect(t).toContain(`Earlier imports (1) 2026-12-02 10:00 · design run ${RUN} · bank profile, bank rules, SOPs, tables`);
    // The profile and the table: the version came from the design, and still waits to be confirmed.
    expect(t).toContain(`Version 1 not confirmed From design run ${RUN}`);
    expect(t).toContain(`From design run ${RUN} Version 1 was imported from the design. Check it, then confirm it.`);
    // SOPs the design lists by id and title: their text is needed; "Add its text" fills the upload's id and title.
    expect(t).toContain('0 SOPs · 0 approved · 2 text needed');
    expect(m).toContain('data-sop-text-needed="SOP-L1-TRIAGE"');
    expect(t).toContain(`SOP-L1-TRIAGE Level 1 alert triage (steps 1–7) From design run ${RUN} · Primary · 7 steps — Text needed Not yet Add its text`);
    expect(t).toContain(`ESC-02 Level 2 escalation From design run ${RUN} · Conditional — Text needed`);
    expect(a11yProblems(m)).toEqual([]);
  });

  it('a rule version imported from the design says its run; other origins keep their words', () => {
    const labels = { extraction: 'Extracted', manual: 'Added by hand' };
    expect(originLabel(`design:${RUN}`, labels)).toBe(`From design run ${RUN}`);
    expect(originLabel('extraction:vertex/gemini-2.5-pro', labels)).toBe('Extracted');
    expect(originLabel('manual', labels)).toBe('Added by hand');
    expect(originLabel('library_copy', labels)).toBe('library_copy');
    expect(originLabel(null, labels)).toBe('—');
  });
});
