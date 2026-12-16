import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { quote, type PricingData } from '../../../lib/booking/pricing';
import { cancellationLines, cancellationPercent, cancellationTiers, daysBeforePickup } from '../../../lib/booking/cancellation';

// Merge B (migration 193): loyalty steps on the returning-guest discount, discounts that add up
// (with a cap), and the cancellation scale (widget, guest trip page, contract field, staff fee and
// suggested refund). Pure checks first, then the database and the screens. Demo companies only:
// throwaway bookings are deleted and the demo settings are put back exactly.

const LOCALE = 'en';
const V = 'veh-1';

function data(patch: Partial<PricingData> = {}): PricingData {
  return {
    unit: 'night', currency: 'EUR', seasons: [],
    rates: [{ vehicle_id: V, season_id: null, price: 100, min_nights: 1 }],
    charges: [], overrides: [], package_items: [], today: '2027-01-10',
    discounts: [
      { id: 'long', name: 'Long stay', value_type: 'percent', value: 10, min_nights: 7 },
      { id: 'early', name: 'Early bird', value_type: 'amount', value: 50, min_days_ahead: 60 },
    ],
    ...patch,
  };
}

// ── Pure checks ────────────────────────────────────────────────────────────────────────────────

test('cancellation scale: order, % by days, lines', () => {
  const tiers = cancellationTiers([{ days: 0, percent: 100 }, { days: 60, percent: 0 }, { days: 30, percent: 30 }, { days: 30, percent: 50 }, { days: -1, percent: 5 }]);
  expect(tiers).toEqual([{ days: 60, percent: 0 }, { days: 30, percent: 30 }, { days: 0, percent: 100 }]);
  expect(cancellationPercent(tiers, 90)).toBe(0);
  expect(cancellationPercent(tiers, 45)).toBe(30);
  expect(cancellationPercent(tiers, 29)).toBe(100);
  expect(cancellationPercent([{ days: 30, percent: 30 }], 10)).toBeNull();
  expect(daysBeforePickup('2027-01-10', '2027-02-09')).toBe(30);
  expect(cancellationLines(tiers, { from: (d, p) => `${d}+:${p}`, range: (f, t, p) => `${f}-${t}:${p}` })).toEqual(['60+:0', '30-59:30', '0-29:100']);
});

test('discounts: best one wins by default; "add up" sums them, the returning-guest one too, capped', () => {
  const input = { vehicleId: V, pickupDate: '2027-04-01', returnDate: '2027-04-11', autoDiscounts: true }; // 10 nights, 81 days ahead
  const best = quote(data(), input);
  expect(best.ok && best.lines.find((l) => l.kind === 'discount')).toMatchObject({ amount: -100, discountId: 'long' });
  const add = quote(data({ stack: { mode: 'add' } }), input);
  expect(add.ok && add.lines.find((l) => l.kind === 'discount')).toMatchObject({ amount: -150, discountIds: ['long', 'early'], discountName: 'Long stay + Early bird' });
  const withRebook = quote(data({ stack: { mode: 'add' } }), { ...input, discountPercent: 5 });
  expect(withRebook.ok && withRebook.lines.find((l) => l.kind === 'discount')?.amount).toBe(-200);
  const capped = quote(data({ stack: { mode: 'add', max_percent: 12 } }), input);
  expect(capped.ok && capped.lines.find((l) => l.kind === 'discount')?.amount).toBe(-120);
});

// ── Database and screens ───────────────────────────────────────────────────────────────────────

test.describe('with the demo company', () => {
  test.describe.configure({ mode: 'serial' });

  const SETTINGS = 'widget_public_enabled, booking_requests_enabled, rebook_discount_enabled, rebook_discount_percent, rebook_discount_months, rebook_discount_tiers, discount_stack_mode, discount_stack_max_percent, cancellation_tiers';
  let db: SupabaseClient;
  let anon: SupabaseClient;
  let done: TestBooking;
  let future: TestBooking;
  let doneToken = '';
  let futureToken = '';
  let original: Record<string, unknown> | null = null;

  test.beforeAll(async () => {
    db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
    anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
    expect(error).toBeNull();
    original = s as Record<string, unknown>;
    expect((await db.from('company_settings').update({
      widget_public_enabled: true, booking_requests_enabled: true,
      rebook_discount_enabled: true, rebook_discount_percent: 10, rebook_discount_months: 12, rebook_discount_tiers: [],
      cancellation_tiers: [{ days: 60, percent: 0 }, { days: 30, percent: 30 }, { days: 0, percent: 100 }],
    }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
    const now = Date.now();
    done = await createTestBooking(db, { pickupAt: new Date(now - 10 * 86_400_000), returnAt: new Date(now - 5 * 86_400_000) });
    // No client on the finished trip: it counts as the guest's 1st trip, so the next is the 2nd.
    expect((await db.from('bookings').update({ status: 'completed', customer_id: null }).eq('id', done.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
    future = await createTestBooking(db);
    const tok = async (id: string) => (await db.from('bookings').select('guest_access_token').eq('id', id).eq('company_id', DEMO_COMPANY_ID).single()).data!.guest_access_token as string;
    doneToken = await tok(done.bookingId);
    futureToken = await tok(future.bookingId);
  });

  test.afterAll(async () => {
    for (const bk of [done, future]) if (bk?.bookingId) await db.from('bookings').delete().eq('id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID);
    if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  });

  test('the database checks the lists; loyalty steps change the returning-guest %', async () => {
    for (const bad of [
      { rebook_discount_tiers: [{ trips: 1, percent: 10 }] },
      { rebook_discount_tiers: [{ trips: 3, percent: 60 }] },
      { rebook_discount_tiers: [{ trips: 3, percent: 10 }, { trips: 3, percent: 12 }] },
      { cancellation_tiers: [{ days: 400, percent: 10 }] },
      { cancellation_tiers: [{ days: 10, percent: 10.5 }] },
      { cancellation_tiers: 'nope' },
      { discount_stack_mode: 'all' },
      { discount_stack_max_percent: 95 },
    ]) {
      const r = await db.from('company_settings').update(bad).eq('id', DEMO_COMPANY_ID);
      expect(r.error?.code, JSON.stringify(bad)).toBe('23514');
    }
    const rebook = async () => (await anon.rpc('get_guest_rebook', { p_code: done.bookingNumber, p_token: doneToken })).data as { available: boolean; percent?: number } | null;
    const base = await rebook();
    test.skip(!base?.available, 'the Online booking add-on is off for this demo company');
    expect(Number(base!.percent)).toBe(10);
    // From the 2nd trip: 15 %.
    expect((await db.from('company_settings').update({ rebook_discount_tiers: [{ trips: 2, percent: 15 }, { trips: 4, percent: 25 }] }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
    expect(Number((await rebook())!.percent)).toBe(15);
    // From the 3rd trip only: the base 10 % still applies to the 2nd.
    expect((await db.from('company_settings').update({ rebook_discount_tiers: [{ trips: 3, percent: 20 }] }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
    expect(Number((await rebook())!.percent)).toBe(10);
  });

  test('guests and the widget see the cancellation scale and the add-up setting; the new function checks its input', async ({ page }) => {
    const info = (await anon.rpc('get_guest_trip_info', { p_code: future.bookingNumber, p_token: futureToken })).data as { cancellation?: unknown[] } | null;
    expect(info?.cancellation).toEqual([{ days: 60, percent: 0 }, { days: 30, percent: 30 }, { days: 0, percent: 100 }]);
    expect((await db.from('company_settings').update({ discount_stack_mode: 'add', discount_stack_max_percent: 25 }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
    const disc = (await anon.rpc('get_widget_discounts', { p_company_id: DEMO_COMPANY_ID })).data as { stack?: { mode: string; max_percent: number } } | null;
    if (disc) expect(disc.stack).toMatchObject({ mode: 'add' });
    const pricing = (await anon.rpc('get_widget_pricing', { p_company_id: DEMO_COMPANY_ID })).data as { rules?: { cancellation?: unknown[] } } | null;
    if (pricing) expect(pricing.rules?.cancellation).toHaveLength(3);
    const bad = await anon.rpc('apply_request_discounts', { p_request_id: crypto.randomUUID(), p_token: crypto.randomUUID(), p_discount_ids: [], p_amount: 10, p_code: null });
    expect(bad.error).toBeNull();
    expect(bad.data).toMatchObject({ ok: false, error: 'invalid_input' });
    // Internal helpers stay closed to guests.
    expect((await anon.rpc('rebook_percent', { p_booking_id: done.bookingId })).error).not.toBeNull();

    await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(future.bookingNumber)}&token=${futureToken}`); // the card lives on the guest home
    const card = page.getByTestId('guest-cancellation');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText('60+ days before pickup: free');
    await expect(card).toContainText('0–29 days before pickup: 100% of the price');
  });

  test('staff: choosing Cancelled shows the fee from the scale', async ({ page }) => {
    await page.goto(`/${LOCALE}/staff/bookings/${future.bookingId}`);
    await page.getByTestId('booking-action-edit').click({ timeout: 60_000 }); // status sits inside "Edit booking"
    const status = page.locator('select#status');
    await expect(status).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('cancellation-fee')).toHaveCount(0);
    await status.selectOption('cancelled'); // not saved
    const box = page.getByTestId('cancellation-fee');
    await expect(box).toBeVisible({ timeout: 20_000 });
    await expect(box).toHaveAttribute('data-percent', '0'); // far-future pickup: the 60+ days row
    await expect(box).toContainText('suggestion');
  });

  test('Pricing: cancellation scale, add-up switch and loyalty steps save', async ({ page }) => {
    await page.goto(`/${LOCALE}/staff/pricing#cancellation`);
    const sc = page.getByTestId('cancellation-scale');
    await expect(sc).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await expect(sc.getByTestId('cancel-row')).toHaveCount(3);
    // Without a 0-days row it is refused.
    await sc.getByTestId('cancel-row').nth(2).getByTestId('cancel-days').fill('7');
    await sc.getByTestId('cancel-save').click();
    await expect(sc.getByTestId('cancel-msg')).toHaveAttribute('data-ok', 'false');
    await sc.getByTestId('cancel-row').nth(2).getByTestId('cancel-days').fill('0');
    await sc.getByTestId('cancel-row').nth(1).getByTestId('cancel-percent').fill('40');
    await expect(sc.getByTestId('cancel-preview')).toContainText('40% of the price');
    await sc.getByTestId('cancel-save').click();
    await expect(sc.getByTestId('cancel-msg')).toHaveAttribute('data-ok', 'true', { timeout: 15_000 });
    const s1 = await db.from('company_settings').select('cancellation_tiers').eq('id', DEMO_COMPANY_ID).single();
    expect(s1.data?.cancellation_tiers).toEqual([{ days: 60, percent: 0 }, { days: 30, percent: 40 }, { days: 0, percent: 100 }]);

    await page.goto(`/${LOCALE}/staff/pricing#discounts`);
    const st = page.getByTestId('discount-stack');
    await expect(st).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await st.getByTestId('stack-add').check();
    await st.getByTestId('stack-max').fill('95');
    await st.getByTestId('stack-save').click();
    await expect(st.getByTestId('stack-msg')).toHaveAttribute('data-ok', 'false');
    await st.getByTestId('stack-max').fill('30');
    await st.getByTestId('stack-save').click();
    await expect(st.getByTestId('stack-msg')).toHaveAttribute('data-ok', 'true', { timeout: 15_000 });
    const s2 = await db.from('company_settings').select('discount_stack_mode, discount_stack_max_percent').eq('id', DEMO_COMPANY_ID).single();
    expect(s2.data?.discount_stack_mode).toBe('add');
    expect(Number(s2.data?.discount_stack_max_percent)).toBe(30);

    const rb = page.getByTestId('rebook-settings');
    await expect(rb).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
    const before = await rb.getByTestId('rebook-tier').count();
    await rb.getByTestId('rebook-tier-add').click();
    const row = rb.getByTestId('rebook-tier').nth(before);
    await row.getByTestId('rebook-tier-trips').fill('5');
    await row.getByTestId('rebook-tier-percent').fill('20');
    await rb.getByTestId('rebook-save').click();
    await expect(rb.getByTestId('rebook-msg')).toHaveAttribute('data-ok', 'true', { timeout: 15_000 });
    const s3 = await db.from('company_settings').select('rebook_discount_tiers').eq('id', DEMO_COMPANY_ID).single();
    expect(s3.data?.rebook_discount_tiers).toContainEqual({ trips: 5, percent: 20 });
  });
});
