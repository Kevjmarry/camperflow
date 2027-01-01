import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { openBookingActions } from '../fixtures/booking-page';

// Demo audit fixes (Kevin 2026-12-28, Cowork's check of the demo for screenshots):
// 1. Guest page: "Balance invoice sent" shows while the balance is open, not once it is paid.
// 2. Booking page: no WhatsApp button for a client flagged "don't rent / don't contact".
// 3. Booking page: a cancelled (or finished) rental with no contract says so, with no signing buttons.
// 4. Vehicle condition counts the open vehicle issues Operations shows.
// 5. Prices tab: each season's dates once, without the year.
// Demo companies only: the test booking ("E2E-…", far future), its client, issue and payments are
// deleted afterwards, and the demo payment settings are put back exactly.

const LOCALE = 'en';
const RUN = Date.now().toString(36);

let db: SupabaseClient;
let tb: TestBooking;
let token = '';
let vehicleId = '';
let customerId: string | null = null;
let issueId: string | null = null;
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

const SETTINGS = 'payments_enabled, payment_iban, deposit_method, deposit_amount, payment_card_enabled';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  expect((await db.from('company_settings').update({
    payments_enabled: true, payment_iban: 'SK3112000000198742637541', deposit_method: 'transfer', deposit_amount: 1000, payment_card_enabled: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  tb = await createTestBooking(db); // far-future, confirmed
  const b = await db.from('bookings').select('guest_access_token, vehicle_id').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(b.error).toBeNull();
  token = b.data!.guest_access_token as string;
  vehicleId = b.data!.vehicle_id as string;
});

test.afterAll(async () => {
  if (issueId) await db.from('vehicle_issues').delete().eq('id', issueId).eq('company_id', DEMO_COMPANY_ID);
  if (tb?.bookingId) await db.from('bookings').update({ customer_id: null }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (customerId) await db.from('customers').delete().eq('id', customerId).eq('company_id', DEMO_COMPANY_ID);
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID); // payments cascade
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('guest page: "Balance invoice sent" while the balance is open, gone once it is paid', async ({ page }) => {
  expect((await db.from('bookings').update({ balance_invoice_sent: true }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const bal = await db.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: 'balance', p_amount: 400, p_due_date: null, p_method: 'transfer' });
  expect(bal.error).toBeNull();
  const guestUrl = `/${LOCALE}/guest?code=${encodeURIComponent(tb.bookingNumber)}&token=${token}`;
  await page.goto(guestUrl);
  await expect(page.getByTestId('trip-invoice-sent')).toBeVisible({ timeout: 30_000 });

  expect((await db.rpc('update_payment', { p_payment_id: (bal.data as { id: string }).id, p_action: 'received', p_amount: 400 })).error).toBeNull();
  await page.goto(guestUrl);
  await expect(page.getByText('Your trip')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('trip-invoice-sent')).toHaveCount(0);
});

test('booking page: no WhatsApp button for a "don\'t contact" client', async ({ page }) => {
  const phone = '+421900123456';
  const c = await db.from('customers').insert({
    company_id: DEMO_COMPANY_ID, full_name: `E2E DNC ${RUN}`, phone,
    do_not_contact_at: new Date().toISOString(), do_not_contact_reason: 'E2E: no-show',
  }).select('id').single();
  expect(c.error).toBeNull();
  customerId = c.data!.id as string;
  expect((await db.from('bookings').update({ customer_id: customerId, customer_phone: phone })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await expect(page.getByTestId('booking-dnc-warning')).toBeVisible({ timeout: 60_000 });
  await openBookingActions(page); // Usability PR 4: the jumps are in the More menu
  await expect(page.getByTestId('booking-action-checklists')).toBeVisible();
  await expect(page.getByTestId('booking-action-whatsapp')).toHaveCount(0);
  await expect(page.getByTestId('booking-action-call')).toHaveCount(0);
});

test('Vehicle condition lists an open vehicle issue, like Operations', async ({ page }) => {
  const title = `E2E open issue ${RUN}`;
  const i = await db.from('vehicle_issues').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, title, resolved: false, severity: 'low', blocking: false })
    .select('id').single();
  expect(i.error).toBeNull();
  issueId = i.data!.id as string;
  await page.goto(`/${LOCALE}/staff/checklists`);
  await expect(page.getByTestId('condition-summary')).toBeVisible({ timeout: 60_000 });
  // Usability plan 2026-12-31: open problems are listed first, under "To do now".
  await expect(page.getByTestId(`condition-now-issue-${issueId}`)).toContainText(title, { timeout: 30_000 });
  await expect(page.getByTestId('condition-summary')).not.toHaveAttribute('data-issues', '0');
});

test('Prices tab: each season\'s dates once, without the year', async ({ page }) => {
  const seasons = await db.from('rate_seasons').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1);
  test.skip(!seasons.data?.length, 'the demo company has no seasons');
  await page.goto(`/${LOCALE}/staff/pricing`);
  await page.getByTestId('pricing-tab-prices').click({ timeout: 60_000 });
  const row = page.locator(`[data-testid^="season-row-prices-"]`).first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  const text = (await row.innerText()).replace(/\s+/g, ' ');
  expect(text, 'no year in the season dates').not.toMatch(/\b20\d\d\b/);
  // "1 Mar – 30 Apr" (en-GB, "Sept") or "Mar 1 – Apr 30" (en-US), depending on the browser.
  const d = String.raw`(?:\d{1,2} \p{L}{3,5}\.?|\p{L}{3,5}\.? \d{1,2})`;
  const ranges = text.match(new RegExp(`${d} – ${d}`, 'gu')) ?? [];
  expect(ranges.length).toBeGreaterThan(0);
  expect(new Set(ranges).size, 'each range once').toBe(ranges.length);
});

test('a cancelled rental with no contract says so, with no signing buttons', async ({ page }) => {
  expect((await db.from('bookings').update({ status: 'cancelled' }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const card = page.getByTestId('contract-card');
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('contract-card-status')).toHaveText('No contract was signed for this rental.', { timeout: 30_000 });
  await expect(page.getByTestId('contract-card-sign')).toHaveCount(0);
  await expect(page.getByTestId('contract-card-print')).toHaveCount(0);
});
