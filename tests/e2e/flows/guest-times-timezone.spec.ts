import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Guest Pickup page and trip pack: pickup and return times are shown in the company's time zone,
// not the server's (UTC). Throwaway E2E booking in the demo company, deleted afterwards.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const DAY = 86_400_000;

let db: SupabaseClient;
let tb: TestBooking;
let token = '';
let timeZone = 'UTC';
let pickupAt: Date;
let returnAt: Date;

const hhmm = (d: Date, tz: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz }).format(d);

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: cs } = await db.from('company_settings').select('company_timezone').eq('id', DEMO_COMPANY_ID).maybeSingle();
  timeZone = (cs?.company_timezone as string | null) || 'UTC';
  // Summer, far ahead, shifted per run; 08:00 and 15:30 UTC.
  const base = Date.UTC(2032, 5, 1) + (Date.now() % 60) * DAY;
  pickupAt = new Date(base + 8 * 3_600_000);
  returnAt = new Date(base + 4 * DAY + 15.5 * 3_600_000);
  tb = await createTestBooking(db, { pickupAt, returnAt });
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  token = data.guest_access_token as string;
});

test.afterAll(async () => {
  if (db && tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ }); // as the guest, keeping Vercel's preview pass
});

const q = () => `code=${encodeURIComponent(tb.bookingNumber)}&token=${token}`;

test('the Pickup page shows the pickup time in the company time zone', async ({ page }) => {
  await page.goto(`/${LOCALE}/guest/pickup?${q()}`);
  const time = page.getByTestId('guest-pickup-time');
  await expect(time).toBeVisible({ timeout: 60_000 });
  await expect(time).toContainText(hhmm(pickupAt, timeZone));
  if (hhmm(pickupAt, timeZone) !== hhmm(pickupAt, 'UTC')) await expect(time).not.toContainText(hhmm(pickupAt, 'UTC'));
});

test('the trip pack shows pickup and return times in the company time zone', async ({ page }) => {
  await page.goto(`/${LOCALE}/guest/pack?${q()}`);
  const pack = page.getByTestId('guest-pack');
  await expect(pack.or(page.getByTestId('guest-not-found'))).toBeVisible({ timeout: 60_000 });
  test.skip(!(await pack.count()), 'the demo company has no trip pack content');
  const dates = page.getByTestId('pack-dates');
  await expect(dates).toContainText(hhmm(pickupAt, timeZone));
  await expect(dates).toContainText(hhmm(returnAt, timeZone));
  if (hhmm(pickupAt, timeZone) !== hhmm(pickupAt, 'UTC')) await expect(dates).not.toContainText(hhmm(pickupAt, 'UTC'));
});
