import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

test('duplicate careers application explains next steps without creating another application', async ({ page, request }) => {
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
  await post(`/projects/${p.id}/sme-supply`, { enabled: true });
  const req = await post('/requisitions', { projectId: p.id, title: 'Synthetic role', summary: 'Synthetic application regression', domain: 'banking', tier: 'ANNOTATOR', headcount: 10, languages: ['en'], jurisdictions: ['IN'], minimumRequirements: { minYears: 2, qualifications: [], licenceRequired: false }, directChannel: true });
  await post(`/requisitions/${req.id}/transition`, { to: 'OPEN' });
  const candidate = 'http://localhost:3301';
  const cp = async (path: string, data: object) => {
    const r = await page.request.post(candidate + '/api/v1' + path, { data, headers: { 'idempotency-key': randomUUID() } });
    expect(r.ok(), await r.text()).toBeTruthy(); return r.json();
  };
  const token = await cp('/auth/dev/google-token', { email: `duplicate.${randomUUID()}@example.test`, name: 'Synthetic applicant' });
  await cp('/auth/google', { credential: token.credential, adultAttested: true });
  await cp(`/me/requisitions/${req.id}/apply`, { experienceSummary: 'Five years of synthetic KYC reviews.', experienceYears: 5, country: 'IN', languages: ['en'], consent: true });
  await page.goto(`${candidate}/careers/requisitions/${req.id}`);
  await page.getByLabel('Your relevant experience, in a few sentences').fill('Five years of synthetic KYC reviews.');
  await page.getByLabel('Years of relevant experience').fill('5');
  await page.getByLabel('Country you work from').selectOption('IN');
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: /Apply and continue/ }).click();
  const alert = page.locator('form').getByRole('alert');
  await expect(alert).toContainText('You already have an application for this role.');
  await expect(alert).not.toContainText('This candidate');
  await expect(alert.getByRole('link', { name: 'Go to your home page' })).toHaveAttribute('href', '/home');
  await alert.getByRole('link').click();
  await expect(page).toHaveURL(/\/home$/);
});
