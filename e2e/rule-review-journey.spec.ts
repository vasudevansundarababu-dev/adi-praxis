import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

/**
 * Owner, 27 Nov 2026 ("you should build everything.. then give me to fix the rules"): the whole journey on a test
 * project, as an expert does it. AI suggests exclude → group tick → exclude; then the one-rule screen for 5 rules:
 * approve, change something, exclude, answer a question, "it always applies" (with the one-click fixes); then
 * "Confirm all ready" in the review queue and the policy library export (C1). The AI parts use the test stand-ins.
 */
const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';
test.skip(!!process.env.E2E_WEB_URL, 'Runs against the local e2e servers only (it builds its own fixture)');

test('AI suggests exclude → one rule at a time (approve, change, exclude, answer, always applies) → Confirm all ready → export C1', async ({ page }) => {
  test.setTimeout(300_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; documentId: string; documentVersionId: string; flaggedRuleId: string; readyRuleId: string; pm: { email: string; password: string } };
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  const api = (method: 'POST' | 'PUT', path: string, data: object) => page.request.fetch(`${WEB}/api/v1/projects/${fx.projectId}${path}`, { method, data, headers: { 'idempotency-key': randomUUID() } });

  // The document's library details (what the export needs), and two more ready rules for this journey.
  expect((await api('PUT', `/policy/documents/${fx.documentId}/library`, { kind: 'bank_policy', jurisdiction: 'US', effectiveFrom: '2026-01-01' })).status()).toBeLessThan(300);
  const complete = (k: string) => ({ documentVersionId: fx.documentVersionId, ruleKey: k, body: { title: k, requirement: 'Keep records for five years.', requirementType: 'obligation', visibility: 'agent_visible', applicability: { universal: true, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: null }, prerequisites: [], precedence: [], exceptions: { kind: 'none', items: [] }, effective: { from: '2026-01-01', to: null, conditionText: null }, evidenceNeeds: [], verificationHint: null, uncertainty: [], condition: null, library: { kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'case', scope: { process: 'account_opening' } } }, citations: [{ fieldPath: 'requirement', role: 'supports', quote: 'Keep records for five years.' }] });
  for (const k of ['R-E2E-J-EXCLUDE-ME', 'R-E2E-J-CONFIRM-IN-QUEUE']) expect((await api('POST', '/policy/rules', complete(k))).status()).toBe(201);

  // 1. AI suggests exclude → the group tick → Exclude selected (reasons pre-filled) → confirm.
  await page.goto(`${WEB}/projects/${fx.projectId}/policy`);
  await page.getByRole('link', { name: 'Review rules one at a time' }).click();
  await page.waitForURL(/\/policy\/review/);
  const screen = page.locator('[data-simple-review]');
  await screen.getByLabel('Show').selectOption('exclude');
  const aml = screen.locator('[data-exclude-group="aml_after_opening"]');
  await expect(aml).toContainText('AML, after the account is open (2)', { timeout: 30_000 });
  await aml.getByRole('button', { name: /Tick the 2 the AI is sure of/ }).click();
  await screen.getByRole('button', { name: 'Exclude selected (2)' }).click();
  await expect(screen.getByLabel('Reason for R-E2E-SAR-FILING')).toHaveValue('AML, not account opening');
  const bulk = page.waitForResponse((r) => r.url().includes('/exclude-batch'));
  await screen.getByRole('button', { name: 'Exclude 2 rules' }).click();
  expect((await bulk).status()).toBe(200);

  // 2. One rule at a time.
  const openRule = async (key: string) => {
    await page.goto(`${WEB}/projects/${fx.projectId}/policy/review?show=decide`);
    await page.locator(`[data-rule="${key}"]`).click();
    await expect(page.locator('[data-simple-rule] .font-mono').first()).toHaveText(key, { timeout: 30_000 });
  };
  const saved = () => page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/policy/rules/'));

  // 2a. Approve a rule that is ready.
  await openRule('R-E2E-RECORDS');
  const approve1 = page.waitForResponse((r) => r.url().endsWith('/review') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '✓ Correct, approve' }).click();
  expect((await approve1).status()).toBe(200);

  // 2b. Answer the open question (saved verbatim), change something, then the one-click fixes incl. "it always applies".
  await openRule('R-E2E-TAXPAYER-ID');
  const question = page.locator('[data-question]').first();
  await question.getByLabel('Your answer').fill('Yes, for every applicant at opening.');
  await question.getByRole('button', { name: 'Save answer' }).click();
  await expect(question.locator('[data-answer]').first()).toContainText('✓ Answered by', { timeout: 15_000 });
  await page.getByRole('button', { name: '✎ Change something' }).click();
  const change = page.locator('[data-change-panel]');
  await change.getByLabel('Your answer').fill('For account opening, it covers both branch and remote.');
  await change.getByRole('button', { name: 'Fill from my answer (AI)' }).click();
  const accepted = page.waitForResponse((r) => r.url().includes('/accept'));
  await change.getByRole('button', { name: /Accept all/ }).click();
  expect((await accepted).status()).toBe(200);
  await openRule('R-E2E-TAXPAYER-ID');
  const fixes = page.locator('[data-quick-fixes]');
  let s = saved();
  await fixes.locator('[data-quick-fix="condition"]').getByRole('button', { name: 'It always applies' }).click();
  expect((await s).status()).toBe(200);
  await expect(page.locator('[data-understood]')).toContainText('Every application (always applies)', { timeout: 30_000 });
  await fixes.locator('[data-quick-fix="issuer"]').getByRole('combobox').selectOption('bank');
  s = saved();
  await fixes.locator('[data-quick-fix="issuer"]').getByRole('button', { name: 'Save' }).click();
  expect((await s).status()).toBe(200);
  await fixes.locator('[data-quick-fix="jurisdiction"]').getByLabel('Jurisdiction').fill('US');
  s = saved();
  await fixes.locator('[data-quick-fix="jurisdiction"]').getByRole('button', { name: 'Save' }).click();
  expect((await s).status()).toBe(200);
  await expect(page.locator('[data-quick-fixes]')).toHaveCount(0, { timeout: 30_000 });
  const approve2 = page.waitForResponse((r) => r.url().endsWith('/review') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '✓ Correct, approve' }).click();
  expect((await approve2).status()).toBe(200);

  // 2c. Exclude one with a typed reason.
  await openRule('R-E2E-J-EXCLUDE-ME');
  await page.getByRole('button', { name: '✕ Exclude' }).click();
  const panel = page.locator('[data-exclude-panel]');
  await panel.getByLabel('Why doesn’t this rule belong?').selectOption('Other');
  await panel.getByLabel('Your reason').fill('Not relevant to retail onboarding');
  const ex = page.waitForResponse((r) => r.url().includes('/exclude') && r.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Exclude this rule' }).click();
  expect((await ex).status()).toBe(200);

  // 3. Confirm all ready in the review queue (the last rule), then export the policy library (C1).
  await page.goto(`${WEB}/projects/${fx.projectId}/policy#review-queue`);
  const queue = page.locator('[data-review-queue]');
  await queue.getByRole('button', { name: 'Confirm all ready (1)' }).click({ timeout: 30_000 });
  const confirmed = page.waitForResponse((r) => r.url().includes('/apply-batch'));
  await queue.getByRole('button', { name: 'Yes, confirm 1' }).click();
  expect((await confirmed).status()).toBe(200);
  await page.reload();
  const exported = page.waitForResponse((r) => r.url().includes('/library-exports') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Export policy library (C1)' }).click();
  const res = await exported;
  expect(res.status(), await res.text()).toBe(201);
  expect(((await res.json()) as { rules: number }).rules).toBe(3);
});
