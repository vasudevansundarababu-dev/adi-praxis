import { expect, test } from '@playwright/test';

test('Admin user list supports visible scroll buttons and keyboard scrolling', async ({ page }) => {
  test.skip(!!process.env.E2E_WEB_URL, 'Guarded synthetic local staff fixture only');
  await page.setViewportSize({ width: 640, height: 800 });
  await page.goto('http://localhost:3300/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill('pagination@e2e.local');
  await page.getByLabel('Password').fill('pagination-local-password');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.goto('http://localhost:3300/users');
  const list = page.getByRole('region', { name: 'User list', exact: true });
  await expect(list).toHaveAttribute('tabindex', '0');
  expect(await list.evaluate((e) => e.scrollWidth > e.clientWidth)).toBeTruthy();
  await page.getByRole('button', { name: 'Scroll users right', exact: true }).click();
  await expect.poll(() => list.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Scroll users left', exact: true }).click();
  await expect.poll(() => list.evaluate((e) => e.scrollLeft)).toBe(0);
  await list.focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => list.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
});
