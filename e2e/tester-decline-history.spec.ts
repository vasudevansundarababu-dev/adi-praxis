import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('staffing board displays prior decline separately from current availability', async ({ page, request }) => {
  test.skip(!!process.env.E2E_WEB_URL, 'Isolated local fixture only');
  const base = 'http://localhost:3300/api/v1';
  const post = async (path: string, data: object = {}) => {
    const r = await request.post(base + path, { data, headers: { 'idempotency-key': randomUUID() } });
    expect(r.ok(), await r.text()).toBeTruthy();
    return r.json();
  };
  await post('/auth/login', { email: 'pagination@e2e.local', password: 'pagination-local-password' });
  const domain = await post('/domains', { name: 'Duplicate ' + randomUUID() });
  const t = await post('/templates', { domainId: domain.id, workflowName: 'KYC', primaryWork: 'x', verificationCriteria: 'x', humanGate: 'x', defaultTptMinutes: 60, skills: ['KYC'], taskModes: ['AUTHORING'] });
  await post(`/templates/${t.id}/publish`);
  const jd = await post('/job-descriptions', { title: 'Synthetic KYC', responsibilities: 'Synthetic cases', skills: ['KYC'], wagePerTask: 1, wageCurrency: 'USD', locationType: 'REMOTE' });
  const date = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  const p = await post('/projects', { templateId: t.id, name: 'Duplicate ' + randomUUID(), distinctTarget: 8, maxPerExpert: 4, tptMinutes: 60, startDate: date(1), endDate: date(30), jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['IN'], required: false }] });
  for (const step of ['submit', 'match', 'opportunity/publish']) await post(`/projects/${p.id}/${step}`);
  await page.goto('http://localhost:3300/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill('pagination@e2e.local');
  await page.getByLabel('Password').fill('pagination-local-password');
  await page.getByRole('button', { name: /sign in/i }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.goto(`http://localhost:3300/projects/${p.id}/staffing`);
  await expect(page.getByText('No eligible experts yet.', { exact: false })).toContainText('Required filters, such as country, can exclude an otherwise selected and onboarded expert.');
  await expect(page.getByText('No eligible experts yet.', { exact: false })).toContainText('Review the project requirements and re-run match');
  execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-decline.ts', p.id], { stdio: 'pipe' });
  await page.reload();
  const declined = page.getByRole('row').filter({ hasText: 'Synthetic declined expert' });
  await expect(declined).toContainText('Previously declined: Synthetic: not available this month');
  await expect(declined).toContainText('Available');
  const available = page.getByRole('row').filter({ hasText: 'Synthetic available expert' });
  await expect(available).toContainText('Available');
  await expect(available).not.toContainText('Previously declined');
});
