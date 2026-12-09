import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

/**
 * Owner, 27 Nov 2026: "To fix anything I need to go back to Details page" and "All I can say is this is the correct
 * interpretation of rule and it is correctly applied when". On the one-rule screen the system first fills in what it
 * can (the document's own words, "always applies", library defaults); every remaining item is fixed right there; a line
 * with no words from the document is backed by "✓ Correct, approve" (confirmed by you), and a clarification backs the
 * lines it changed (clarified by you). An open question, the requirement type and a stored quote that isn't in the
 * document still block. The C1 export carries each line's backing. Fixture: scripts/e2e-policy-library.ts.
 */
const WEB = process.env.E2E_WEB_URL ?? 'http://localhost:3300';
test.skip(!!process.env.E2E_WEB_URL, 'Runs against the local e2e servers only (it builds its own fixture)');

type Fx = { projectId: string; documentVersionId: string; flaggedRuleId: string; pm: { email: string; password: string } };
const fixture = () => JSON.parse(execFileSync('pnpm', ['--silent', '--filter', '@praxis/api', 'exec', 'tsx', 'scripts/e2e-policy-library.ts'], { encoding: 'utf8', timeout: 180_000 }).trim().split('\n').pop()!) as Fx;
async function signIn(page: Page, fx: Fx) {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(`${WEB}/login`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Email').fill(fx.pm.email);
  await page.getByLabel('Password').fill(fx.pm.password);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30_000 });
}
const api = (page: Page, fx: Fx, method: 'POST' | 'PUT' | 'GET', path: string, data?: object) => page.request.fetch(`${WEB}/api/v1/projects/${fx.projectId}${path}`, { method, ...(data ? { data } : {}), headers: { 'idempotency-key': randomUUID() } });
const BASE = { visibility: 'agent_visible', prerequisites: [], precedence: [], evidenceNeeds: [], verificationHint: null, uncertainty: [] };
const LIB = { kind: 'policy', issuer: 'bank', jurisdiction: 'US', subject: 'party', scope: { process: 'account_opening' } };
async function openOnScreen(page: Page, fx: Fx, ruleId: string, key: string) {
  await page.goto(`${WEB}/projects/${fx.projectId}/policy/review?rule=${ruleId}`);
  await expect(page.locator('[data-simple-rule] .font-mono').first()).toHaveText(key, { timeout: 30_000 });
  await expect(page.locator('[data-simple-rule]')).toHaveAttribute('data-ready-state', 'ready', { timeout: 30_000 });
}
const tag = (page: Page, label: string) => page.locator('[data-understood] > div').filter({ hasText: label }).locator('[data-basis]');

// A synthetic bank policy with the identity table (the shape of the owner's minor-passport rule).
const POLICY = [
  '# Acceptable identity documents',
  '',
  '| Applicant | Acceptable document |',
  '|---|---|',
  '| Minor / youth fallback (under 18) | U.S. Passport (unexpired) |',
  '| Adult | Driver licence (unexpired) |',
  '',
  'Staff must accept an unexpired U.S. Passport as proof of identity for a minor or',
  'youth fallback applicant who is under age 18.',
  'A joint account needs both holders to be identified.',
].join('\n');
async function identityPolicy(page: Page, fx: Fx) {
  const d = await api(page, fx, 'POST', '/policy/documents/text', { title: 'Synthetic identity policy (e2e)', text: POLICY, format: 'md', granularity: 'line' });
  expect(d.status(), await d.text()).toBeLessThan(300);
  const doc = (await d.json()) as { documentId: string; version: { id: string } };
  expect((await api(page, fx, 'PUT', `/policy/documents/${doc.documentId}/library`, { kind: 'bank_policy', jurisdiction: 'US', effectiveFrom: '2026-01-01' })).status()).toBeLessThan(300);
  return doc.version.id;
}
async function createRule(page: Page, fx: Fx, data: object) {
  const r = await api(page, fx, 'POST', '/policy/rules', data);
  expect(r.status(), await r.text()).toBe(201);
  return ((await r.json()) as { ruleId: string }).ruleId;
}

test('every blocker is fixed on the one-rule screen (the system fills in first), then approved in one click', async ({ page }) => {
  test.setTimeout(300_000);
  const fx = fixture();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signIn(page, fx);
  // Every blocker the API lets through: type unknown, applies nowhere, exceptions listed with no quote, no date (the
  // document has none), no library details, no condition, and two stored quotes that aren't in the document.
  const ruleId = await createRule(page, fx, {
    documentVersionId: fx.documentVersionId,
    ruleKey: 'R-E2E-EVERY-BLOCKER',
    body: { ...BASE, title: 'Taxpayer ID (every blocker)', requirement: 'Each applicant must give a taxpayer ID.', requirementType: 'unknown', applicability: { universal: false, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: null }, exceptions: { kind: 'listed', items: [{ statement: 'Existing customers', conditions: null }] }, effective: { from: null, to: null, conditionText: null }, library: {} },
    citations: [
      { fieldPath: 'requirement', role: 'supports', quote: 'rules.9.requirement' },
      { fieldPath: 'exceptions', role: 'exception', quote: 'Existing customers are exempt from this check.' },
    ],
  });
  await openOnScreen(page, fx, ruleId, 'R-E2E-EVERY-BLOCKER');
  // The system attached the document's words for Requires, set "always applies", "applies everywhere" and the process.
  await expect(tag(page, 'Requires')).toHaveText('document quote ✓');
  await expect(page.locator('[data-understood]')).toContainText('Every application (always applies)');
  const fixes = page.locator('[data-quick-fixes]');
  await expect(fixes.locator('[data-inline-fix="none"]')).toHaveCount(0);
  await expect(fixes.getByRole('link', { name: /full rule page/i })).toHaveCount(0);
  await expect(fixes.getByLabel('Fix the words')).toHaveCount(0);
  // The field path left by extraction ("rules.9.requirement") was removed by the system; a real sentence that isn't in
  // the document stays, to be removed in one click.
  await expect(page.locator('[data-source]')).not.toContainText('rules.9.requirement');
  // A missing quote is not a blocker any more (the expert's approval backs it).
  await expect(fixes.locator('[data-inline-fix="quote-add"], [data-inline-fix="exceptions"]')).toHaveCount(0);

  const step = async (kind: string, field: string, act: () => Promise<void>) => {
    const put = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/policy/rules/'));
    await act();
    expect((await put).status(), field).toBe(200);
    // The waiting text may not have rendered yet when the HTTP response arrives.
    await expect(fixes.locator(`[data-inline-fix="${kind}"][data-quick-fix="${field}"]`)).toHaveCount(0, { timeout: 30_000 });
    await expect(fixes.getByText('Saving… the next fix opens in a moment.')).toHaveCount(0, { timeout: 30_000 });
  };
  const url0 = new URL(page.url()).pathname;
  // Whatever is left, fixed with its own control, one at a time, never leaving the screen.
  const done: string[] = [];
  for (let i = 0; i < 15 && (await fixes.count()); i++) {
    const item = fixes.locator('[data-inline-fix]').first();
    const kind = (await item.getAttribute('data-inline-fix'))!;
    const field = (await item.getAttribute('data-quick-fix'))!;
    done.push(kind === 'library' ? field : kind);
    if (kind === 'quote-fix') await step(kind, field, () => item.getByRole('button', { name: 'Remove this quote' }).click());
    else if (kind === 'type') await step(kind, field, () => item.getByRole('button', { name: 'Obligation (must)' }).click());
    else if (kind === 'applies') await step(kind, field, () => item.getByRole('button', { name: 'It applies everywhere' }).click());
    else if (kind === 'condition') await step(kind, field, () => item.getByRole('button', { name: 'It always applies' }).click());
    else if (kind === 'date') {
      await item.getByLabel('In force from').fill('2026-01-01');
      await step(kind, field, () => item.getByRole('button', { name: 'Save' }).click());
    } else if (kind === 'jurisdiction') {
      await item.getByLabel('Jurisdiction').fill('US');
      await step(kind, field, () => item.getByRole('button', { name: 'Save' }).click());
    } else if (kind === 'library') {
      const value = { kind: 'policy', issuer: 'bank', subject: 'party', process: 'account_opening' }[field]!;
      await item.getByRole('combobox').selectOption(value);
      await step(kind, field, () => item.getByRole('button', { name: 'Save' }).click());
    } else throw new Error(`No control for ${kind}`);
  }
  for (const k of ['quote-fix', 'type', 'date', 'kind', 'issuer', 'jurisdiction', 'subject']) expect(done, k).toContain(k);

  // Nothing left: "Ready to approve" on the same screen; the unquoted Exceptions line reads "confirmed by you".
  await expect(page.locator('[data-quick-fixes]')).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator('[data-blockers]')).toHaveCount(0);
  await expect(page.locator('[data-ready]')).toContainText('Ready to approve');
  await expect(tag(page, 'Exceptions')).toHaveText('confirmed by you');
  await expect(page.getByText('This is the correct interpretation, and it applies when shown above.')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(url0);
  const approved = page.waitForResponse((r) => r.url().endsWith('/review') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '✓ Correct, approve' }).click();
  expect((await approved).status()).toBe(200);
  const detail = (await (await api(page, fx, 'GET', `/policy/rules/${ruleId}`)).json()) as { state: string; backing: Record<string, { basis: string; byName?: string }> };
  expect(detail.state).toBe('REVIEWED');
  expect(detail.backing.requires.basis).toBe('document_quote');
  expect(detail.backing.exceptions).toMatchObject({ basis: 'expert_confirmed', byName: 'Priya Menon' });
  expect(errors).toEqual([]);
});

test('R-ACCEPT-MINOR-U-S-PASSPORT: the AI’s paraphrase is replaced with the document’s words; approved in one click, Applies confirmed by the expert', async ({ page }) => {
  test.setTimeout(300_000);
  const fx = fixture();
  await signIn(page, fx);
  const dv = await identityPolicy(page, fx);
  // The AI's paraphrase as the stored quote (not in the document word for word), and an Applies line in its own words.
  const ruleId = await createRule(page, fx, {
    documentVersionId: dv,
    ruleKey: 'R-ACCEPT-MINOR-U-S-PASSPORT',
    body: { ...BASE, title: 'Accept a U.S. passport for a minor', requirement: 'Accept an unexpired U.S. Passport for a minor or youth fallback applicant under age 18.', requirementType: 'obligation', applicability: { universal: false, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: 'Applicant has no other primary record available' }, exceptions: { kind: 'none', items: [] }, effective: { from: null, to: null, conditionText: null }, condition: null, library: LIB },
    citations: [{ fieldPath: 'requirement', role: 'supports', quote: 'Staff must accept an unexpired US Passport as proof of identity for minors' }],
  });
  await openOnScreen(page, fx, ruleId, 'R-ACCEPT-MINOR-U-S-PASSPORT');
  await expect(page.locator('[data-source]')).toContainText('Staff must accept an unexpired U.S. Passport as proof of identity for a minor or');
  await expect(page.locator('[data-source]')).not.toContainText('⚠');
  await expect(tag(page, 'Requires')).toHaveText('document quote ✓');
  await expect(tag(page, 'Applies to')).toHaveText('confirmed by you');
  await expect(page.locator('[data-quick-fixes]')).toHaveCount(0);
  // One click.
  const approved = page.waitForResponse((r) => r.url().endsWith('/review') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '✓ Correct, approve' }).click();
  expect((await approved).status()).toBe(200);
  const detail = (await (await api(page, fx, 'GET', `/policy/rules/${ruleId}`)).json()) as { backing: Record<string, { basis: string; byName?: string; documentVersionId?: string }> };
  expect(detail.backing.applies).toMatchObject({ basis: 'expert_confirmed', byName: 'Priya Menon', documentVersionId: dv });
  expect(detail.backing.requires.basis).toBe('document_quote');
});

test('Change something is a clarification: accepted, Correct, and the export marks the line expert-clarified', async ({ page }) => {
  test.setTimeout(300_000);
  const fx = fixture();
  await signIn(page, fx);
  const dv = await identityPolicy(page, fx);
  const ruleId = await createRule(page, fx, {
    documentVersionId: dv,
    ruleKey: 'R-E2E-JOINT-ACCOUNT-ID',
    body: { ...BASE, title: 'Joint account: identify both holders', requirement: 'A joint account needs both holders to be identified.', requirementType: 'obligation', applicability: { universal: false, actors: [], actions: [], entities: [], channels: [], locales: [], jurisdictions: [], conditionText: 'Joint accounts' }, exceptions: { kind: 'none', items: [] }, effective: { from: null, to: null, conditionText: null }, condition: null, library: LIB },
    citations: [{ fieldPath: 'requirement', role: 'supports', quote: 'A joint account needs both holders to be identified.' }],
  });
  await openOnScreen(page, fx, ruleId, 'R-E2E-JOINT-ACCOUNT-ID');
  await page.getByRole('button', { name: '✎ Change something' }).click();
  const change = page.locator('[data-change-panel]');
  const words = 'It applies to teens 16 and under, and only for joint accounts.';
  await change.getByLabel('Your answer').fill(words);
  await change.getByRole('button', { name: 'Fill from my answer (AI)' }).click();
  // ("Joint accounts" had no words in the document, so the system had already cleared it: the rule always applied.)
  await expect(change.locator('[data-change="applies_to"]').first()).toContainText('Applies to: not set → teens 16 and under, and only for joint accounts', { timeout: 15_000 });
  // Pass A defect (owner, 27 Nov 2026): new words always come with the condition that is checked, worked out from them
  // (here by the test stand-in) and shown before → after; accepting the words accepts it too.
  await expect(change.locator('[data-change="condition"]').first()).toContainText('always applies within its process → Party role is joint');
  const accepted = page.waitForResponse((r) => r.url().includes('/accept') && r.request().method() === 'POST');
  await change.locator('[data-change="applies_to"]').first().getByRole('button', { name: 'Accept' }).click();
  expect((await accepted).status()).toBe(200);
  await openOnScreen(page, fx, ruleId, 'R-E2E-JOINT-ACCOUNT-ID');
  await expect(page.locator('[data-understood]')).toContainText('teens 16 and under, and only for joint accounts');
  await expect(page.locator('[data-checked-as]')).toContainText('Checked as: Party role is joint');
  await expect(tag(page, 'Applies to')).toHaveText('clarified by you');
  const approved = page.waitForResponse((r) => r.url().endsWith('/review') && r.request().method() === 'POST');
  await page.getByRole('button', { name: '✓ Correct, approve' }).click();
  expect((await approved).status()).toBe(200);

  // The clarification is kept verbatim, per project (who, when, what was accepted).
  const list = (await (await api(page, fx, 'GET', '/policy/clarifications')).json()) as { items: { kind: string; text: string; by: string; ruleKey: string; accepted: { line: string; field?: string }[] }[] };
  expect(list.items).toContainEqual(expect.objectContaining({ kind: 'clarification', text: words, by: 'Priya Menon', ruleKey: 'R-E2E-JOINT-ACCOUNT-ID', accepted: [expect.objectContaining({ line: 'applies', field: 'applies_to' }), expect.objectContaining({ line: 'applies', field: 'condition' })] }));
  // C1: each line's backing.
  const ex = await api(page, fx, 'POST', '/policy/library-exports', {});
  expect(ex.status(), await ex.text()).toBe(201);
  // C1 policy-library v1.1 (Studio 75b97ba): one backing per rule version; the clarified Applies line makes it
  // expert-clarified, by the expert's Authoring user id, with the clarification word for word.
  const lib = ((await ex.json()) as { library: { schema_version: string; rules: { rule_id: string; versions: { backing?: { kind: string; by?: string; at?: string; clarification?: string }; source: { quote?: string } }[] }[] } }).library;
  expect(lib.schema_version).toBe('adi.utility.policy-library.v1.1');
  const v = lib.rules.find((r) => r.rule_id === 'R-E2E-JOINT-ACCOUNT-ID')!.versions.at(-1)!;
  expect(v.backing).toMatchObject({ kind: 'expert_clarified', clarification: words });
  expect(v.backing!.by).toMatch(/^[0-9a-f-]{36}$/);
  expect(v.source.quote).toBe('A joint account needs both holders to be identified.');
});

test('an unanswered question still blocks "Correct, approve" (on the screen and on the server)', async ({ page }) => {
  test.setTimeout(180_000);
  const fx = fixture();
  await signIn(page, fx);
  await openOnScreen(page, fx, fx.flaggedRuleId, 'R-E2E-TAXPAYER-ID');
  await expect(page.locator('[data-question]')).toContainText('Should the rule cover remote openings?');
  await expect(page.locator('[data-approve]')).toBeDisabled();
  await expect(page.locator('[data-blockers]')).toContainText('Should the rule cover remote openings?');
  const d = (await (await api(page, fx, 'GET', `/policy/rules/${fx.flaggedRuleId}`)).json()) as { versionId: string; contentHash: string };
  const r = await api(page, fx, 'POST', `/policy/rule-versions/${d.versionId}/review`, { expectedContentHash: d.contentHash });
  expect(r.status()).toBe(409);
  expect(await r.text()).toContain('open_question');
});
