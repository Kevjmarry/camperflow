import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Client profile (migration 142): review link + staff notes saved on the client, trips, renter
// details, guest feedback and the returning-guest discount. Makes one E2E client with one test
// booking in the demo company and deletes both afterwards. Alpine demo companies only.

const LOCALE = 'en';
const RUN = `${Date.now()}`;
const NAME = `E2E-Profile-${RUN}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let customerId = '';
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const c = await db.from('customers').insert({ company_id: DEMO_COMPANY_ID, full_name: NAME, phone: '+000000001' }).select('id').single();
  expect(c.error).toBeNull();
  customerId = c.data!.id as string;
  tb = await createTestBooking(db);
  const u = await db.from('bookings').update({ customer_id: customerId }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(u.error).toBeNull();
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (customerId) await db.from('customers').delete().eq('id', customerId).eq('company_id', DEMO_COMPANY_ID);
});

test('staff read only their own company\'s guest feedback', async () => {
  const own = await db.from('guest_feedback').select('company_id').limit(200);
  expect(own.error).toBeNull();
  for (const r of own.data ?? []) expect(r.company_id).toBe(DEMO_COMPANY_ID);
  const others = await db.from('guest_feedback').select('id').neq('company_id', DEMO_COMPANY_ID);
  expect(others.data ?? []).toHaveLength(0);
});

test('profile shows trips, discount, details and feedback sections', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers/${customerId}`);
  await expect(page.getByTestId('customer-profile')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(NAME);
  await expect(page.getByTestId('customer-stats')).toHaveAttribute('data-trips', '1');
  // Quick tidy (2026-12-31): empty boxes are hidden. The discount box shows only while the discount is on.
  const discount = page.getByTestId('customer-discount');
  if (await discount.count()) await expect(discount).toHaveAttribute('data-state', 'none'); // no finished trip yet
  await expect(page.getByTestId('customer-details')).toHaveCount(0); // no renter form yet
  await expect(page.getByTestId('customer-feedback')).toHaveCount(0); // no review, feedback or review request yet
  await expect(page.getByTestId('customer-bookings')).toContainText(tb!.bookingNumber);

  // Phones get a card per booking instead of a sideways-scrolling table.
  const wide = (page.viewportSize()?.width ?? 0) >= 768;
  await expect(page.getByTestId(`customer-booking-card-${tb!.bookingId}`)).toBeVisible({ visible: !wide });
  // The edit form starts folded.
  await expect(page.getByTestId('customer-edit')).not.toHaveAttribute('open');
  await expect(page.getByTestId('customer-review-input')).toBeHidden();
});

test('review link must be https; link and notes are saved', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers/${customerId}`);
  await page.getByTestId('customer-edit-toggle').click({ timeout: 60_000 });
  await expect(page.getByTestId('customer-contact')).toBeVisible();

  await page.getByTestId('customer-review-input').fill('http://example.com/review');
  await page.getByTestId('customer-save').click();
  await expect(page.getByTestId('customer-save-error')).toContainText('https://', { timeout: 30_000 });
  await expect(page.getByTestId('customer-edit')).toHaveAttribute('open', ''); // stays open to fix the link

  const url = `https://example.com/review/${RUN}`;
  await page.getByTestId('customer-review-input').fill(url);
  await page.getByTestId('customer-notes').fill('Prefers early pickup');
  await page.getByTestId('customer-save').click();
  await expect(page.getByTestId('customer-saved')).toBeVisible({ timeout: 30_000 });

  await page.reload();
  await expect(page.getByTestId('customer-review-link')).toHaveAttribute('href', url, { timeout: 60_000 });
  await expect(page.getByTestId('customer-notes')).toHaveValue('Prefers early pickup');
  await expect(page.getByTestId('customer-notes-view')).toContainText('Prefers early pickup');

  const row = await db.from('customers').select('google_review_url, staff_notes').eq('id', customerId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(row.data).toEqual({ google_review_url: url, staff_notes: 'Prefers early pickup' });
});

test('clients list: grouped (coming up), a card per client on phones, trips counted', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers`);
  await page.getByPlaceholder(/search/i).fill(NAME);
  // The test booking is confirmed with a future pickup, so the client is in "Coming up".
  const group = page.getByTestId('customers-group-upcoming');
  await expect(group).toHaveAttribute('data-count', '1', { timeout: 60_000 });
  await expect(group.getByTestId(`customer-trips-${customerId}`)).toHaveText('1');
  const wide = (page.viewportSize()?.width ?? 0) >= 768;
  const card = group.getByTestId(`customer-card-${customerId}`);
  await expect(card).toBeVisible({ visible: !wide });
  if (!wide) {
    await expect(card).toHaveAttribute('data-trips', '1');
    // No sideways scrolling on phones.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  }
  await expect(page.getByText('+ New Customer')).toHaveCount(0);
});

test('profile lists the vehicles the client rented', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers/${customerId}`);
  await expect(page.getByTestId('customer-profile')).toBeVisible({ timeout: 60_000 });
  const v = await db.from('bookings').select('vehicle_id, vehicles ( name )').eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const rel = v.data?.vehicles as { name?: string } | { name?: string }[] | null | undefined;
  const name = (Array.isArray(rel) ? rel[0] : rel)?.name;
  test.skip(!name, 'the test booking has no named vehicle');
  await expect(page.getByTestId('customer-vehicles')).toContainText(name!);
});

test('clients with a finished trip carry the returning-guest badge when the discount is on', async ({ page }) => {
  const st = await db.from('company_settings').select('rebook_discount_enabled, rebook_discount_percent').eq('id', DEMO_COMPANY_ID).single();
  const on = !!st.data?.rebook_discount_enabled && st.data?.rebook_discount_percent != null;
  const done = await db.from('bookings').select('customer_id').eq('company_id', DEMO_COMPANY_ID).eq('status', 'completed').not('customer_id', 'is', null).limit(1);
  const returningId = done.data?.[0]?.customer_id as string | undefined;
  test.skip(!returningId, 'the demo company has no client with a finished trip');

  await page.goto(`/${LOCALE}/staff/customers`);
  await expect(page.getByTestId(`customer-trips-${returningId}`)).toBeAttached({ timeout: 60_000 });
  const badges = page.getByTestId(`customer-returning-${returningId}`);
  if (on) await expect(badges.first()).toContainText(`${Number(st.data!.rebook_discount_percent)}%`);
  else await expect(badges).toHaveCount(0);
  // Our new client has no finished trip, so no badge.
  await expect(page.getByTestId(`customer-returning-${customerId}`)).toHaveCount(0);
});
