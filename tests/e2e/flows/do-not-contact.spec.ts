import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Kevin #7 (migration 145): a manager flags a client "don't rent / don't contact" with a staff-only
// reason. The client stays listed (greyed, badge) but can't be picked for offers, has no WhatsApp
// link, and their booking, the New booking form and Requests show a warning. One E2E client + booking, deleted afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const NAME = `Dora E2E-DNC-${RUN}`;
const REASON = `E2E reason ${RUN}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking | null = null;
let customerId = '';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const c = await db.from('customers').insert({ company_id: DEMO_COMPANY_ID, full_name: NAME, phone: '+421 905 000 444', email: `e2e-dnc-${RUN}@example.com` })
    .select('id').single();
  expect(c.error).toBeNull();
  customerId = c.data!.id as string;
  tb = await createTestBooking(db);
  const u = await db.from('bookings').update({ customer_id: customerId, customer_name: NAME, customer_phone: '+421 905 000 444' })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(u.error).toBeNull();
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (customerId) await db.from('customers').delete().eq('id', customerId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('a manager flags the client on the profile with a reason', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers/${customerId}`);
  await expect(page.getByTestId('customer-whatsapp')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('customer-dnc').locator('summary').click();
  await page.getByTestId('customer-dnc-reason-input').fill(REASON);
  await page.getByTestId('customer-dnc-set').click();
  await expect(page.getByTestId('customer-dnc-banner')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('customer-dnc-reason')).toHaveText(REASON);
  await expect(page.getByTestId('customer-whatsapp')).toHaveCount(0);
  const { data } = await db.from('customers').select('do_not_contact_at, do_not_contact_reason').eq('id', customerId).single();
  expect(data!.do_not_contact_at).not.toBeNull();
  expect(data!.do_not_contact_reason).toBe(REASON);
});

test('the list keeps the client, greyed with a badge, not pickable and without WhatsApp', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers`);
  await expect(page.getByTestId('offer-start')).toBeVisible({ timeout: 60_000 });
  await page.locator('input[type="text"]').first().fill(RUN);
  const row = page.locator(`[data-testid="customer-row-${customerId}"]:visible, [data-testid="customer-card-${customerId}"]:visible`).first();
  await expect(row).toHaveAttribute('data-flagged', 'true');
  await expect(page.locator(`[data-testid="customer-dnc-${customerId}"]:visible`)).toBeVisible();
  await expect(page.locator(`[data-testid="customer-whatsapp-${customerId}"]`)).toHaveCount(0);
  await page.getByTestId('offer-start').click();
  await expect(page.locator(`[data-testid="offer-pick-${customerId}"]:visible`)).toBeDisabled();
});

test('the New booking form warns when the phone or e-mail matches a flagged client', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/new`);
  await expect(page.locator('#customer_phone')).toBeVisible({ timeout: 60_000 });
  // Local format: the last 9 digits match "+421 905 000 444".
  await page.locator('#customer_phone').fill('0905 000 444');
  await expect(page.getByTestId('new-booking-dnc-warning')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('new-booking-dnc-warning')).toContainText(REASON);
  await page.locator('#customer_phone').fill('0905 111 222');
  await expect(page.getByTestId('new-booking-dnc-warning')).toHaveCount(0);
  // E-mail match ignores case.
  await page.locator('#customer_email').fill(`E2E-DNC-${RUN}@Example.com`);
  await expect(page.getByTestId('new-booking-dnc-warning')).toBeVisible();
});

test('the booking warns staff, and the flag can be removed again', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  await expect(page.getByTestId('booking-dnc-warning')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('booking-dnc-warning')).toContainText(REASON);
  await expect(page.getByTestId('booking-action-whatsapp')).toHaveCount(0); // demo audit 2026-12-28: no WhatsApp button for a don't-contact client

  await page.goto(`/${LOCALE}/staff/customers/${customerId}`);
  await expect(page.getByTestId('customer-dnc-banner')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('customer-dnc').locator('summary').click();
  await page.getByTestId('customer-dnc-clear').click();
  await expect(page.getByTestId('customer-dnc-banner')).toHaveCount(0, { timeout: 30_000 });
  const { data } = await db.from('customers').select('do_not_contact_at, do_not_contact_reason').eq('id', customerId).single();
  expect(data!.do_not_contact_at).toBeNull();
  expect(data!.do_not_contact_reason).toBeNull();
});
