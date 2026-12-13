'use client';

import { PageFrame, type Notification } from '@praxis/screen-parts';
import { PRODUCT_NAME } from '@praxis/shared/theme';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { signOut, ThemeToggle } from '@/components/shell-controls';
import type { NavGroup } from '@/lib/nav';

export function ConsoleFrame({ groups, who, mark, notifications, notificationsUnavailable, password, children }: {
  groups: NavGroup[];
  who: { workspace: string; person: string; role: string };
  mark: ReactNode;
  notifications: Notification[];
  notificationsUnavailable: boolean;
  password: boolean;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? '/';
  const items = groups.flatMap(({ items }) => items);
  const current = items.reduce<string>((longest, { href }) => {
    const base = href === '/payments/pay-runs' ? '/payments' : href;
    const matches = pathname === base || (base !== '/' && pathname.startsWith(`${base}/`));
    return matches && href.length > longest.length ? href : longest;
  }, '');
  return (
    <PageFrame
      product={{ name: PRODUCT_NAME, homeHref: '/' }}
      who={who}
      mark={mark}
      menu={[
        ...items.map(({ label, href }) => ({ label, href, current: href === current })),
        ...(password ? [{ label: 'Change password', href: '/change-password' }] : []),
      ]}
      notifications={notifications}
      notificationsUnavailable={notificationsUnavailable}
      skills={{ href: '/skills', current: pathname === '/skills' }}
      barActions={<ThemeToggle />}
      signOut={{ onSignOut: signOut }}
    >
      {children}
    </PageFrame>
  );
}
