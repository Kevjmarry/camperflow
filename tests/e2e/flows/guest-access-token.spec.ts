import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 086 + guest pages: a guest booking opens only with the booking number AND
// the secret token from the guest link / QR code. Throwaway Alpine demo booking.

const LOCALE = 'en';
const NOT_FOUND = 'Booking Not Found';
const WRONG_TOKEN = '11111111-1111-4111-8111-111111111111';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let token: string;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  tb = await createTestBooking(db);
  const { data, error } = await db
    .from('bookings')
    .select('guest_access_token')
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID)
    .single();
  if (error) throw error;
  token = data.guest_access_token as string;
});

test('lookup returns the booking only with the right token', async () => {
  const ok = await anon.rpc('get_guest_booking', { p_code: tb.bookingNumber, p_token: token });
  expect(ok.error).toBeNull();
  expect((ok.data ?? []) as unknown[]).toHaveLength(1);

  const wrong = await anon.rpc('get_guest_booking', { p_code: tb.bookingNumber, p_token: WRONG_TOKEN });
  expect(wrong.error).toBeNull();
  expect((wrong.data ?? []) as unknown[]).toHaveLength(0);
});

test('guest link with the token opens the booking, and internal links keep the token', async ({ page }) => {
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(tb.bookingNumber)}&token=${token}`);
  await expect(page.getByText(tb.bookingNumber).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(NOT_FOUND)).toHaveCount(0);

  for (const path of ['pickup', 'emergency']) {
    const link = page.locator(`a[href*="/guest/${path}?"]`).first();
    await expect(link).toHaveAttribute('href', new RegExp(`token=${token}`));
  }
  await page.locator('a[href*="/guest/pickup?"]').first().click();
  await expect(page).toHaveURL(/\/guest\/pickup\?.*token=/, { timeout: 60_000 });
  await expect(page.getByText(NOT_FOUND)).toHaveCount(0);
});

test('booking number without a token does not open the booking', async ({ page }) => {
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(tb.bookingNumber)}`);
  await expect(page.getByText(NOT_FOUND)).toBeVisible({ timeout: 60_000 });
});

test('booking number with a wrong token does not open the booking', async ({ page }) => {
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(tb.bookingNumber)}&token=${WRONG_TOKEN}`);
  await expect(page.getByText(NOT_FOUND)).toBeVisible({ timeout: 60_000 });
});
