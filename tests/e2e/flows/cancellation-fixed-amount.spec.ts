import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { cancellationFee, cancellationRow, cancellationTexts, cancellationTiers } from '../../../lib/booking/cancellation';
import { buildContractValues, sampleContractSource } from '../../../lib/contracts/fields';

// Migration 199 (Epic audit 2026-12-20): a cancellation row can keep a fixed amount
// ("more than 30 days before pickup = €50"), and "fees and packages refunded in full" makes the %
// of the rental price only. Pure checks first, then the database and the screens (Pricing, the
// guest trip page, the staff fee). Demo companies only; the test booking is deleted and the
// demo settings are put back.

const LOCALE = 'en';
const EPIC = [{ days: 31, amount: 50 }, { days: 15, percent: 50, rental_only: true }, { days: 0, percent: 100, rental_only: true }];

// ── Pure checks ────────────────────────────────────────────────────────────────────────────────

test('fixed amounts and "% of the rental": rows, fee and lines', () => {
  const tiers = cancellationTiers([...EPIC, { days: 20, percent: 10, amount: 5 }, { days: 25 }, { days: 26, amount: 10.555 }]);
  expect(tiers).toEqual(EPIC); // rows with both, neither, or more than cents are dropped
  expect(cancellationRow(tiers, 45)).toEqual({ days: 31, amount: 50 });
  expect(cancellationRow(tiers, 30)?.percent).toBe(50);
  // €50 fixed, never more than the total; 50% of 1,000 without the 249 of fees and packages.
  expect(cancellationFee(tiers[0], 1249, 249)).toBe(50);
  expect(cancellationFee(tiers[0], 30, 0)).toBe(30);
  expect(cancellationFee(tiers[1], 1249, 249)).toBe(500);
  expect(cancellationFee({ days: 0, percent: 50 }, 1249, 249)).toBe(624.5);

  const t = (k: string, v: Record<string, string | number>) => `${k}|${JSON.stringify(v)}`;
  const lines = cancellationTexts(tiers, t, (n) => `€${n}`);
  expect(lines).toEqual([
    'cancelFromAmount|{"days":31,"amount":"€50"}',
    'cancelRangeRental|{"from":15,"to":30,"percent":50}',
    'cancelRangeRental|{"from":0,"to":14,"percent":100}',
    'cancelFeesRefunded|{}',
  ]);
});

test('the contract field prints the amount in the company currency and the refund note', () => {
  const sk = buildContractValues({ ...sampleContractSource('sk', 'Europe/Bratislava'), cancellation: EPIC, currency: 'EUR' })['terms.cancellation'] as string;
  expect(sk.replace(/\s/g, ' ')).toContain('31+ dní pred prevzatím: 50,00 €');
  expect(sk).toContain('15–30 dní: 50 % z ceny prenájmu');
  expect(sk).toContain('Poplatky a balíčky sa vracajú v plnej výške.');
  const en = buildContractValues({ ...sampleContractSource('en', 'Europe/Bratislava'), cancellation: [{ days: 0, amount: 50 }], currency: 'EUR' })['terms.cancellation'] as string;
  expect(en).toBe('0+ days before pickup: €50.00');
});

// ── With the demo company ──────────────────────────────────────────────────────────────────────

test.describe('with the demo company', () => {
  test.describe.configure({ mode: 'serial' });

  let db: SupabaseClient;
  let anon: SupabaseClient;
  let booking: TestBooking;
  let token = '';
  let original: Record<string, unknown> | null = null;

  test.beforeAll(async () => {
    db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
    anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: s, error } = await db.from('company_settings').select('cancellation_tiers').eq('id', DEMO_COMPANY_ID).single();
    expect(error).toBeNull();
    original = s as Record<string, unknown>;
    booking = await createTestBooking(db); // pickup far ahead: the 31+ days row applies
    token = (await db.from('bookings').select('guest_access_token').eq('id', booking.bookingId).eq('company_id', DEMO_COMPANY_ID).single()).data!.guest_access_token as string;
  });

  test.afterAll(async () => {
    if (booking?.bookingId) await db.from('bookings').delete().eq('id', booking.bookingId).eq('company_id', DEMO_COMPANY_ID);
    if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  });

  test('the database takes fixed amounts and "rental only", and refuses mixed rows', async () => {
    const save = (tiers: unknown) => db.from('company_settings').update({ cancellation_tiers: tiers }).eq('id', DEMO_COMPANY_ID);
    for (const bad of [
      [{ days: 0, percent: 10, amount: 5 }],
      [{ days: 0 }],
      [{ days: 0, amount: 10.555 }],
      [{ days: 0, amount: -1 }],
      [{ days: 0, amount: 50, rental_only: true }],
      [{ days: 0, percent: 50, rental_only: 'yes' }],
      [{ days: 0, percent: 50, note: 'x' }],
    ]) expect((await save(bad)).error, JSON.stringify(bad)).not.toBeNull();
    expect((await save(EPIC)).error).toBeNull();
    const info = (await anon.rpc('get_guest_trip_info', { p_code: booking.bookingNumber, p_token: token })).data as { cancellation?: unknown[] } | null;
    expect(info?.cancellation).toEqual(EPIC);
  });

  test('guests see "€50" and "% of the rental price" on their trip page', async ({ page }) => {
    await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(booking.bookingNumber)}&token=${token}`);
    const card = page.getByTestId('guest-cancellation');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText('31+ days before pickup: €50.00');
    await expect(card).toContainText('15–30 days before pickup: 50% of the rental price');
    await expect(card).toContainText('refunded in full');
  });

  test('staff: choosing Cancelled shows the fixed amount as kept', async ({ page }) => {
    await page.goto(`/${LOCALE}/staff/bookings/${booking.bookingId}`);
    await page.getByTestId('booking-action-edit').click({ timeout: 60_000 });
    const status = page.locator('select#status');
    await expect(status).toBeVisible({ timeout: 30_000 });
    await status.selectOption('cancelled'); // not saved
    const box = page.getByTestId('cancellation-fee');
    await expect(box).toBeVisible({ timeout: 20_000 });
    await expect(box).toHaveAttribute('data-amount', '50');
    await expect(box).toContainText('€50.00 kept');
  });

  test('Pricing: a row switches to a fixed amount; the tick box saves "rental only"', async ({ page }) => {
    await page.goto(`/${LOCALE}/staff/pricing#cancellation`);
    const sc = page.getByTestId('cancellation-scale');
    await expect(sc).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    const rows = sc.getByTestId('cancel-row');
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(0).getByTestId('cancel-kind')).toHaveValue('amount');
    await expect(rows.nth(0).getByTestId('cancel-amount')).toHaveValue('50');
    await expect(sc.getByTestId('cancel-rental-only')).toBeChecked();
    await expect(sc.getByTestId('cancel-preview')).toContainText('31+ days before pickup: €50.00');

    // Last row to a fixed €80, first to 60, untick "rental only".
    await rows.nth(2).getByTestId('cancel-kind').selectOption('amount');
    await rows.nth(2).getByTestId('cancel-amount').fill('80');
    await rows.nth(0).getByTestId('cancel-amount').fill('60');
    await sc.getByTestId('cancel-rental-only').uncheck();
    await expect(sc.getByTestId('cancel-preview')).toContainText('50% of the price');
    await sc.getByTestId('cancel-save').click();
    await expect(sc.getByTestId('cancel-msg')).toHaveAttribute('data-ok', 'true', { timeout: 15_000 });
    const s = await db.from('company_settings').select('cancellation_tiers').eq('id', DEMO_COMPANY_ID).single();
    expect(s.data?.cancellation_tiers).toEqual([{ days: 31, amount: 60 }, { days: 15, percent: 50 }, { days: 0, amount: 80 }]);
  });
});
