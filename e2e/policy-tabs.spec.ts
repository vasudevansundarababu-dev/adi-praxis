import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';

/**
 * D-199 (owner's tab design, 29 Nov 2026): the Policy page in five tabs, rendered in the browser signed in as the PM
 * (D-093: no API-only smoke checks). Each tab opens, shows its content and its help, and the tab is kept in the URL
 * across a reload; a link to the review queue opens Review rules. Screenshots go to E2E_SHOTS when it is set.
 */
const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';
const SHOTS = process.env.E2E_SHOTS;
test.skip(!!process.env.E2E_WEB_URL, 'Runs against the local e2e servers only (it builds its own fixture)');

test('Policy page tabs: each tab renders for the PM, the tab is in the URL, links into a tab open it', async ({ page }) => {
  test.setTimeout(240_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; pm: { email: string; password: string } };
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  await page.goto(`${WEB}/projects/${fx.projectId}/policy`);

  const tablist = page.getByRole('tablist', { name: 'Policy library steps' });
  await expect(tablist.getByRole('tab')).toHaveText([/^1\. Documents/, /^2\. Extract candidates/, /^3\. Facts/, /^4\. Review rules/, /^5\. Export & publish/]);
  await expect(page.locator('[data-setup-checklist]')).toBeVisible();

  const expectTab = async (key: string, name: RegExp, visible: string) => {
    await tablist.getByRole('tab', { name }).click();
    await expect(page).toHaveURL(new RegExp(`[?&]tab=${key}`));
    const panel = page.locator(`[data-tab-panel="${key}"]`);
    await expect(panel).toBeVisible();
    await expect(panel.locator(visible).first()).toBeVisible({ timeout: 30_000 });
    await expect(panel.locator(`[data-tab-help="${key}"]`)).toContainText('Example');
    for (const other of ['documents', 'extract', 'facts', 'review', 'export'].filter((k) => k !== key)) await expect(page.locator(`[data-tab-panel="${other}"]`)).toBeHidden();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/policy-tab-${key}.png`, fullPage: true });
  };
  await expectTab('documents', /Documents/, 'text=Policy documents');
  await expectTab('extract', /Extract candidates/, '[data-ai-suggestions]');
  await expectTab('facts', /Facts/, '#facts');
  await expectTab('review', /Review rules/, '[data-review-queue]');
  await expect(page.locator('[data-tab-panel="review"] [data-simple-review-link]')).toBeVisible();
  // The AI step moved to Extract candidates: it is not repeated in the queue.
  await expect(page.locator('[data-tab-panel="review"] [data-ai-suggestions]')).toHaveCount(0);
  await expectTab('export', /Export & publish/, 'button:has-text("Publish library revision")');
  await expect(page.locator('[data-tab-panel="export"]').getByRole('button', { name: 'Publish rule set' })).toBeVisible();

  // Load the tab scripts on the reloaded page before traversing its history.
  await page.reload({ waitUntil: 'load', timeout: 30_000 });
  await expect(page).toHaveURL(/[?&]tab=export/);
  await expect(page.locator('[data-tab-panel="export"]')).toBeVisible();
  await Promise.all([
    page.waitForURL(/[?&]tab=review/, { waitUntil: 'commit', timeout: 30_000 }),
    page.goBack({ waitUntil: 'commit', timeout: 30_000 }),
  ]);
  await expect(page).toHaveURL(/[?&]tab=review/);
  await expect(page.locator('[data-tab-panel="review"]')).toBeVisible({ timeout: 30_000 });
  await Promise.all([
    page.waitForURL(/[?&]tab=export/, { waitUntil: 'commit', timeout: 30_000 }),
    page.goForward({ waitUntil: 'commit', timeout: 30_000 }),
  ]);
  await expect(page).toHaveURL(/[?&]tab=export/);
  await expect(page.locator('[data-tab-panel="export"]')).toBeVisible({ timeout: 30_000 });

  // Links from the rule pages and the checklist (anchors) open the tab they point into.
  await page.goto(`${WEB}/projects/${fx.projectId}/policy?tab=documents#review-queue`);
  await expect(page.locator('[data-tab-panel="review"]')).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/[?&]tab=review/);
  await page.locator('[data-setup-checklist] [data-step="facts"] a').click();
  await expect(page.locator('[data-tab-panel="facts"]')).toBeVisible();
});

test('REQ-B3 an earlier Review deep link cannot undo a later Export tab selection', async ({ page }) => {
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; pm: { email: string; password: string } };
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 });

  const deepLink = `${WEB}/projects/${fx.projectId}/policy?tab=documents#review-queue`;
  await page.goto(deepLink);
  // Hold only the delayed anchor recheck from PolicyTabs. Let it fire after the later user selection.
  await page.addInitScript(() => {
    const state = window as Window & { pendingPolicyAnchorCheck?: () => void };
    const schedule = window.setTimeout.bind(window);
    window.setTimeout = (handler: TimerHandler, delay?: number, ...args: unknown[]) => {
      if (delay === 400 && typeof handler === 'function' && String(handler).includes('data-tab-panel')) {
        state.pendingPolicyAnchorCheck = () => handler(...args);
        return schedule(() => {}, delay);
      }
      return schedule(handler, delay, ...args);
    };
  });
  await page.reload({ waitUntil: 'load' });
  await expect(page.locator('[data-tab-panel="review"]')).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(() => Boolean((window as Window & { pendingPolicyAnchorCheck?: () => void }).pendingPolicyAnchorCheck));

  await page.getByRole('tab', { name: /Export & publish/ }).click();
  await expect(page).toHaveURL(/[?&]tab=export$/);
  await expect(page.locator('[data-tab-panel="export"]')).toBeVisible();
  const anchorCheckRan = await page.evaluate(() => {
    const state = window as Window & { pendingPolicyAnchorCheck?: () => void };
    const check = state.pendingPolicyAnchorCheck;
    if (!check) return false;
    delete state.pendingPolicyAnchorCheck;
    check();
    return true;
  });
  expect(anchorCheckRan).toBe(true);

  await expect(page).toHaveURL(/[?&]tab=export$/);
  await expect(page.locator('[data-tab-panel="export"]')).toBeVisible();
});
