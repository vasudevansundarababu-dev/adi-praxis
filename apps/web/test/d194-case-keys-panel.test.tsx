import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CaseKeysPanel, casesLine, loadedMessage, type CaseKeysState } from '@/components/forge/case-keys-panel';
import { a11yProblems } from './a11y';

/**
 * D-194 (owner, 2 Dec 2026: "a task is the job and the cases are the queue"): on the console's task page an Admin loads
 * the job's case keys (keys-grader.json). The panel shows a summary only, never a key's values. TEST data.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
const ID = { projectId: '00000000-0000-4000-8000-0000000000a1', taskId: '00000000-0000-4000-8000-0000000000a2' };
const LOADED: CaseKeysState = {
  applies: true,
  canLoad: true,
  keys: { fileName: 'keys-grader.json', sha256: 'ab12cd34ef56'.padEnd(64, '0'), loadedAt: '2026-12-02T23:10:00.000Z', loadedById: 'admin-test', dataset: { alias: 'uc1-us-v3', version: 1 }, count: 240, samples: 24, decisions: { route_for_filing_review: 120, recommend_closure: 120 } },
};
const panel = (s: CaseKeysState) => renderToStaticMarkup(<CaseKeysPanel {...ID} initial={s} />);

describe('D-194: the case keys panel', () => {
  it('a loaded job: the count, the samples, the dataset, the decisions and the file; the Admin may replace them', () => {
    const m = panel(LOADED);
    const t = text(m);
    expect(m).toContain('data-case-keys-loaded="240"');
    expect(t).toContain('Case keys grader-only');
    expect(t).toContain('Cases 240 cases (24 samples for the SME to judge)');
    expect(t).toContain('Dataset uc1-us-v3 version 1');
    expect(t).toContain('Decisions route for filing review: 120 · recommend closure: 120');
    expect(t).toContain('keys-grader.json (SHA-256 ab12cd34ef56…)');
    expect(t).toContain('The SME and the agent never see the keys, and they never go to Studio.');
    expect(t).toContain('Replace the keys');
    expect(m).toMatch(/<input[^>]*id="case-keys-file"[^>]*type="file"[^>]*accept="\.json,application\/json"/);
    expect(a11yProblems(m)).toEqual([]);
  });

  it('none loaded: says the task has no cases until they are; a PM (or a submitted task) gets no upload', () => {
    const t = text(panel({ applies: true, canLoad: true, keys: null }));
    expect(t).toContain('No case keys loaded yet. Until they are, this task has no cases and can’t be submitted.');
    expect(t).toContain('Load the keys');
    const pm = panel({ ...LOADED, canLoad: false });
    expect(pm).not.toContain('case-keys-file');
    expect(text(pm)).toContain('Only an Admin loads keys, before the task is submitted.');
  });

  it('a task whose template has no Cases section shows nothing', () => {
    expect(panel({ applies: false, canLoad: false, keys: null })).toBe('');
    expect(casesLine({ count: 1, samples: 0 })).toBe('1 case');
  });

  it('after a load: the count, and the fields kept beyond the contract’s, grader-only', () => {
    expect(loadedMessage({ count: 240, samples: 24 }, ['closure_reason', 'scenario'])).toBe('Loaded 240 cases (24 samples for the SME to judge). Also kept with the keys (grader-only, not sent to the RL Gym): closure_reason, scenario.');
    expect(loadedMessage({ count: 2, samples: 0 }, [])).toBe('Loaded 2 cases.');
  });

  it('cases held back for the time layer are counted apart: in the record, not in this run', () => {
    expect(casesLine({ count: 240, samples: 24, held: 10 })).toBe('240 cases (24 samples for the SME to judge); 10 held back (they need the time layer, so the RL Gym doesn’t run them yet)');
    expect(text(panel({ ...LOADED, keys: { ...LOADED.keys!, held: 10 } }))).toContain('Cases 240 cases (24 samples for the SME to judge); 10 held back (they need the time layer, so the RL Gym doesn’t run them yet)');
    expect(casesLine({ count: 3, samples: 0, held: 0 })).toBe('3 cases');
  });
});
