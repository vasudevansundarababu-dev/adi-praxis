import { expect, test } from '@playwright/test';

test('Admin content wins over an older delayed Tutorials navigation', async ({ page }) => {
  test.skip(!!process.env.E2E_WEB_URL, 'Isolated local staff fixture only');
  await page.goto('http://localhost:3300/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill('pagination@e2e.local');
  await page.getByLabel('Password').fill('pagination-local-password');
  await page.getByRole('button', { name: /sign in/i }).click();
  const nav = page.getByRole('navigation', { name: 'Main', exact: true });
  await expect(nav).toBeVisible();
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const requested = new Promise<void>((resolve) => { started = resolve; });
  await page.route('**/tutorials*', async (route) => { started(); await gate; await route.continue().catch(() => {}); });
  await nav.getByRole('link', { name: 'Tutorials', exact: true }).click({ noWaitAfter: true });
  await requested;
  await nav.getByRole('link', { name: 'Admin', exact: true }).click({ noWaitAfter: true });
  await expect(page).toHaveURL(/\/users$/);
  await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible();
  release();
  await page.waitForLoadState('networkidle');
  await expect(page).toHaveURL(/\/users$/);
  await expect(page.getByRole('heading', { name: 'Users', exact: true })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Admin', exact: true })).toHaveAttribute('aria-current', 'true');
});
