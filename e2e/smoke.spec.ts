import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';
const CANDIDATE = process.env.E2E_CANDIDATE_URL ?? 'http://localhost:3301';
const EXTERNAL = !!process.env.E2E_WEB_URL;
const ADMIN = { email: process.env.E2E_ADMIN_EMAIL ?? 'admin@e2e.local', password: process.env.E2E_ADMIN_PASSWORD ?? 'e2e-admin-password' };
const PM = { email: process.env.E2E_PM_EMAIL ?? 'pm@e2e.local', password: process.env.E2E_PM_PASSWORD ?? 'e2e-pm-password' };

test.describe('console smoke', () => {
  test('an Admin signs in and sees the console for their role', async ({ page }) => {
    await page.goto(`${WEB}/login`);
    await page.waitForLoadState('networkidle'); // let the form hydrate before submitting it
    await expect(page).toHaveTitle(/Authoring · ADI Labs Forge/);
    await page.getByLabel('Email').fill(ADMIN.email);
    await page.getByLabel('Password').fill(ADMIN.password);
    await page.getByRole('button', { name: /sign in/i }).click();
    // Two-level menu: groups on the top row, the chosen group's pages on the second row.
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Projects' })).toBeVisible({ timeout: 30_000 });
    await expect(nav.getByRole('link', { name: 'Admin' })).toBeVisible();
    // MVP1 Home ("Welcome, …") has its own "New project" link: wait for the Projects page before using its link,
    // or the test clicks Home's link while the Projects navigation is still in flight.
    await nav.getByRole('link', { name: 'Projects' }).click();
    await page.waitForURL(/\/projects(\?|$)/);
    await expect(page.getByRole('link', { name: /new project/i })).toBeVisible();
    await page.getByRole('link', { name: /new project/i }).click();
    await page.waitForURL(/\/projects\/new(\?|$)/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(/project/i);
    // D-024 (owner, 23 Nov 2026): Templates is its own top-level menu item, right after Projects.
    await nav.getByRole('link', { name: 'Templates' }).click();
    // Each page compiles on its first visit to the dev server: wait for the navigation, not a fixed 5 s.
    await page.waitForURL(/\/templates(\?|$)/, { timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Harbor Templates Directory', { timeout: 30_000 });
    // S1-12, S1-13: templates and domains come only from the seed and Save Variant.
    await expect(page.getByRole('main').getByText(/new template|add domain/i)).toHaveCount(0);
    await expect(nav.getByRole('link', { name: 'Templates' })).toHaveAttribute('aria-current', 'true');
    await nav.getByRole('link', { name: 'Projects' }).click();
    await page.getByRole('navigation', { name: 'Projects pages' }).getByRole('link', { name: 'Approved exports' }).click();
    await page.waitForURL(/\/dataset(\?|$)/, { timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Approved task exports', { timeout: 30_000 });
    await expect(page.getByRole('link', { name: 'Download existing NDJSON dataset' })).toBeVisible();
  });

  test('the Support Bot explains the screen, including which fields are required', async ({ page }) => {
    test.skip(EXTERNAL, 'the local mock assistant answers only in local runs');
    await page.goto(`${WEB}/login`);
    await page.waitForLoadState('networkidle'); // let the form hydrate before submitting it
    await page.getByLabel('Email').fill(ADMIN.email);
    await page.getByLabel('Password').fill(ADMIN.password);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible({ timeout: 30_000 });
    await page.goto(`${WEB}/users`);
    // In the dev server a page compiled for another test can force a full reload; ask once the page has settled.
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'Help' }).click();
    const panel = page.getByRole('dialog', { name: 'Support Bot' });
    await panel.getByRole('button', { name: 'What do I need to fill in on this screen?' }).click();
    await expect(panel.getByText(/Local assistant/)).toBeVisible({ timeout: 30_000 });
    await panel.getByLabel('Your question').fill('Which roles exist?');
    await panel.getByRole('button', { name: 'Ask' }).click();
    await expect(panel.getByText(/ROLES\./)).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
  });

  test('a PM does not see Admin areas, and a wrong password is refused', async ({ page }) => {
    await page.goto(`${WEB}/login`);
    await page.waitForLoadState('networkidle'); // let the form hydrate before submitting it
    await page.getByLabel('Email').fill(PM.email);
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page.locator('form').getByRole('alert')).toBeVisible(); // the form's error, not Next's route announcer
    await page.getByLabel('Password').fill(PM.password);
    await page.getByRole('button', { name: /sign in/i }).click();
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Projects' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Admin' })).toHaveCount(0);
  });
});

test('a prepared synthetic project exposes its unapproved draft download in the normal UI', async ({ page }) => {
  test.skip(EXTERNAL, 'isolated local software fixture only');
  const call = async (method: 'GET' | 'POST', path: string, data?: object) => {
    const r = await page.request.fetch(`${WEB}/api/v1${path}`, { method, ...(method === 'GET' ? {} : { data: data ?? {} }), headers: { 'idempotency-key': randomUUID() } });
    expect(r.ok(), await r.text()).toBeTruthy();
    return r.json();
  };
  await call('POST', '/auth/login', ADMIN);
  const domains = await call('GET', '/domains');
  const domain = domains.items.find((d: { name: string }) => d.name === 'Marketing') ?? await call('POST', '/domains', { name: 'Marketing' });
  const templates = await call('GET', '/templates');
  let template = templates.items.find((t: { workflowName: string; domainId: string }) => t.workflowName === 'Structured decision authoring' && t.domainId === domain.id);
  if (!template) template = await call('POST', '/templates', { domainId: domain.id, workflowName: 'Structured decision authoring', primaryWork: 'Original synthetic marketing decision.', verificationCriteria: 'Explicit executable rules and references.', humanGate: 'Admin acceptance records the actual decision.', defaultTptMinutes: 30, skills: ['Marketing'], taskModes: ['AUTHORING'], openSlotShare: 0, coverageDimensions: { dimensions: [{ key: 'scenario', label: 'Scenario', values: ['launch'] }], cells: [{ tags: { scenario: 'launch' }, quota: 1, required: true }] }, edgeCaseCatalog: [] });
  if (template.status === 'DRAFT') await call('POST', `/templates/${template.id}/publish`);
  const jd = await call('POST', '/job-descriptions', { title: 'Synthetic marketing author', responsibilities: 'Author original fictional tasks.', skills: ['Marketing'], wagePerTask: 1, wageCurrency: 'USD', locationType: 'REMOTE' });
  const date = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  const project = await call('POST', '/projects', { authoringExperience: 'BOTH', templateId: template.id, name: `SYNTHETIC TEST — staged UI ${randomUUID().slice(0, 8)}`, distinctTarget: 1, maxPerExpert: 1, tptMinutes: 30, startDate: date(1), endDate: date(30), jobDescriptionId: jd.id, demographicFilters: [{ attributeKey: 'country', operator: 'IN', values: ['GB'], required: false }] });
  await call('POST', `/projects/${project.id}/submit`);
  const projectUrl = `${WEB}/projects/${project.id}`;
  await page.goto(projectUrl, { waitUntil: 'domcontentloaded' });
  await page.getByRole('link', { name: 'Tasks and invites' }).click();
  await expect(page).toHaveURL(`${projectUrl}/tasks`, { timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Tasks and invites', level: 1 })).toBeVisible({ timeout: 30_000 });
  const download = page.getByRole('link', { name: 'Download synthetic draft for RL Gym qualification' });
  await expect(download).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Tasks (0)', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Create synthetic draft', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Tasks (1)', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create synthetic draft', exact: true })).toHaveCount(0);
  await expect(download).toBeVisible();
  const response = await page.request.get(`${WEB}${await download.getAttribute('href')}`);
  expect(response.headers()['x-praxis-review-status']).toBe('draft');
  expect((await response.json()).schema_version).toBe('praxis.anvil.task.v2');
});

test.describe('candidate smoke', () => {
  test('the sign-in page offers Google sign-in and never the local mock in a deployed environment', async ({ page }) => {
    test.skip(!EXTERNAL, 'deployed environments only');
    await page.goto(`${CANDIDATE}/sign-in`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to Authoring');
    await expect(page.getByText('Dev sign-in (mock Google)')).toHaveCount(0);
  });

  test('a new candidate signs in with the dev mock, is asked to verify identity, and can reach home', async ({ page }) => {
    test.skip(EXTERNAL, 'the mock sign-in exists only in local development');
    await page.goto(`${CANDIDATE}/sign-in?returnTo=/home`);
    await page.waitForLoadState('networkidle'); // let the form hydrate before submitting it
    await page.locator('#dev-email').fill(`smoke.${Date.now()}@example.test`);
    await page.locator('#dev-name').fill('Smoke Tester');
    await page.getByRole('checkbox').first().check();
    await page.getByRole('button', { name: /continue with google \(mock\)/i }).click();
    // Unverified candidates are sent to identity verification first (FLOW2 C02).
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Verify your identity');
    await expect(page.getByRole('button', { name: 'Start verification' })).toBeVisible();
    await page.goto(`${CANDIDATE}/home`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Welcome, Smoke');
    await expect(page.getByText('Identity not verified yet')).toBeVisible();
    await expect(page.getByRole('link', { name: /Verify now/ })).toBeVisible();
  });
});

// Owner, 27 Nov 2026: Tutorials is behind TUTORIALS_ENABLED (off until the videos are regenerated).
const tutorialsOn = ['true', '1'].includes((process.env.TUTORIALS_ENABLED ?? '').toLowerCase());

test.describe('tutorials hidden (TUTORIALS_ENABLED off)', () => {
  test.skip(tutorialsOn, 'Tutorials is on for this run');
  test('no Tutorials link in the console or the SME app; /tutorials goes Home; the files are not served', async ({ page, request }) => {
    expect((await request.get(`${WEB}/tutorials/files/01-getting-started.mp4`)).status()).toBe(404);
    await page.goto(`${WEB}/login`);
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Email').fill(PM.email);
    await page.getByLabel('Password').fill(PM.password);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL((u) => !u.pathname.startsWith('/login'));
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Projects' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Tutorials' })).toHaveCount(0);
    await page.goto(`${WEB}/tutorials`);
    await expect(page).toHaveURL(`${WEB}/`);
    expect((await page.request.get(`${WEB}/tutorials/files/03-program-manager.mp4`)).status()).toBe(404);
    await page.goto(`${CANDIDATE}/opportunities`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Opportunities');
    await expect(page.getByRole('link', { name: 'Tutorials' })).toHaveCount(0);
    await page.goto(`${CANDIDATE}/tutorials`);
    await expect(page).toHaveURL(`${CANDIDATE}/`);
    expect((await request.get(`${CANDIDATE}/api/v1/help/public?app=sme&path=%2Ftutorials`)).status()).toBe(404);
    expect((await request.get(`${CANDIDATE}/api/v1/help/public?app=sme&path=%2Fsign-in`)).status()).toBe(200);
  });
});

test.describe('tutorials', () => {
  test.skip(!tutorialsOn, 'Tutorials is hidden (TUTORIALS_ENABLED off); run with TUTORIALS_ENABLED=true to check it comes back');
  test('a signed-in PM opens Tutorials: their video first, every video and the guide play, and the files need a sign-in', async ({ page, request }) => {
    const anonymous = await request.get(`${WEB}/tutorials/files/01-getting-started.mp4`);
    expect(anonymous.status()).toBe(401);
    await page.goto(`${WEB}/login`);
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Email').fill(PM.email);
    await page.getByLabel('Password').fill(PM.password);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Tutorials' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tutorials and user guide');
    const mine = page.getByRole('region', { name: 'Videos for your role' });
    await expect(mine.getByRole('heading', { name: 'Getting started' })).toBeVisible();
    await expect(mine.getByRole('heading', { name: 'Program Manager' })).toBeVisible();
    await expect(page.locator('video')).toHaveCount(7);
    // Range requests let the video seek; the guide opens as a PDF.
    const part = await page.request.get(`${WEB}/tutorials/files/03-program-manager.mp4`, { headers: { range: 'bytes=0-1023' } });
    expect(part.status()).toBe(206);
    expect(part.headers()['content-range']).toMatch(/^bytes 0-1023\/\d+$/);
    expect((await part.body()).length).toBe(1024);
    const pdf = await page.request.get(`${WEB}${await page.getByRole('link', { name: 'Open the guide' }).getAttribute('href')}`);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()['content-type']).toBe('application/pdf');
    expect((await page.request.get(`${WEB}/tutorials/files/../../package.json`)).status()).not.toBe(200);
  });

  test('the candidate app has a public Tutorials page with the expert video and guide', async ({ page }) => {
    await page.goto(`${CANDIDATE}/opportunities`);
    await page.getByRole('link', { name: 'Tutorials' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tutorials');
    await expect(page.locator('video')).toHaveCount(1);
    const video = await page.request.get(`${CANDIDATE}${await page.locator('video').getAttribute('src')}`, { headers: { range: 'bytes=0-99' } });
    expect([200, 206]).toContain(video.status());
    const pdf = await page.request.get(`${CANDIDATE}${await page.getByRole('link', { name: 'Open the guide' }).getAttribute('href')}`);
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()['content-type']).toContain('application/pdf');
  });
});

test.describe('user administration', () => {
  test('an Admin adds a user with a temporary password; the user must choose their own at first sign-in; a reset ends their access', async ({ browser }) => {
    const adminCtx = await browser.newContext();
    const page = await adminCtx.newPage();
    await page.goto(`${WEB}/login`);
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Email').fill(ADMIN.email);
    await page.getByLabel('Password').fill(ADMIN.password);
    await page.getByRole('button', { name: /sign in/i }).click();
    await expect(page).toHaveURL(`${WEB}/`);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Admin' }).click();
    await expect(page).toHaveURL(`${WEB}/users`, { timeout: 30_000 });
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Users');
    const email = `new.validator.${Date.now()}@e2e.local`;
    await page.locator('#new-user-name').fill('Nina Validator');
    await page.locator('#new-user-email').fill(email);
    await expect(page.getByLabel('PM', { exact: true }).last()).not.toBeChecked();
    await expect(page.getByLabel('Admin', { exact: true }).last()).toBeChecked();
    await page.getByRole('button', { name: 'Add user' }).click();
    const box = page.getByRole('status').filter({ hasText: `Temporary password for ${email}` });
    await expect(box).toBeVisible();
    const temporary = (await box.locator('code').innerText()).trim();
    expect(temporary).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
    await box.getByRole('button', { name: 'I have stored it — hide' }).click();
    await expect(page.getByRole('row').filter({ hasText: email }).getByText('Temporary password')).toBeVisible();

    // The new user signs in with the temporary password and is sent to choose their own.
    const userCtx = await browser.newContext();
    const u = await userCtx.newPage();
    await u.goto(`${WEB}/login`);
    await u.waitForLoadState('networkidle');
    await u.getByLabel('Email').fill(email);
    await u.getByLabel('Password').fill(temporary);
    await u.getByRole('button', { name: /sign in/i }).click();
    await expect(u.getByRole('heading', { name: 'Choose your own password' })).toBeVisible({ timeout: 30_000 });
    await u.goto(`${WEB}/review/applications`);
    await expect(u).toHaveURL(/\/change-password$/);
    await u.getByLabel('Current or temporary password').fill(temporary);
    await u.getByLabel('New password', { exact: false }).first().fill('nina-own-long-passphrase');
    await u.getByLabel('Confirm new password').fill('nina-own-long-passphrase');
    await u.getByRole('button', { name: 'Save new password' }).click();
    await expect(u.getByRole('heading', { name: /Welcome, Nina/ })).toBeVisible({ timeout: 30_000 });

    // The Admin resets it: the user is signed out at once and the old password stops working.
    await page.reload();
    const row = page.getByRole('row').filter({ hasText: email });
    await row.getByRole('button', { name: 'Reset password' }).click();
    await row.getByRole('button', { name: 'Yes, reset' }).click();
    await expect(page.getByRole('status').filter({ hasText: `Temporary password for ${email}` })).toBeVisible();
    await u.goto(`${WEB}/review/applications`);
    await expect(u).toHaveURL(/\/login$/);
    await adminCtx.close();
    await userCtx.close();
  });
});
