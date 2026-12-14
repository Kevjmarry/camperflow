import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Guest portal PR 2 (migration 120): arrival details, co-driver link, mileage, insurance summary.
// Everything needs the booking's secret guest token; the co-driver link is read-only. Throwaway
// demo booking; the company's settings and guest content are put back afterwards.

const LOCALE = 'en';
const WRONG_TOKEN = '11111111-1111-4111-8111-111111111111';
const NIL = '00000000-0000-0000-0000-000000000000';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

test.describe.configure({ mode: 'serial' });

type Settings = {
  guest_content_i18n: Record<string, Record<string, unknown>> | null;
  guest_arrival_form_enabled: boolean;
  mileage_km_per_day: number | null;
  mileage_extra_km_price: number | null;
  booking_price_unit: 'night' | 'day';
};

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let token: string;
let groupToken: string;
let saved: Settings | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error: sErr } = await db.from('company_settings')
    .select('guest_content_i18n, guest_arrival_form_enabled, mileage_km_per_day, mileage_extra_km_price, booking_price_unit')
    .eq('id', DEMO_COMPANY_ID).single();
  if (sErr) throw sErr;
  saved = s as Settings;
  tb = await createTestBooking(db);
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  token = data.guest_access_token as string;
});

test.afterAll(async () => {
  if (!db) return;
  if (saved) {
    const { booking_price_unit: _unit, ...restore } = saved;
    void _unit;
    await db.from('company_settings').update(restore).eq('id', DEMO_COMPANY_ID);
  }
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

const guestUrl = (tk: string) => `/${LOCALE}/guest?code=${encodeURIComponent(tb.bookingNumber)}&token=${tk}`;
const info = async (tk: string) => (await anon.rpc('get_guest_trip_info', { p_code: tb.bookingNumber, p_token: tk })).data;
const saveArrival = async (tk: string, details: Record<string, unknown>) =>
  (await anon.rpc('guest_save_arrival', { p_code: tb.bookingNumber, p_token: tk, p_details: details })).data as { ok: boolean; error?: string };

test('trip info and arrival details need the main guest link', async () => {
  for (const tk of [WRONG_TOKEN, NIL]) {
    expect(await info(tk)).toBeNull();
    expect((await saveArrival(tk, { note: 'x' })).error).toBe('not_found');
    expect((await anon.rpc('guest_group_link', { p_code: tb.bookingNumber, p_token: tk })).data).toMatchObject({ ok: false, error: 'not_found' });
  }
  expect(await info(token)).toMatchObject({ access: 'owner', group_token: null, arrival: null, arrival_locked: false });

  // Form switched off: refused.
  await db.from('company_settings').update({ guest_arrival_form_enabled: false }).eq('id', DEMO_COMPANY_ID);
  expect((await saveArrival(token, { note: 'x' })).error).toBe('disabled');

  await db.from('company_settings').update({ guest_arrival_form_enabled: true }).eq('id', DEMO_COMPANY_ID);
  expect((await saveArrival(token, { arrival_time: '25:00' })).error).toBe('invalid_input');
  expect((await saveArrival(token, { transport: 'rocket' })).error).toBe('invalid_input');
  expect(await saveArrival(token, { arrival_time: '09:30', transport: 'train', transport_ref: `IC ${RUN}`, needs_parking: true, note: 'E2E note' })).toMatchObject({ ok: true });
  expect(await info(token)).toMatchObject({ arrival: { arrival_time: '09:30', transport: 'train', transport_ref: `IC ${RUN}`, needs_parking: true } });

  // Staff of the company read it; guests can't read the table directly.
  const { data: row } = await db.from('booking_arrival_details').select('transport_ref, company_id').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(row).toMatchObject({ transport_ref: `IC ${RUN}`, company_id: DEMO_COMPANY_ID });
  expect((await anon.from('booking_arrival_details').select('booking_id').eq('booking_id', tb.bookingId)).data ?? []).toHaveLength(0);
  // Guests can't read the new settings or the co-driver token directly.
  expect((await anon.from('company_settings').select('mileage_km_per_day').eq('id', DEMO_COMPANY_ID)).error).not.toBeNull();
  expect((await anon.from('bookings').select('guest_group_token').eq('id', tb.bookingId)).data ?? []).toHaveLength(0);
});

test('the co-driver link is read-only and can be reset', async () => {
  const made = (await anon.rpc('guest_group_link', { p_code: tb.bookingNumber, p_token: token })).data as { ok: boolean; token: string };
  expect(made.ok).toBe(true);
  groupToken = made.token;
  expect(groupToken).not.toBe(token);
  // Asking again gives the same link.
  expect((await anon.rpc('guest_group_link', { p_code: tb.bookingNumber, p_token: token })).data).toMatchObject({ token: groupToken });

  // Co-drivers see the booking without the renter's contact details.
  const { data: asGroup } = await anon.rpc('get_guest_booking', { p_code: tb.bookingNumber, p_token: groupToken }).maybeSingle<{ booking_number: string; customer_email: string | null; customer_phone: string | null }>();
  expect(asGroup?.booking_number).toBe(tb.bookingNumber);
  expect(asGroup?.customer_email).toBeNull();
  expect(asGroup?.customer_phone).toBeNull();
  expect((await anon.rpc('get_guest_trip_status', { p_code: tb.bookingNumber, p_token: groupToken })).data).not.toBeNull();
  expect(await info(groupToken)).toMatchObject({ access: 'group', group_token: null, arrival: null });

  // ...and can't change anything or see check-in.
  expect((await saveArrival(groupToken, { note: 'co-driver' })).error).toBe('not_found');
  expect((await anon.rpc('guest_group_link', { p_code: tb.bookingNumber, p_token: groupToken, p_reset: true })).data).toMatchObject({ ok: false, error: 'not_found' });
  expect((await anon.rpc('guest_get_checkin', { p_code: tb.bookingNumber, p_token: groupToken })).data).toBeNull();

  // Reset: the old link stops working.
  const reset = (await anon.rpc('guest_group_link', { p_code: tb.bookingNumber, p_token: token, p_reset: true })).data as { ok: boolean; token: string };
  expect(reset.token).not.toBe(groupToken);
  expect(await info(groupToken)).toBeNull();
  expect((await anon.rpc('get_guest_booking', { p_code: tb.bookingNumber, p_token: groupToken }).maybeSingle()).data).toBeNull();
  groupToken = reset.token;
});

test('staff see the mileage and arrival settings and the guest\'s arrival details', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await expect(page.getByTestId('mileage-settings')).toHaveAttribute('data-loaded', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('mileage-km-per-day')).toBeVisible();

  await page.goto(`/${LOCALE}/staff/guest-content#trip`); // opens that tab
  const sw = page.getByTestId('guest-content-arrival-form');
  await page.locator('details', { has: sw }).locator('summary').click();
  await expect(sw).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('guest-content-insurance')).toBeVisible();

  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const card = page.getByTestId('booking-arrival');
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('booking-arrival-time')).toContainText('09:30');
  await expect(page.getByTestId('booking-arrival-transport')).toContainText(`IC ${RUN}`);
  await expect(page.getByTestId('booking-arrival-note')).toContainText('E2E note');
});

test('the guest dashboard shows mileage, arrival, insurance and the co-driver link; co-drivers get a read-only view', async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ }); // as the guest, keeping Vercel's preview pass
  await db.from('company_settings').update({
    guest_arrival_form_enabled: true,
    mileage_km_per_day: 200,
    mileage_extra_km_price: 0.35,
    guest_content_i18n: { ...(saved?.guest_content_i18n ?? {}), EN: { ...(saved?.guest_content_i18n?.EN ?? {}), insurance_summary: `Full cover ${RUN}. Excess **500 EUR**.` } },
  }).eq('id', DEMO_COMPANY_ID);
  await db.from('bookings').update({ staff_metadata: { handover_vehicle_data: { km: '45210' } } }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);

  await page.goto(guestUrl(token));
  await expect(page.getByTestId('guest-dashboard')).toHaveAttribute('data-access', 'owner', { timeout: 20_000 });
  // 7-day test booking: 7 nights, or 8 days when the company prices per day.
  const days = saved?.booking_price_unit === 'day' ? 8 : 7;
  await expect(page.getByTestId('mileage-included')).toContainText((200 * days).toLocaleString('en'));
  await expect(page.getByTestId('mileage-extra')).toContainText('0.35');
  await expect(page.getByTestId('mileage-handover')).toContainText('45,210');
  await expect(page.getByTestId('guest-card-insurance')).toBeVisible();

  // Arrival form: saved values come back; a change is saved.
  await page.getByTestId('guest-card-arrival').click();
  await expect(page.getByTestId('arrival-form')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('arrival-time')).toHaveValue('09:30');
  await expect(page.getByTestId('arrival-ref')).toHaveValue(`IC ${RUN}`);
  await page.getByTestId('arrival-transport').selectOption('plane');
  await page.getByTestId('arrival-ref').fill(`OS ${RUN}`);
  await page.getByTestId('arrival-save').click();
  await expect(page.getByTestId('arrival-msg')).toHaveAttribute('data-ok', 'true');
  expect(await info(token)).toMatchObject({ arrival: { transport: 'plane', transport_ref: `OS ${RUN}` } });

  // Insurance on the emergency page.
  await page.goto(`/${LOCALE}/guest/emergency?code=${tb.bookingNumber}&token=${token}`);
  await expect(page.getByTestId('guest-insurance')).toContainText(`Full cover ${RUN}`);

  // Co-driver link: shown to the main guest, opens a read-only dashboard.
  await page.goto(guestUrl(token));
  const link = page.getByTestId('guest-group-link');
  await expect(link).toHaveAttribute('data-has-link', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('group-link-url')).toHaveValue(new RegExp(`token=${groupToken}`));

  await page.goto(guestUrl(groupToken));
  await expect(page.getByTestId('guest-dashboard')).toHaveAttribute('data-access', 'group', { timeout: 20_000 });
  await expect(page.getByTestId('guest-mileage')).toBeVisible();
  await expect(page.getByTestId('guest-card-arrival')).toHaveCount(0);
  await expect(page.getByTestId('guest-group-link')).toHaveCount(0);
  await page.goto(`/${LOCALE}/guest/arrival?code=${tb.bookingNumber}&token=${groupToken}`);
  await expect(page.getByTestId('guest-not-found')).toBeVisible();
  await expect(page.getByTestId('arrival-form')).toHaveCount(0);

  // Wrong token: nothing.
  await page.goto(`/${LOCALE}/guest/arrival?code=${tb.bookingNumber}&token=${WRONG_TOKEN}`);
  await expect(page.getByTestId('guest-not-found')).toBeVisible();
});

test('no mileage, arrival or insurance cards while the company has none', async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ });
  await db.from('company_settings').update({
    guest_arrival_form_enabled: false, mileage_km_per_day: null, mileage_extra_km_price: null,
    guest_content_i18n: { ...(saved?.guest_content_i18n ?? {}), EN: { ...(saved?.guest_content_i18n?.EN ?? {}), insurance_summary: null } },
  }).eq('id', DEMO_COMPANY_ID);
  await page.goto(guestUrl(token));
  await expect(page.getByTestId('guest-dashboard')).toHaveAttribute('data-access', 'owner', { timeout: 20_000 });
  await expect(page.getByTestId('guest-mileage')).toHaveCount(0);
  await expect(page.getByTestId('guest-card-arrival')).toHaveCount(0);
  await expect(page.getByTestId('guest-card-insurance')).toHaveCount(0);
});
