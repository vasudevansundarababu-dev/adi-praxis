import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LibraryScreen, type LibraryView } from '@/components/policy/library-screen';
import { readRuleChange, ruleChangeReply } from '@/components/policy/rule-change-logic';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

/** Owner decision #113 (2 Jan 2027): any change to a published rule is published once, on the library screen. Neutral fixture. */
const file = {
  schema: 'adi.rule-correction.draft', marked: 'Rule change', library_id: 'fixture.library', owner_words: null,
  rules: [
    { rule_id: 'R-FIXTURE', supersedes: 1, version: { version: 2, supersedes: 1, change: { kind: 'tightens', summary: 'Threshold 60 to 10 days.' }, effective: { mode: 'from_date', from: '2026-01-01' } } },
    { rule_id: 'R-OTHER', supersedes: 3, version: { version: 4, supersedes: 3, change: { kind: 'clarifies', summary: 'In force earlier.' } } },
  ],
  evidence: { rlgym_head: 'a'.repeat(40), bank_cases: 12, files: ['b'.repeat(64)], rules: {} },
  changed_results: { 'R-FIXTURE': { tried: 12, applied_before: 12, applied_now: 12, cases: [{ case: 'c1', before: 'satisfied', after: 'not_satisfied' }] } },
  sha256: 'c'.repeat(64),
};
const view: LibraryView = {
  rules: [], counts: { rules: 2, approved: 2, draft: 0, excluded: 0, graded: 2 }, imports: [],
  latestExport: { revision: 3, exportId: 'plx-1', sha256: 'd'.repeat(64), rules: 2, at: '2027-01-01T00:00:00Z' },
};

describe('publish a rule change (decision #113)', () => {
  it('reads the notebook file: each rule, its versions, how it changes, its date and the results that change', () => {
    const read = readRuleChange(JSON.stringify(file));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.file.sha256).toBe('c'.repeat(64));
    expect(read.file.lines).toEqual([
      { rule: 'R-FIXTURE', from: 1, to: 2, kind: 'tightens', summary: 'Threshold 60 to 10 days.', effectiveFrom: '2026-01-01', resultsChange: 1 },
      { rule: 'R-OTHER', from: 3, to: 4, kind: 'clarifies', summary: 'In force earlier.', effectiveFrom: null, resultsChange: 0 },
    ]);
    expect(read.file.text).toBe(JSON.stringify(file));
  });
  it('refuses, in words, a file that is not a rule change file, before anything is sent', () => {
    expect(readRuleChange('not json')).toMatchObject({ ok: false, reason: expect.stringMatching(/not JSON/) });
    expect(readRuleChange(JSON.stringify({ schema: 'other' }))).toMatchObject({ ok: false, reason: expect.stringMatching(/not a Rule notebook/) });
    expect(readRuleChange(JSON.stringify({ ...file, sha256: undefined }))).toMatchObject({ ok: false, reason: expect.stringMatching(/SHA-256/) });
  });
  it('says what happened: published with the new suite versions, refused with the reason, or pending', () => {
    const published = ruleChangeReply(201, { state: 'published', library_revision: 4, rules: [{ rule: 'R-FIXTURE', version: 2 }],
      rlgym: { suite_versions: [{ version: 7, answer_key_changes: { 'R-FIXTURE': { cases: [{ case: 'c1' }, { case: 'c2' }] } } }] } });
    expect(published).toEqual({ ok: true, words: 'Published 1 rule change as library revision 4 (R-FIXTURE version 2). No task, approval or export changes.',
      lines: ['RL Gym suite version 7: answer key recomputed, 2 case results changed.'] });
    expect(ruleChangeReply(422, { state: 'refused', reason: 'R-NEW is a new rule. A new rule the agent must follow goes through the task.' }).words)
      .toBe('Refused: R-NEW is a new rule. A new rule the agent must follow goes through the task. Nothing changed.');
    expect(ruleChangeReply(503, { state: 'pending' }).words).toMatch(/Press Publish again/);
  });
  it('shows the Admin the Publish a rule change button on a published library, and only standard widgets', () => {
    expect(renderToStaticMarkup(<LibraryScreen projectId="p" view={view} isAdmin />)).toContain('Publish a rule change');
    expect(renderToStaticMarkup(<LibraryScreen projectId="p" view={view} isAdmin={false} />)).not.toContain('Publish a rule change');
    for (const f of ['../components/policy/library-screen.tsx', '../components/policy/rule-change-logic.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src).not.toMatch(/<select|<input|<textarea|<button/);
      expect(src).not.toMatch(/authorization|bearer/i);
    }
  });
});
