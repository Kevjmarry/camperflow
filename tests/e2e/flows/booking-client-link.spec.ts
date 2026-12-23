import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { findOrCreateCustomer } from '../../../lib/customers/findOrCreateCustomer';

// A booking made in New booking is linked to the guest's client record: a new e-mail creates the
// client, the same e-mail (any case) finds it again. Throwaway E2E booking and client, deleted
// afterwards. Demo companies only.

const LOCALE = 'en';
const DAY = 86_400_000;
const RUN = Date.now();
const EMAIL = `e2e-client-${RUN}@example.com`;
const NAME = `E2E Client ${RUN}`;

let db: SupabaseClient;
let vehicleId = '';
const bookingIds: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
});

test.afterAll(async () => {
  for (const id of bookingIds) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('bookings').delete().eq('company_id', DEMO_COMPANY_ID).eq('customer_email', EMAIL);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).ilike('email', EMAIL);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('New booking creates the client and links it to the booking', async ({ page }) => {
  // Far-future week shifted per run, on a van that is free then.
  const pickup = Date.UTC(2032, 0, 1) + (RUN % 300) * DAY;
  const ret = pickup + 4 * DAY;
  const { data: vehicles } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name');
  const { data: busy } = await db.from('bookings').select('vehicle_id').eq('company_id', DEMO_COMPANY_ID)
    .lt('pickup_at', new Date(ret).toISOString()).gt('return_at', new Date(pickup).toISOString());
  const taken = new Set((busy ?? []).map((b) => b.vehicle_id));
  vehicleId = ((vehicles ?? []).find((v) => !taken.has(v.id))?.id as string) ?? '';
  expect(vehicleId, 'a free demo van').not.toBe('');

  await page.goto(`/${LOCALE}/staff/bookings/new`);
  const vehicle = page.locator('select[name="vehicle_id"]');
  await expect(vehicle).toBeVisible({ timeout: 60_000 });
  await expect(vehicle.locator(`option[value="${vehicleId}"]`)).toHaveCount(1, { timeout: 30_000 });
  await vehicle.selectOption(vehicleId);
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  await page.locator('input[name="pickup_at"]').fill(`${day(pickup)}T10:00`);
  await page.locator('input[name="return_at"]').fill(`${day(ret)}T17:00`);
  // 216: first name + surname fields; the booking keeps the joined full name.
  await page.locator('input[name="customer_name"]').fill('E2E Client');
  await page.locator('input[name="customer_last_name"]').fill(String(RUN));
  await page.locator('input[name="customer_email"]').fill(EMAIL.toUpperCase()); // case doesn't matter
  // A closed period on that van would ask for "Book anyway" first.
  if (await page.getByTestId('block-overlap-accept').count()) await page.getByTestId('block-overlap-accept').check();
  // 216: like the widget, the phone needs its country code; the WhatsApp tick goes on the booking.
  await page.locator('input[name="customer_phone"]').fill('0900 555 666');
  await expect(page.locator('#customer_phone')).toHaveAttribute('aria-invalid', 'true');
  await page.getByTestId('booking-new-submit').click();
  await expect(page.getByText('with its country code').first()).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/\/staff\/bookings\/new/);
  await page.locator('input[name="customer_phone"]').fill('+421 900 555 666');
  await expect(page.getByTestId('new-booking-phone-help')).toContainText('country code');
  await page.getByTestId('new-booking-whatsapp').check();
  await page.getByTestId('booking-new-submit').click();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/bookings$`), { timeout: 30_000 });

  const { data: booking } = await db.from('bookings').select('id, customer_id, customer_phone, staff_metadata').eq('company_id', DEMO_COMPANY_ID)
    .ilike('customer_email', EMAIL).single();
  expect(booking).toBeTruthy();
  expect(booking!.customer_phone).toBe('+421900555666');
  expect((booking!.staff_metadata as Record<string, unknown>).whatsapp_optin).toBe(true);
  bookingIds.push(booking!.id as string);
  expect(booking!.customer_id).toBeTruthy();
  const { data: client } = await db.from('customers').select('company_id, full_name, first_name, last_name, email, phone').eq('id', booking!.customer_id).single();
  expect(client).toMatchObject({ company_id: DEMO_COMPANY_ID, full_name: NAME, first_name: 'E2E Client', last_name: String(RUN), email: EMAIL, phone: '+421900555666' });

  // The booking page shows the linked client.
  await page.goto(`/${LOCALE}/staff/bookings/${booking!.id}`);
  await expect(page.getByRole('link', { name: NAME })).toBeVisible({ timeout: 60_000 });
});

test('the same e-mail (any case) finds the same client; no duplicate', async () => {
  const { data: first } = await db.from('customers').select('id').eq('company_id', DEMO_COMPANY_ID).ilike('email', EMAIL);
  expect(first).toHaveLength(1);
  const again = await findOrCreateCustomer(db, DEMO_COMPANY_ID, 'Someone Else', null, `  ${EMAIL.toUpperCase()} `);
  expect(again).toBe(first![0].id);
  const { data: after } = await db.from('customers').select('id').eq('company_id', DEMO_COMPANY_ID).ilike('email', EMAIL);
  expect(after).toHaveLength(1);
  // Nothing to match on (no e-mail, no phone): no client is created.
  expect(await findOrCreateCustomer(db, DEMO_COMPANY_ID, NAME, null, null)).toBeNull();
});
