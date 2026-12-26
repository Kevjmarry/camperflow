import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { discountMiss, discountFits, quote, seasonUnits, type PricingData, type PricingDiscount, type PricingSeason } from '../../../lib/booking/pricing';

// Migration 204 (Epic, 2026-12-21): a discount code can be limited to trips, by the pickup day:
// seasons and/or pickup dates. "Requests sent from/until" (valid_from/valid_to) stays the day of
// booking. The server refuses a code whose seasons don't hold the pickup day; the widget says why.
// Demo company only; the season, discount and requests made here are removed afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NAME = `E2E Discount trips ${RUN}`;
const SEASON = `E2E-TripSeason-${RUN}`;
const CODE = `TRIP${RUN}`.toUpperCase().slice(0, 30);
const GUEST = `E2E-Disc-Trip-${RUN}`;
// A season far ahead, away from the dates other specs use.
const IN_FROM = '2098-03-10', IN_TO = '2098-03-15';
const OUT_FROM = '2098-05-10', OUT_TO = '2098-05-15';
// Starts before the season, ends in it: nights 26, 27, 28 Feb (out) and 1, 2 Mar (in).
const PART_FROM = '2098-02-26', PART_TO = '2098-03-03';
let partId = '';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

let db: SupabaseClient;
let anon: SupabaseClient;
let original: Record<string, unknown> | null = null;
let vehicleId = '';
let seededRateId = '';
let seasonId = '';
let codeId = '';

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
  const { data: rates } = await db.from('vehicle_rates').select('vehicle_id').eq('company_id', DEMO_COMPANY_ID).is('season_id', null);
  const priced = new Set((rates ?? []).map((r) => r.vehicle_id as string));
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name');
  if (widget_vehicle_ids?.length) vq = vq.in('id', widget_vehicle_ids);
  const { data: vans } = await vq;
  vehicleId = ((vans ?? []).find((v) => priced.has(v.id as string))?.id as string) ?? '';
  if (!vehicleId && vans?.length) {
    vehicleId = vans[0].id as string;
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: null, price: 100 }).select('id').single();
    expect(r.error).toBeNull();
    seededRateId = r.data!.id as string;
  }
  expect(vehicleId).toBeTruthy();
  const season = await db.from('rate_seasons')
    .insert({ company_id: DEMO_COMPANY_ID, name: SEASON, start_date: '2098-03-01', end_date: '2098-03-31' }).select('id').single();
  expect(season.error).toBeNull();
  seasonId = season.data!.id as string;
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Disc-Trip-%');
  await db.from('discounts').delete().eq('company_id', DEMO_COMPANY_ID).like('name', 'E2E Discount trips %');
  await db.from('rate_seasons').delete().eq('company_id', DEMO_COMPANY_ID).like('name', 'E2E-TripSeason-%');
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  if (seededRateId) await db.from('vehicle_rates').delete().eq('id', seededRateId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

test('calculator: a ticked season (any of its ranges) must hold the trip; reasons are named', () => {
  const seasons: PricingSeason[] = [
    { id: 'low', start_date: '2027-03-01', end_date: '2027-04-30', min_nights: null },
    { id: 'low', start_date: '2027-10-01', end_date: '2027-10-31', min_nights: null },
    { id: 'high', start_date: '2027-06-21', end_date: '2027-08-31', min_nights: null },
  ];
  const D = (o: Partial<PricingDiscount>): PricingDiscount => ({ id: 'd', name: 'D', value_type: 'percent', value: 10, ...o });
  const today = '2026-12-21';
  const at = (pickupDate: string) => ({ vehicleId: 'v1', pickupDate });
  // No seasons: every trip (as before 204).
  expect(discountFits(D({}), at('2027-07-12'), 7, today, seasons)).toBe(true);
  // Low season, both ranges; a high-season pickup is refused, and so is a day in no season.
  const low = D({ season_ids: ['low'] });
  expect(discountMiss(low, at('2027-03-15'), 7, today, seasons)).toBeNull();
  expect(discountMiss(low, at('2027-10-05'), 7, today, seasons)).toBeNull();
  expect(discountMiss(low, at('2027-07-12'), 7, today, seasons)).toBe('season');
  expect(discountMiss(low, at('2027-05-10'), 7, today, seasons)).toBe('season');
  // A trip starting in a ticked season that runs into another still fits.
  expect(discountMiss(low, at('2027-04-28'), 10, today, seasons)).toBeNull();
  // 206: a trip starting outside that has a night in the season fits too; one ending on the season's
  // first day doesn't (no night in it), unless the company prices per day.
  expect(discountMiss(low, { vehicleId: 'v1', pickupDate: '2027-02-25', returnDate: '2027-03-03' }, 6, today, seasons)).toBeNull();
  expect(discountMiss(low, { vehicleId: 'v1', pickupDate: '2027-02-25', returnDate: '2027-03-01' }, 4, today, seasons, 'night')).toBe('season');
  expect(discountMiss(low, { vehicleId: 'v1', pickupDate: '2027-02-25', returnDate: '2027-03-01' }, 4, today, seasons, 'day')).toBeNull();
  // Request dates are the day of booking, not the trip.
  expect(discountMiss(D({ valid_from: '2027-03-01' }), at('2027-03-15'), 7, today, seasons)).toBe('request_dates');
  expect(discountMiss(D({ pickup_from: '2027-03-01', pickup_to: '2027-06-20' }), at('2027-07-12'), 7, today, seasons)).toBe('pickup_dates');
  expect(discountMiss(D({ min_nights: 10 }), at('2027-03-15'), 7, today, seasons)).toBe('min_nights');
  expect(discountMiss(D({ vehicle_ids: ['v2'] }), at('2027-03-15'), 7, today, seasons)).toBe('vehicle');
});

test('calculator (206): only the nights in the code\'s seasons are discounted; a fixed amount is shared by nights', () => {
  const data: PricingData = {
    unit: 'night', currency: 'EUR', today: '2026-12-22',
    seasons: [{ id: 'mid', start_date: '2027-06-01', end_date: '2027-06-30', min_nights: null },
      { id: 'high', start_date: '2027-07-01', end_date: '2027-08-31', min_nights: null }],
    rates: [{ vehicle_id: 'v1', season_id: null, price: 100, min_nights: 1 }, { vehicle_id: 'v1', season_id: 'high', price: 150, min_nights: 1 }],
    charges: [], overrides: [], package_items: [],
  };
  const pct: PricingDiscount = { id: 'p', name: 'P', value_type: 'percent', value: 10, season_ids: ['mid'] };
  const fix: PricingDiscount = { id: 'f', name: 'F', value_type: 'amount', value: 70, season_ids: ['mid'] };
  const at = (pickupDate: string, returnDate: string) => ({ vehicleId: 'v1', pickupDate, returnDate, autoDiscounts: true });
  const line = (d: PricingDiscount, from: string, to: string) => {
    const q = quote({ ...data, discounts: [d] }, at(from, to));
    if (!q.ok) throw new Error('no quote');
    return { rental: q.rental, d: q.lines.find((l) => l.kind === 'discount') };
  };
  // 28 Jun – 5 Jul: 3 June nights at 100 (in), 4 July nights at 150 (out). 10% of 300 = 30.
  const a = line(pct, '2027-06-28', '2027-07-05');
  expect(a.rental).toBe(900);
  expect(a.d?.amount).toBe(-30);
  expect(a.d?.seasonUnits).toEqual({ inside: 3, total: 7 });
  // Fixed 70 shared by nights: 70 × 3/7 = 30.
  expect(line(fix, '2027-06-28', '2027-07-05').d?.amount).toBe(-30);
  // All nights in the season: the whole rental, no note.
  const all = line(pct, '2027-06-10', '2027-06-15');
  expect(all.d?.amount).toBe(-50);
  expect(all.d?.seasonUnits).toBeUndefined();
  // No night in the season: no discount.
  expect(line(pct, '2027-07-10', '2027-07-15').d).toBeUndefined();
  expect(seasonUnits(['mid'], data.seasons, '2027-06-28', '2027-07-05', 'night')).toEqual({ inside: 3, total: 7 });
  expect(seasonUnits(['mid'], data.seasons, '2027-06-28', '2027-07-05', 'day')).toEqual({ inside: 3, total: 8 });
});

test('database: seasons only on codes, only the company\'s own; the code check sends them with names', async () => {
  const notCode = await db.from('discounts').insert({
    company_id: DEMO_COMPANY_ID, name: `${NAME} long`, kind: 'long_stay', min_nights: 7, value_type: 'percent', value: 5, season_ids: [seasonId],
  });
  expect(notCode.error).not.toBeNull();
  const foreign = await db.from('discounts').insert({
    company_id: DEMO_COMPANY_ID, name: `${NAME} foreign`, kind: 'code', code: `${CODE}X`.slice(0, 30), value_type: 'percent', value: 5,
    season_ids: ['00000000-0000-4000-8000-000000000204'],
  });
  expect(foreign.error).not.toBeNull();

  const ok = await db.from('discounts').insert({
    company_id: DEMO_COMPANY_ID, name: NAME, kind: 'code', code: CODE, value_type: 'percent', value: 10, season_ids: [seasonId],
  }).select('id, season_ids').single();
  expect(ok.error).toBeNull();
  codeId = ok.data!.id as string;
  expect(ok.data!.season_ids).toEqual([seasonId]);

  const checked = await anon.rpc('check_discount_code', { p_company_id: DEMO_COMPANY_ID, p_code: CODE });
  expect(checked.error).toBeNull();
  expect(checked.data).toMatchObject({ id: codeId, season_ids: [seasonId], season_names: [SEASON] });
  // Existing discounts keep no seasons: the public list sends an empty list for them.
  const pub = await anon.rpc('get_widget_discounts', { p_company_id: DEMO_COMPANY_ID });
  for (const d of ((pub.data as { discounts?: { season_ids?: string[] }[] } | null)?.discounts ?? [])) expect(Array.isArray(d.season_ids)).toBe(true);
});

test('database: deleting several seasons at once drops them from a code; adding a foreign season is still refused (205)', async () => {
  const two = await db.from('rate_seasons').insert([
    { company_id: DEMO_COMPANY_ID, name: `${SEASON}-del-a`, start_date: '2098-08-01', end_date: '2098-08-10' },
    { company_id: DEMO_COMPANY_ID, name: `${SEASON}-del-b`, start_date: '2098-08-11', end_date: '2098-08-20' },
  ]).select('id');
  expect(two.error).toBeNull();
  const ids = (two.data ?? []).map((r) => r.id as string);
  const code = await db.from('discounts').insert({
    company_id: DEMO_COMPANY_ID, name: `${NAME} multi`, kind: 'code', code: `${CODE}M`.slice(0, 30), value_type: 'percent', value: 5,
    season_ids: [...ids, seasonId],
  }).select('id').single();
  expect(code.error).toBeNull();
  const id = code.data!.id as string;
  // One statement deletes both seasons (what a demo reset or a data clean-up does).
  const del = await db.from('rate_seasons').delete().eq('company_id', DEMO_COMPANY_ID).in('id', ids);
  expect(del.error).toBeNull();
  const after = await db.from('discounts').select('season_ids').eq('id', id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(after.data!.season_ids).toEqual([seasonId]);
  // Adding a season that isn't the company's is still refused on update.
  const foreign = await db.from('discounts').update({ season_ids: [seasonId, '00000000-0000-4000-8000-000000000205'] })
    .eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  expect(foreign.error).not.toBeNull();
  expect((await db.from('discounts').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
});

const send = async (page: import('@playwright/test').Page, from: string, to: string, tag: string) => {
  const termsDocumentId = await demoTermsId(db);
  const res = await page.request.post('/api/widget/request', {
    data: {
      companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: from, returnDate: to,
      name: `${GUEST}-${tag}`, email: `delivered+trip-${tag}-${RUN}@resend.dev`, phone: '+421900123456', message: '', locale: LOCALE,
      extras: {}, packageId: null, adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000,
      termsDocumentId, rebookCode: null, discountCode: CODE, attribution: null,
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  const { requestId } = (await res.json()) as { requestId: string };
  const { data: req } = await db.from('booking_requests').select('id, notify_token, discount_id, discount_percent, discount_amount')
    .eq('id', requestId).eq('company_id', DEMO_COMPANY_ID).single();
  return req as { id: string; notify_token: string; discount_id: string | null; discount_percent: number | null; discount_amount: number | null };
};

test('server: the code is kept for a trip with nights in the season (only those discounted) and refused outside it', async ({ page }) => {
  expect(codeId).toBeTruthy();
  const inside = await send(page, IN_FROM, IN_TO, 'in');
  expect(inside.discount_id).toBe(codeId);
  // 206: a season-limited code saves its amount, not a % of the whole rental.
  expect(inside.discount_percent).toBeNull();
  expect(Number(inside.discount_amount)).toBeGreaterThan(0);
  // Starts before the season, ends in it: kept, for less than the same code on a trip fully inside.
  const part = await send(page, PART_FROM, PART_TO, 'part');
  expect(part.discount_id).toBe(codeId);
  expect(Number(part.discount_amount)).toBeGreaterThan(0);
  expect(Number(part.discount_amount)).toBeLessThan(Number(inside.discount_amount));
  partId = part.id;
  const outside = await send(page, OUT_FROM, OUT_TO, 'out');
  expect(outside.discount_id).toBeNull();
  // Straight to the database, past the price calculator: refused there too.
  const direct = await anon.rpc('apply_request_discount', {
    p_request_id: outside.id, p_token: outside.notify_token, p_discount_id: codeId, p_amount: 10, p_code: CODE,
  });
  expect(direct.error).toBeNull();
  expect(direct.data).toEqual({ ok: false, error: 'not_valid' });
});

test('staff: the code shows its trip seasons; the form has "Valid for trips" and the request-dates labels', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#discounts`);
  await expect(page.getByTestId('discounts-section')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  const row = page.getByTestId(`discount-row-${codeId}`);
  await expect(row).toContainText(`trips: ${SEASON}`, { timeout: 30_000 });
  await page.getByTestId(`discount-edit-${codeId}`).click();
  await expect(page.getByTestId('discount-trips')).toContainText('Valid for trips');
  await expect(page.getByTestId(`discount-season-${seasonId}`)).toBeChecked();
  await expect(page.getByTestId('discount-form')).toContainText('Requests sent from');
  // Add pickup dates too and save: kept, and shown in the row.
  await page.getByTestId('discount-pickup-from').fill('2098-03-01');
  await page.getByTestId('discount-pickup-to').fill('2098-03-20');
  await page.getByTestId('discount-save').click();
  await expect(page.getByTestId('discounts-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });
  const { data } = await db.from('discounts').select('pickup_from, pickup_to, season_ids').eq('id', codeId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(data).toMatchObject({ pickup_from: '2098-03-01', pickup_to: '2098-03-20', season_ids: [seasonId] });
  await expect(row).toContainText('2098-03-01');
  // Back to seasons only, for the widget test.
  expect((await db.from('discounts').update({ pickup_from: null, pickup_to: null }).eq('id', codeId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  // 206: the request that runs into the season says the discount is only on some nights.
  expect(partId).toBeTruthy();
  await page.goto(`/${LOCALE}/staff/requests`);
  const part = page.getByTestId(`request-card-${partId}`).getByTestId('request-discount-part');
  await expect(part).toBeVisible({ timeout: 60_000 });
  await expect(part).toContainText(/Only on \d of \d (nights|days)/);
});

test('widget: a code for another season says which seasons it is for', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const pick = page.locator('#wf-vehicle');
  if (await pick.count()) await pick.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(OUT_FROM);
  await page.locator('#wf-return').fill(OUT_TO);
  await page.getByTestId('wf-code-input').fill(CODE);
  // Keyboard, not a tap: on a phone the floating "Back to top" button or the preview's Vercel
  // toolbar can sit over Apply at the screen's edge (a guest just scrolls a little).
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  await page.getByTestId('wf-code-apply').focus();
  await page.keyboard.press('Enter');
  const msg = page.getByTestId('wf-code-msg');
  await expect(msg).toHaveAttribute('data-miss', 'season', { timeout: 30_000 });
  await expect(msg).toHaveText(`This code is only for trips in: ${SEASON}.`);
  // 206: a trip that runs into the season gets it on those nights, and is told how to get more.
  await page.locator('#wf-pickup').fill(PART_FROM);
  await page.locator('#wf-return').fill(PART_TO);
  await expect(page.getByTestId('wf-code')).toHaveAttribute('data-state', 'applied', { timeout: 30_000 });
  const part = page.getByTestId('wf-code-part');
  await expect(part).toBeVisible();
  await expect(part).toContainText(`those in ${SEASON}. Choose dates within these seasons to save more.`);
  expect(Number(await part.getAttribute('data-inside'))).toBeLessThan(Number(await part.getAttribute('data-total')));
  // In the season: applied.
  await page.locator('#wf-pickup').fill(IN_FROM);
  await page.locator('#wf-return').fill(IN_TO);
  await expect(page.getByTestId('wf-code')).toHaveAttribute('data-state', 'applied', { timeout: 30_000 });
  await expect(page.getByTestId('wf-code-part')).toHaveCount(0);
});
