import Link from 'next/link';
import type { Metadata } from 'next';
import { NavBrand } from '@/components/brand';
import { ThemeToggle } from '@/components/shell-controls';
import { MainNav } from '@/components/main-nav';
import { navGroupsFor } from '@/lib/nav';

export const metadata: Metadata = { title: 'E-021 mock' };
export const dynamic = 'force-dynamic';

/**
 * E-021 UX mock (branch ux-mock-e021, never deployed): the console's own header, menu and page frame, with a fixed
 * signed-in PM and no API calls, so the mock screens look exactly like Authoring.
 */
export default function MockLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface">
      <p role="note" className="bg-warning px-4 py-1 text-center text-xs font-medium text-white dark:text-black">
        Mock for review (E-021): fixed sample data, nothing is saved. Not a working screen yet.
      </p>
      <header className="sticky top-0 z-20 bg-brand-navy text-white shadow-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-4 pt-3 pb-2">
          <Link href="/ux-mock/e021" aria-label="Authoring home">
            <NavBrand />
          </Link>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <span className="hidden text-white/70 sm:inline">Ana · Program Manager</span>
            <ThemeToggle />
          </div>
        </div>
        <MainNav groups={navGroupsFor(['PM'], false, true)} />
        <div className="h-[3px] bg-brand-gradient" aria-hidden />
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8 pb-24">{children}</main>
    </div>
  );
}
