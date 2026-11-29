import { expect, test } from '@playwright/test';

// Local isolated fixture: 66 weekly runs, oldest cancelled. Never run against deployment.
test('pay runs navigate beyond the first 60 rows and back to newest', async ({ page }) => {
  test.skip(!!process.env.E2E_WEB_URL, 'Requires the isolated pagination fixture');
  await page.goto('http://localhost:3300/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill('pagination@e2e.local');
  await page.getByLabel('Password').fill('pagination-local-password');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.goto('http://localhost:3300/payments/pay-runs');
  await expect(page.locator('tbody tr')).toHaveCount(60);
  await expect(page.getByRole('link', { name: 'Newest pay runs', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Older pay runs', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(6);
  await expect(page.locator('tbody tr').last()).toContainText(/cancelled/i);
  await expect(page.getByRole('link', { name: 'Older pay runs', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Newest pay runs', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(60);
});
