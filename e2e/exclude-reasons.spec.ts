import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';

/**
 * Owner bug, 27 Nov 2026: on the one-rule screen's Exclude panel, "Other (type a reason)" showed no text box and the
 * duplicate's error. Each of the four reasons, each choice with only its own error.
 */
const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';
test.skip(!!process.env.E2E_WEB_URL, 'Runs against the local e2e servers only (it builds its own fixture)');

test('Exclude panel: each of the four reasons works, and each choice shows only its own error', async ({ page }) => {
  test.setTimeout(240_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; pm: { email: string; password: string } };
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  const base = `${WEB}/projects/${fx.projectId}/policy/review`;
  const open = async (show: string, key: string) => {
    await page.goto(`${base}?show=${show}`);
    await page.locator(`[data-rule="${key}"]`).click();
    await expect(page.locator('[data-simple-rule] .font-mono').first()).toHaveText(key, { timeout: 30_000 });
    await page.getByRole('button', { name: '✕ Exclude' }).click();
    return page.locator('[data-exclude-panel]');
  };
  const doExclude = async (panel: ReturnType<typeof page.locator>) => {
    const r = page.waitForResponse((x) => x.url().includes('/exclude') && x.request().method() === 'POST');
    await panel.getByRole('button', { name: 'Exclude this rule' }).click();
    expect((await r).status()).toBe(200);
  };

  // Duplicate of another rule…: a searchable picker; its own error only.
  let panel = await open('exclude', 'R-E2E-CTR-REPORT');
  await panel.getByLabel('Why doesn’t this rule belong?').selectOption('Duplicate of another rule');
  await panel.getByRole('button', { name: 'Exclude this rule' }).click();
  await expect(page.locator('[data-simple-rule] [role="alert"]')).toHaveText('Choose the rule it duplicates.');
  await panel.getByLabel('Find the rule it duplicates').fill('SAR');
  await panel.getByLabel('Rule it duplicates', { exact: false }).last().selectOption('R-E2E-SAR-FILING');
  await doExclude(panel);

  // Other (type a reason): a required text box with an example; its own error only (not the duplicate's).
  panel = await open('exclude', 'R-E2E-SAR-FILING');
  await panel.getByLabel('Why doesn’t this rule belong?').selectOption('Other');
  const other = panel.getByLabel('Your reason');
  await expect(other).toHaveAttribute('placeholder', 'Not relevant to retail onboarding');
  await panel.getByRole('button', { name: 'Exclude this rule' }).click();
  await expect(page.locator('[data-simple-rule] [role="alert"]')).toHaveText('Type the reason.');
  await other.fill('Not relevant to retail onboarding');
  await doExclude(panel);

  // AML, not account opening.
  panel = await open('decide', 'R-E2E-TAXPAYER-ID');
  await panel.getByLabel('Why doesn’t this rule belong?').selectOption('AML, not account opening');
  await doExclude(panel);

  // Business customers only (we review individuals).
  panel = await open('decide', 'R-E2E-RECORDS');
  await panel.getByLabel('Why doesn’t this rule belong?').selectOption('Business customers only (we review individuals)');
  await doExclude(panel);

  // Each was excluded with its own reason.
  const list = (await (await page.request.get(`${WEB}/api/v1/projects/${fx.projectId}/policy/simple-review`)).json()) as { items: { ruleId: string; ruleKey: string; group: string }[] };
  const reasons: Record<string, string> = {};
  for (const i of list.items.filter((x) => x.group === 'excluded')) reasons[i.ruleKey] = ((await (await page.request.get(`${WEB}/api/v1/projects/${fx.projectId}/policy/rules/${i.ruleId}`)).json()) as { excludeReason: string }).excludeReason;
  expect(reasons).toEqual({
    'R-E2E-CTR-REPORT': 'Duplicate of R-E2E-SAR-FILING',
    'R-E2E-SAR-FILING': 'Not relevant to retail onboarding',
    'R-E2E-TAXPAYER-ID': 'AML, not account opening',
    'R-E2E-RECORDS': 'Business customers only (we review individuals)',
  });
});
