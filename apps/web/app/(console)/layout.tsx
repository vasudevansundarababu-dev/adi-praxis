import { roleLabel } from '@praxis/shared';
import { redirect } from 'next/navigation';
import { ForgeMark } from '@/components/brand';
import { ConsoleFrame } from '@/components/console-frame';
import type { InboxItem } from '@/components/inbox-bell';
import { SupportBot } from '@/components/support/support-bot';
import { apiGet, getCurrentUser, newFlowOn } from '@/lib/api';
import { navGroupsFor } from '@/lib/nav';

export default async function ConsoleLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (user.mustChangePassword) redirect('/change-password');
  const staff = user.roles.some((role) => role === 'ADMIN' || role === 'PM');
  const [newFlow, inbox] = staff
    ? await Promise.all([newFlowOn(), apiGet<{ items: InboxItem[] }>('/me/inbox')])
    : [false, null];

  return (
    <>
      {process.env.PRAXIS_DEMO === '1' && (
        <p role="note" className="bg-warning px-4 py-1 text-center text-xs font-medium text-white dark:text-black">
          {process.env.PRAXIS_ENV_LABEL ?? 'Demo environment'}: synthetic data only. Candidate sign-in and identity checks are simulated.
          {process.env.PRAXIS_BUILD && <span className="ml-2 font-mono">Build {process.env.PRAXIS_BUILD}</span>}
        </p>
      )}
      <ConsoleFrame
        groups={navGroupsFor(user.roles, undefined, newFlow)}
        who={{ workspace: user.workspaceName ?? user.clientId, person: user.name, role: user.roles.map(roleLabel).join(', ') }}
        mark={<ForgeMark />}
        notifications={(inbox?.data?.items ?? []).map((item, index) => ({
          id: `${item.kind}-${index}`, text: item.title, detail: item.detail, href: item.href,
        }))}
        notificationsUnavailable={Boolean(inbox && !inbox.data)}
        password={process.env.CONSOLE_AUTH_MODE !== 'oidc'}
      >
        {children}
      </ConsoleFrame>
      <SupportBot endpoint="/api/v1/support/ask" audience="staff" />
    </>
  );
}
