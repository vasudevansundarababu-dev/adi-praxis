import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';

/**
 * Owner, 27 Nov 2026 ("Yes, build it"): review rules one at a time. On a test project: approve a ready rule (the
 * existing Mark Reviewed, checks unchanged), see approve refused with what is missing on a rule that isn't ready, change
 * a rule in your own words (the stub answer-fill engine → before/after → accept), and exclude a rule with a reason.
 */
const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';
test.skip(!!process.env.E2E_WEB_URL, 'Runs against the local e2e servers only (it builds its own fixture)');

test('one rule at a time: approve, change something, exclude', async ({ page }) => {
  test.setTimeout(240_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; pm: { email: string; password: string } };
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  // D-199: "Review rules one at a time" is on the "4. Review rules" tab.
  await page.goto(`${WEB}/projects/${fx.projectId}/policy?tab=review`);
  await page.getByRole('link', { name: 'Review rules one at a time' }).click();
  await page.waitForURL(/\/policy\/review/, { timeout: 30_000 });
  const screen = page.locator('[data-simple-review]');
  await expect(screen.locator('[data-simple-help]')).toContainText('✓ Correct, approve');

  // A rule that isn't ready: approve is greyed out and says what is missing.
  await screen.locator('[data-rule="R-E2E-TAXPAYER-ID"]').click();
  await expect(page.locator('[data-simple-rule] h2')).toHaveText('Taxpayer ID at account opening', { timeout: 30_000 });
  await expect(page.locator('[data-approve]')).toBeDisabled();
  await expect(page.locator('[data-blockers]')).toContainText('Before you can approve');
  await expect(page.locator('[data-understood]')).toContainText('Requires');

  // Change something, in your own words: the stub proposes, you accept, it is saved as an ordinary edit.
  await expect(page.locator('[data-simple-rule]')).toHaveAttribute('data-ready-state', 'ready', { timeout: 30_000 });
  await page.keyboard.press('c');
  const change = page.locator('[data-change-panel]');
  await change.getByLabel('Your answer').fill('For account opening, it covers both branch and remote.');
  await change.getByRole('button', { name: 'Fill from my answer (AI)' }).click();
  await expect(change.locator('[data-change="channels"]')).toContainText('branch, remote', { timeout: 15_000 });
  const accepted = page.waitForResponse((r) => r.url().includes('/accept') && r.request().method() === 'POST');
  await change.getByRole('button', { name: /^Accept( all.*)?$/ }).first().click();
  expect((await accepted).status()).toBe(200);

  // A ready rule: Correct, approve (key A), and the next rule opens.
  await screen.locator('[data-rule="R-E2E-RECORDS"]').click();
  await expect(page.locator('[data-simple-rule] h2')).toHaveText('Keep records', { timeout: 30_000 });
  await expect(page.locator('[data-approve]')).toBeEnabled();
  const approved = page.waitForResponse((r) => r.url().includes('/review') && r.request().method() === 'POST');
  await expect(page.locator('[data-simple-rule]')).toHaveAttribute('data-ready-state', 'ready', { timeout: 30_000 });
  await page.keyboard.press('a');
  expect((await approved).status()).toBe(200);
  await expect(page.locator('[data-simple-rule] h2')).not.toHaveText('Keep records', { timeout: 30_000 });
  await screen.getByLabel('Show').selectOption('approved');
  await expect(screen.locator('[data-rule="R-E2E-RECORDS"]')).toBeVisible({ timeout: 30_000 });

  // AI suggests → a person decides. SAR and CTR are suggested (the test stand-in); each shows its source and the AI's reason.
  await screen.getByLabel('Show').selectOption('exclude');
  const sar = screen.locator('[data-ai-suggestion="R-E2E-SAR-FILING"]');
  await expect(sar).toContainText('AI: AML work after the account is open', { timeout: 30_000 });
  await expect(sar).toContainText('Keep records for five years.');
  // Keep CTR: it goes back to "Needs my decision"; recorded, nothing else changes.
  await screen.locator('[data-ai-suggestion="R-E2E-CTR-REPORT"]').getByRole('button', { name: 'Keep (it belongs)' }).click();
  await expect(screen.locator('[data-ai-suggestion="R-E2E-CTR-REPORT"]')).toHaveCount(0, { timeout: 30_000 });
  // Agree with SAR: tick, Exclude selected, the reason is pre-filled from the AI and editable, confirm.
  await screen.getByRole('checkbox', { name: 'Select R-E2E-SAR-FILING' }).check();
  await screen.getByRole('button', { name: 'Exclude selected (1)' }).click();
  await expect(screen.getByLabel('Reason for R-E2E-SAR-FILING')).toHaveValue('AML, not account opening');
  const bulk = page.waitForResponse((r) => r.url().includes('/exclude-batch') && r.request().method() === 'POST');
  await screen.getByRole('button', { name: 'Exclude 1 rule' }).click();
  expect((await bulk).status()).toBe(200);
  await screen.getByLabel('Show').selectOption('excluded');
  await expect(screen.locator('[data-rule="R-E2E-SAR-FILING"]')).toBeVisible({ timeout: 30_000 });

  // A rule excluded on its own, with a reason from the dropdown (the kept CTR rule, now in "Needs my decision").
  await screen.getByLabel('Show').selectOption('decide');
  await screen.locator('[data-rule="R-E2E-CTR-REPORT"]').click();
  await expect(page.locator('[data-simple-rule] h2')).toHaveText('R-E2E-CTR-REPORT', { timeout: 30_000 });
  await expect(page.locator('[data-simple-rule]')).toHaveAttribute('data-ready-state', 'ready', { timeout: 30_000 });
  await page.keyboard.press('x');
  const panel = page.locator('[data-exclude-panel]');
  await panel.getByLabel('Why doesn’t this rule belong?').selectOption('AML, not account opening');
  const excluded = page.waitForResponse((r) => r.url().includes('/exclude') && r.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Exclude this rule' }).click();
  expect((await excluded).status()).toBe(200);
});

test('"What the AI understood": the AI pass (test stand-in) gives plain lines and an open question, only found words are kept', async ({ page }) => {
  test.setTimeout(240_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; flaggedRuleId: string; pm: { email: string; password: string } };
  // The pass on this test project only, with the deterministic stand-in (never a live model in tests).
  const env = { ...process.env, DATABASE_URL: process.env.E2E_DATABASE_URL ?? 'postgresql://praxis:praxis@localhost:5442/praxis_e2e', EVIDENCE_BUCKET: 'praxis-evidence', GCS_EMULATOR_HOST: 'http://localhost:4443', GCS_PROJECT_ID: 'praxis-local', VERTEX_PROJECT_ID: '', REDIS_URL: process.env.E2E_REDIS_URL ?? 'redis://localhost:6389/7', NODE_ENV: 'test' };
  const applied = JSON.parse(execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/understanding-pass.ts', '--stub', fx.projectId], { encoding: 'utf8', env, timeout: 180_000 }).trim().split('\n').pop()!) as { failed: string[]; questions: number };
  expect(applied.failed).toEqual([]);
  expect(applied.questions).toBeGreaterThan(0);
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/review?rule=${fx.flaggedRuleId}`);
  const lines = page.locator('[data-understood]');
  await expect(lines).toContainText('Synthetic bank policy (e2e)', { timeout: 30_000 }); // the AI's "Where" line
  await expect(lines).toContainText('Each applicant must give a taxpayer ID.');
  // The invented applicability words were not found, so they were never added as a quote.
  await expect(page.locator('[data-source]')).not.toContainText('words that are not in the document');
  await expect(page.locator('[data-question]').filter({ hasText: 'Does this apply to remote openings too?' })).toHaveCount(1);
});
