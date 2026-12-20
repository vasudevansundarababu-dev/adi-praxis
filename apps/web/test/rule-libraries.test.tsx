import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LibraryScreen, type LibraryView } from '@/components/policy/library-screen';
import { RuleLibraries, RuleLibraryHeader, type RuleLibraryEntry } from '@/components/policy/rule-libraries';
import { navGroupsFor } from '@/lib/nav';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));

/** 20 Dec 2026 (owner): Admin → Rule libraries. Neutral fixture; no bank, template or use case. */
const entry: RuleLibraryEntry = {
  id: '00000000-0000-4000-8000-0000000000a1', name: 'Bank rules', description: 'The bank’s common rules.', scopeId: '00000000-0000-4000-8000-0000000000a1',
  movedFrom: null, createdBy: 'Pat Admin', createdAt: '2026-12-20T09:00:00Z',
  counts: { rules: 3, approved: 2, draft: 1, excluded: 0 }, lastImport: { fileLibraryId: 'bank.library', rules: 3, at: '2026-12-20T09:05:00Z' },
  published: { revision: 2, sha256: 'a'.repeat(64), rules: 2, at: '2026-12-20T09:10:00Z' }, revisions: [2, 1],
  namedBy: [{ projectId: '00000000-0000-4000-8000-0000000000b1', name: 'Project one', revision: 2, confirmed: true }],
};
const movable = [{ projectId: '00000000-0000-4000-8000-0000000000c1', projectName: 'Holding project', fileLibraryId: 'held.library', lastImportAt: '2026-12-20T08:00:00Z', counts: { rules: 4, approved: 4, draft: 0, excluded: 0 }, revision: 1 }];

describe('Admin → Rule libraries', () => {
  it('is in the Admin menu for Admins, and for PMs to read with the new flow on', () => {
    const admin = navGroupsFor(['ADMIN'], false, false).find((g) => g.key === 'admin')!;
    expect(admin.items.map((i) => i.href)).toContain('/rule-libraries');
    expect(navGroupsFor(['PM'], false, true).find((g) => g.key === 'admin')?.items.map((i) => i.href)).toContain('/rule-libraries');
  });
  it('lists each library with its counts, last import, published revision and the projects naming it', () => {
    const html = renderToStaticMarkup(<RuleLibraries libraries={[entry]} movable={movable} isAdmin />);
    for (const t of ['Bank rules', 'The bank’s common rules.', 'Revision 2', 'Project one', 'Create a library', "Move a project&#x27;s library here", 'Holding project']) expect(html).toContain(t);
  });
  it('lets only the Admin create or move; a PM reads', () => {
    const html = renderToStaticMarkup(<RuleLibraries libraries={[entry]} movable={[]} isAdmin={false} />);
    expect(html).not.toContain('Create a library');
    expect(html).toContain('You can read them here');
  });
  it('the library page says where it came from and who names it', () => {
    const moved = renderToStaticMarkup(<RuleLibraryHeader library={{ ...entry, movedFrom: { projectId: movable[0]!.projectId, name: 'Holding project' } }} />);
    expect(moved).toContain('Moved from the project Holding project by Pat Admin');
    expect(moved).toContain('revision 2, confirmed');
  });
  it('the library screen acts on the library record, not a project', () => {
    const lib: LibraryView = { rules: [], counts: { rules: 0, approved: 0, draft: 0, excluded: 0, graded: 0 }, imports: [], latestExport: null };
    const html = renderToStaticMarkup(<LibraryScreen projectId="" libraryId={entry.id} view={lib} isAdmin />);
    expect(html).toContain('Import a library file');
    const src = readFileSync(new URL('../components/policy/library-screen.tsx', import.meta.url), 'utf8');
    expect(src).toContain('/rule-libraries/${libraryId}/imports');
    expect(src).toContain('/rule-libraries/${libraryId}/exclusions');
  });
  it('uses only standard screen-parts widgets and names no template, bank or use case', () => {
    for (const f of ['../components/policy/rule-libraries.tsx', '../app/(console)/rule-libraries/page.tsx', '../app/(console)/rule-libraries/[id]/page.tsx']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src).not.toMatch(/\bK[1-4]\b|\bUC[1-4]\b|kyc-k|aml-uc|nb-us/i);
      expect(src).not.toMatch(/<select|<input|<textarea|<button/);
    }
  });
});
