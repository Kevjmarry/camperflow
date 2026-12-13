import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { quote, discountFits, discountValue, type PricingData, type PricingDiscount } from '../../../lib/booking/pricing';

// Discounts PR D1 (migration 172): companies add their own discounts on Pricing → Discounts
// (long stay, early booking, last minute, pickup dates; % or fixed; some vans only; offer dates).
// The shared calculator applies only the biggest that fits (returning-guest included), on the rental
// price only. The widget request stores the winning discount. Demo company only; the discounts and
// requests made here are removed afterwards, and the settings put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NAME = `E2E Discount ${RUN}`;
const GUEST = `E2E-Disc-${RUN}`;
const DAY = 86_400_000;
const BASE = Date.UTC(2097, 0, 1) + (Math.floor(Date.now() / 1024) % 300) * DAY;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

let db: SupabaseClient;
let anon: SupabaseClient;
let original: Record<string, unknown> | null = null;
let vehicleId = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, widget_show_prices, widget_vehicle_ids')
    .eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  const { widget_vehicle_ids, ...rest } = s as Record<string, unknown> & { widget_vehicle_ids: string[] | null };
  original = rest;
  expect((await db.from('company_settings').update({
    widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: 'delivered@resend.dev', widget_show_prices: true,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  // A widget van with a base price.
  const { data: rates } = await db.from('vehicle_rates').select('vehicle_id').eq('company_id', DEMO_COMPANY_ID).is('season_id', null);
  const priced = new Set((rates ?? []).map((r) => r.vehicle_id as string));
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name');
  if (widget_vehicle_ids?.length) vq = vq.in('id', widget_vehicle_ids);
  const { data: vans } = await vq;
  vehicleId = ((vans ?? []).find((v) => priced.has(v.id as string))?.id as string) ?? '';
  expect(vehicleId).toBeTruthy();
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Disc-%');
  await db.from('discounts').delete().eq('company_id', DEMO_COMPANY_ID).like('name', 'E2E Discount %');
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

const PRICING: PricingData = {
  unit: 'night', currency: 'EUR', seasons: [], charges: [], overrides: [], package_items: [],
  rates: [{ vehicle_id: 'v1', season_id: null, price: 100, min_nights: 1 }, { vehicle_id: 'v2', season_id: null, price: 100, min_nights: 1 }],
};
const D = (o: Partial<PricingDiscount>): PricingDiscount => ({ id: 'd', name: 'D', value_type: 'percent', value: 10, ...o });

test('calculator: conditions, % or fixed (capped), biggest one wins, rental only', () => {
  const inp = { vehicleId: 'v1', pickupDate: '2030-06-10' };
  expect(discountFits(D({ min_nights: 7 }), inp, 6, '2030-06-01')).toBe(false);
  expect(discountFits(D({ min_nights: 7 }), inp, 7, '2030-06-01')).toBe(true);
  expect(discountFits(D({ min_days_ahead: 30 }), inp, 7, '2030-06-01')).toBe(false); // 9 days ahead
  expect(discountFits(D({ max_days_ahead: 10 }), inp, 7, '2030-06-01')).toBe(true);
  expect(discountFits(D({ pickup_from: '2030-06-11' }), inp, 7, '2030-06-01')).toBe(false);
  expect(discountFits(D({ vehicle_ids: ['v2'] }), inp, 7, '2030-06-01')).toBe(false);
  expect(discountFits(D({ valid_to: '2030-05-31' }), inp, 7, '2030-06-01')).toBe(false);
  expect(discountValue('percent', 10, 700)).toBe(70);
  expect(discountValue('amount', 900, 700)).toBe(700);
  expect(discountValue('percent', 60, 700)).toBe(0);

  const data: PricingData = {
    ...PRICING, today: '2030-06-01',
    discounts: [D({ id: 'long', name: 'Week', min_nights: 7, value: 10 }), D({ id: 'fix', name: 'Fifty', value_type: 'amount', value: 50 })],
  };
  const week = quote(data, { vehicleId: 'v1', pickupDate: '2030-06-10', returnDate: '2030-06-17', autoDiscounts: true });
  expect(week.ok && week.lines.find((l) => l.kind === 'discount')).toMatchObject({ amount: -70, discountId: 'long', discountName: 'Week' });
  expect(week.ok && week.total).toBe(630);
  const short = quote(data, { vehicleId: 'v1', pickupDate: '2030-06-10', returnDate: '2030-06-13', autoDiscounts: true });
  expect(short.ok && short.lines.find((l) => l.kind === 'discount')).toMatchObject({ amount: -50, discountId: 'fix' });
  // Returning guest 12% beats the 10% rule; the line carries no company discount id.
  const rebook = quote(data, { vehicleId: 'v1', pickupDate: '2030-06-10', returnDate: '2030-06-17', autoDiscounts: true, discountPercent: 12 });
  expect(rebook.ok && rebook.lines.find((l) => l.kind === 'discount')).toEqual({ kind: 'discount', quantity: 1, amount: -84 });
  // Without autoDiscounts (finance, contract, staff recalculation) nothing changes.
  const plain = quote(data, { vehicleId: 'v1', pickupDate: '2030-06-10', returnDate: '2030-06-17' });
  expect(plain.ok && plain.lines.some((l) => l.kind === 'discount')).toBe(false);
  // A request's saved fixed discount is replayed for staff.
  const saved = quote(data, { vehicleId: 'v1', pickupDate: '2030-06-10', returnDate: '2030-06-12', discountAmount: 30 });
  expect(saved.ok && saved.total).toBe(170);
});

test('Pricing → Discounts: a manager adds, switches off and edits a discount', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#discounts`);
  await expect(page.getByTestId('pricing-tab-discounts')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('discounts-section')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('rebook-settings')).toBeVisible();

  await page.getByTestId('discount-add').click();
  await page.getByTestId('discount-name').fill(NAME);
  await page.getByTestId('discount-kind').selectOption('dates');
  await page.getByTestId('discount-value').fill('20');
  await page.getByTestId('discount-pickup-from').fill(iso(BASE - DAY));
  await page.getByTestId('discount-pickup-to').fill(iso(BASE + 30 * DAY));
  await page.getByTestId(`discount-vehicle-${vehicleId}`).check();
  await page.getByTestId('discount-save').click();
  await expect(page.getByTestId('discounts-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });

  const { data: row } = await db.from('discounts').select('id, kind, value_type, value, pickup_from, vehicle_ids, active').eq('company_id', DEMO_COMPANY_ID).eq('name', NAME).single();
  expect(row).toMatchObject({ kind: 'dates', value_type: 'percent', pickup_from: iso(BASE - DAY), vehicle_ids: [vehicleId], active: true });
  expect(Number(row!.value)).toBe(20);
  const rowEl = page.getByTestId(`discount-row-${row!.id}`);
  await expect(rowEl).toContainText('−20%');

  await page.getByTestId(`discount-active-${row!.id}`).uncheck();
  await expect(rowEl).toHaveAttribute('data-active', 'false', { timeout: 30_000 });
  await page.getByTestId(`discount-active-${row!.id}`).check();
  await expect(rowEl).toHaveAttribute('data-active', 'true', { timeout: 30_000 });

  // Over 50% is refused in the form.
  await page.getByTestId(`discount-edit-${row!.id}`).click();
  await page.getByTestId('discount-value').fill('60');
  await page.getByTestId('discount-save').click();
  await expect(page.getByTestId('discounts-msg')).toHaveAttribute('data-ok', 'false');
  await page.getByTestId('discount-value').fill('25');
  await page.getByTestId('discount-save').click();
  await expect(page.getByTestId('discounts-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });
  await expect(rowEl).toContainText('−25%');
});

test('the database refuses a % over 50 and another company id', async () => {
  const over = await db.from('discounts').insert({ company_id: DEMO_COMPANY_ID, name: `${NAME} bad`, kind: 'long_stay', value_type: 'percent', value: 60, min_nights: 3 });
  expect(over.error).not.toBeNull();
  const other = await db.from('discounts').insert({ company_id: '00000000-0000-4000-8000-000000000001', name: `${NAME} x`, kind: 'long_stay', value_type: 'percent', value: 5, min_nights: 3 });
  expect(other.error).not.toBeNull();
  expect((await anon.from('discounts').select('id').limit(1)).data ?? []).toEqual([]);
});

test('widget: the discount is public for the widget and stored on the request', async ({ page }) => {
  const pub = await anon.rpc('get_widget_discounts', { p_company_id: DEMO_COMPANY_ID });
  expect(pub.error).toBeNull();
  const list = (pub.data as { today: string; discounts: { name: string }[] }).discounts;
  expect(list.some((d) => d.name === NAME)).toBe(true);

  const termsDocumentId = await demoTermsId(db);
  const res = await page.request.post('/api/widget/request', {
    data: {
      companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: iso(BASE), returnDate: iso(BASE + 7 * DAY),
      name: GUEST, email: `delivered+disc-${RUN}@resend.dev`, phone: '', message: '', locale: LOCALE,
      extras: {}, packageId: null, adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000,
      termsDocumentId, rebookCode: null, attribution: null,
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  const { requestId } = (await res.json()) as { requestId: string };
  const { data: req } = await db.from('booking_requests').select('discount_name, discount_percent, discount_amount, estimated_total')
    .eq('id', requestId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(req).toMatchObject({ discount_name: NAME });
  expect(Number(req!.discount_percent)).toBe(25);
  expect(Number(req!.discount_amount)).toBeGreaterThan(0);

  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.locator('[data-testid^="request-card-"]', { has: page.getByText(GUEST) }).first();
  await expect(card.getByTestId('request-discount')).toContainText(NAME, { timeout: 60_000 });
});

test('a switched-off discount is not offered', async () => {
  await db.from('discounts').update({ active: false }).eq('company_id', DEMO_COMPANY_ID).eq('name', NAME);
  const pub = await anon.rpc('get_widget_discounts', { p_company_id: DEMO_COMPANY_ID });
  expect(((pub.data as { discounts: { name: string }[] }).discounts).some((d) => d.name === NAME)).toBe(false);
});
