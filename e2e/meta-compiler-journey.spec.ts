import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

/**
 * Archived Authoring directory access and removed route checks.
 */
test.skip(!!process.env.E2E_WEB_URL, 'mock drafter, runner and sign-in exist only in local runs');

const WEB = 'http://localhost:3300';
const ADMIN = { email: 'admin@e2e.local', password: 'e2e-admin-password' };

async function signIn(page: Page, email: string, password: string) {
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
}

/**
 * D24: the directory shows 10 workflows a page. Find one the way a user does: type its name in the search bar, which
 * filters the whole directory (`?q=`), not just the page on screen.
 */
async function searchDirectory(page: Page, name: string) {
  const box = page.getByRole('combobox', { name: 'Search templates' });
  await box.fill(name);
  await expect(page).toHaveURL(/[?&]q=/, { timeout: 30_000 });
  // Leave the box (Escape would clear a search input) so the suggestions close and don't cover the table.
  await page.getByRole('heading', { level: 1 }).click();
  await expect(page.getByRole('listbox')).toHaveCount(0);
}

/** Every page of the directory, in turn (D24): runs `check` on page 1, then follows Next until the last page. */
async function eachDirectoryPage(page: Page, check: () => Promise<void>) {
  for (let n = 1; n <= 50; n++) {
    await check();
    const next = page.getByRole('navigation', { name: 'Workflows pages' }).getByRole('link', { name: 'Next page' });
    if ((await next.count()) === 0) return;
    await next.click();
    await expect(page).toHaveURL(new RegExp(`[?&]page=${n + 1}`), { timeout: 30_000 });
  }
}

// D-024: Save Variant and Reset to factory were Meta-Compiler actions, which the console no longer shows.
test.skip('the workflow name opens Screen 2 and Back keeps the filter; Save Variant copies it; Reset to factory restores it (S1-05, S2-12, S2-13)', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, ADMIN.email, ADMIN.password);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible({ timeout: 30_000 });
  await page.goto(`${WEB}/templates`);
  // S1-05: the name opens Screen 2 for that template; Back returns to the directory with the filter kept.
  await page.getByRole('navigation', { name: 'Filter by domain' }).getByRole('link', { name: /^Digital Marketing/ }).click();
  await expect(page).toHaveURL(/\?domain=/, { timeout: 30_000 });
  const filtered = page.url();
  await page.getByRole('link', { name: 'Launch of Noise Cancelling Phone', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Launch of Noise Cancelling Phone', { timeout: 30_000 });
  await page.goBack();
  await expect(page).toHaveURL(filtered, { timeout: 30_000 });
  await expect(page.getByRole('region', { name: /^Banking/ })).toHaveCount(0);
  await page.goForward();
  await page.getByRole('toolbar', { name: 'Meta-Compiler actions' }).getByRole('button', { name: 'Save Variant' }).click();
  const label = `Journey variant ${randomUUID().slice(0, 6)}`;
  await page.getByRole('textbox', { name: 'Variant label' }).fill(label);
  await page.getByRole('dialog').getByRole('button', { name: 'Save Variant' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(new RegExp(label), { timeout: 30_000 });

  const stage1 = () => page.getByRole('tab', { name: /^Domain, Persona & Horizon/ }).click();
  await stage1();
  const title = page.getByRole('textbox', { name: 'Display title' });
  const original = await title.inputValue();
  await title.fill('Changed by the journey test');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Saved', exact: true })).toBeDisabled();
  await page.reload();
  await stage1();
  await expect(title).toHaveValue('Changed by the journey test');

  await page.getByRole('button', { name: 'Reset to factory' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByText('Factory blueprint loaded. Save to keep it.')).toBeVisible();
  await expect(title).toHaveValue(original);
});

test('a PM sees published workflows read-only: no Meta-Compiler, no Screen 3, no Tasks DB, no SME details (S1-15)', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, 'pm@e2e.local', 'e2e-pm-password');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible({ timeout: 30_000 });
  await page.goto(`${WEB}/templates`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Harbor Templates Directory', { timeout: 30_000 });
  await expect(page.getByRole('link', { name: 'Tasks DB & JSON' })).toHaveCount(0);
  // On every page of the directory: no project or SME column, no studio links, no drafts.
  await eachDirectoryPage(page, async () => {
    await expect(page.getByRole('columnheader', { name: 'Project & Assigned SME' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /SME UI/ })).toHaveCount(0);
    await expect(page.getByText(/Draft/)).toHaveCount(0);
  });
  await page.goto(`${WEB}/templates`);
  await searchDirectory(page, 'Launch of Noise Cancelling Phone');
  await page.getByRole('link', { name: 'Launch of Noise Cancelling Phone', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Launch of Noise Cancelling Phone', { timeout: 30_000 });
  await expect(page.getByRole('toolbar', { name: 'Meta-Compiler actions' })).toHaveCount(0);
  const id = page.url().split('/').pop();
  for (const path of [`/templates/${id}/generate`, '/templates/tasks']) {
    const res = await page.goto(`${WEB}${path}`);
    expect(res?.status(), path).toBe(404);
  }
  for (const path of [`/templates/${id}/uispec`, `/templates/${id}/deployments`]) {
    expect((await page.request.get(`${WEB}/api/v1${path}`)).status(), path).toBe(403);
  }
  expect((await page.request.get(`${WEB}/api/v1/studio-tasks`)).status()).toBe(404);
  const setup = await page.request.post(`${WEB}/api/v1/test-setup/meta-compiler`, { data: {}, headers: { 'idempotency-key': randomUUID() } });
  expect(setup.status()).toBe(403);
});
