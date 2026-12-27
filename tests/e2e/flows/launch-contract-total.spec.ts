import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { loadEarnings, requestQuoteInput } from '../../../lib/finance/bookingTotal';
import { money } from '../../../lib/contracts/fields';
import { readGuestToken } from '../../../lib/guest/guestAccess';

// Launch fixes: the contract total is the same number as the pro forma / balance / Earnings
// (one rule, lib/finance/bookingTotal.ts) for a phone booking with no agreed price, a confirmed
// request price above or below today's price list, and an imported booking; the contract's lines
// always add up to its total ("Discount" / "Price adjustment" for the difference). Also: the old
// /guest/bookings?code=&token= link keeps the token, and a malformed token is a clean not-found.
// One throwaway E2E booking two years ahead (no agreed price, no extras); deleted afterwards.
// Demo companies only.

const LOCALE = 'en';
const DAY = 86_400_000;
const YEAR = new Date().getFullYear() + 2;

let db: SupabaseClient;
let tb: TestBooking;
let token = '';
let baseMeta: Record<string, unknown> = {};

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const pickup = new Date(Date.UTC(YEAR, 4, 4, 10) + (Date.now() % 60) * DAY);
  tb = await createTestBooking(db, { pickupAt: pickup, returnAt: new Date(pickup.getTime() + 5 * DAY) });
  const { data } = await db.from('bookings').select('guest_access_token, staff_metadata').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  token = data!.guest_access_token as string;
  baseMeta = (data!.staff_metadata as Record<string, unknown> | null) ?? {};
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID); // draft contract goes with it
});

const update = async (patch: Record<string, unknown>) => {
  const { error } = await db.from('bookings').update(patch).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(error).toBeNull();
};
const earnings = async () => (await loadEarnings(db, DEMO_COMPANY_ID, '', '', tb.bookingId)).rows[0];
// "1,330.00" (en) or "1 330,00" / "1.330,00" (sk/de: Demo B on webkit may use another language).
const num = (s: string) => {
  const t = s.replace(/[^\d,.-]/g, '');
  return Number(/,\d{1,2}$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, ''));
};

/** The contract values for the test booking (skips when the demo company has no contract template). */
async function contract(page: Page) {
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const res = await page.request.post(`/api/staff/bookings/${tb.bookingId}/contract`, { data: { locale: LOCALE } });
  const body = await res.json().catch(() => ({}));
  test.skip(res.status() === 409 && ['no_template', 'driver_not_eligible'].includes(body.error), `contract not available: ${body.error}`);
  test.skip(res.status() === 403, 'digital contracts are not switched on for this demo company');
  expect(res.status(), JSON.stringify(body)).toBe(200);
  const v = body.values as Record<string, string>;
  const rows = String(v['extras.table'] ?? '').split('\n').filter(Boolean).map((r) => r.split('\t'));
  return { v, rows };
}

/** The rental plus every listed line adds up to the contract's total. */
function linesAddUp(c: Awaited<ReturnType<typeof contract>>) {
  const sum = num(c.v['price.rental']) + c.rows.reduce((a, r) => a + num(r[2] ?? '0'), 0);
  expect(Math.round(sum * 100) / 100).toBe(num(c.v['price.total']));
}

test('request answers that change the price reach the calculator; a broken token is no booking', () => {
  expect(requestQuoteInput({ adults: 3, children: 1, package_skip: ['x'], discount_percent: 10, discount_amount: 55, discount_id: 'd' }))
    .toEqual({ adults: 3, children: 1, packageSkip: ['x'], discountPercent: 10, discountAmount: null });
  expect(requestQuoteInput({ discount_id: 'd', discount_percent: null, discount_amount: '40' })).toMatchObject({ discountPercent: null, discountAmount: 40 });
  expect(requestQuoteInput(null)).toEqual({});
  expect(readGuestToken('%E0%A4%A')).toBeNull();
});

test('phone booking, no agreed price: the contract shows the price-list rental and the same total as the pro forma', async ({ page }) => {
  test.skip(!tb.bookingId, 'no test booking');
  const row = await earnings();
  test.skip(row.amount == null, 'no price for this demo van on these dates');
  expect(row.source).toBe('calculated');
  const c = await contract(page);
  expect(c.v['price.rental']).not.toBe('');
  expect(c.v['price.total']).toBe(money(row.amount, LOCALE));
  linesAddUp(c);
});

test('confirmed price below the price list: a Discount line makes the lines add up to the confirmed total', async ({ page }) => {
  const list = (await earnings()).amount;
  test.skip(list == null || list < 100, 'no price for this demo van on these dates');
  await update({ staff_metadata: { ...baseMeta, booking_request: { final_price: list! - 50 } } });
  const row = await earnings();
  expect(row).toMatchObject({ source: 'confirmed', amount: list! - 50 });
  const c = await contract(page);
  expect(c.v['price.total']).toBe(money(list! - 50, LOCALE));
  expect(c.rows.some((r) => r[0] === 'Discount' && num(r[2]) === -50)).toBe(true);
  linesAddUp(c);
});

test('confirmed price above the price list: a Price adjustment line', async ({ page }) => {
  await update({ staff_metadata: baseMeta });
  const list = (await earnings()).amount;
  test.skip(list == null, 'no price for this demo van on these dates');
  await update({ staff_metadata: { ...baseMeta, booking_request: { final_price: list! + 40 } } });
  const c = await contract(page);
  expect(c.v['price.total']).toBe(money(list! + 40, LOCALE));
  expect(c.rows.some((r) => r[0] === 'Price adjustment' && num(r[2]) === 40)).toBe(true);
  linesAddUp(c);
});

test('imported booking: the contract total is the import file total, like Earnings and the pro forma', async ({ page }) => {
  await update({ staff_metadata: baseMeta, source_type: 'bookingmood_csv', source_metadata: { raw: { total: '133000' } } });
  const row = await earnings();
  expect(row).toMatchObject({ source: 'imported', amount: 1330 });
  const c = await contract(page);
  // Webkit's Demo B can format in another language ("1 330,00"): compare the digits only.
  expect(c.v['price.total'].replace(/\D/g, '')).toBe(money(1330, LOCALE).replace(/\D/g, ''));
  if (c.v['price.rental']) linesAddUp(c);
});

test('the old ?code=&token= guest link keeps the token on the way to the booking page', async ({ page }) => {
  await page.goto(`/${LOCALE}/guest/bookings?code=${encodeURIComponent(tb.bookingNumber)}&token=${token}`);
  await page.waitForURL((u) => u.pathname.endsWith(`/guest/bookings/${tb.bookingNumber}`) && u.searchParams.get('token') === token, { timeout: 30_000 });
});

test('a malformed token is a clean not-found, not a server error', async ({ page }) => {
  const res = await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb.bookingNumber)}?token=%25E0%25A4%25A`);
  expect(res?.status() ?? 0).toBeLessThan(500);
});
