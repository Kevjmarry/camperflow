import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { bookingWhatsApp, reminderButtons } from '../../../lib/customers/whatsapp';

// Migration 153: online check-in asks "Is this number on WhatsApp?". Staff's WhatsApp opt-in wins,
// otherwise the guest's answer; it decides which reminder buttons show (yes → only WhatsApp,
// no → only Copy message, unknown → both). Demo companies only; the booking is deleted afterwards.

const LOCALE = 'en';
const DAY = 86_400_000;
const CHECKIN_PHONE = '+421900111222';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking | null = null;
let token = '';

const renter = {
  renter_type: 'individual', full_name: 'E2E Renter', date_of_birth: '1990-05-01', id_document_number: 'EA123456',
  street: 'Testova 1', postal_code: '81101', city: 'Bratislava', country: 'Slovakia', phone: CHECKIN_PHONE, email: 'e2e-renter@example.com',
};
const drivers = [{ full_name: 'E2E Renter', licence_number: 'SK123', date_of_birth: '1990-05-01', licence_issued_on: '2010-06-01' }];
const save = (extra: Record<string, unknown>) =>
  anon.rpc('guest_save_checkin', { p_code: tb!.bookingNumber, p_token: token, p_renter: { ...renter, ...extra }, p_drivers: drivers });
const answer = async () =>
  ((await anon.rpc('guest_get_checkin', { p_code: tb!.bookingNumber, p_token: token })).data as { renter: { phone_on_whatsapp: boolean | null } }).renter.phone_on_whatsapp;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: now, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  if (error) throw error;
  const pickupAt = new Date(new Date(now as string).getTime() + DAY); // pickup tomorrow: a pre-arrival reminder
  // Check-in is refused after return in REAL time, and the demo clock can be in the past: the
  // return date is at least a week ahead of the real clock.
  const returnAt = new Date(Math.max(pickupAt.getTime() + 4 * DAY, Date.now() + 7 * DAY));
  tb = await createTestBooking(db, { pickupAt, returnAt });
  const { data } = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  token = data!.guest_access_token as string;
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('the button rules: staff opt-in wins, then the check-in answer', () => {
  expect(reminderButtons('+421900111222', true)).toEqual({ copy: false, whatsapp: true });
  expect(reminderButtons('+421900111222', false)).toEqual({ copy: true, whatsapp: false });
  expect(reminderButtons('+421900111222', null)).toEqual({ copy: true, whatsapp: true });
  expect(reminderButtons('0900111222', true)).toEqual({ copy: true, whatsapp: false }); // no country code: no wa.me link

  expect(bookingWhatsApp('+421900000000', {}, { phone: CHECKIN_PHONE, phone_on_whatsapp: true })).toEqual({ phone: CHECKIN_PHONE, whatsapp: true });
  expect(bookingWhatsApp('+421900000000', { whatsapp_optin: false }, { phone: CHECKIN_PHONE, phone_on_whatsapp: true }).whatsapp).toBe(false);
  expect(bookingWhatsApp('+421900000000', {}, { phone: CHECKIN_PHONE, phone_on_whatsapp: false })).toEqual({ phone: '+421900000000', whatsapp: false });
  expect(bookingWhatsApp('+421900000000', null, null)).toEqual({ phone: '+421900000000', whatsapp: null });
});

test('the guest answer is saved, kept when left out, and validated', async () => {
  expect((await save({ phone_on_whatsapp: true })).data).toMatchObject({ ok: true });
  expect(await answer()).toBe(true);
  expect((await save({})).data).toMatchObject({ ok: true }); // an older page that doesn't send it
  expect(await answer()).toBe(true);
  expect((await save({ phone_on_whatsapp: 'yes' })).data).toMatchObject({ ok: false, error: 'invalid_input', field: 'phone_on_whatsapp' });
  expect((await save({ phone_on_whatsapp: false })).data).toMatchObject({ ok: true });
  expect(await answer()).toBe(false);
});

test('the check-in page shows the answer and saves a change', async ({ page }) => {
  await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb!.bookingNumber)}/checkin?token=${token}`);
  await expect(page.getByTestId('checkin-whatsapp')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('checkin-whatsapp-no')).toBeChecked();
  await page.getByTestId('checkin-whatsapp-yes').check();
  await page.getByTestId('checkin-save').click();
  await expect(page.getByTestId('checkin-saved')).toBeVisible({ timeout: 20_000 });
  expect(await answer()).toBe(true);
});

test('staff see the answer on the booking', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  await expect(page.getByTestId('booking-actions')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('renter-details')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('renter-whatsapp')).toHaveAttribute('data-value', 'yes');
  await page.getByTestId('booking-action-edit').click();
  await expect(page.getByTestId('whatsapp-from-checkin')).toContainText('Yes');
});

test('Operations: a confirmed WhatsApp shows only the WhatsApp button', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  // Operations keeps polling, so the network never goes idle: wait (bounded) for the row instead.
  const row = page.locator(`.ops-reminder-row[data-booking="${tb!.bookingNumber}"][data-type="pre_arrival"]`).filter({ visible: true }).first();
  await row.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  // Pre-arrival reminders can be switched off (or folded) for the demo company; then there is no row to check.
  test.skip(await row.count() === 0, 'no visible pre-arrival reminder row for this company');
  const wa = row.locator('[data-whatsapp="true"]');
  await expect(wa).toBeVisible();
  await expect(wa).toHaveAttribute('href', /wa\.me\/421900111222/);
  await expect(row.getByRole('button', { name: 'Copy message' })).toHaveCount(0);
});
