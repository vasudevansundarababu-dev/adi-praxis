import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

/**
 * UX review screenshots (owner, 30 Nov 2026), branch ux-mock-e021 only. Runs on the isolated e2e servers (3300, database
 * praxis_e2e) and never on the serving stack. Part A: the screens built on 29 Nov, on the e2e policy fixture (test data).
 * Part B: the E-021 mock route (fixed sample data, no API calls). Run: UX_SHOTS=<dir> pnpm exec playwright test -c e2e ux-shots
 */
const WEB = 'http://localhost:3300';
const SHOTS = process.env.UX_SHOTS;
test.skip(!SHOTS, 'Set UX_SHOTS to a folder');

const shot = async (page: Page, name: string) => {
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
};
const signIn = async (page: Page, email: string, password: string) => {
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60_000 });
};

test('A: the screens built on 29 Nov (e2e test data)', async ({ page }) => {
  test.setTimeout(600_000);
  mkdirSync(SHOTS!, { recursive: true });
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; readyRuleId: string; flaggedRuleId: string; pm: { email: string; password: string } };
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, fx.pm.email, fx.pm.password);
  const tabs: [string, string][] = [['documents', '01-policy-tab-1-documents'], ['extract', '02-policy-tab-2-extract'], ['facts', '03-policy-tab-3-facts'], ['review', '04-policy-tab-4-review-rules'], ['export', '06-policy-tab-5-export-publish']];
  for (const [key, name] of tabs) {
    await page.goto(`${WEB}/projects/${fx.projectId}/policy?tab=${key}`);
    await expect(page.locator(`[data-tab-panel="${key}"]`)).toBeVisible({ timeout: 60_000 });
    await shot(page, name);
    if (key === 'review') {
      const panel = page.locator('[data-rule-check]').first();
      await expect(panel).toBeVisible({ timeout: 60_000 });
      await panel.screenshot({ path: `${SHOTS}/05-rule-check-panel.png` });
    }
  }
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/rules/${fx.readyRuleId}`);
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  await shot(page, '07-rule-page');
  const details = page.locator('[data-library-details]').first();
  if (await details.count()) {
    await details.scrollIntoViewIfNeeded();
    await details.screenshot({ path: `${SHOTS}/08-rule-condition-rows.png` });
  }
  // D-121: approved exports search (Admin-only page; e2e Admin from the e2e seed).
  await page.context().clearCookies();
  await signIn(page, 'admin@e2e.local', 'e2e-admin-password');
  await page.goto(`${WEB}/dataset`);
  await shot(page, '09-approved-exports');
  await page.goto(`${WEB}/dataset?q=kyc`);
  await shot(page, '10-approved-exports-search');
});

const MOCKS: [string, string][] = [
  ['/ux-mock/e021/new-project', '11-e021-create-project-from-template'],
  ['/ux-mock/e021/project?tab=profiles', '12-e021-project-setup-readiness-and-profiles'],
  ['/ux-mock/e021/project?tab=sops', '13-e021-sop-library'],
  ['/ux-mock/e021/project?tab=rules', '14-e021-rules-tab'],
  ['/ux-mock/e021/project?tab=environment', '15-e021-environment-and-data'],
  ['/ux-mock/e021/project?tab=rubric', '16-e021-rubric-defaults'],
  ['/ux-mock/e021/task', '17-e021-aml-a1-task-form'],
  ['/ux-mock/e021/task/agent', '18-e021-view-as-agent'],
  ['/ux-mock/e021/move', '19-e021-move-to-newer-version'],
  ['/ux-mock/e021/export', '20-e021-project-export-target'],
];

test('B: E-021 mock screens (fixed sample data)', async ({ page }) => {
  test.setTimeout(600_000);
  mkdirSync(SHOTS!, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const [path, name] of MOCKS) {
    await page.goto(`${WEB}${path}`);
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 120_000 });
    await shot(page, name);
  }
});
