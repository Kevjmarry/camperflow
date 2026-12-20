import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Digital contracts, Phase 2 PR A (migration 106): online check-in.
// The guest fills in renter and driver details through their booking link; staff see them on
// the booking, verify them at handover, and after that the guest can no longer change them.
// Alpine demo company only: one throwaway test booking (deleted afterwards, with its details).
// The check-in email goes to Resend's test inbox.

const LOCALE = 'en';
const WRONG_TOKEN = '11111111-1111-4111-8111-111111111111';
const TEST_INBOX = 'delivered@resend.dev';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let token: string;
let vehicle: { id: string; seats: number | null } | null = null;

const renter = {
  renter_type: 'individual', full_name: 'E2E Renter', date_of_birth: '1990-05-01', id_document_number: 'EA123456',
  street: 'Testova 1', postal_code: '81101', city: 'Bratislava', country: 'Slovakia', phone: '+421900000000', email: 'e2e-renter@example.com',
};
const save = (r: Record<string, unknown>, drivers: unknown[], t = token) =>
  anon.rpc('guest_save_checkin', { p_code: tb.bookingNumber, p_token: t, p_renter: r, p_drivers: drivers });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  tb = await createTestBooking(db);
  const { data, error } = await db.from('bookings').update({ customer_email: TEST_INBOX })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).select('guest_access_token').single();
  if (error) throw error;
  token = data.guest_access_token as string;
});

test.afterAll(async () => {
  if (!db) return;
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (vehicle) await db.from('vehicles').update({ seats: vehicle.seats }).eq('id', vehicle.id).eq('company_id', DEMO_COMPANY_ID);
});

test('check-in details open only with the right token, prefilled from the booking', async () => {
  const ok = await anon.rpc('guest_get_checkin', { p_code: tb.bookingNumber, p_token: token });
  expect(ok.error).toBeNull();
  expect(ok.data).toMatchObject({ enabled: true, locked: false, submitted_at: null, renter: { full_name: 'E2E Test Customer' }, drivers: [] });

  const wrong = await anon.rpc('guest_get_checkin', { p_code: tb.bookingNumber, p_token: WRONG_TOKEN });
  expect(wrong.data).toBeNull();
  expect((await save(renter, [], WRONG_TOKEN)).data).toEqual({ ok: false, error: 'not_found' });

  // Nobody reads or writes the tables without a staff session.
  expect((await anon.from('booking_renters').select('booking_id').limit(1)).data ?? []).toHaveLength(0);
  const write = await anon.from('booking_drivers').insert({ booking_id: tb.bookingId, company_id: DEMO_COMPANY_ID, position: 1, full_name: 'X' });
  expect(write.error).not.toBeNull();
});

test('saving checks the input', async () => {
  expect((await save({ ...renter, date_of_birth: '2020-01-01' }, [])).data).toMatchObject({ ok: false, field: 'date_of_birth' });
  expect((await save({ ...renter, email: 'nope' }, [])).data).toMatchObject({ ok: false, field: 'email' });
  expect((await save({ ...renter, full_name: '' }, [])).data).toMatchObject({ ok: false, field: 'full_name' });
  // Migration 200: up to 5 drivers (was 2); a 6th is refused.
  const six = [1, 2, 3, 4, 5, 6].map((n) => ({ full_name: `D${n}`, licence_number: 'L' }));
  expect((await save(renter, six)).data).toMatchObject({ ok: false, error: 'invalid_input' });
});

test('the guest fills in the check-in from the booking page', async ({ page }) => {
  await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb.bookingNumber)}?token=${token}`);
  const card = page.getByTestId('guest-checkin-card');
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.getByTestId('guest-checkin-link').click();
  await expect(page.getByTestId('checkin-form')).toBeVisible({ timeout: 60_000 });

  // Required fields first.
  await page.getByTestId('checkin-full_name').fill('');
  await page.getByTestId('checkin-save').click();
  await expect(page.getByTestId('checkin-error')).toBeVisible();

  for (const [k, v] of Object.entries(renter)) if (k !== 'renter_type') await page.getByTestId(`checkin-${k}`).fill(v);
  await page.getByTestId('checkin-driver-1-name').fill('E2E Renter');
  await page.getByTestId('checkin-driver-1-licence').fill('SK-DL-111');
  await page.getByTestId('checkin-driver-1-dob').fill('1990-05-01');         // required since migration 113
  await page.getByTestId('checkin-driver-1-licence-date').fill('2010-01-01');
  await page.getByTestId('checkin-add-driver').click();
  await page.getByTestId('checkin-driver-2-name').fill('E2E Second Driver');
  await page.getByTestId('checkin-driver-2-licence').fill('SK-DL-222');
  await page.getByTestId('checkin-driver-2-dob').fill('1985-03-02');
  await page.getByTestId('checkin-driver-2-licence-date').fill('2005-01-01');
  await page.getByTestId('checkin-save').click();
  await expect(page.getByTestId('checkin-saved')).toBeVisible({ timeout: 15_000 });

  const { data: row } = await db.from('booking_renters').select('full_name, date_of_birth, id_document_number, city, submitted_at, verified_at')
    .eq('booking_id', tb.bookingId).single();
  expect(row).toMatchObject({ full_name: 'E2E Renter', date_of_birth: '1990-05-01', id_document_number: 'EA123456', city: 'Bratislava', verified_at: null });
  expect(row!.submitted_at).not.toBeNull();
  const { data: drivers } = await db.from('booking_drivers').select('position, full_name, licence_number').eq('booking_id', tb.bookingId).order('position');
  expect(drivers).toEqual([
    { position: 1, full_name: 'E2E Renter', licence_number: 'SK-DL-111' },
    { position: 2, full_name: 'E2E Second Driver', licence_number: 'SK-DL-222' },
  ]);

  // Back on the booking page the card says it's done.
  await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb.bookingNumber)}?token=${token}`);
  await expect(page.getByTestId('guest-checkin-status')).toContainText('saved', { timeout: 60_000 });
});

test('staff can email the check-in link; only with a staff session', async ({ page, playwright, baseURL }) => {
  const res = await page.request.post(`/api/staff/bookings/${tb.bookingId}/checkin-link`, { data: { locale: 'en' } });
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ sent: true });

  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.post(`/api/staff/bookings/${tb.bookingId}/checkin-link`, { data: {} })).status()).toBe(401);
  await ctx.dispose();
});

test('staff see the details on the booking and verify them; then the guest cannot change them', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box = page.getByTestId('renter-details');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('renter-status')).toHaveAttribute('data-status', 'submitted');
  await expect(page.getByTestId('renter-id_document_number')).toHaveValue('EA123456');
  await expect(page.getByTestId('renter-driver-2-licence')).toHaveValue('SK-DL-222');

  await page.getByTestId('renter-id_document_number').fill('EA654321'); // staff correct it against the ID card
  await page.getByTestId('renter-verify').click();
  await expect(page.getByTestId('renter-status')).toHaveAttribute('data-status', 'verified', { timeout: 15_000 });

  const { data: row } = await db.from('booking_renters').select('id_document_number, verified_at, verified_by').eq('booking_id', tb.bookingId).single();
  expect(row!.id_document_number).toBe('EA654321');
  expect(row!.verified_at).not.toBeNull();
  expect(row!.verified_by).not.toBeNull();

  expect((await save(renter, [])).data).toEqual({ ok: false, error: 'locked' });
  const view = await anon.rpc('guest_get_checkin', { p_code: tb.bookingNumber, p_token: token });
  expect(view.data).toMatchObject({ locked: true });

  await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb.bookingNumber)}/checkin?token=${token}`);
  await expect(page.getByTestId('checkin-locked')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('checkin-save')).toHaveCount(0);
});

test('vehicles take max weight, seats and berths for the contract', async ({ page }) => {
  const { data } = await db.from('vehicles').select('id, seats').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1).single();
  vehicle = data as { id: string; seats: number | null };
  const bad = await db.from('vehicles').update({ seats: 0 }).eq('id', vehicle.id).eq('company_id', DEMO_COMPANY_ID);
  expect(bad.error).not.toBeNull();

  await page.goto(`/${LOCALE}/staff/vehicles/${vehicle.id}/edit`);
  await expect(page.locator('#seats')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#berths')).toBeVisible();
  await expect(page.locator('#max_weight_kg')).toBeVisible();
});
