import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { a11yProblems } from './a11y';

/**
 * D-121: the approved task exports (/dataset) have a search the API runs (record number, id, workflow, source hash),
 * "No matches for 'x'. Clear search", and an empty state that says what creates the first record.
 */
const calls: string[] = [];
let items: unknown[] = [];
vi.mock('@/lib/api', () => ({
  getCurrentUser: async () => ({ roles: ['ADMIN'] }),
  apiGet: async (path: string) => {
    calls.push(path);
    return { status: 200, data: { items, next: null } };
  },
}));
const text = (m: string) => m.replace(/<[^>]+>/g, ' ').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ');
const page = async (sp: Record<string, string>) => {
  const { default: DatasetPage } = await import('@/app/(console)/dataset/page');
  return renderToStaticMarkup(await DatasetPage({ searchParams: Promise.resolve(sp) }));
};
beforeEach(() => {
  calls.length = 0;
  items = [];
});

describe('D-121: approved exports search', () => {
  it('sends the search to the API and offers to clear it when nothing matches', async () => {
    const m = await page({ q: 'kyc onboarding' });
    expect(calls[0]).toContain('&q=kyc%20onboarding');
    expect(text(m)).toContain('No matches for ‘kyc onboarding’. Clear search');
    expect(m).toContain('name="q"');
    expect(a11yProblems(m)).toEqual([]);
  });
  it('says what creates the first record; shows rows when there are some', async () => {
    expect(text(await page({}))).toContain('No approved task yet. A record appears here when an Admin accepts a submitted task on Reviews.');
    items = [{ id: 'r1', seq: '7', contentHash: 'ab'.repeat(32), projectId: 'p', workflow: 'KYC', output: {}, createdAt: '2026-11-29T00:00:00Z' }];
    const m = text(await page({}));
    expect(m).toContain('KYC');
    expect(m).toContain('Showing 1 of 1 record');
  });
});
