import type { Metadata } from 'next';
import { NoAccess } from '@/components/no-access';
import { RuleLibraries, type MovableProject, type RuleLibraryEntry } from '@/components/policy/rule-libraries';
import { apiGet, getCurrentUser } from '@/lib/api';

export const metadata: Metadata = { title: 'Rule libraries' };

/** Admin → Rule libraries (owner, 20 Dec 2026): the client's libraries. Admins act; PMs read. */
export default async function RuleLibrariesPage() {
  const [{ data }, user] = await Promise.all([apiGet<{ libraries: RuleLibraryEntry[]; movable: MovableProject[] }>('/rule-libraries'), getCurrentUser()]);
  if (!data || !user) return <NoAccess need="Admins (PMs can read them)" />;
  return (
    <div>
      <h1 className="text-2xl font-semibold">Admin · Rule libraries</h1>
      <p className="mt-1.5 mb-5 max-w-3xl text-sm text-fg-muted">Each library holds a bank's rules, imported, approved and published here. A project's Setup names one library and the revision it confirms; the SME associates its rules in each task.</p>
      <RuleLibraries libraries={data.libraries} movable={data.movable} isAdmin={user.roles.includes('ADMIN')} />
    </div>
  );
}
