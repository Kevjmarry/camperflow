import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// One home for guest messages (settings audit, 2026-12-23): every message's card on Guest messages
// holds its switch, timing and text; the folded row shows a status chip; #msg-<key> opens a card.
// The WhatsApp reminders, the review message and the guest pushes are no longer on Company,
// Add-ons or Notifications. Settings are put back afterwards (demo company only).

const LOCALE = 'en';
const COLS = 'pre_arrival_reminders_enabled, pre_arrival_days_before_pickup, pre_arrival_whatsapp_template, review_request_reminders_enabled, review_request_whatsapp_template, google_review_url';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let original: Record<string, unknown> | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data, error } = await db.from('company_settings').select(COLS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data as Record<string, unknown>;
  await db.from('company_settings').update({ pre_arrival_reminders_enabled: true, pre_arrival_days_before_pickup: 3 }).eq('id', DEMO_COMPANY_ID);
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

test('folded rows show a status chip for every message', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/messages`);
  await expect(page.getByTestId('gm-chip-payment_reminder')).toHaveAttribute('data-chip', 'button', { timeout: 60_000 });
  await expect(page.getByTestId('gm-chip-checkin_link')).toHaveAttribute('data-chip', 'button');
  await expect(page.getByTestId('gm-chip-request_received')).toHaveAttribute('data-chip', /^(on|off)$/);
  await expect(page.getByTestId('gm-chip-wa_pre_arrival')).toHaveAttribute('data-chip', 'on');
  await expect(page.getByTestId('gm-chip-push_pickup_tomorrow')).toHaveAttribute('data-chip', /^(on|off)$/);
  await expect(page.getByTestId('gm-chip-wa_review_request')).toHaveAttribute('data-chip', /^(on|off|addon)$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test('WhatsApp before pickup: switch, days and text are set in its card', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/messages#msg-wa_pre_arrival`);
  const card = page.getByTestId('wa-pre_arrival-settings');
  await expect(card).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('wa-pre_arrival-days').fill('5');
  await page.locator('#pre_arrival_template').fill('Hi {customer_name}, see you soon! E2E');
  await page.getByTestId('wa-pre_arrival-save').click();
  await expect(page.getByTestId('wa-pre_arrival-saved')).toBeVisible({ timeout: 15_000 });
  let { data } = await db.from('company_settings').select('pre_arrival_reminders_enabled, pre_arrival_days_before_pickup, pre_arrival_whatsapp_template').eq('id', DEMO_COMPANY_ID).single();
  expect(data).toMatchObject({ pre_arrival_reminders_enabled: true, pre_arrival_days_before_pickup: 5, pre_arrival_whatsapp_template: 'Hi {customer_name}, see you soon! E2E' });

  // Off: the chip on the row follows.
  await page.getByTestId('wa-pre_arrival-on').uncheck();
  await page.getByTestId('wa-pre_arrival-save').click();
  await expect(page.getByTestId('wa-pre_arrival-saved')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('gm-chip-wa_pre_arrival')).toHaveAttribute('data-chip', 'off');
  ({ data } = await db.from('company_settings').select('pre_arrival_reminders_enabled').eq('id', DEMO_COMPANY_ID).single());
  expect(data!.pre_arrival_reminders_enabled).toBe(false);
});

test('review message: text and Google link in its card, or greyed out without the Reviews add-on', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/messages#msg-wa_review_request`);
  const card = page.getByTestId('wa-review-settings');
  await expect(card).toBeVisible({ timeout: 60_000 });
  if ((await card.getAttribute('data-addon')) === 'off') {
    await expect(page.getByTestId('wa-review-addon-off')).toBeVisible();
    await expect(page.getByTestId('wa-review-text')).toBeDisabled();
    await expect(page.getByTestId('gm-chip-wa_review_request')).toHaveAttribute('data-chip', 'addon');
    return;
  }
  await page.getByTestId('wa-review-url').fill('https://g.page/r/e2e-review');
  await page.getByTestId('wa-review-save').click();
  await expect(page.getByTestId('wa-review-saved')).toBeVisible({ timeout: 15_000 });
  const { data } = await db.from('company_settings').select('google_review_url').eq('id', DEMO_COMPANY_ID).single();
  expect(data!.google_review_url).toBe('https://g.page/r/e2e-review');
});

test('the pickup reminder e-mail switch is in its own card', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/messages#msg-pickup_reminder`);
  await expect(page.getByTestId('gm-row-pickup_reminder').getByTestId('pickup-email')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
});

test('the moved settings are gone from Company, Add-ons and Notifications; the menu has Guest messages', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#reminders`);
  await expect(page.getByTestId('company-form-fields')).not.toHaveAttribute('disabled', { timeout: 60_000 });
  await expect(page.locator('#pre_arrival_days_before_pickup')).toHaveCount(0);
  await expect(page.locator('#return_prep_days_before_return')).toHaveCount(0);

  await page.goto(`/${LOCALE}/staff/addons`);
  await expect(page.locator('#addons-review')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#google_review_url')).toHaveCount(0);
  await expect(page.locator('#review_request_template')).toHaveCount(0);

  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  await expect(page.getByTestId('push-prefs')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.locator('[data-testid^="guest-type-"]')).toHaveCount(0);

  if ((page.viewportSize()?.width ?? 0) >= 768) {
    await page.getByTestId('nav-setup').click();
    await expect(page.getByTestId('nav-setup-menu').getByTestId('nav-link-guestMessages')).toBeVisible();
  } else {
    await page.getByTestId('nav-more').dispatchEvent('click');
    await expect(page.getByTestId('more-link-guestMessages')).toBeVisible();
  }
});
