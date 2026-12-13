import { roleLabel } from '@praxis/shared';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { NavBrand } from '@/components/brand';
import { SignOutButton, ThemeToggle } from '@/components/shell-controls';
import { apiGet, getCurrentUser, newFlowOn } from '@/lib/api';
import { InboxBell, type InboxItem } from '@/components/inbox-bell';
import { MainNav } from '@/components/main-nav';
import { SupportBot } from '@/components/support/support-bot';
import { navGroupsFor } from '@/lib/nav';

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  const oidc = process.env.CONSOLE_AUTH_MODE === 'oidc';
  // A temporary password from an Admin must be replaced first (the API refuses everything else until then).
  if (user.mustChangePassword) redirect('/change-password');
  // MVP1: with the new flow on, the menu is Home, Projects, Sourcing, Admin and Tutorials. Only PMs and Admins can read it.
  const newFlow = user.roles.some((r) => r === 'ADMIN' || r === 'PM') ? await newFlowOn() : false;
  // D-004 (owner, 23 Nov 2026): the bell is for PM and Admin only.
  const inbox = user.roles.some((r) => r === 'ADMIN' || r === 'PM') ? await apiGet<{ items: InboxItem[] }>('/me/inbox') : null;

  return (
    <div className="min-h-screen bg-surface">
      {process.env.PRAXIS_DEMO === '1' && (
        <p role="note" className="bg-warning px-4 py-1 text-center text-xs font-medium text-white dark:text-black">
          {process.env.PRAXIS_ENV_LABEL ?? 'Demo environment'}: synthetic data only. Candidate sign-in and identity checks are simulated.
          {process.env.PRAXIS_BUILD && <span className="ml-2 font-mono">Build {process.env.PRAXIS_BUILD}</span>}
        </p>
      )}
      <header className="sticky top-0 z-20 bg-brand-navy text-white shadow-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-4 pt-3 pb-2">
          <Link href="/" aria-label="Authoring home">
            <NavBrand />
          </Link>
          <div className="ml-auto flex items-center gap-3 text-sm">
            <span className="hidden text-white/70 sm:inline">
              {user.name} · {user.roles.map(roleLabel).join(', ')}
            </span>
            {inbox && <InboxBell items={inbox.data?.items ?? []} unavailable={!inbox.data} />}
            <ThemeToggle />
            {!oidc && <Link href="/change-password" className="hidden text-white/80 hover:text-white hover:underline sm:inline">
              Change password
            </Link>}
            <SignOutButton />
          </div>
        </div>
        <MainNav groups={navGroupsFor(user.roles, undefined, newFlow)} />
        <div className="h-[3px] bg-brand-gradient" aria-hidden />
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8 pb-24">{children}</main>
      <SupportBot endpoint="/api/v1/support/ask" audience="staff" />
    </div>
  );
}
