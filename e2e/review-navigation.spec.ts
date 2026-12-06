import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

/**
 * Owner, 27 Nov 2026: "after approve it should go to next rule"; "it should keep updating the count"; "no option to
 * choose N"; "When I go to Advanced and the rule page, I should have a back button that goes back to the same page I
 * came from, highlighting the record I was editing." Fixture: scripts/e2e-policy-library.ts plus three ready rules.
 */
const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';
test.skip(!!process.env.E2E_WEB_URL, 'Runs against the local e2e servers only (it builds its own fixture)');

type Fx = { projectId: string; documentId: string; documentVersionId: string; pm: { email: string; password: string } };
async function setUp(page: Page) {
  const fx = JSON.parse(execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!) as Fx;
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  const api = (method: 'POST' | 'PUT', path: string, data: object) => page.request.fetch(`${WEB}/api/v1/projects/${fx.projectId}${path}`, { method, data, headers: { 'idempotency-key': randomUUID() } });
  expect((await api('PUT', `/policy/documents/${fx.documentId}/library`, { kind: 'bank_policy', jurisdiction: 'US', effectiveFrom: '2026-01-01' })).status()).toBeLessThan(300);
  for (const k of ['R-E2E-NAV-1', 'R-E2E-NAV-2', 'R-E2E-NAV-3']) {
    const r = await api('POST', '/policy/rules', { documentVersionId: fx.documentVersionId, ruleKey: k, body: { title: k, requirement: 'Keep records for five years.', requirementType: 'obligation', visibility: 'agent_visible', applicability: { universal: true, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: null }, prerequisites: [], precedence: [], exceptions: { kind: 'none', items: [] }, effective: { from: '2026-01-01', to: null, conditionText: null }, evidenceNeeds: [], verificationHint: null, uncertainty: [], condition: null, library: { kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'case', scope: { process: 'account_opening' } } }, citations: [{ fieldPath: 'requirement', role: 'supports', quote: 'Keep records for five years.' }] });
    expect(r.status(), await r.text()).toBe(201);
  }
  return fx;
}
const ready = (page: Page) => expect(page.locator('[data-simple-rule]')).toHaveAttribute('data-ready-state', 'ready', { timeout: 30_000 });
const openKey = (page: Page) => page.locator('[data-simple-rule] .font-mono').first();
const decideCount = async (page: Page) => Number(/Needs my decision \((\d+)\)/.exec((await page.getByLabel('Show').locator('option[value="decide"]').textContent()) ?? '')?.[1]);

test('after approve the next rule opens, the counts update from the server; Previous and Next move within the list', async ({ page }) => {
  test.setTimeout(300_000);
  const fx = await setUp(page);
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/review?show=decide&q=NAV`);
  await page.locator('[data-rule="R-E2E-NAV-1"]').click();
  await expect(openKey(page)).toHaveText('R-E2E-NAV-1', { timeout: 30_000 });
  await ready(page);
  const before = await decideCount(page);
  const approvedBefore = Number(/(\d+) approved/.exec((await page.locator('[data-progress]').textContent()) ?? '')?.[1]);
  await expect(page.locator('[data-keys]')).toContainText('N next');

  // Next / Previous buttons (and the keys) move within the searched list.
  await page.locator('[data-next]').click();
  await expect(openKey(page)).toHaveText('R-E2E-NAV-2', { timeout: 30_000 });
  await page.locator('[data-prev]').click();
  await expect(openKey(page)).toHaveText('R-E2E-NAV-1', { timeout: 30_000 });
  await ready(page);

  // Approve: the next rule in the list opens at once; the status line says where you are; counts and badges update.
  const ok = page.waitForResponse((r) => r.url().endsWith('/review') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '✓ Correct, approve' }).click();
  expect((await ok).status()).toBe(200);
  await expect(openKey(page)).toHaveText('R-E2E-NAV-2', { timeout: 30_000 });
  await expect(page.getByRole('status').filter({ hasText: 'Approved: R-E2E-NAV-1.' })).toContainText('Rule 1 of 2.');
  await expect.poll(() => decideCount(page), { timeout: 30_000 }).toBe(before - 1);
  await expect(page.locator('[data-progress]')).toContainText(`${approvedBefore + 1} approved`);
  await expect(page.locator('[data-rule="R-E2E-NAV-1"]')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('q')).toBe('NAV');

  // Approve the last two: "All done in this list", with the way to finish.
  for (const k of ['R-E2E-NAV-2', 'R-E2E-NAV-3']) {
    await expect(openKey(page)).toHaveText(k, { timeout: 30_000 });
    await ready(page);
    const done = page.waitForResponse((r) => r.url().endsWith('/review') && r.request().method() === 'POST');
    await page.getByRole('button', { name: '✓ Correct, approve' }).click();
    expect((await done).status()).toBe(200);
  }
  await expect(page.locator('[data-all-done]')).toContainText('All done in this list', { timeout: 30_000 });
  await expect(page.locator('[data-all-done]').getByRole('link', { name: 'Confirm all ready' })).toBeVisible();
  await expect(page.getByLabel('Show').locator('option[value="approved"]')).toContainText(/Approved \(\d+\)/);
});

test('Back from the full rule page (and the browser’s Back) returns to the same list with the rule highlighted; Back to the review queue', async ({ page }) => {
  test.setTimeout(300_000);
  const fx = await setUp(page);
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/review?show=decide`);
  await page.getByLabel('Search').fill('NAV');
  await page.locator('[data-rule="R-E2E-NAV-2"]').click();
  await expect(openKey(page)).toHaveText('R-E2E-NAV-2', { timeout: 30_000 });
  await ready(page);
  const here = new URL(page.url());
  expect(here.searchParams.get('q')).toBe('NAV');
  const ruleId = here.searchParams.get('rule')!;

  // Advanced → the full rule page → "← Back to review": the same list, search and rule, highlighted.
  await page.getByText('Advanced: every field and the source details').click();
  await page.locator('[data-full-rule-page]').click();
  await page.waitForURL(/\/policy\/rules\//);
  await page.locator('[data-back]').click();
  await page.waitForURL(/\/policy\/review/);
  await expect(openKey(page)).toHaveText('R-E2E-NAV-2', { timeout: 30_000 });
  await expect(page.getByLabel('Search')).toHaveValue('NAV');
  await expect(page.locator(`[data-rule-id="${ruleId}"]`)).toHaveClass(/outline-success/);
  await expect(page.locator(`[data-rule-id="${ruleId}"]`)).toBeInViewport();
  // The browser's Back does the same.
  await page.getByText('Advanced: every field and the source details').click();
  await page.locator('[data-full-rule-page]').click();
  await page.waitForURL(/\/policy\/rules\//);
  await page.goBack();
  await page.waitForURL(/\/policy\/review/);
  await expect(openKey(page)).toHaveText('R-E2E-NAV-2', { timeout: 30_000 });
  expect(new URL(page.url()).searchParams.get('q')).toBe('NAV');

  // From the review queue: Back returns to the queue with its filter and the row highlighted.
  await page.goto(`${WEB}/projects/${fx.projectId}/policy#review-queue`);
  await page.locator('#q-text').fill('NAV-3');
  const row = page.locator('[data-queue-row]').filter({ hasText: 'R-E2E-NAV-3' });
  await row.getByRole('link').first().click();
  await page.waitForURL(/\/policy\/review/);
  await expect(openKey(page)).toHaveText('R-E2E-NAV-3', { timeout: 30_000 });
  console.log('screen url', page.url());
  await page.locator('[data-back]').click({ timeout: 30_000 });
  await page.waitForURL(/hl=/);
  await expect(page.locator('#q-text')).toHaveValue('NAV-3');
  await expect(page.locator('[data-queue-row]').filter({ hasText: 'R-E2E-NAV-3' })).toHaveClass(/outline-success/);
});

test('a rule changed behind the screen (the system filled it in, or someone saved it): Correct reloads it and approves in the same click', async ({ page }) => {
  test.setTimeout(300_000);
  const fx = await setUp(page);
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/review?show=decide&q=NAV-1`);
  await page.locator('[data-rule="R-E2E-NAV-1"]').click();
  await expect(openKey(page)).toHaveText('R-E2E-NAV-1', { timeout: 30_000 });
  await ready(page);
  // Someone else saves the rule now (a new content hash the page doesn't have).
  await page.waitForURL(/[?&]rule=[0-9a-f-]{36}/);
  const ruleId = new URL(page.url()).searchParams.get('rule')!;
  const d = (await (await page.request.get(`${WEB}/api/v1/projects/${fx.projectId}/policy/rules/${ruleId}`)).json()) as { contentHash: string; body: Record<string, unknown>; citations: { documentVersionId: string; fieldPath: string; role: string; quote: string }[] };
  const put = await page.request.fetch(`${WEB}/api/v1/projects/${fx.projectId}/policy/rules/${ruleId}`, { method: 'PUT', headers: { 'idempotency-key': randomUUID() }, data: { expectedContentHash: d.contentHash, body: { ...d.body, title: 'R-E2E-NAV-1 (saved elsewhere)' }, citations: d.citations.map((c) => ({ documentVersionId: c.documentVersionId, fieldPath: c.fieldPath, role: c.role, quote: c.quote, section: null })) } });
  expect(put.status(), await put.text()).toBe(200);
  // One click: the stale approve is refused (409), the screen reloads the rule and approves it.
  const statuses: number[] = [];
  page.on('response', (r) => { if (r.url().endsWith('/review') && r.request().method() === 'POST') statuses.push(r.status()); });
  await page.getByRole('button', { name: '✓ Correct, approve' }).click();
  await expect.poll(() => statuses, { timeout: 30_000 }).toEqual([409, 200]);
  await expect(page.getByRole('status').filter({ hasText: 'Approved:' })).toBeVisible();
  await expect(page.getByText('Something went wrong')).toHaveCount(0);
});
