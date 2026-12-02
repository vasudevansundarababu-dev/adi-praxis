import { docxWithText } from '../apps/api/test/documents';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('JD import reports processing and results beside the upload control', async ({ page, request }) => {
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
  await page.goto(`http://localhost:3300/projects/${p.id}/opportunity`);
  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Import a JD document (optional)' }) });
  const input = section.getByLabel('JD document');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let uploads = 0;
  await page.route('**/opportunity/documents', async (route) => {
    uploads++;
    if (uploads === 1) { await gate; return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'Synthetic import failure' }) }); }
    if (uploads === 2) return route.abort('failed');
    return route.continue();
  });
  const buffer = await docxWithText('Synthetic KYC analyst job description. Review fictional records and write clear synthetic decisions.');
  const file = (name: string) => ({ name, mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer });
  await input.setInputFiles(file('delayed.docx'));
  await expect(section.getByRole('status')).toHaveText('Uploading and processing your document…');
  await expect(input).toBeDisabled();
  release();
  await expect(section.getByRole('alert')).toHaveText('Synthetic import failure');
  await expect(input).toBeEnabled();
  await input.setInputFiles(file('network.docx'));
  await expect(section.getByRole('alert')).toContainText('Check your connection');
  await expect(input).toBeEnabled();
  await input.setInputFiles(file('success.docx'));
  await expect(section.getByRole('status')).toHaveText('Document imported. Review the extracted text below before using it.');
  await expect(section.getByRole('button', { name: 'Confirm text', exact: true })).toBeVisible();
  await expect(input).toBeDisabled();
});
