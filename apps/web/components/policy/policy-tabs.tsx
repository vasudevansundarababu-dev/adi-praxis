'use client';

import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

/**
 * The Policy page's five tabs (D-199; the owner's design, praxis/mockups/policy-tabs.html, 27 Nov 2026):
 * 1 Documents, 2 Extract candidates, 3 Facts, 4 Review rules, 5 Export & publish.
 * - The selected tab is in the URL (`?tab=`), so reload, back and a shared link keep it.
 * - Every panel is rendered on the server and only hidden, so each panel keeps its own state and URL parameters
 *   (pages, filters) and nothing is refetched when you switch.
 * - A link to an anchor inside a panel (`/policy#review-queue`, the checklist's `#export`) opens that panel first, so
 *   links from the rule pages and the checklist keep working.
 */
export interface PolicyTab {
  key: string;
  label: string;
  badge?: string;
  content: ReactNode;
}

export function PolicyTabs({ tabs, initial, param = 'tab', label = 'Policy library steps', idPrefix = 'policy' }: { tabs: PolicyTab[]; initial: string; param?: string; label?: string; idPrefix?: string }) {
  const keys = tabs.map((t) => t.key);
  // Next keeps useSearchParams in step with history.pushState, router navigations and Back. `chosen` holds a choice
  // made here until the URL reflects it: on first load Next's router settles the URL after this component's effects,
  // so a tab opened from a #anchor is kept here and written to the URL once the router has settled.
  const asked = useSearchParams()?.get(param) ?? null;
  const [chosen, setChosen] = useState<string | null>(null);
  const fromUrl = asked && keys.includes(asked) ? asked : initial;
  const current = chosen ?? fromUrl;
  const currentRef = useRef(current);
  currentRef.current = current;
  const lastAsked = useRef(asked);
  useEffect(() => {
    if (lastAsked.current === asked) return;
    lastAsked.current = asked;
    setChosen(null);
  }, [asked]);
  useEffect(() => {
    const onPop = () => setChosen(null);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const select = useCallback((key: string, opts: { replace?: boolean; keepHash?: boolean } = {}) => {
    setChosen(key);
    const u = new URL(window.location.href);
    u.searchParams.set(param, key);
    if (!opts.keepHash) u.hash = '';
    const href = `${u.pathname}${u.search}${u.hash}`;
    if (opts.replace) window.history.replaceState(null, '', href);
    else window.history.pushState(null, '', href);
    // The pagers' URL hook (usePagedRows) listens for this.
    window.dispatchEvent(new Event('forge:urlchange'));
  }, [param]);

  // An anchor inside a hidden panel opens its panel, then scrolls to it.
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const openFor = (hash: string, replace: boolean) => {
      if (!hash || hash === '#') return false;
      const el = document.getElementById(decodeURIComponent(hash.slice(1)));
      const panel = el?.closest<HTMLElement>('[data-tab-panel]');
      const key = panel?.dataset.tabPanel;
      if (!el || !key) return false;
      if (key !== currentRef.current) select(key, { replace, keepHash: true });
      requestAnimationFrame(() => el.scrollIntoView({ block: 'start' }));
      return true;
    };
    const hash = window.location.hash;
    if (openFor(hash, true)) {
      // Write the tab to the URL again once the router has settled the first URL.
      timers.push(
        setTimeout(() => {
          const key = document.getElementById(decodeURIComponent(hash.slice(1)))?.closest<HTMLElement>('[data-tab-panel]')?.dataset.tabPanel;
          if (key && new URLSearchParams(window.location.search).get(param) !== key) select(key, { replace: true, keepHash: true });
        }, 400),
      );
    }
    const onHash = () => openFor(window.location.hash, true);
    const onClick = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest?.('a');
      const href = a?.getAttribute('href') ?? '';
      if (!a || !href.startsWith('#')) return;
      if (openFor(href, false)) e.preventDefault();
    };
    window.addEventListener('hashchange', onHash);
    document.addEventListener('click', onClick);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener('hashchange', onHash);
      document.removeEventListener('click', onClick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [select]);

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const next = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i - 1 + tabs.length) % tabs.length : -1;
    if (next < 0) return;
    e.preventDefault();
    select(tabs[next]!.key);
    document.getElementById(`${idPrefix}-tab-${tabs[next]!.key}`)?.focus();
  };

  return (
    <div className="mt-6" data-policy-tabs>
      <div role="tablist" aria-label={label} className="flex flex-wrap gap-1 border-b border-line">
        {tabs.map((t, i) => {
          const on = t.key === current;
          return (
            <button
              key={t.key}
              id={`${idPrefix}-tab-${t.key}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={`${idPrefix}-panel-${t.key}`}
              tabIndex={on ? 0 : -1}
              onClick={() => select(t.key)}
              onKeyDown={(e) => onKey(e, i)}
              className={`-mb-px border-b-[3px] px-3 py-2 text-sm font-medium ${on ? 'border-[#3b82f6] text-fg' : 'border-transparent text-fg-muted hover:text-fg'}`}
              data-tab={t.key}
            >
              {i + 1}. {t.label}
              {t.badge && <span className="ml-2 rounded-full bg-surface-muted px-2 py-0.5 text-xs text-fg-muted">{t.badge}</span>}
            </button>
          );
        })}
      </div>
      {tabs.map((t) => (
        <div key={t.key} id={`${idPrefix}-panel-${t.key}`} role="tabpanel" aria-labelledby={`${idPrefix}-tab-${t.key}`} hidden={t.key !== current} data-tab-panel={t.key} className="pt-4">
          {t.content}
        </div>
      ))}
    </div>
  );
}
