import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { loadEarnings } from '../../../lib/finance/bookingTotal';

// Booking page speed (Kevin 2026-12-25, Cowork re-check: ~70 database calls from the browser).
// The cards now reuse the booking, settings, vans and signed-in staff profile the page already read,
// and the agreed price comes from one server call. Everything must still show the same.
// Demo companies only; the throwaway booking is deleted afterwards.

const LOCALE = 'en';

let db: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('the price route gives the same price as before (same rule, this booking only)', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff`); // signed-in cookies for the request
  const res = await page.request.get(`/api/staff/bookings/${tb!.bookingId}/price`);
  expect(res.status(), await res.text()).toBe(200);
  const got = await res.json() as { currency: string; row: { amount: number | null; source: string } | null };
  const direct = await loadEarnings(db, DEMO_COMPANY_ID, '', '', tb!.bookingId);
  expect(got.currency).toBe(direct.currency);
  expect(got.row?.amount ?? null).toBe(direct.rows[0]?.amount ?? null);
  expect(got.row?.source ?? null).toBe(direct.rows[0]?.source ?? null);
  // Not a booking id: refused, nothing leaks.
  expect((await page.request.get('/api/staff/bookings/not-an-id/price')).status()).toBe(404);
});

test('the booking page shows every card, with far fewer database calls', async ({ page }) => {
  const calls: string[] = [];
  page.on('request', (r) => {
    const u = r.url();
    if (/supabase\.co\/(rest|auth|storage)\/v1\//.test(u)) calls.push(u.replace(/^https:\/\/[^/]+/, '').split('?')[0]);
  });
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  await expect(page.getByTestId('booking-actions')).toBeVisible({ timeout: 60_000 });
  // The cards that now use the page's data still appear.
  await expect(page.getByTestId('booking-agreed-price')).toBeVisible({ timeout: 30_000 });
  // Payments box shows only when the company has payments or vouchers on (Demo B has them off).
  const { data: s } = await db.from('company_settings').select('payments_enabled, vouchers_enabled').eq('company_id', DEMO_COMPANY_ID).maybeSingle();
  if (s?.payments_enabled || s?.vouchers_enabled) await expect(page.getByTestId('booking-payments')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('renter-details')).toBeAttached({ timeout: 30_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => { /* long polling */ });
  const counts = calls.reduce<Record<string, number>>((m, c) => { m[c] = (m[c] ?? 0) + 1; return m; }, {});
  console.log(`[booking-page calls] ${test.info().project.name}: ${calls.length} ${JSON.stringify(counts)}`);
  await test.info().attach('booking-page-calls.json', { body: JSON.stringify({ total: calls.length, counts }, null, 2), contentType: 'application/json' });
  // Was ~70 (Cowork 2026-12-25); with the shared reads it should be well under 55.
  expect(calls.length).toBeLessThan(55);
  // The booking row is read by the page, not again by each card.
  expect(counts['/rest/v1/bookings'] ?? 0).toBeLessThanOrEqual(3);
  // Who is signed in is asked at most 3 times, not 5+.
  expect(counts['/auth/v1/user'] ?? 0).toBeLessThanOrEqual(3);
});
