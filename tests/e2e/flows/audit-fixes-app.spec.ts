import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { localDay } from '../../../lib/vouchers/report';
import { paymentQrPayload } from '../../../lib/payments/qr';
import { autoBalanceDecision, termsFrom } from '../../../lib/payments/terms';

// Full-app audit (Kevin 2026-12-27), app-side fixes:
// - reports cut days and months on the company's clock (00:30 on the 1st belongs to the 1st);
// - the Polish payment QR is left out above 9 999,99 zł (its amount field has 6 digits);
// - a redeemed voucher alone never makes the nightly job send a balance request;
// - saving the booking edit form keeps a status and "sent" marks changed elsewhere meanwhile;
// - Revert works only on an on-rent booking (a stale tab can't reset a finished trip);
// - a cancelled booking's guest page says so and offers no trip actions.
// Throwaway E2E- booking in the demo company, deleted after.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
let db: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('reports: a timestamp counts on the company\'s calendar day', () => {
  // 23:30 UTC on 30 Nov is 00:30 on 1 Dec in Bratislava (winter), and still 30 Nov in UTC.
  expect(localDay('2026-11-30T23:30:00Z', 'Europe/Bratislava')).toBe('2026-12-01');
  expect(localDay('2026-11-30T23:30:00Z', 'UTC')).toBe('2026-11-30');
  // Summer: 22:30 UTC on 31 May is 00:30 on 1 June.
  expect(localDay('2026-05-31T22:30:00Z', 'Europe/Bratislava')).toBe('2026-06-01');
  // An unknown zone falls back to UTC instead of throwing.
  expect(localDay('2026-11-30T23:30:00Z', 'Not/AZone')).toBe('2026-11-30');
});

test('payment QR: Polish transfers of 10 000 zł or more get no QR (the bank format can\'t hold them)', () => {
  const base = { iban: 'PL61109010140000071219812874', name: 'Alpine Campers', reference: 'PF-2026-0001', currency: 'PLN' };
  const small = paymentQrPayload({ ...base, amount: 9999.99 });
  expect(small).toContain('|999999|');
  expect(paymentQrPayload({ ...base, amount: 10000 })).toBeNull();
  expect(paymentQrPayload({ ...base, amount: 12345.67 })).toBeNull();
});

test('nightly balance: a redeemed voucher alone is not a request somebody started', () => {
  const terms = { ...termsFrom({ payments_enabled: true }), autoBalance: true, balanceDueDays: 30 };
  const voucherOnly = [{ kind: 'voucher' as const, amount: 200, status: 'paid' }];
  expect(autoBalanceDecision({ terms, today: '2026-06-01', pickup: '2026-06-20', existing: voucherOnly })).toBe('skip');
  // With a paid first payment as well, the balance still goes out as before.
  const withFirst = [...voucherOnly, { kind: 'first' as const, amount: 300, status: 'paid' }];
  expect(autoBalanceDecision({ terms, today: '2026-06-01', pickup: '2026-06-20', existing: withFirst })).toBe('send');
});

test('booking edit: saving keeps a handover and a sent balance request done meanwhile', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  await expect(page.getByTestId('booking-actions')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('booking-action-edit').click();
  await expect(page.locator('#customer_name')).toBeVisible();

  // Another device hands the van over and the balance request goes out while this page is open.
  const meanwhile = await db.from('bookings').update({ status: 'on_rent', balance_invoice_sent: true })
    .eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(meanwhile.error).toBeNull();

  await page.getByTestId('booking-guest-count').fill('3');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByTestId('booking-saved')).toBeVisible({ timeout: 20_000 });

  const { data, error } = await db.from('bookings').select('status, balance_invoice_sent')
    .eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  expect(data!.status).toBe('on_rent');
  expect(data!.balance_invoice_sent).toBe(true);
});

test('revert: refused for a booking that is no longer on rent', async ({ page }) => {
  const cancel = await db.from('bookings').update({ status: 'cancelled' }).eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(cancel.error).toBeNull();
  await page.goto(`/${LOCALE}/staff`); // the staff session's cookies for the API call
  const res = await page.request.post(`/api/staff/bookings/${tb!.bookingId}/revert`, { data: { revert_reason: 'E2E stale tab' } });
  expect(res.status()).toBe(409);
  expect((await res.json()).error).toBe('not_on_rent');
  const { data } = await db.from('bookings').select('status').eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(data!.status).toBe('cancelled');
});

test('guest page: a cancelled booking says so, with no trip steps or actions', async ({ page }) => {
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(tb!.bookingNumber)}&token=${data!.guest_access_token}`);
  await expect(page.getByTestId('guest-cancelled-banner')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('guest-cancelled-banner')).toContainText('This booking was cancelled');
  await expect(page.locator('[data-testid^="guest-card-"]')).toHaveCount(0);
  await expect(page.getByTestId('guest-add-calendar')).toHaveCount(0);
});
