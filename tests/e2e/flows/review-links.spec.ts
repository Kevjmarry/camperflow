import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { openBookingMore } from '../fixtures/booking-page';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Settings audit fix 7 (2026-12-23): wherever the review request comes up, a link leads to the one
// place its text and review link are set: the Guest messages review card (#msg-wa_review_request).
// Demo companies only: settings are put back and the throwaway booking deleted. Nothing is sent.

const LOCALE = 'en';
const CARD = `/${LOCALE}/staff/settings/messages#msg-wa_review_request`;
const DAY = 86_400_000;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking | null = null;
let original: Record<string, unknown> | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data, error } = await db.from('company_settings').select('google_review_url, review_request_reminders_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data;
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('Add-ons: the Review Funnel card links to the review message', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/addons`);
  await expect(page.getByTestId('addons-review-messages-link')).toHaveAttribute('href', CARD, { timeout: 60_000 });
  await page.getByTestId('addons-review-messages-link').click();
  await expect(page).toHaveURL(/\/staff\/settings\/messages#msg-wa_review_request$/);
  await expect(page.getByTestId('gm-row-wa_review_request')).toBeVisible({ timeout: 60_000 });
});

test('booking page: the review task links to the review message', async ({ page }) => {
  tb = await createTestBooking(db);
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await openBookingMore(page); // reminders are folded
  await expect(page.getByTestId('booking-review-message-link')).toHaveAttribute('href', CARD);
});

test('Operations: "No review link set" links to where the link is set', async ({ page }) => {
  expect((await db.from('company_settings').update({ google_review_url: null, review_request_reminders_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  // A trip that ended yesterday and is closed: due a review request.
  expect((await db.from('bookings').update({
    status: 'completed', pickup_at: new Date(Date.now() - 4 * DAY).toISOString(), return_at: new Date(Date.now() - DAY).toISOString(),
    review_request_whatsapp_sent: null, review_request_reminder_enabled: null,
  }).eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('#ops-section-reminders')).toBeAttached({ timeout: 60_000 });
  const row = page.locator(`#ops-section-reminders .ops-reminder-row[data-type="review_request"][data-booking="${tb!.bookingNumber}"]`);
  // The demo company's Operations "today" can be frozen (DEMO_FROZEN_DATE); then this trip isn't in the window.
  test.skip((await row.count()) === 0, 'booking not in the review window on this preview (frozen demo date)');
  await expect(row.getByTestId('ops-no-review-link')).toHaveAttribute('href', CARD);
});
