import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Guest portal PR 1 (migration 110): add to calendar, trip timeline, Park4night card, packing list.
// Everything needs the booking's secret guest token. Throwaway Alpine demo booking; the company's
// guest content and Park4night setting are put back afterwards.

const LOCALE = 'en';
const WRONG_TOKEN = '11111111-1111-4111-8111-111111111111';
const NIL = '00000000-0000-0000-0000-000000000000';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let token: string;
let saved: { guest_content_i18n: Record<string, Record<string, unknown>> | null; guest_park4night_enabled: boolean } | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s } = await db.from('company_settings').select('guest_content_i18n, guest_park4night_enabled').eq('id', DEMO_COMPANY_ID).single();
  saved = s as typeof saved;
  tb = await createTestBooking(db);
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  token = data.guest_access_token as string;
});

test.afterAll(async () => {
  if (!db) return;
  if (saved) await db.from('company_settings').update(saved).eq('id', DEMO_COMPANY_ID);
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

const guestUrl = (tk: string) => `/${LOCALE}/guest?code=${encodeURIComponent(tb.bookingNumber)}&token=${tk}`;

test('guest booking page: every booking status has its text in all 5 languages (draft was missing, 2026-12-27)', () => {
  // booking_status enum: draft, confirmed, on_rent, completed, cancelled; the page falls back to "pending".
  for (const locale of ['en', 'sk', 'cs', 'de', 'pl']) {
    const m = JSON.parse(readFileSync(join(process.cwd(), 'messages', `${locale}.json`), 'utf8'));
    for (const s of ['draft', 'confirmed', 'on_rent', 'completed', 'cancelled', 'pending']) {
      expect(typeof m.guestBooking.statusValues[s], `${locale}: guestBooking.statusValues.${s}`).toBe('string');
    }
  }
  expect(JSON.parse(readFileSync(join(process.cwd(), 'messages', 'en.json'), 'utf8')).guestBooking.statusValues.draft).toBe('Awaiting confirmation');
});

test('staff set the packing list and the Park4night card on the Guest content page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/guest-content#trip`); // opens that tab
  const bring = page.getByTestId('guest-content-bring-items');
  await page.locator('details', { has: bring }).locator('summary').click();
  await expect(bring).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('guest-content-park4night')).toBeVisible();
});

test('the trip status needs the token and follows the booking', async () => {
  // Without the right token: nothing.
  for (const tk of [WRONG_TOKEN, NIL]) {
    const r = await anon.rpc('get_guest_trip_status', { p_code: tb.bookingNumber, p_token: tk });
    expect(r.data).toBeNull();
  }
  expect((await anon.rpc('get_guest_trip_status', { p_code: 'BK-NOPE', p_token: token })).data).toBeNull();
  // Guests can't read the setting or the underlying tables directly.
  expect((await anon.from('company_settings').select('guest_park4night_enabled').eq('id', DEMO_COMPANY_ID)).error).not.toBeNull();
  // A real column (booking_renters has no "id"), so an empty answer means access is blocked.
  expect((await anon.from('booking_renters').select('booking_id').eq('booking_id', tb.bookingId)).data ?? []).toHaveLength(0);

  const before = (await anon.rpc('get_guest_trip_status', { p_code: tb.bookingNumber, p_token: token })).data;
  expect(before).toMatchObject({ status: 'confirmed', checked_in: false, contract_signed: false, invoice_sent: false });

  await db.from('booking_renters').upsert({ booking_id: tb.bookingId, company_id: DEMO_COMPANY_ID, renter_type: 'individual', full_name: 'E2E Guest', submitted_at: new Date().toISOString() }, { onConflict: 'booking_id' });
  await db.from('bookings').update({ balance_invoice_sent: true }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  const after = (await anon.rpc('get_guest_trip_status', { p_code: tb.bookingNumber, p_token: token })).data;
  expect(after).toMatchObject({ checked_in: true, invoice_sent: true });
});

test('the guest dashboard shows the timeline, the calendar download and only the cards with content', async ({ page }) => {
  // As the guest, not as staff: drop the Supabase session but keep Vercel's preview pass.
  await page.context().clearCookies({ name: /^sb-/ });
  await db.from('company_settings').update({
    guest_park4night_enabled: false,
    guest_content_i18n: { ...(saved?.guest_content_i18n ?? {}), EN: { ...(saved?.guest_content_i18n?.EN ?? {}), included_items: null, bring_items: null } },
  }).eq('id', DEMO_COMPANY_ID);

  await page.goto(guestUrl(token));
  const timeline = page.getByTestId('trip-timeline');
  await expect(timeline).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('trip-step-booked')).toHaveAttribute('data-state', 'done');
  const steps = await timeline.locator('li').evaluateAll((els) => els.map((e) => e.getAttribute('data-state')));
  expect(steps.filter((s) => s === 'next')).toHaveLength(1);
  await expect(page.getByTestId('trip-step-returned')).toHaveAttribute('data-state', 'todo');
  await expect(page.getByTestId('trip-invoice-sent')).toBeVisible();
  // No Park4night and no packing list while the company has none.
  await expect(page.getByTestId('guest-park4night')).toHaveCount(0);
  await expect(page.locator('a[href*="/guest/packing"]')).toHaveCount(0);

  // Add to calendar: pickup and return, only with the token.
  const href = await page.getByTestId('guest-add-calendar').getAttribute('href');
  const ics = await page.request.get(href!);
  expect(ics.status()).toBe(200);
  expect(ics.headers()['content-type']).toContain('text/calendar');
  const body = await ics.text();
  expect(body.match(/BEGIN:VEVENT/g)).toHaveLength(2);
  expect(body).toContain(`UID:${tb.bookingNumber}-pickup@camperflow`);
  expect(body).toContain(`UID:${tb.bookingNumber}-return@camperflow`);
  expect((await page.request.get(`/api/guest/calendar?code=${tb.bookingNumber}&token=${WRONG_TOKEN}`)).status()).toBe(404);
  expect((await page.request.get(`/api/guest/calendar?code=${tb.bookingNumber}`)).status()).toBe(404);

  // A wrong token shows no timeline.
  await page.goto(guestUrl(WRONG_TOKEN));
  await expect(page.getByTestId('trip-timeline')).toHaveCount(0);
});

test('Park4night and the packing list appear once the company adds them', async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ });
  await db.from('company_settings').update({
    guest_park4night_enabled: true,
    guest_content_i18n: { ...(saved?.guest_content_i18n ?? {}), EN: { ...(saved?.guest_content_i18n?.EN ?? {}), included_items: 'Gas bottle\nKitchen set', bring_items: 'Bed linen\n- Towels' } },
  }).eq('id', DEMO_COMPANY_ID);

  await page.goto(guestUrl(token));
  const p4n = page.getByTestId('guest-park4night');
  await expect(p4n).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('park4night-ios')).toHaveAttribute('href', /apps\.apple\.com/);
  await expect(page.getByTestId('park4night-android')).toHaveAttribute('href', /play\.google\.com/);

  await page.locator('a[href*="/guest/packing"]').click();
  await expect(page.getByTestId('packing-in-van')).toContainText('Kitchen set');
  await expect(page.getByTestId('packing-bring')).toContainText('Towels');
  await expect(page.getByTestId('packing-bring')).not.toContainText('- Towels');

  await page.goto(`/${LOCALE}/guest/packing?code=${tb.bookingNumber}&token=${WRONG_TOKEN}`);
  await expect(page.getByTestId('guest-not-found')).toBeVisible();
  await expect(page.getByTestId('packing-bring')).toHaveCount(0);
});
