import { tutorialsEnabled, type InternalRole } from '@praxis/shared';

export interface NavItem {
  label: string;
  href: string;
  roles: InternalRole[];
  /** M10: shown only when SME_SUPPLY_ENABLED is on in this app's environment (docs/SME-SUPPLY.md section 13). */
  smeSupply?: boolean;
  /** MVP1 (owner, 15 Nov): hidden from the menu when the new flow is on (the route stays). */
  oldFlowOnly?: boolean;
  /** Owner, 15 Nov: hidden from the menu whatever the flow setting (the route stays). */
  hidden?: boolean;
  /** Roles that see this item only when the new flow is on (in addition to `roles`, which always see it). */
  newFlowRoles?: InternalRole[];
}

export interface NavGroup {
  key: string;
  label: string;
  items: NavItem[];
}

/**
 * Console areas by role, as a two-level menu: groups on the top row, the chosen group's pages on the second row.
 * A group is shown when the user can open at least one of its pages; a one-page group links straight to that page.
 */
export const NAV_GROUPS: NavGroup[] = [
  { key: 'home', label: 'Home', items: [{ label: 'Home', href: '/', roles: ['ADMIN', 'PM', 'REVIEWER', 'FINANCE'] }] },
  {
    key: 'projects',
    label: 'Projects',
    items: [
      { label: 'Projects', href: '/projects', roles: ['ADMIN', 'PM'] },
      { label: 'Approved exports', href: '/dataset', roles: ['ADMIN'] },
      { label: 'Requisitions', href: '/requisitions', roles: ['ADMIN', 'PM', 'REVIEWER'], smeSupply: true, oldFlowOnly: true },
    ],
  },
  // D-024 (owner, 23 Nov 2026): Templates is its own top-level item, right after Projects (view and publish only).
  { key: 'templates', label: 'Templates', items: [{ label: 'Templates', href: '/templates', roles: ['ADMIN', 'PM'] }] },
  // MVP1 (owner, 15 Nov): Sourcing is its own top-level item, right after Projects.
  { key: 'sourcing', label: 'Sourcing', items: [{ label: 'Sourcing', href: '/sourcing', roles: ['ADMIN', 'PM'] }] },
  {
    key: 'reviews',
    label: 'Reviews',
    items: [
      { label: 'Applications', href: '/review/applications', roles: ['REVIEWER', 'ADMIN'], oldFlowOnly: true },
      { label: 'Task reviews', href: '/review/tasks', roles: ['REVIEWER', 'ADMIN', 'PM'], oldFlowOnly: true },
      { label: 'Identity reviews', href: '/review/identity', roles: ['REVIEWER', 'ADMIN'], oldFlowOnly: true },
      { label: 'Conflicts', href: '/review/conflicts', roles: ['REVIEWER', 'ADMIN'], oldFlowOnly: true },
    ],
  },
  {
    key: 'certification',
    label: 'Certification',
    items: [
      { label: 'Guidelines', href: '/guidelines', roles: ['ADMIN', 'REVIEWER'], smeSupply: true, oldFlowOnly: true, hidden: true },
      { label: 'Certification reviews', href: '/certifications', roles: ['REVIEWER', 'ADMIN'], smeSupply: true, oldFlowOnly: true, hidden: true },
    ],
  },
  { key: 'partners', label: 'Partners', items: [{ label: 'Partners', href: '/partners', roles: ['ADMIN'], smeSupply: true, oldFlowOnly: true, hidden: true }] },
  { key: 'payments', label: 'Payments', items: [{ label: 'Payments', href: '/payments/pay-runs', roles: ['FINANCE', 'ADMIN', 'PM'], smeSupply: true, oldFlowOnly: true, hidden: true }] },
  {
    key: 'admin',
    label: 'Admin',
    items: [
      { label: 'Users', href: '/users', roles: ['ADMIN'] },
      { label: 'Taxonomy', href: '/taxonomy', roles: ['ADMIN'] },
      { label: 'Terms', href: '/terms', roles: ['ADMIN'] },
      { label: 'Failure codes', href: '/failure-codes', roles: ['ADMIN'] },
      // Owner, 20 Dec 2026: the client's rule libraries. Admins act; PMs read (with the new flow on).
      { label: 'Rule libraries', href: '/rule-libraries', roles: ['ADMIN'], newFlowRoles: ['PM'] },
      { label: 'API clients', href: '/api-clients', roles: ['ADMIN'] },
      // MVP1 (owner, 15 Nov): the new flow switch and the candidate app sign-in mode. PMs read it with the new flow on.
      { label: 'Candidate app sign-in', href: '/admin/candidate-sign-in', roles: ['ADMIN'], newFlowRoles: ['PM'] },
    ],
  },
  // Captioned videos and the user guide (docs/user-guide), for every console role.
  { key: 'tutorials', label: 'Tutorials', items: [{ label: 'Tutorials', href: '/tutorials', roles: ['ADMIN', 'PM', 'REVIEWER', 'FINANCE'] }] },
];

/** Every page, flat (older callers and tests). */
export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);

const smeSupplyOn = () => ['true', '1'].includes(process.env.SME_SUPPLY_ENABLED ?? '');

// Owner, 27 Nov 2026: Tutorials is hidden while TUTORIALS_ENABLED is off (the videos are being regenerated).
const visible = (i: NavItem, roles: InternalRole[], smeSupply: boolean, newFlow: boolean) =>
  !i.hidden && (i.href !== '/tutorials' || tutorialsEnabled()) && (smeSupply || !i.smeSupply) && !(newFlow && i.oldFlowOnly) && [...i.roles, ...(newFlow ? (i.newFlowRoles ?? []) : [])].some((r) => roles.includes(r));

export const navFor = (roles: InternalRole[], smeSupply = smeSupplyOn(), newFlow = false) => NAV_ITEMS.filter((i) => visible(i, roles, smeSupply, newFlow));

/**
 * The groups this user can see, each with only the pages they can open. With the MVP1 new flow on (owner, 15 Nov) the
 * menu is Home, Projects, Sourcing, Admin and Tutorials: Reviews, Certification, Partners, Payments and Requisitions are
 * hidden from the menu only; their routes stay.
 */
export const navGroupsFor = (roles: InternalRole[], smeSupply = smeSupplyOn(), newFlow = false): NavGroup[] =>
  NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => visible(i, roles, smeSupply, newFlow)) })).filter((g) => g.items.length > 0);

/** The group a path belongs to: the page whose href is the longest prefix of the path. */
export function activeGroup(groups: NavGroup[], pathname: string): NavGroup | null {
  let best: { g: NavGroup; len: number } | null = null;
  for (const g of groups) {
    for (const i of g.items) {
      const base = i.href === '/payments/pay-runs' ? '/payments' : i.href;
      const match = base === '/' ? pathname === '/' : pathname === base || pathname.startsWith(`${base}/`);
      if (match && (!best || base.length > best.len)) best = { g, len: base.length };
    }
  }
  return best?.g ?? null;
}
