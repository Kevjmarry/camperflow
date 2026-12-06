import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, freeDemoVehicle, type TestBooking } from '../fixtures/checklist-data';

// Guest portal PR 3 (migration 121): guests ask for extras before pickup; managers approve or decline.
// - Only with the main guest link, only when the company switched it on, only before pickup.
// - Only guest-choosable extras, never fewer than booked, and the needs / not-with rules (119).
// - Approving adds the lines to the booking once (asking again is refused); declining shows the
//   reason to the guest. Anonymous visitors can't read requests or decide.
// Demo companies only. Extras named "E2E-ADDON-…", a throwaway booking; all deleted afterwards.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const WRONG_TOKEN = '11111111-1111-4111-8111-111111111111';

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let token: string;
let saved: { guest_addons_enabled: boolean } | null = null;
const ids: Record<'A' | 'B' | 'C' | 'S', string> = { A: '', B: '', C: '', S: '' };
const charges: string[] = [];

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings').select('guest_addons_enabled').eq('id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  saved = s as typeof saved;

  // A, B, C: guests may choose them (C can't go with A); S: staff only.
  for (const key of ['A', 'B', 'C', 'S'] as const) {
    const x = await db.from('extras').insert({
      company_id: DEMO_COMPANY_ID, item_type: 'counted', name_i18n: { en: `E2E-ADDON-${key}-${RUN}` },
      selectable_by: key === 'S' ? 'staff' : 'guest', on_checklist: false,
    }).select('id').single();
    expect(x.error).toBeNull();
    ids[key] = x.data!.id;
    const c = await db.from('booking_charges').insert({
      company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: x.data!.id, name_i18n: { en: `E2E-ADDON-charge-${key}-${RUN}` },
      calc: 'per_booking', amount: 10, max_quantity: 3, active: true,
    }).select('id').single();
    expect(c.error).toBeNull();
    charges.push(c.data!.id);
  }
  expect((await db.from('extras').update({ excludes: [ids.A] }).eq('id', ids.C).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  tb = await createTestBooking(db);
  const { data, error: bErr } = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  if (bErr) throw bErr;
  token = data.guest_access_token as string;
});

test.afterAll(async () => {
  if (!db) return;
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (charges.length) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', charges);
  const extras = Object.values(ids).filter(Boolean);
  if (extras.length) await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', extras);
  if (saved) await db.from('company_settings').update(saved).eq('id', DEMO_COMPANY_ID);
});

const options = async (tk: string) => (await anon.rpc('get_guest_addon_options', { p_code: tb.bookingNumber, p_token: tk })).data;
const ask = async (tk: string, extras: Record<string, number>, packageId: string | null = null) =>
  (await anon.rpc('guest_request_addons', { p_code: tb.bookingNumber, p_token: tk, p_extras: extras, p_package_id: packageId, p_estimate: 10, p_note: null })).data as { ok: boolean; error?: string };
const setEnabled = async (on: boolean) => expect((await db.from('company_settings').update({ guest_addons_enabled: on }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

test('add-on requests need the main link, the company switch and the rules', async () => {
  await setEnabled(false);
  expect(await options(token)).toEqual({ enabled: false });
  expect((await ask(token, { [ids.A]: 1 })).error).toBe('disabled');

  await setEnabled(true);
  expect(await options(WRONG_TOKEN)).toBeNull();
  expect((await ask(WRONG_TOKEN, { [ids.A]: 1 })).error).toBe('not_found');
  expect((await anon.rpc('guest_cancel_addon_request', { p_code: tb.bookingNumber, p_token: WRONG_TOKEN })).data).toMatchObject({ ok: false });

  const o = await options(token) as { enabled: boolean; locked: boolean; extras: { catalog_extra_id: string }[]; pricing: { charges: unknown[] } };
  expect(o).toMatchObject({ enabled: true, locked: false });
  const offered = o.extras.map((x) => x.catalog_extra_id);
  expect(offered).toEqual(expect.arrayContaining([ids.A, ids.B, ids.C]));
  expect(offered).not.toContain(ids.S); // staff-only extras aren't offered...
  expect((await ask(token, { [ids.S]: 1 })).error).toBe('not_available'); // ...nor accepted
  expect((await ask(token, { [ids.A]: 1, [ids.C]: 1 })).error).toBe('extras_rules');
  expect((await ask(token, {})).error).toBe('no_change');
  expect((await ask(token, { [ids.A]: -1 })).error).toBe('invalid_input');

  // Guests can't read the requests table or decide.
  expect((await anon.from('booking_addon_requests').select('id').eq('booking_id', tb.bookingId)).data ?? []).toHaveLength(0);
  expect((await anon.rpc('decide_addon_request', { p_request_id: '00000000-0000-4000-8000-000000000000', p_status: 'approved' })).error).not.toBeNull();
});

test('the guest picks extras, sees an estimate and sends the request', async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ }); // as the guest, keeping Vercel's preview pass
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(tb.bookingNumber)}&token=${token}`);
  await page.getByTestId('guest-card-addons').click({ timeout: 20_000 });
  await expect(page.getByTestId('addons-form')).toBeVisible({ timeout: 20_000 });

  const rowA = page.locator(`[data-testid="addon-extra"][data-extra="${ids.A}"]`);
  const rowC = page.locator(`[data-testid="addon-extra"][data-extra="${ids.C}"]`);
  await rowA.getByTestId('addon-plus').click();
  await rowA.getByTestId('addon-plus').click();
  await expect(rowA.getByTestId('addon-qty')).toHaveText('2');
  // C can't go with A: greyed out with a note.
  await expect(rowC).toHaveAttribute('data-blocked', 'true');
  await expect(rowC.getByTestId('addon-plus')).toBeDisabled();
  await expect(page.getByTestId('addons-estimate')).not.toHaveAttribute('data-amount', '');
  const estimate = Number(await page.getByTestId('addons-estimate').getAttribute('data-amount'));
  expect(estimate).toBeGreaterThan(0);

  await page.getByTestId('addons-note').fill(`E2E ${RUN}`);
  await page.getByTestId('addons-submit').click();
  await expect(page.getByTestId('addon-request-status')).toHaveAttribute('data-status', 'pending', { timeout: 20_000 });

  const { data: req } = await db.from('booking_addon_requests').select('status, extras, estimate, guest_note')
    .eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(req).toMatchObject({ status: 'pending', extras: { [ids.A]: 2 }, guest_note: `E2E ${RUN}` });
  expect(Number(req!.estimate)).toBe(estimate);
  // Nothing on the booking yet.
  expect((await db.from('booking_extras').select('id').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).data).toEqual([]);
});

test('a manager approves on the booking page: the extras are added once', async ({ page }) => {
  // The waiting request is listed in the Requests inbox too.
  await page.goto(`/${LOCALE}/staff/requests`);
  const inbox = page.locator(`[data-testid="addon-request"]`, { hasText: tb.bookingNumber });
  await expect(inbox).toBeVisible({ timeout: 20_000 });

  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const card = page.getByTestId('addon-request');
  await expect(card).toHaveAttribute('data-status', 'pending', { timeout: 20_000 });
  const requestId = await card.getAttribute('data-id');
  await card.getByTestId('addon-approve').click();
  await expect(page.getByTestId('addon-request-msg')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('addon-request')).toHaveAttribute('data-status', 'approved');

  const lines = (await db.from('booking_extras').select('catalog_extra_id, quantity, included_quantity, kind')
    .eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('kind', 'extra')).data ?? [];
  expect(lines.filter((l) => l.catalog_extra_id === ids.A)).toHaveLength(1);
  expect(lines.find((l) => l.catalog_extra_id === ids.A)!.quantity).toBe(2);

  // Approving again is refused and adds nothing.
  const again = await page.request.post(`/api/staff/bookings/${tb.bookingId}/addon-requests`, { data: { requestId, action: 'approve' } });
  expect(again.status()).toBe(404);
  const after = (await db.from('booking_extras').select('id').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('catalog_extra_id', ids.A)).data ?? [];
  expect(after).toHaveLength(1);

  // Fewer than booked is refused now that A × 2 is on the booking.
  expect((await ask(token, { [ids.A]: 1 })).error).toBe('invalid_input');
});

test('a declined request shows the reason to the guest; it closes at pickup', async ({ page }) => {
  expect((await ask(token, { [ids.B]: 1 })).ok).toBe(true);
  const { data: req } = await db.from('booking_addon_requests').select('id').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('status', 'pending').single();

  // A reason is required.
  const noReason = await page.request.post(`/api/staff/bookings/${tb.bookingId}/addon-requests`, { data: { requestId: req!.id, action: 'decline', reason: '' } });
  expect(noReason.status()).toBe(400);
  const declined = await page.request.post(`/api/staff/bookings/${tb.bookingId}/addon-requests`, { data: { requestId: req!.id, action: 'decline', reason: `Sold out ${RUN}` } });
  expect(declined.status()).toBe(200);

  await page.context().clearCookies({ name: /^sb-/ });
  await page.goto(`/${LOCALE}/guest/addons?code=${encodeURIComponent(tb.bookingNumber)}&token=${token}`);
  await expect(page.getByTestId('addon-request-status')).toHaveAttribute('data-status', 'declined', { timeout: 20_000 });
  await expect(page.getByTestId('addon-decline-reason')).toContainText(`Sold out ${RUN}`);
  // Already booked extras are listed.
  await expect(page.getByTestId('addons-booked')).toContainText(`E2E-ADDON-A-${RUN}`);

  // After pickup: read-only.
  // Pickup moved to an hour ago, on a vehicle that is free around now (migration 134 refuses
  // double bookings; add-ons need a vehicle, so it can't simply be removed).
  const from = new Date(Date.now() - 3_600_000), to = new Date(Date.now() + 3_600_000);
  const free = await freeDemoVehicle(db, from, to);
  test.skip(!free, 'every demo vehicle is booked right now, so the booking cannot be moved to today');
  expect((await db.from('bookings').update({ pickup_at: from.toISOString(), return_at: to.toISOString(), vehicle_id: free })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await ask(token, { [ids.B]: 1 })).error).toBe('locked');
  await page.reload();
  await expect(page.getByTestId('addons-locked')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('addons-form')).toHaveCount(0);

  // Wrong token: nothing.
  await page.goto(`/${LOCALE}/guest/addons?code=${encodeURIComponent(tb.bookingNumber)}&token=${WRONG_TOKEN}`);
  await expect(page.getByTestId('guest-not-found')).toBeVisible();
});
