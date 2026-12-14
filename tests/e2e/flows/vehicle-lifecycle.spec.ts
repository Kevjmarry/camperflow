import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';

// Vehicle lifecycle (migration 170): a van can be marked Sold or Archived. It then leaves the
// Active list (own "Sold & archived" tab with a "Sold 2025" badge), new bookings and the plan
// count; a van with bookings can't be deleted (offer "Mark as sold"); the live status chip never
// says Ready for a van that is out of service. Uses a throw-away van in the demo company only,
// removed afterwards with its booking.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let vanId = '';
let bookingId = '';

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const v = await db.from('vehicles').insert({
    company_id: DEMO_COMPANY_ID, name: `E2E lifecycle ${RUN}`, make: 'E2E', model: 'Lifecycle', year: 2020, registration_plate: null,
    vehicle_category: 'motorhome', operational_hold: true, hold_reason: null,
  }).select('id').single();
  if (v.error) throw v.error;
  vanId = v.data.id as string;
  // One past booking on it, so it has history (and can't be deleted).
  const pickup = new Date(Date.UTC(2025, 4, 10, 10));
  const ret = new Date(Date.UTC(2025, 4, 14, 10));
  const b = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `${E2E_BOOKING_PREFIX}LIFE-${RUN}`, status: 'completed',
    vehicle_id: vanId, pickup_at: pickup.toISOString(), return_at: ret.toISOString(),
    customer_name: 'E2E-LIFECYCLE', customer_phone: '+000000000',
  }).select('id').single();
  if (b.error) throw b.error;
  bookingId = b.data.id as string;
});

test.afterAll(async () => {
  if (!db) return;
  if (bookingId) await db.from('bookings').delete().eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (vanId) await db.from('vehicles').delete().eq('id', vanId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

test('a van on hold never shows Ready as its live status', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/vehicles`);
  const chip = page.getByTestId(`vehicle-live-status-${vanId}`);
  await expect(chip).toBeVisible({ timeout: 60_000 });
  await expect(chip).toHaveAttribute('data-status', 'blocked');
  await expect(chip).toHaveText('Out of service');

  await page.goto(`/${LOCALE}/staff/vehicles/${vanId}`);
  await expect(page.getByTestId('vehicle-detail-status')).toHaveAttribute('data-status', 'on_hold', { timeout: 60_000 });
});

test('the database refuses to delete a van that has bookings', async () => {
  const del = await db.from('vehicles').delete().eq('id', vanId).eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(del.error?.message ?? '').toContain('vehicle_has_bookings');
  const still = await db.from('vehicles').select('id').eq('id', vanId).maybeSingle();
  expect(still.data?.id).toBe(vanId);
});

test('a van with an upcoming booking cannot be marked sold until the booking is moved', async ({ page }) => {
  const pickup = new Date(Date.UTC(2031, 6, 10, 10));
  const ret = new Date(Date.UTC(2031, 6, 14, 10));
  const fut = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `${E2E_BOOKING_PREFIX}LIFEF-${RUN}`, status: 'confirmed',
    vehicle_id: vanId, pickup_at: pickup.toISOString(), return_at: ret.toISOString(),
    customer_name: 'E2E-LIFECYCLE-FUTURE', customer_phone: '+000000000',
  }).select('id').single();
  if (fut.error) throw fut.error;
  try {
    await page.goto(`/${LOCALE}/staff/vehicles/${vanId}/edit`);
    const status = page.getByTestId('vehicle-lifecycle-status');
    await expect(status).toHaveValue('active', { timeout: 60_000 });
    await status.selectOption('sold');
    await page.getByRole('button', { name: 'Save changes' }).click();
    const box = page.getByTestId('vehicle-future-bookings');
    await expect(box).toHaveAttribute('data-count', '1', { timeout: 30_000 });
    await expect(box).toContainText(`${E2E_BOOKING_PREFIX}LIFEF-${RUN}`);
    const row = await db.from('vehicles').select('lifecycle_status').eq('id', vanId).single();
    expect(row.data?.lifecycle_status).toBe('active');
  } finally {
    await db.from('bookings').delete().eq('id', fut.data.id).eq('company_id', DEMO_COMPANY_ID);
  }
});

test('delete is blocked in the app; "Mark as sold" then moves the van to Sold & archived', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/vehicles/${vanId}/edit`);
  const status = page.getByTestId('vehicle-lifecycle-status');
  await expect(status).toHaveValue('active', { timeout: 60_000 });

  await page.getByTestId('vehicle-delete').click();
  await expect(page.getByTestId('vehicle-delete-blocked')).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('vehicle-mark-sold').click();
  await expect(status).toHaveValue('sold');
  await page.getByTestId('vehicle-retired-at').fill('2025-11-03');
  await page.getByTestId('vehicle-retired-note').fill('E2E sold to a private buyer');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.waitForURL(new RegExp(`/${LOCALE}/staff/vehicles$`), { timeout: 60_000 });

  const row = await db.from('vehicles').select('lifecycle_status, retired_at, retired_note').eq('id', vanId).single();
  expect(row.data).toMatchObject({ lifecycle_status: 'sold', retired_at: '2025-11-03', retired_note: 'E2E sold to a private buyer' });

  // Not in the Active list; in the Sold & archived tab with its badge.
  await expect(page.getByTestId('vehicles-tab-retired')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId(`vehicle-row-${vanId}`)).toHaveCount(0);
  await page.getByTestId('vehicles-tab-retired').click();
  await expect(page.getByTestId(`vehicle-lifecycle-badge-${vanId}`)).toHaveText('Sold 2025');

  await page.goto(`/${LOCALE}/staff/vehicles/${vanId}`);
  await expect(page.getByTestId('vehicle-detail-status')).toHaveText('Sold 2025', { timeout: 60_000 });
});

test('a sold van is not offered for a new booking, but its past booking keeps it', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/new`);
  const select = page.locator('#vehicle_id');
  await expect(select.locator('option').nth(1)).toBeAttached({ timeout: 60_000 });
  await expect(select.locator(`option[value="${vanId}"]`)).toHaveCount(0);

  await page.goto(`/${LOCALE}/staff/bookings/${bookingId}`);
  await page.getByTestId('booking-action-edit').click({ timeout: 60_000 });
  await expect(page.locator(`#vehicle_id option[value="${vanId}"]`)).toHaveCount(1, { timeout: 60_000 });
  await expect(page.locator('#vehicle_id')).toHaveValue(vanId);
});

test('a sold van is left out of the plan count and the public widget data', async ({ page }) => {
  const all = await db.from('vehicles').select('id', { count: 'exact', head: true })
    .eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active');
  const res = await page.request.get('/api/billing/info');
  expect(res.ok()).toBeTruthy();
  const info = await res.json();
  expect(info.vehicle_count).toBe(all.count);

  const pricing = await db.rpc('get_widget_pricing', { p_company_id: DEMO_COMPANY_ID });
  expect(JSON.stringify(pricing.data ?? {})).not.toContain(vanId);
  const options = await db.rpc('get_widget_request_options', { p_company_id: DEMO_COMPANY_ID });
  expect(JSON.stringify(options.data ?? {})).not.toContain(vanId);
});

test('setting the van back to Active returns it to the Active list', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/vehicles/${vanId}/edit`);
  const status = page.getByTestId('vehicle-lifecycle-status');
  await expect(status).toHaveValue('sold', { timeout: 60_000 });
  await status.selectOption('active');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await page.waitForURL(new RegExp(`/${LOCALE}/staff/vehicles$`), { timeout: 60_000 });
  await expect(page.getByTestId(`vehicle-row-${vanId}`)).toBeVisible({ timeout: 60_000 });
  const row = await db.from('vehicles').select('lifecycle_status, retired_at, retired_note').eq('id', vanId).single();
  expect(row.data).toMatchObject({ lifecycle_status: 'active', retired_at: null, retired_note: null });
});
