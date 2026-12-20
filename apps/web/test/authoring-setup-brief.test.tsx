import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { applyKept, V4SetupBrief, type SetupBriefView } from '@/components/projects/setup/v4-setup-brief';
import { LibraryScreen, publishedWords, said, type LibraryView } from '@/components/policy/library-screen';
import { ToolRequestsPanel } from '@/components/projects/tool-requests';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

/** 20 Dec 2026: the new Project Setup, the library screen and the tool requests panel (neutral fixture, no use case). */
const view: SetupBriefView = {
  model: 'setup-brief',
  shape: {
    template: { key: 'neutral-procedure', version: 2 },
    steps: [{ name: 'Confirm the requester', goal: 'Whether the requester is the party the record names', labels: ['Value: limit amount (number)'] }, { name: 'Decide', goal: 'The decision on the request', labels: [] }],
    caseKinds: [{ name: 'standard request', documents: ['request form'], labels: [] }],
    documentLabels: ['Document: standard operating procedure'], routingLabels: ['Queue: handoff queue'], needsQueues: true, needsRoles: false, decisions: ['approve'], reviews: [],
  },
  revision: 1,
  content: { documents: [{ id: 'doc-00000001', name: 'procedure.txt', kind: 'sop', note: '', sections: [{ number: '1', text: 'Confirm the requester first.' }] }], library: null, steps: {}, routing: { queues: [], roles: [], timeZone: '' }, accepted: [] },
  confirmed: null,
  checks: [{ ok: true, text: 'A procedure (SOP) is uploaded', tab: 'documents' }, { ok: false, text: 'A rule library is named', tab: 'library' }],
  libraries: [{ projectId: '00000000-0000-4000-8000-000000000001', projectName: 'Library', libraryId: 'bank.library', rules: 3, approved: 2, draft: 1, excluded: 0, revision: null }],
  documentKinds: [{ value: 'sop', label: 'Procedure (SOP)' }, { value: 'other', label: 'Other' }],
  proposal: null,
};

describe('new Project Setup', () => {
  it('has the six tabs in order, the template goal locked, and no rule association', () => {
    const html = renderToStaticMarkup(<V4SetupBrief id="p" view={view} isAdmin />);
    expect([...html.matchAll(/data-tab="([a-z]+)"/g)].map((m) => m[1])).toEqual(['documents', 'library', 'steps', 'routing', 'accepted', 'confirm']);
    for (const t of ['Bank documents', 'Rule library', 'Steps', 'Routing and people', 'Accepted documents', 'Review and confirm']) expect(html).toContain(t);
    expect(html).toContain('Propose from the documents');
    expect(html).toContain('procedure.txt');
    expect(html).not.toMatch(/Associate/);
  });
  it('keeps judged proposals into the Setup: SOP sections, values, queues and time zone', () => {
    const out = applyKept(view.content, [
      { id: 'p1', target: 'step.sop', step: 'Decide', label: 'SOP: 1', value: '1', source: { document: 'doc-00000001', section: '1', quote: 'x' } },
      { id: 'p2', target: 'step.values', step: 'Decide', label: 'v', value: { name: 'Limit', value: '30', unit: 'days', source: 'SOP 1' }, source: { document: 'doc-00000001', section: '1', quote: 'x' } },
      { id: 'p3', target: 'routing.queues', label: 'q', value: { name: 'Q-1', usedFor: '', acknowledgement: '30 minutes', source: 'SOP 1' }, source: { document: 'doc-00000001', section: '1', quote: 'x' } },
      { id: 'p4', target: 'routing.timeZone', label: 'tz', value: 'America/New_York', source: { document: 'doc-00000001', section: '1', quote: 'x' } },
    ]);
    expect(out.steps.Decide).toMatchObject({ sop: [{ document: 'doc-00000001', section: '1' }], values: [{ name: 'Limit', value: '30' }] });
    expect(out.routing).toMatchObject({ queues: [{ name: 'Q-1' }], timeZone: 'America/New_York' });
    expect(view.content.steps).toEqual({});
  });
  it('uses only standard screen-parts widgets and names no template, bank or use case', () => {
    for (const f of ['../components/projects/setup/v4-setup-brief.tsx', '../components/policy/library-screen.tsx', '../components/projects/tool-requests.tsx']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src).not.toMatch(/\bK[1-4]\b|\bUC[1-4]\b|kyc-k|aml-uc|nb-us/i);
      expect(src).not.toMatch(/<select|<input|<textarea|<button/);
    }
  });
});

describe('send back from the RL Gym and re-open (owner, 20 Dec)', () => {
  const sendBack = { id: '00000000-0000-4000-8000-0000000000aa', sendBackId: 'sb-1', requestedBy: 'Rina Admin', role: 'rl_admin', reason: 'Step 2 needs a third finding value.', items: [{ stepKey: '2', stepName: 'Decide', part: 'finding_values', note: 'Add insufficient' }], status: 'OPEN', addressedRevision: null, at: '2026-12-20T10:00:00Z' };
  const confirmed = { ...view, confirmed: { revision: 1, by: 'Pat Admin', at: '2026-12-20T09:00:00Z' }, sendBacks: [sendBack] } as unknown as SetupBriefView;
  it('shows the open send-back with its items in words, and the re-open button on a confirmed Setup', () => {
    const html = renderToStaticMarkup(<V4SetupBrief id="p" view={confirmed} isAdmin />);
    expect(html).toContain('Sent back by the RL Gym: Rina Admin (RL Admin)');
    expect(html).toContain('Step 2 · Decide: finding values · Add insufficient');
    expect(html).toContain('Re-open Setup to correct it');
    expect(html).not.toContain('finding_values');
  });
  it('shows the re-opened reason and the confirm-again button', () => {
    const reopened = { ...view, revision: 2, confirmed: null, reopened: { reason: 'Answering the RL Gym', by: 'Pat Admin', at: '2026-12-20T11:00:00Z', sendBacks: [sendBack.id], fromRevision: 1, lastConfirmedRevision: 1 }, sendBacks: [sendBack] } as unknown as SetupBriefView;
    const html = renderToStaticMarkup(<V4SetupBrief id="p" view={reopened} isAdmin />);
    expect(html).toContain('Setup is re-opened for correction (from revision 1).');
    expect(html).toContain('Answering the RL Gym');
  });
});

describe('library screen and tool requests', () => {
  const lib: LibraryView = {
    rules: [{ id: 'r1', versionId: 'v1', ruleKey: 'R-ONE', title: 'One', text: 'Must do one.', version: 2, versions: 2, state: 'DRAFT', drafts: 2, contentHash: 'h', kind: 'policy', process: 'account_opening', condition: null,
      requirementCheck: { kind: 'case', met: { fact: 'age_days', op: 'lte', value: 60 } }, source: { document: 'Doc', quote: 'one', locator: null } }],
    counts: { rules: 1, approved: 0, draft: 1, excluded: 0, graded: 1 }, imports: [], latestExport: null,
  };
  it('shows drafts and lets only the Admin import, approve and publish', () => {
    const admin = renderToStaticMarkup(<LibraryScreen projectId="p" view={lib} isAdmin />);
    expect(admin).toContain('Approve all 1 draft rules');
    expect(admin).toContain('Import a library file');
    expect(admin).toContain('Not published');
    const pm = renderToStaticMarkup(<LibraryScreen projectId="p" view={lib} isAdmin={false} />);
    expect(pm).not.toContain('Approve all');
    expect(said({ all: [{ fact: 'age_days', op: 'lte', value: 60 }, { any: [{ fact: 'a', op: 'eq', value: true }, { fact: 'b', op: 'in', value: ['x', 'y'] }] }] })).toBe('age days ≤ 60 AND (a = true OR b is one of x, y)');
  });
  it('shows each fact map with its case kinds and hash, and which map each project naming the library gets (20 Dec)', () => {
    const none = renderToStaticMarkup(<LibraryScreen projectId="p" view={lib} isAdmin />);
    expect(none).toContain('No fact map yet.');
    expect(none).toContain('Import a fact map');
    const sha = 'a'.repeat(64);
    const maps = [
      { version: 2, sha256: 'c'.repeat(64), facts: 141, notMapped: 0, caseKinds: ['review'], model: 'model-b@5', at: '2026-12-20T10:00:00Z', published: false },
      { version: 1, sha256: sha, facts: 227, notMapped: 5, caseKinds: ['joint', 'single'], model: 'model-a@4', at: '2026-12-20T10:00:00Z', published: true },
    ];
    const uses = [
      { projectId: 'p1', projectName: 'Project one', template: 'tpl-a · version 2', caseKinds: ['joint', 'single'], mapVersion: 1, notice: null },
      { projectId: 'p2', projectName: 'Project two', template: 'tpl-b · version 2', caseKinds: ['review'], mapVersion: null, notice: 'No fact map for the case kinds review in library revision 4. The export goes without a fact map, and the RL Gym shows the facts as unmapped.' },
    ];
    const html = renderToStaticMarkup(<LibraryScreen projectId="p" view={{ ...lib, factMaps: maps, factMapUses: uses, latestExport: { revision: 4, exportId: 'x', sha256: 'b', rules: 1, at: '2026-12-20T09:00:00Z' } }} isAdmin={false} />);
    expect(html).toContain('2 fact maps, one per set of case kinds.');
    expect(html).toContain('Version 1 · case kinds joint, single · 227 facts mapped, 5 listed as not mapped · case model model-a@4');
    expect(html).toContain(`SHA-256 ${sha}`);
    expect(html).toContain('Published with revision 4.');
    expect(html).toContain('Not published yet: publish the library, and the next revision carries it.');
    expect(html).toContain('Project one (tpl-a · version 2): the export takes fact map version 1, which serves its case kinds joint, single.');
    expect(html).toContain('Project two (tpl-b · version 2): No fact map for the case kinds review in library revision 4.');
    expect(html).not.toContain('Import a fact map');
  });
  it('says what Publish did, and how many superseded-version warnings it listed (owner, 20 Dec)', () => {
    expect(publishedWords(2, false, 0)).toBe('Published revision 2.');
    expect(publishedWords(2, false, 7)).toBe('Published revision 2. 7 warnings: a value the fact catalog doesn\'t list, in a version a later approved version supersedes. Those versions ship as they were approved; the latest version of each rule is checked in full.');
    expect(publishedWords(2, true, 1)).toMatch(/^Nothing changed: revision 2 is still the published one\. 1 warning:/);
  });
  it('shows which rules are critical, and how many (owner, 20 Dec)', () => {
    const crit: LibraryView = { ...lib, rules: [{ ...lib.rules[0]!, requirementCheck: { ...lib.rules[0]!.requirementCheck!, critical: true } }], counts: { ...lib.counts, critical: 1 } };
    const html = renderToStaticMarkup(<LibraryScreen projectId="p" view={crit} isAdmin />);
    expect(html).toContain('1 critical');
    expect(html).toMatch(/Case requirement · critical|· critical/);
  });
  it('a pending tool request offers Approve and send, or Decline', () => {
    const html = renderToStaticMarkup(<ToolRequestsPanel projectId="p" state={{ studioConnected: true, requests: [{ id: 't', taskId: 'k', need: 'Read a letter image', environment: null, status: 'PENDING', requestedBy: 'SME', decidedBy: null, decidedAt: null, declineReason: null, push: null, at: new Date(0).toISOString() }] }} />);
    expect(html).toContain('Approve and send to Studio');
    expect(html).toContain('Decline');
  });
});

import { plainWords } from '@praxis/shared';
import { authoringSections } from '@/components/forge/v4-task-review';

describe('codes read as words', () => {
  it('turns a code-like template value into words and keeps text that already reads as words', () => {
    expect(plainWords('scope-confirmed')).toBe('Scope confirmed');
    expect(plainWords('enhanced-review')).toBe('Enhanced review');
    expect(plainWords('retry_once_could_not_complete')).toBe('Retry once could not complete');
    expect(plainWords('Verify availability of decisive evidence')).toBe('Verify availability of decisive evidence');
  });
  it('the review page shows labels, not stored codes', () => {
    const sections = authoringSections({ inputs: { failure: 'retry_once_could_not_complete', environment: 'env-1' }, assignment: { caseKinds: ['enhanced-review'] }, output: { items_to_ask: true }, situations: [{ facts: [{ fact: 'risk_tier', value: 'high' }], cases: 2 }] },
      { failure: { retry_once_could_not_complete: 'Retry once; then could not complete' }, output: { items_to_ask: 'Items to ask for' }, who: {}, environments: { 'env-1': 'fixture-env · version 2' }, facts: { risk_tier: 'Risk tier' }, caseKinds: { 'enhanced-review': 'Enhanced review' } });
    const html = renderToStaticMarkup(<div>{sections.flatMap((x) => x.items.map((i, n) => <div key={`${x.heading}${n}`}>{i.value}</div>))}</div>);
    for (const words of ['Retry once; then could not complete', 'fixture-env · version 2', 'Enhanced review', 'Items to ask for', 'Risk tier = high']) expect(html).toContain(words);
    for (const code of ['retry_once', 'env-1', 'enhanced-review', 'items_to_ask', 'risk_tier']) expect(html).not.toContain(code);
  });
});
