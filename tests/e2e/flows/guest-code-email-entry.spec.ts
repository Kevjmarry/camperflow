import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 088 + start page: a guest without their link gets in with booking number
// + the booking's email. Wrong email → error, no booking. Throwaway Alpine demo booking.

const LOCALE = 'en';
const NOT_FOUND_TEXT = "We couldn't find a booking with those details";

test.describe.configure({ mode: 'serial' });
// Guests are not logged in: with the staff session the start page sends the browser to Operations,
// which raced the form submit on WebKit. Drop only the Supabase session (cookies + local storage);
// the Vercel preview bypass cookie stays.
test.beforeEach(async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ });
  await page.addInitScript(() => {
    try { Object.keys(localStorage).filter((k) => k.startsWith('sb-')).forEach((k) => localStorage.removeItem(k)); } catch {}
  });
});

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let token: string;
let email: string;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  tb = await createTestBooking(db);
  email = `e2e.guest.${Date.now()}@example.com`;
  const { data, error } = await db
    .from('bookings')
    .update({ customer_email: email })
    .eq('id', tb.bookingId)
    .eq('company_id', DEMO_COMPANY_ID)
    .select('guest_access_token')
    .single();
  if (error) throw error;
  token = data.guest_access_token as string;
});

test('token lookup matches only the booking number + its email', async () => {
  const ok = await anon.rpc('get_guest_access_token', { p_code: tb.bookingNumber, p_email: `  ${email.toUpperCase()} ` });
  expect(ok.error).toBeNull();
  expect(ok.data).toBe(token);

  const wrong = await anon.rpc('get_guest_access_token', { p_code: tb.bookingNumber, p_email: 'someone.else@example.com' });
  expect(wrong.error).toBeNull();
  expect(wrong.data).toBeNull();
});

test('start page: booking code + email opens the booking', async ({ page }) => {
  await page.goto(`/${LOCALE}`);
  // WebKit: a tap before the form hydrates reloads the start page, so fill + tap again until it moves on.
  await expect(async () => {
    if (/\/guest\?/.test(page.url())) return;
    await page.locator('#bookingCode').fill(tb.bookingNumber);
    await page.locator('#guestEmail').fill(email);
    await page.locator('form button[type="submit"]').click();
    await expect(page).toHaveURL(/\/guest\?code=.*&token=/, { timeout: 15_000 });
  }).toPass({ timeout: 75_000 });
  await expect(page.getByText(tb.bookingNumber).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Booking Not Found')).toHaveCount(0);
});

test('start page: wrong email shows an error and stays on the page', async ({ page }) => {
  await page.goto(`/${LOCALE}`);
  // Same as above: a tap before the form hydrates reloads the page, so fill + tap again until it answers.
  await expect(async () => {
    await page.locator('#bookingCode').fill(tb.bookingNumber);
    await page.locator('#guestEmail').fill('someone.else@example.com');
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByRole('alert').filter({ hasText: NOT_FOUND_TEXT })).toBeVisible({ timeout: 15_000 });
  }).toPass({ timeout: 75_000 });
  await expect(page).not.toHaveURL(/\/guest/);
});
