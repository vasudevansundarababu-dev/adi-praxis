import { POLICY_PAGE_HELP, POLICY_TAB_HELP } from '@praxis/shared';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FullHash, ShortHash } from '@/components/hash';
import { PolicyTabs } from '@/components/policy/policy-tabs';
import { a11yProblems } from './a11y';

// D-199 (owner's tab design, 29 Nov 2026): the Policy page in five tabs, the selected one in the URL.
const tabs = [
  { key: 'documents', label: 'Documents', badge: '4', content: <section id="documents">docs panel</section> },
  { key: 'extract', label: 'Extract candidates', content: <section id="ai-suggestions">extract panel</section> },
  { key: 'facts', label: 'Facts', badge: '24', content: <p>facts panel</p> },
  { key: 'review', label: 'Review rules', badge: '0 left', content: <section id="review-queue">review panel</section> },
  { key: 'export', label: 'Export & publish', badge: 'revision 4', content: <section id="export">export panel</section> },
];

describe('Policy page tabs', () => {
  it('shows the five tabs in the mockup order, numbered, with the chosen tab selected and the others hidden', () => {
    const html = renderToStaticMarkup(<PolicyTabs tabs={tabs} initial="export" />);
    const labels = [...html.matchAll(/role="tab"[^>]*>([^<]+)/g)].map((m) => m[1]);
    expect(labels).toEqual(['1. Documents', '2. Extract candidates', '3. Facts', '4. Review rules', '5. Export &amp; publish']);
    expect(html).toMatch(/id="policy-tab-export"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="policy-tab-documents"[^>]*aria-selected="false"/);
    // Every panel is rendered (so links into it work) but only the selected one is visible.
    for (const k of ['documents', 'extract', 'facts', 'review']) expect(html).toMatch(new RegExp(`id="policy-panel-${k}"[^>]*hidden`));
    expect(html).not.toMatch(/id="policy-panel-export"[^>]*hidden/);
    expect(html).toContain('id="review-queue"');
    expect(a11yProblems(html)).toEqual([]);
  });

  it('has help with an example for every tab, and the page help says the tab is kept in the address', () => {
    for (const k of ['documents', 'extract', 'facts', 'review', 'export'] as const) expect(POLICY_TAB_HELP[k]).toMatch(/Example/);
    expect(POLICY_PAGE_HELP).toContain('the tab you are on stays in the address');
    expect(POLICY_PAGE_HELP).toContain('EXPORT FILE SHA-256');
    expect(Object.values(POLICY_TAB_HELP).join(' ')).not.toMatch(/Praxis|Anvil|ADI-Labs/);
  });
});

describe('hashes (D-199: "Sha is truncated")', () => {
  const sha = '50b7d60e'.padEnd(64, 'a');
  it('FullHash shows the whole value, wrapping, with Copy', () => {
    const html = renderToStaticMarkup(<FullHash value={sha} label="file SHA-256" />);
    expect(html).toContain(sha);
    expect(html).toContain('break-all');
    expect(html).toContain('aria-label="Copy file SHA-256"');
  });
  it('ShortHash shows a short form, the full value on hover, and copies the full value', () => {
    const html = renderToStaticMarkup(<ShortHash value={sha} length={12} />);
    expect(html).toContain('50b7d60eaaaa…');
    expect(html).toContain(`title="${sha}"`);
    expect(html).toContain(`data-copy="${sha}"`);
    expect(renderToStaticMarkup(<ShortHash value={null} />)).toContain('—');
  });
});
