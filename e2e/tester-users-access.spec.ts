import { expect, test } from '@playwright/test';

for (const role of ['pm', 'finance']) {
  test(`${role} receives Users access guidance while API stays forbidden`, async ({ page }) => {
    test.skip(!!process.env.E2E_WEB_URL, 'Synthetic local staff fixture only');
    await page.goto('http://localhost:3300/login');
    await page.getByLabel('Email').fill(`${role}-access@e2e.local`);
    await page.getByLabel('Password').fill('access-local-password');
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await page.goto('http://localhost:3300/users');
    await expect(page.getByRole('heading', { name: 'This page is for Admins' })).toBeVisible();
    await expect(page.getByText(`${role.toUpperCase()} access fixture`, { exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'User list', exact: true })).toHaveCount(0);
    const response = await page.request.get('http://localhost:4300/api/v1/users');
    expect(response.status()).toBe(403);
    await page.getByRole('link', { name: 'Go to your home page' }).click();
    await expect(page).not.toHaveURL(/\/users$/);
  });
}
