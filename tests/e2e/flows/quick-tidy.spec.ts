import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Quick tidy (staff usability audit, Kevin 2026-12-31): daily pages lose their clutter. No Sign out row
// and no "Back to dashboard" link on the main pages, a quiet Tips button, Getting started as one line,
// Requests settings below the requests, Customers search first with Import / Group clients under "⋯",
// clean-up filters behind "Tidy list", empty client-profile boxes hidden, and the phone's More sheet in
// Daily and Set-up groups. Read-only. Demo companies only.

const LOCALE = 'en';
let db: SupabaseClient;
let manager = false;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).single();
  manager = me!.role === 'admin' || me!.can_manage === true;
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

const phone = (page: Page) => (page.viewportSize()?.width ?? 0) < 768;
const top = (page: Page, sel: string) => page.locator(sel).first().evaluate((e) => e.getBoundingClientRect().top + window.scrollY);

for (const path of ['/staff/customers', '/staff/vehicles', '/staff/bookings', '/staff/requests']) {
  test(`${path}: no Sign out row and no "Back to dashboard" link`, async ({ page }) => {
    await page.goto(`/${LOCALE}${path}`);
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('.page-signout')).toHaveCount(0);
    await expect(page.getByRole('link', { name: /dashboard/i })).toHaveCount(0);
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(extra).toBeLessThanOrEqual(1);
  });
}

test('a detail page keeps its back link (client profile → Customers)', async ({ page }) => {
  const { data } = await db.from('customers').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1);
  test.skip(!data?.length, 'the demo company has no clients');
  await page.goto(`/${LOCALE}/staff/customers/${data![0].id}`);
  await expect(page.getByTestId('customer-profile')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(`main a[href="/${LOCALE}/staff/customers"], a[href="/${LOCALE}/staff/customers"]`).filter({ visible: true }).first()).toBeVisible();
});

test('the Tips button is a quiet grey, not red', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const tips = page.getByTestId('helper-button').filter({ visible: true }).first();
  await expect(tips).toBeVisible({ timeout: 60_000 });
  const color = await tips.evaluate((e) => getComputedStyle(e).color);
  expect(color).not.toBe('rgb(225, 29, 72)');
});

test('Operations: Getting started is one line until tapped', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  const card = page.getByTestId('setup-checklist');
  test.skip((await card.count()) === 0, 'set-up finished or hidden for this demo company');
  const summary = card.getByTestId('setup-summary');
  await expect(summary).toBeVisible();
  const steps = card.locator('[data-testid^="setup-step-"]');
  if (await steps.count()) await expect(steps.first()).toBeHidden();
  const box = await card.boundingBox();
  expect(box!.height).toBeLessThan(120); // one line, not a full screen
  await summary.click();
  if (await steps.count()) await expect(steps.first()).toBeVisible();
  await expect(card.getByTestId('setup-hide')).toBeVisible();
});

test('Requests: the request settings sit below the request tabs', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/requests`);
  const settings = page.getByTestId('requests-settings');
  const tab = page.getByTestId('requests-tab-pending');
  await expect(tab).toBeVisible({ timeout: 60_000 });
  test.skip((await settings.count()) === 0, 'online booking is off for this demo company');
  await expect(settings.getByTestId('stay-links')).toBeVisible({ timeout: 30_000 });
  expect(await top(page, '[data-testid="requests-settings"]')).toBeGreaterThan(await top(page, '[data-testid="requests-tab-pending"]'));
});

test('Customers: search first, Import and Group clients under "⋯", clean-up filters behind "Tidy list"', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers`);
  const search = page.getByTestId('customers-search');
  await expect(search).toBeVisible({ timeout: 60_000 });
  const filters = page.getByTestId('customers-filters');
  if (await filters.count()) {
    await expect(filters).toBeVisible();
    expect(await top(page, '[data-testid="customers-search"]')).toBeLessThan(await top(page, '[data-testid="customers-filters"]'));
    // No filter with 0 clients is offered (except "All" and the one in use).
    for (const chip of await filters.locator('[data-testid^="customers-filter-"]').all()) {
      const id = await chip.getAttribute('data-testid');
      if (id === 'customers-filter-all' || (await chip.getAttribute('aria-pressed')) === 'true') continue;
      expect(Number(await chip.getAttribute('data-count'))).toBeGreaterThan(0);
    }
    // The clean-up filters wait behind "Tidy list".
    const tidy = page.getByTestId('customers-tidy');
    if (await tidy.count()) {
      for (const f of ['noEmail', 'noPhone', 'sharedPhone', 'checkNames']) await expect(page.getByTestId(`customers-filter-${f}`)).toHaveCount(0);
      await tidy.click();
      await expect(filters.locator('[data-testid="customers-filter-noEmail"], [data-testid="customers-filter-noPhone"], [data-testid="customers-filter-sharedPhone"], [data-testid="customers-filter-checkNames"]').first()).toBeVisible();
      await expect(tidy).toHaveCount(0);
    }
  }
  if (!manager) return;
  const more = page.getByTestId('customers-more');
  await expect(page.getByTestId('customers-import')).toBeHidden();
  await more.locator('summary').click();
  await expect(page.getByTestId('customers-import')).toBeVisible();
  await expect(page.getByTestId('customers-import')).toHaveAttribute('href', `/${LOCALE}/staff/customers/import`);
});

test('Client profile: bookings come before the edit form, and empty boxes are hidden', async ({ page }) => {
  const { data } = await db.from('customers').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1);
  test.skip(!data?.length, 'the demo company has no clients');
  await page.goto(`/${LOCALE}/staff/customers/${data![0].id}`);
  await expect(page.getByTestId('customer-profile')).toBeVisible({ timeout: 60_000 });
  const bookings = page.getByRole('heading', { level: 2, name: /bookings/i }).first();
  await expect(bookings).toBeVisible();
  const yBookings = await bookings.evaluate((e) => e.getBoundingClientRect().top + window.scrollY);
  expect(yBookings).toBeLessThan(await top(page, '[data-testid="customer-edit"]'));
  // A box that would say "nothing yet" is not shown.
  const details = page.getByTestId('customer-details');
  if (await details.count()) await expect(details).toHaveAttribute('data-has', 'true');
  const discount = page.getByTestId('customer-discount');
  if (await discount.count()) await expect(discount).not.toHaveAttribute('data-state', 'off');
  await expect(page.getByTestId('customer-stats')).not.toContainText('—');
});

test('phones: the More sheet lists daily pages first, then set-up pages under their own heading', async ({ page }) => {
  test.skip(!phone(page), 'Phone layout only');
  await page.goto(`/${LOCALE}/staff/operations`);
  const nav = page.locator('nav.mobile-bottom-nav');
  await expect(nav.getByTestId('nav-more')).toBeVisible({ timeout: 60_000 });
  await nav.getByTestId('nav-more').dispatchEvent('click');
  await expect(page.getByTestId('more-link-customers')).toBeVisible();
  await expect(page.getByTestId('more-signout')).toBeAttached();
  const setup = page.getByTestId('more-group-setup');
  await expect(setup).toBeVisible();
  // The sheet slides up: measure every row in one go so they share the same moment.
  const tops = await page.evaluate(() => Object.fromEntries(
    ['more-group-setup', 'more-link-customers', 'more-link-notifications', 'more-link-pricing']
      .map((id) => [id, document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect().top ?? null])));
  const ySetup = tops['more-group-setup']!;
  expect(tops['more-link-customers']!).toBeLessThan(ySetup);
  expect(tops['more-link-notifications']!).toBeGreaterThan(ySetup);
  if (manager) {
    await expect(page.getByTestId('more-group-daily')).toBeVisible();
    // Pricing is listed only where the company's plan shows it (Demo B's may not).
    if (tops['more-link-pricing'] != null) expect(tops['more-link-pricing']).toBeGreaterThan(ySetup);
  }
});
