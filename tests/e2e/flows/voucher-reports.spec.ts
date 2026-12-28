import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, companyNowMs, type TestBooking } from '../fixtures/checklist-data';
import { buildVoucherReport, vouchersSoldCsv, vouchersUsedCsv, type ReportUse, type ReportVoucher } from '../../../lib/vouchers/report';
import { expiresSoon } from '../../../lib/vouchers/state';

// Gift vouchers V3 (migration 183): Reports → Vouchers totals and the two accountant CSVs,
// the "expires soon" label on Pricing → Vouchers, and the expiry push queue function.
// Demo companies only: the test booking ("E2E-…", far future) is deleted, the test voucher
// (buyer "E2E-VReport-<run>") is released, cancelled and deleted, and settings are put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const BUYER = `E2E-VReport-${RUN}`;
const SETTINGS = 'vouchers_enabled, voucher_min_amount, voucher_validity_months, voucher_vat_mode, payment_own_invoice';
const OTHER_COMPANY = '00000000-0000-4000-8000-000000000001';

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let original: Record<string, unknown> | null = null;
let voucher: { id: string; number: string; code: string } | null = null;

const iso = (d: Date) => d.toISOString().slice(0, 10);
const inDays = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

test.describe.configure({ mode: 'serial' });

// The "Install the app" banner is fixed at the bottom of the screen and can cover buttons there.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  expect((await db.from('company_settings').update({
    vouchers_enabled: true, voucher_min_amount: 100, voucher_validity_months: 12, voucher_vat_mode: 'multi', payment_own_invoice: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  tb = await createTestBooking(db); // far-future, confirmed
  expect((await db.from('bookings').update({ agreed_price: 1000 }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID); // payments cascade
  const { data: mine } = await db.from('vouchers').select('id').eq('company_id', DEMO_COMPANY_ID).eq('buyer_name', BUYER);
  for (const v of mine ?? []) {
    await db.rpc('update_voucher', { p_voucher_id: v.id, p_action: 'cancel' });
    await db.rpc('update_voucher', { p_voucher_id: v.id, p_action: 'delete' });
  }
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

// ── Pure rules ──────────────────────────────────────────────────────────────
test('report totals, CSV files and "expires soon"', () => {
  const today = '2027-06-15';
  const base = { buyerName: 'Anna', recipientName: null, paidMethod: 'transfer', vatMode: 'multi', invoiceStatus: null, source: 'staff' };
  const vouchers: ReportVoucher[] = [
    { ...base, id: 'a', number: 'V-2027-0001', amount: 200, currency: 'EUR', status: 'active', createdAt: '2027-02-01T10:00:00Z', paidAt: '2027-02-02T10:00:00Z', expiresAt: '2028-02-02' },
    { ...base, id: 'b', number: 'V-2027-0002', amount: 100, currency: 'EUR', status: 'pending_payment', createdAt: '2027-03-01T10:00:00Z', paidAt: null, expiresAt: null },
    { ...base, id: 'c', number: 'V-2026-0009', amount: 150, currency: 'EUR', status: 'active', createdAt: '2026-01-01T10:00:00Z', paidAt: '2026-01-02T10:00:00Z', expiresAt: '2027-01-02', vatMode: 'single' },
    { ...base, id: 'd', number: 'V-2027-0003', amount: 300, currency: 'EUR', status: 'cancelled', createdAt: '2027-04-01T10:00:00Z', paidAt: null, expiresAt: null },
  ];
  const uses: ReportUse[] = [
    { id: 'p1', voucherId: 'a', voucherNumber: 'V-2027-0001', bookingNumber: 'AB12', customer: 'Ben; Co', amount: 80, currency: 'EUR', date: '2027-05-01T08:00:00Z', invoiceStatus: 'to_send' },
    { id: 'p2', voucherId: 'c', voucherNumber: 'V-2026-0009', bookingNumber: 'CD34', customer: 'Cy', amount: 50, currency: 'EUR', date: '2026-06-01T08:00:00Z', invoiceStatus: null },
  ];
  const rep = buildVoucherReport(vouchers, uses, '2027-01-01', '2027-12-31', today);
  expect(rep.sold).toEqual({ count: 2, money: { EUR: 300 } }); // cancelled not counted
  expect(rep.paid).toEqual({ count: 1, money: { EUR: 200 } });
  expect(rep.used).toEqual({ count: 1, money: { EUR: 80 } });
  expect(rep.expired).toEqual({ count: 1, money: { EUR: 100 } }); // €150 − €50 used, expired 2 Jan 2027
  expect(rep.waiting).toEqual({ count: 1, money: { EUR: 100 } });
  expect(rep.owed).toEqual({ count: 1, money: { EUR: 120 } });

  const sold = vouchersSoldCsv(vouchers, rep, '2027-01-01', '2027-12-31').split('\r\n');
  expect(sold[0]).toBe('Voucher;Created;Buyer;Recipient;Amount;Currency;Status;Paid on;Method;VAT;Tax invoice;Valid until;Left;Source');
  expect(sold).toHaveLength(5); // header + 3 rows + trailing empty
  expect(sold[1]).toBe('V-2027-0001;2027-02-01;Anna;;200.00;EUR;active;2027-02-02;transfer;multi-purpose;;2028-02-02;120.00;staff');
  const used = vouchersUsedCsv(uses, vouchers, '2027-01-01', '2027-12-31').split('\r\n');
  expect(used[1]).toBe('2027-05-01;AB12;"Ben; Co";V-2027-0001;80.00;EUR;multi-purpose;to issue');
  expect(used).toHaveLength(3);

  expect(expiresSoon('active', '2027-07-15', today)).toBe(true);
  expect(expiresSoon('active', '2027-07-16', today)).toBe(false);
  expect(expiresSoon('used', '2027-06-20', today)).toBe(false);
  expect(expiresSoon('active', null, today)).toBe(false);
});

// ── Database: the expiry push queue ──────────────────────────────────────────
test('the expiry push queue is staff-only and limited to their own company', async () => {
  expect((await anon.rpc('queue_voucher_expiry_pushes', { p_company_id: DEMO_COMPANY_ID })).error).not.toBeNull();
  const other = await db.rpc('queue_voucher_expiry_pushes', { p_company_id: OTHER_COMPANY });
  expect(other.error?.message ?? '').toContain('no_permission');
  const all = await db.rpc('queue_voucher_expiry_pushes', {});
  expect(all.error?.message ?? '').toContain('no_permission');
  const { data: types } = await db.from('notification_types').select('key').eq('key', 'voucher_expiring');
  expect(types ?? []).toHaveLength(1);
});

// ── Screens ──────────────────────────────────────────────────────────────────
test('a voucher expiring in 10 days: label in the list, push queued, shown on Reports with CSVs', async ({ page }) => {
  const created = await db.rpc('create_voucher', { p_amount: 200, p_buyer_name: BUYER, p_buyer_email: `delivered+vr${RUN}@resend.dev`, p_delivery: 'post', p_postal_address: 'Test 1, Bratislava' });
  expect(created.error).toBeNull();
  voucher = { id: created.data.id, number: created.data.number, code: created.data.code };
  expect((await db.rpc('update_voucher', { p_voucher_id: voucher.id, p_action: 'paid', p_method: 'cash' })).error).toBeNull();
  expect((await db.rpc('update_voucher', { p_voucher_id: voucher.id, p_action: 'expiry', p_date: inDays(10) })).error).toBeNull();
  expect((await db.rpc('redeem_voucher', { p_booking_id: tb.bookingId, p_code: voucher.code, p_amount: 50 })).error).toBeNull();

  const queued = await db.rpc('queue_voucher_expiry_pushes', { p_company_id: DEMO_COMPANY_ID });
  expect(queued.error).toBeNull();
  expect(typeof queued.data).toBe('number'); // 0 when no manager has a push device

  // Pricing → Vouchers: "Expires soon".
  await page.goto(`/${LOCALE}/staff/pricing#vouchers`);
  const row = page.locator(`[data-testid="voucher-row"][data-number="${voucher.number}"]`);
  await expect(row).toHaveAttribute('data-state', 'active', { timeout: 60_000 });
  // The list counts days on the company clock (frozen on the demo, 2026-12-28); the database on the
  // real one. "Expires soon" can only be checked when both agree.
  const frozen = Math.abs((await companyNowMs(db)) - Date.now()) > 86_400_000;
  if (!frozen) await expect(row.getByTestId('voucher-expires-soon')).toBeVisible();

  // Reports → Gift vouchers.
  await page.goto(`/${LOCALE}/staff/reports`);
  const rep = page.getByTestId('vouchers-report');
  await expect(rep).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(rep.locator(`[data-testid="vr-sold-row"][data-number="${voucher.number}"]`)).toContainText('150');
  await expect(rep.locator(`[data-testid="vr-used-row"][data-number="${voucher.number}"]`)).toContainText(tb.bookingNumber);
  expect(Number(await rep.getByTestId('vr-owed').getAttribute('data-amount'))).toBeGreaterThanOrEqual(150);
  expect(Number(await rep.getByTestId('vr-used').getAttribute('data-count'))).toBeGreaterThanOrEqual(1);

  const [soldFile] = await Promise.all([page.waitForEvent('download'), rep.getByTestId('vr-export-sold').click()]);
  const sold = readFileSync(await soldFile.path(), 'utf8');
  expect(sold).toContain(`${voucher.number};`);
  expect(sold).toMatch(new RegExp(`${voucher.number};[^\r\n]*;200\.00;[A-Z]{3};active;`));
  const [usedFile] = await Promise.all([page.waitForEvent('download'), rep.getByTestId('vr-export-used').click()]);
  const used = readFileSync(await usedFile.path(), 'utf8');
  expect(used).toContain(`;${tb.bookingNumber};`);
  expect(used).toMatch(new RegExp(`;${voucher.number};50\.00;[A-Z]{3};multi-purpose;to issue`));

  // A period without it: the rows go away.
  await rep.getByTestId('vr-from').fill('2001-01-01');
  await rep.getByTestId('vr-to').fill('2001-12-31');
  await expect(rep.getByTestId('vr-sold-empty')).toBeVisible();
  await expect(rep.getByTestId('vr-used-empty')).toBeVisible();
});
