import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { QuickFixes } from '@/components/policy/quick-fixes';
import { approveBlockers } from '@/components/policy/simple-review-logic';

/**
 * Owner, 27 Nov 2026 (R-ACCENT-AND-TRANSLITERATION-ACCEPTANCE): "To fix (1)" but "nothing is showing". Every item the
 * "To fix" box counts is shown with its words and a control; a message that doesn't block (a missing quote: your
 * approval backs it) is neither counted nor shown; whatever still blocks shows up somewhere on the screen.
 */
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));

const BODY = { title: 't', requirement: 'r', requirementType: 'obligation', applicability: { universal: false, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: null }, exceptions: { kind: 'none', items: [] }, effective: { from: null, to: null, conditionText: null }, condition: null, library: {} };
const rule = (over: Record<string, unknown>) => ({ ruleId: 'r1', versionId: 'v1', ruleKey: 'R-X', state: 'DRAFT', contentHash: 'h', citations: [{ id: 'c1', fieldPath: 'requirement', role: 'supports', quote: 'rules.9.requirement', resolution: 'QUOTE_MISMATCH', documentVersionId: 'dv', locator: {}, document: 'Doc' }], body: BODY, queueFlags: [], definitionProblems: [], evidenceProblems: [], ...over }) as never;
const CASES: Record<string, Record<string, unknown>> = {
  'stored quote not found': { evidenceProblems: ['Quote 1 (“rules.9.requirement”) isn\'t in the document word for word: remove it.'], queueFlags: [{ code: 'not_ready', message: 'Quote 1 (“rules.9.requirement”) isn\'t in the document word for word: remove it.' }] },
  'type unknown': { definitionProblems: ['Choose whether this is an obligation, prohibition, permission or definition.'], queueFlags: [{ code: 'not_ready', message: 'Choose whether this is an obligation, prohibition, permission or definition.' }] },
  'applies nowhere': { definitionProblems: ['Define where the rule applies, or mark it as applying everywhere.'], queueFlags: [{ code: 'not_ready', message: 'Define where the rule applies, or mark it as applying everywhere.' }] },
  'no date': { definitionProblems: ['Set the effective scope (a date, or "always" in the condition).'], queueFlags: [{ code: 'no_effective_date', message: 'No date the rule is in force from: set it on the rule or on its document.' }] },
  library: { queueFlags: [{ code: 'library_incomplete', message: 'Missing for the policy library: kind, issuer, jurisdiction, subject, scope.' }] },
  'no condition': { queueFlags: [{ code: 'condition_not_set', message: 'Set when the rule applies (a condition), or that it always applies within its process.' }] },
  'condition invalid': { queueFlags: [{ code: 'condition_invalid', message: 'Unknown fact "xyz".' }] },
  'how it changes': { queueFlags: [{ code: 'change_missing', message: 'This is a new version of an approved rule: say how it changes the version before it.' }] },
};

const items = (html: string) => [...html.matchAll(/<li[^>]*data-quick-fix="[^"]*"[^>]*>(.*?)<\/li>/gs)].map((m) => m[1]!);

describe('"To fix" shows every item it counts', () => {
  for (const [name, over] of Object.entries(CASES)) {
    it(`${name}: counted = shown, each with words and a control`, () => {
      const html = renderToStaticMarkup(<QuickFixes projectId="p" rule={rule(over)} />);
      const n = Number(/To fix \((\d+)\)/.exec(html)?.[1] ?? 0);
      const shown = items(html);
      expect(n, name).toBeGreaterThan(0);
      expect(shown.length, name).toBe(n);
      for (const li of shown) {
        expect(li.replace(/<[^>]+>/g, '').trim().length, name).toBeGreaterThan(3);
        expect(li, name).toMatch(/<(button|select|input)\b/);
      }
      expect(html).not.toMatch(/full rule page|Fix the words/);
    });
  }
  it('R-ACCENT case: only a missing quote for "when it applies" → nothing counted, nothing blocks', () => {
    const over = { citations: [], evidenceProblems: ['Link the applicability condition to a source quote.'], queueFlags: [{ code: 'not_ready', message: 'Link the applicability condition to a source quote.' }] };
    expect(renderToStaticMarkup(<QuickFixes projectId="p" rule={rule(over)} />)).toBe('');
    expect(approveBlockers(rule(over))).toEqual([]);
  });
});
