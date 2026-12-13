import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import Image from 'next/image';
import mark from '@praxis/shared/brand/praxis-mark-512.png';
import { FullLogo } from '@/components/brand';
import { PublicPageHelp } from '@/components/support/public-page-help';
import { LoginForm } from '@/components/login-form';
import AccessRequest from '@/components/AccessRequest';
import { getCurrentUser } from '@/lib/api';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage() {
  if (await getCurrentUser()) redirect('/');
  if (process.env.CONSOLE_AUTH_MODE === 'oidc') return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-[#082044] px-4 py-6">
      <div className="flex flex-col items-center gap-3.5">
        <Image src={mark} alt="" width={112} height={112} priority />
        <div className="flex items-center gap-3">
          <span className="whitespace-nowrap font-bold tracking-tight text-white">ADI LABS<span className="text-[#b77ae8]">-FORGE</span></span>
          <span aria-hidden="true" className="h-[18px] w-px bg-[#2c3d63]" />
          <span className="text-xs font-semibold uppercase tracking-[0.14em] text-[#a9b4cc]">Authoring</span>
        </div>
      </div>
      <section className="w-full max-w-[420px] rounded-xl bg-white p-6 text-[#1f2433]">
        <h1 className="text-lg font-semibold">Sign in to Authoring</h1>
        <p className="mt-2">Use your assigned Keycloak account.</p>
        <a className="mt-4 inline-block rounded-lg bg-[#8126af] px-3.5 py-2.5 font-semibold !text-white no-underline hover:bg-[#5b21b6]" href="/api/v1/auth/oidc/login">
          Sign in with Keycloak
        </a>
      </section>
    </main>
  );
  return (
    <main className="flex min-h-screen items-center justify-center bg-brand-navy px-4 py-10 text-fg">
      <div className="w-full max-w-sm">
        <FullLogo />
        <div className="mt-6 rounded-xl bg-white p-6 shadow-xl">
          <h1 className="text-center text-lg font-semibold">Sign in to Authoring</h1>
          <p className="mt-1 text-center text-sm text-fg-muted">For Admins, Program Managers and Validators.</p>
          <LoginForm />
          <AccessRequest />
        </div>
      </div>
      <PublicPageHelp />
    </main>
  );
}
