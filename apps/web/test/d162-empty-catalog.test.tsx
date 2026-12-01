import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LibrarySetupPanel } from '@/components/policy/library-setup';
import { a11yProblems } from './a11y';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));

/**
 * D-162 (UC2–UC4 rehearsal, 1 Dec 2026): an environment's catalog may have no facts (Studio's AML TEST templates, whose
 * rules have no conditions). The Library setup panel says so once it is loaded, so the PM knows why no condition can be
 * written. Synthetic data only.
 */
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const panel = (catalog: { version: number | null; catalogId: string | null; facts?: number }) => renderToStaticMarkup(<LibrarySetupPanel projectId="p" documents={[]} catalog={catalog} exports={[]} />);
const summary = (html: string) => text(html.match(/<p[^>]*data-catalog-summary[^>]*>[\s\S]*?<\/p>/)?.[0] ?? '').trim();

describe('D-162: the Library setup panel and an environment catalog with no facts', () => {
  it('names the catalog and says its rules have no conditions; with facts, or before loading, it reads as before', () => {
    const empty = panel({ version: 1, catalogId: 'aml-test.facts', facts: 0 });
    expect(summary(empty)).toBe('Fact catalog: aml-test.facts (version 1). It has no facts, so the rules here have no conditions.');
    expect(text(empty)).not.toContain('Load the environment’s fact catalog');
    expect(a11yProblems(empty)).toEqual([]);
    expect(summary(panel({ version: 2, catalogId: 'kyc-judgment-openenv.facts', facts: 24 }))).toBe('Fact catalog: kyc-judgment-openenv.facts (version 2).');
    expect(summary(panel({ version: 1, catalogId: 'c' }))).toBe('Fact catalog: c (version 1).');
    const none = panel({ version: null, catalogId: null, facts: 0 });
    expect(summary(none)).toBe('No fact catalog yet: conditions can’t be checked.');
    expect(text(none)).toContain('Load the environment’s fact catalog');
  });
});
