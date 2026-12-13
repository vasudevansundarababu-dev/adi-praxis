'use client';

import { useEffect, useState } from 'react';

export function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => setDark(document.documentElement.classList.contains('dark')), []);
  function toggle() {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    try {
      localStorage.setItem('praxis-theme', next ? 'dark' : 'light');
    } catch {}
    setDark(next);
  }
  return (
    <button type="button" onClick={toggle} className="rounded-lg border border-white/30 px-3 py-1 text-sm text-white hover:bg-white/10">
      {dark ? 'Light theme' : 'Dark theme'}
    </button>
  );
}

export function SignOutButton() {
  async function signOut() {
    try {
      const response = await fetch('/api/v1/auth/logout', { method: 'POST' });
      if (response.status === 200) {
        const { redirect } = await response.json() as { redirect: string };
        window.location.assign(redirect);
      } else if (response.status === 204 || response.status === 401) {
        window.location.replace('/login');
      } else {
        throw new Error('Sign-out request failed');
      }
    } catch {
      window.alert('Authoring could not sign out. Try again.');
    }
  }
  return (
    <button type="button" onClick={signOut} className="rounded-lg border border-white/30 px-3 py-1 text-sm text-white hover:bg-white/10">
      Sign out
    </button>
  );
}
