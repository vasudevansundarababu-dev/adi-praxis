import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

/**
 * Owner, 27 Nov 2026: the rule page takes the reviewer straight to the field to fix. "To fix" lists every problem as a
 * link; each link opens the field's section, scrolls to it, focuses it and outlines it in amber with a hint under it;
 * the hint goes away once the field is filled in; "Next problem" walks the list; a rule with nothing left reads "Ready
 * to approve". Fixture: a policy-library project in its own client (scripts/e2e-policy-library.ts). Nothing is saved.
 * SHOT_DIR=<folder> also saves screenshots of the rule page.
 */
const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';
test.skip(!!process.env.E2E_WEB_URL, 'Runs against the local e2e servers only (it builds its own fixture)');

const shot = async (page: Page, name: string) => {
  if (!process.env.SHOT_DIR) return;
  mkdirSync(process.env.SHOT_DIR, { recursive: true });
  await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png`, fullPage: false });
};

test('the rule page lists what to fix, takes you to each field, and says when the rule is ready', async ({ page }) => {
  test.setTimeout(180_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; flaggedRuleId: string; readyRuleId: string; pm: { email: string; password: string } };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });

  await page.goto(`${WEB}/projects/${fx.projectId}/policy/rules/${fx.flaggedRuleId}`);
  const list = page.locator('[data-fix-list]');
  await expect(list).toBeVisible({ timeout: 30_000 });
  await shot(page, 'after-1-to-fix-list');
  const links = list.locator('[data-fix-link]');
  const fields = await links.evaluateAll((as) => as.map((a) => a.getAttribute('data-fix-link')!));
  // The fixture rule: no condition, issuer, jurisdiction and process missing, no in-force date.
  for (const f of ['condition', 'issuer', 'jurisdiction', 'process', 'effective']) expect(fields, f).toContain(f);

  // Every link lands on its field: the field is on screen and has the focus (or holds it).
  for (let i = 0; i < fields.length; i++) {
    const href = await links.nth(i).getAttribute('href');
    await links.nth(i).click();
    const target = page.locator(href!);
    await expect(target, href!).toBeInViewport({ timeout: 10_000 });
    await expect.poll(() => page.evaluate((id) => { const el = document.getElementById(id); return !!el && (el === document.activeElement || el.contains(document.activeElement)); }, href!.slice(1)), { timeout: 5_000, message: href! }).toBe(true);
    if (href === '#lib-jurisdiction') await shot(page, 'after-2-jurisdiction-highlighted');
  }

  // The amber outline and the hint sit at the field; the hint goes away as soon as the field is filled in.
  const jurisdiction = page.locator('#lib-jurisdiction');
  await expect(jurisdiction).toHaveClass(/outline-warning/);
  await expect(page.locator('[data-fix-hint="jurisdiction"]')).toContainText('Enter US for federal or bank rules, or US-CA for California.');
  await jurisdiction.fill('US');
  await expect(page.locator('[data-fix-hint="jurisdiction"]')).toHaveCount(0);
  await expect(jurisdiction).not.toHaveClass(/outline-warning/);

  // "Next problem" goes to the first problem, then the next.
  await page.evaluate(() => window.scrollTo(0, 0));
  const next = page.locator('[data-next-problem="open"]');
  await expect(next).toBeVisible();
  await next.getByRole('button', { name: 'Next problem' }).click();
  await expect(page.locator(`#lib-issuer`)).toBeInViewport();
  await next.getByRole('button', { name: 'Next problem' }).click();
  await expect(next).toContainText('(3 of');
  await shot(page, 'after-3-next-problem');

  // A rule with nothing left: "Ready to approve", with the way to approve it in view.
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/rules/${fx.readyRuleId}`);
  const ready = page.locator('[data-next-problem="ready"]');
  await expect(ready).toBeVisible({ timeout: 30_000 });
  await expect(ready).toContainText('Ready to approve');
  await expect(ready.getByRole('link', { name: 'Approve in the review queue' })).toBeInViewport();
  await expect(page.locator('[data-fix-list]')).toHaveCount(0);
  await shot(page, 'after-4-ready');
});

test('a quote edit after a Library details save is saved (no "rule changed" refusal); a quote not found word for word saves with ⚠ and keeps its hint', async ({ page }) => {
  test.setTimeout(180_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; flaggedRuleId: string; pm: { email: string; password: string } };
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/rules/${fx.flaggedRuleId}`);
  // Open the edit form first (it loads its own copy of the rule), then save Library details.
  await page.getByText('Edit the text, the in-force date and the quotes').click();
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeVisible({ timeout: 30_000 });
  await page.locator('#lib-jurisdiction').fill('US');
  const lib = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/policy/rules/'));
  const reloaded = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().includes('/policy/rule-versions/'));
  await page.getByRole('button', { name: 'Save library details' }).click();
  expect((await lib).status()).toBe(200);
  // The edit form reloads its copy of the rule after the other save.
  await reloaded;
  // Now a second quote for "When it applies", in the edit form, then Save changes.
  const form = page.locator('details[data-edit-form]');
  await form.getByRole('button', { name: /Add another quote/ }).click();
  const quotes = form.getByRole('textbox', { name: /^Quote \d+$/ });
  await quotes.last().fill('When an account is opened.');
  await form.getByRole('combobox', { name: 'Field this quote supports' }).last().selectOption('applicability.conditionText');
  const put = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/policy/rules/'));
  await form.getByRole('button', { name: 'Save changes' }).click();
  expect((await put).status(), 'the edit form must not hold a stale copy after another save on the page').toBe(200);
  await expect(form.getByText('Saved.')).toBeVisible();
  // A quote that is not in the document: saved, marked ⚠, the hint stays.
  await quotes.last().fill('Words that are not in the policy.');
  const put2 = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/policy/rules/'));
  await form.getByRole('button', { name: 'Save changes' }).click();
  expect((await put2).status()).toBe(200);
  await expect(form.getByText('Quote NOT found in this version — check it').first()).toBeVisible({ timeout: 15_000 });
  // The page's own quote list and its hint say the same once the page refreshes.
  await expect(page.locator('[data-fix-list]')).toContainText('“Where it applies” has no source quote', { timeout: 15_000 });
});

test('a rule with no quote at all opens without a crash; the reviewer chooses the document and adds the first quote', async ({ page }) => {
  test.setTimeout(180_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; flaggedRuleId: string; pm: { email: string; password: string } };
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/rules/${fx.flaggedRuleId}`);
  await page.getByText('Edit the text, the in-force date and the quotes').click();
  const form = page.locator('details[data-edit-form]');
  await expect(form).toContainText('R-E2E-TAXPAYER-ID');
  // Remove the only quote and save: the rule now has no quote.
  await form.getByRole('button', { name: 'Remove' }).click();
  const put = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/policy/rules/'));
  await form.getByRole('button', { name: 'Save changes' }).click();
  expect((await put).status()).toBe(200);
  // Reopen the page: no crash, no broken "Open the source document" link, and a way to add the first quote.
  await page.reload();
  await page.getByText('Edit the text, the in-force date and the quotes').click();
  const add = form.locator('[data-add-first-quote]');
  await expect(add).toBeVisible({ timeout: 30_000 });
  await expect(form.getByRole('link', { name: 'Open the source document' })).toHaveCount(0);
  await add.getByRole('combobox').selectOption({ label: 'Synthetic bank policy (e2e) v1' });
  await add.getByRole('button', { name: 'Add a quote' }).click();
  await form.getByRole('textbox', { name: 'Quote 1' }).fill('Each applicant must give a taxpayer ID.');
  const put2 = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/policy/rules/'));
  await form.getByRole('button', { name: 'Save changes' }).click();
  expect((await put2).status()).toBe(200);
  await expect(form.getByText('Quote found in this version').first()).toBeVisible({ timeout: 15_000 });
  expect(errors).toEqual([]);
});

test('an open question is answered in a text box, saved verbatim; "Fill from my answer" proposes changes that save only when accepted', async ({ page }) => {
  test.setTimeout(180_000);
  const out = execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!;
  const fx = JSON.parse(out) as { projectId: string; flaggedRuleId: string; pm: { email: string; password: string } };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/rules/${fx.flaggedRuleId}`);
  const box = page.locator('[data-answer-box]').first();
  await expect(box).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-fix-list]')).toContainText('Open question: Should the rule cover remote openings?');

  // The plain answer: saved exactly as typed, with who and when.
  const typed = 'We check this at the branch only —  not  for remote openings.';
  await box.getByLabel('Your answer').fill(typed);
  await box.getByRole('button', { name: 'Save answer' }).click();
  await expect(box.locator('[data-answer]').first()).toContainText('✓ Answered by Priya Menon', { timeout: 15_000 });
  expect(await box.locator('[data-answer] blockquote').first().textContent()).toBe(typed);

  // "Fill from my answer" (the stub here): a proposal shown before → after; nothing saved until accepted.
  await box.getByLabel('Add to your answer').fill('For account opening, mobile licences are fine for both branch and remote.');
  await box.getByRole('button', { name: 'Fill from my answer (AI)' }).click();
  const change = box.locator('[data-change="channels"]').first();
  await expect(change).toContainText('not set → branch, remote', { timeout: 15_000 });
  await expect(page.getByRole('checkbox', { name: 'remote' })).not.toBeChecked();
  await shot(page, 'after-5-answer-proposal');
  await expect(box.locator('[data-change="process"]').first()).toContainText('not set → account opening');
  const accepted = page.waitForResponse((r) => r.url().includes('/accept') && r.request().method() === 'POST');
  await box.getByRole('button', { name: 'Accept all (2)' }).click();
  expect((await accepted).status()).toBe(200);
  // Accepted as an ordinary edit (a new draft): the Library details show both channels ticked, and both answers stay
  // on the rule, verbatim, with the accepted change marked.
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'branch' })).toBeChecked({ timeout: 30_000 });
  await expect(page.getByRole('checkbox', { name: 'remote' })).toBeChecked();
  const history = page.locator('[data-answer-history]');
  await expect(history).toContainText('Answers on this rule (2)');
  await expect(history.locator('[data-change="channels"]')).toContainText('Accepted');
  await expect(history.locator('[data-change="process"]')).toContainText('Accepted');
  await expect(history).toContainText(typed);
  await shot(page, 'after-6-answer-accepted');
});
