import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { base, gatedBackend } from './authoring-fixtures';

/**
 * E-021 (owner approved 30 Nov 2026): projects and tasks built from the template's own sections, in the real screens.
 * The templates, projects, setup and task reads are real (scripts/e2e-template-driven.ts, TEST content); the SME's saves
 * behind the staffing gate are served in the test, as in the other authoring journeys. Nothing reaches a live service.
 */
const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';
test.skip(!!process.env.E2E_WEB_URL, 'isolated local fixture only');

const script = (...args: string[]) => JSON.parse(execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-template-driven.ts', ...args], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!);

async function signIn(page: Page, who: { email: string; password: string }) {
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible({ timeout: 30_000 });
}

/** An SME signed in to the SME app (mock Google), with a TEST task on a project that is set up or not. */
async function smeTask(page: Page, readiness: 'ready' | 'not-ready') {
  const token = await (await page.request.post(`${base}/api/v1/auth/dev/google-token`, { data: { email: `e021.${randomUUID()}@example.test`, name: 'E-021 author (TEST)' } })).json();
  const signed = await (await page.request.post(`${base}/api/v1/auth/google`, { data: { credential: token.credential, adultAttested: true } })).json();
  return script('sme', signed.id, readiness) as { taskId: string; projectId: string };
}

test('the PM’s Setup tab: one tab per project section in the template’s order, readiness, and the template’s own environment', async ({ page }) => {
  test.setTimeout(240_000);
  const f = script('console') as { pm: { email: string; password: string }; ready: string; notReady: string };
  await signIn(page, f.pm);

  await page.goto(`${WEB}/projects/${f.notReady}?tab=setup`);
  await expect(page.getByText('Task authoring opens when all pass.')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[role="tab"][data-tab]')).toHaveCount(6);
  expect(await page.locator('[role="tab"][data-tab]').evaluateAll((els) => els.map((e) => e.getAttribute('data-tab')))).toEqual(['profiles', 'rules', 'sops', 'environment', 'rubric_defaults', 'review_policy']);

  await page.goto(`${WEB}/projects/${f.ready}?tab=setup&section=environment`);
  await expect(page.getByText('6 of 6 sections pass')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Task authoring is open.')).toBeVisible();
  // This TEST template names no environment of its own (no Studio spec), so the bound one is shown as the PM set it.
  await expect(page.getByLabel(/^Environment \*/)).toHaveValue('aml-uc2-env');

  await page.goto(`${WEB}/projects/${f.ready}?tab=setup&section=profiles`);
  await expect(page.locator('[data-profile="next-bank-us"]')).toBeVisible({ timeout: 30_000 });
});

test('the SME writes a task in the template’s sections; View as agent shows the profile’s visible parts and never the keys', async ({ page }) => {
  test.setTimeout(240_000);
  const { taskId } = await smeTask(page, 'ready');
  await gatedBackend(page, taskId);
  await page.goto(`${base}/tasks/${taskId}`);
  const nav = page.getByRole('navigation', { name: 'Task sections' });
  await expect(nav).toBeVisible({ timeout: 30_000 });
  // The sections editor is the task's only editor: no Classic or Chatbot view (D-156).
  await expect(page.getByLabel('Authoring view')).toHaveCount(0);
  for (const step of ['1. Scenario', '2. Facts', '3. Primary and conditional SOPs', '4. Decision points', '5. Test cases', '6. Rubric', '7. Check and submit']) await expect(nav.getByRole('button', { name: new RegExp(`^${step.replace('.', '\\.')}`) })).toBeVisible();

  await page.getByLabel(/^Task title/).fill('I01 Investigate an escalated pattern (TEST)');
  await nav.getByRole('button', { name: /^2\. Facts/ }).click();
  await page.getByLabel(/^Profile/).selectOption('next-bank-us');
  await page.getByRole('button', { name: 'View as agent' }).click();
  const agent = page.locator('[data-agent-view]');
  await expect(agent).toContainText('Next Bank US (TEST) (NB-US)');
  await expect(agent).toContainText('profile: Business calendar');
  await expect(agent).toContainText('Not shown to the agent:');
  await expect(agent).not.toContainText('Verified bank records');
  await page.getByRole('button', { name: 'Back to the form' }).click();

  await nav.getByRole('button', { name: /^5\. Test cases/ }).click();
  await page.getByRole('button', { name: 'Add a case' }).click();
  await expect(page.getByLabel(/^Dataset version/)).toHaveValue('1');
  await expect(page.getByLabel(/^Base fixture/).locator('option')).toHaveText(['Choose…', 'INV-101', 'INV-201']);
  await expect(page.locator('datalist#template-tools option')).toHaveCount(2);
  await expect(page.getByLabel(/^Expected decision/)).toBeVisible();
});

test('until the project’s setup is finished the SME can read the form but not write it', async ({ page }) => {
  test.setTimeout(240_000);
  const { taskId } = await smeTask(page, 'not-ready');
  await gatedBackend(page, taskId);
  await page.goto(`${base}/tasks/${taskId}`);
  await expect(page.getByText('The project’s setup is not finished yet. You can read the form now and write the task as soon as the PM finishes the setup.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel(/^Task title/)).toBeDisabled();
});
