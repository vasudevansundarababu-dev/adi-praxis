import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';

/**
 * "Move to the newer version" (owner, 28 Nov 2026; D-131), Admin only. The project, its two approved tasks and the newer
 * version of the same template are real (scripts/e2e-template-move.ts). Nothing reaches a live service.
 */
const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';

interface Fixture {
  projectId: string;
  admin: { email: string; password: string };
  pm: { email: string; password: string };
  fromVersion: number;
  toVersion: number;
  taskIds: string[];
}

function fixture(): Fixture {
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-template-move.ts'], { encoding: 'utf8', timeout: 180_000 });
  return JSON.parse(out.trim().split('\n').pop()!) as Fixture;
}

async function signIn(page: Page, who: { email: string; password: string }) {
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(who.email);
  await page.getByLabel('Password').fill(who.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible({
    timeout: 30_000,
  });
}

test('an Admin moves a submitted project to the newer version of the same use case; the approved words carry forward and wait for approval', async ({ browser }) => {
  test.skip(!!process.env.E2E_WEB_URL, 'isolated local fixture only');
  test.setTimeout(240_000);
  const f = fixture();

  // A PM sees no move and can't call it.
  const pmPage = await (await browser.newContext()).newPage();
  await signIn(pmPage, f.pm);
  await pmPage.goto(`${WEB}/projects/${f.projectId}`);
  await expect(pmPage.getByRole('heading', { name: /Newer template version/ })).toHaveCount(0);
  expect((await pmPage.request.get(`${WEB}/api/v1/projects/${f.projectId}/template-move`)).status()).toBe(403);

  const page = await (await browser.newContext()).newPage();
  await signIn(page, f.admin);
  for (const id of f.taskIds) expect((await (await page.request.get(`${WEB}/api/v1/projects/${f.projectId}/forge-tasks/${id}`)).json()).status).toBe('ACCEPTED');

  await page.goto(`${WEB}/projects/${f.projectId}`);
  const panel = page.locator('[data-template-move]');
  await expect(
    panel.getByRole('heading', {
      name: `Newer template version: version ${f.toVersion}`,
    }),
  ).toBeVisible({ timeout: 30_000 });
  // The help text says what it does, with an example.
  await expect(panel).toContainText('without any work from the SMEs');
  await expect(panel).toContainText('Example: KYC Judgment v1 version 4 → 6');
  await expect(panel).toContainText(`Version ${f.fromVersion}`);
  await expect(panel.getByRole('heading', { name: /Carried forward \(2\)/ })).toBeVisible();

  await panel.getByRole('button', { name: 'Move to the newer version' }).click();
  await expect(panel.getByRole('group', { name: 'Confirm the move' })).toContainText('the SMEs do nothing');
  await panel.getByRole('button', { name: `Yes, move to version ${f.toVersion}` }).click();
  await expect(page.locator('[data-template-moved]')).toContainText(`2 carried tasks wait for your approval on version ${f.toVersion}`, { timeout: 30_000 });

  // The project is on the newer version, nothing further is offered, and both tasks wait for review.
  const state = await (await page.request.get(`${WEB}/api/v1/projects/${f.projectId}/template-move`)).json();
  expect(state).toMatchObject({
    current: { version: f.toVersion },
    successor: null,
    canMove: false,
  });
  await page.reload();
  await expect(page.locator('[data-template-move]')).toHaveCount(0);
  await expect(page.locator('[data-template-moved]').getByRole('listitem')).toHaveCount(2);
  for (const id of f.taskIds) {
    const d = await (await page.request.get(`${WEB}/api/v1/projects/${f.projectId}/forge-tasks/${id}`)).json();
    expect(d.status).toBe('SUBMITTED');
  }

  // Moving again is a no-op (idempotent).
  const again = await page.request.post(`${WEB}/api/v1/projects/${f.projectId}/template-move`, {
    data: { toTemplateId: state.current.templateId },
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  expect(again.status()).toBe(200);
  expect((await again.json()).outcome).toBe('already_moved');

  // The Admin approves one: its new record is on the newer version, with the same words.
  const t = f.taskIds[0]!;
  const d = await (await page.request.get(`${WEB}/api/v1/projects/${f.projectId}/forge-tasks/${t}`)).json();
  const allTrue = {
    realistic: true,
    correct: true,
    coversSlot: true,
    difficultyFair: true,
    distinct: true,
    rubricCatches: true,
  };
  const ok = await page.request.post(`${WEB}/api/v1/projects/${f.projectId}/tasks/${t}/decision`, {
    data: {
      expectedVersion: d.expectedVersion,
      expectedRevision: d.expectedRevision,
      decision: 'APPROVE',
      checklist: allTrue,
      duplicateDecision: 'ACCEPT_AS_DISTINCT',
    },
    headers: { 'idempotency-key': crypto.randomUUID() },
  });
  expect(ok.status(), await ok.text()).toBeLessThan(300);
  expect((await (await page.request.get(`${WEB}/api/v1/projects/${f.projectId}/forge-tasks/${t}`)).json()).status).toBe('ACCEPTED');
  await page.reload();
  await expect(page.locator('[data-template-moved]').getByRole('listitem')).toHaveCount(1);
});
