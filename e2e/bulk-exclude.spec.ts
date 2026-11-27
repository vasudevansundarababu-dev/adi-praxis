import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';

/**
 * Owner, 27 Nov 2026: "Yes, build bulk exclude". In the review queue: tick rules, "Exclude selected", one reason, confirm;
 * they leave the queue with the reason recorded and can be brought back from their rule page. Test project only.
 */
const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';
test.skip(!!process.env.E2E_WEB_URL, 'Runs against the local e2e servers only (it builds its own fixture)');

test('select three rules in the review queue and exclude them with one reason', async ({ page }) => {
  test.setTimeout(180_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; pm: { email: string; password: string } };
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  await page.goto(`${WEB}/projects/${fx.projectId}/policy#review-queue`);
  const queue = page.locator('[data-review-queue]');
  await expect(queue.getByRole('checkbox', { name: 'Select R-E2E-SAR-FILING' })).toBeVisible({ timeout: 30_000 });
  for (const k of ['R-E2E-SAR-FILING', 'R-E2E-CTR-REPORT']) await queue.getByRole('checkbox', { name: `Select ${k}` }).check();
  // The third by pasting its key (the owner pastes a group's keys); an unknown key is named.
  await queue.locator('[data-paste-keys] summary').click();
  await queue.getByLabel('Rule keys to select').fill('R-E2E-TAXPAYER-ID\nR-NOT-IN-THIS-PROJECT');
  await queue.getByRole('button', { name: 'Select these rules' }).click();
  await expect(queue.locator('[data-paste-keys] [role="status"]')).toContainText('Selected 1 of 2. Not in the review queue (approved, excluded or not found): R-NOT-IN-THIS-PROJECT.');
  await queue.getByRole('button', { name: 'Exclude selected (3)' }).click();
  const confirm = queue.locator('[data-exclude-confirm]');
  await expect(confirm.locator('[data-exclude-list]')).toContainText('R-E2E-SAR-FILING');
  await expect(confirm.getByRole('button', { name: 'Exclude 3 rules' })).toBeDisabled();
  await confirm.getByLabel('Reason (required)').fill('AML, not account opening');
  await confirm.getByRole('button', { name: 'Exclude 3 rules' }).click();
  await expect(queue.getByRole('status').filter({ hasText: 'Excluded 3 rules' })).toContainText('Excluded 3 rules. Bring any back from its rule page.', { timeout: 15_000 });
  await expect(queue.getByRole('checkbox', { name: 'Select R-E2E-SAR-FILING' })).toHaveCount(0, { timeout: 15_000 });
  await expect(queue.getByRole('checkbox', { name: 'Select R-E2E-RECORDS' })).toBeVisible();
});

test('strict quote check: a stray quote not found word for word stops "Ready to confirm"; one click removes it', async ({ page }) => {
  test.setTimeout(180_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; readyRuleId: string; pm: { email: string; password: string } };
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  // The ready rule gets a second requirement quote that is not in the document (its first quote is fine).
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/rules/${fx.readyRuleId}`);
  await expect(page.locator('[data-next-problem="ready"]')).toBeVisible({ timeout: 30_000 });
  await page.getByText('Edit the text, the in-force date and the quotes').click();
  const form = page.locator('details[data-edit-form]');
  await form.getByRole('button', { name: /Add another quote/ }).click();
  await form.getByRole('textbox', { name: /^Quote \d+$/ }).last().fill('rules.3.requirement');
  const put = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/policy/rules/'));
  await form.getByRole('button', { name: 'Save changes' }).click();
  expect((await put).status()).toBe(200);
  await page.reload();
  // No longer ready: "To fix" names the stray quote, with a one-click Remove.
  const list = page.locator('[data-fix-list]');
  await expect(list).toContainText('isn’t in the document word for word', { timeout: 30_000 });
  await page.goto(`${WEB}/projects/${fx.projectId}/policy#review-queue`);
  await expect(page.locator('[data-review-queue]').getByRole('button', { name: /Confirm all ready \(0\)/ })).toBeVisible({ timeout: 30_000 });
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/rules/${fx.readyRuleId}`);
  const remove = page.locator('[data-remove-quote]');
  await expect(remove).toContainText('rules.3.requirement', { timeout: 30_000 });
  await remove.click();
  await expect(page.locator('[data-next-problem="ready"]')).toBeVisible({ timeout: 30_000 });
});
