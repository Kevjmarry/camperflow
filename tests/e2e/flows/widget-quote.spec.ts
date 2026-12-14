import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { quote, type PricingData } from '../../../lib/booking/pricing';

// Booking system PR 3 — migration 096: prices in the public booking widget.
// Alpine demo company only. The spec turns the widget and "show prices" on for the run,
// adds one "E2E-…" season dated 2098 with a price for one vehicle, and afterwards puts the
// settings back exactly as they were and deletes the season (its prices go with it).

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const PICKUP = '2098-07-10';
const RETURN = '2098-07-15';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let seasonId: string;
let original: { widget_public_enabled: boolean; widget_show_prices: boolean; booking_requests_enabled: boolean | null } | null = null;

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in the demo company
  db = staff.client;
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: settings, error: sErr } = await db
    .from('company_settings')
    .select('widget_public_enabled, widget_show_prices, widget_vehicle_ids, booking_requests_enabled')
    .eq('id', DEMO_COMPANY_ID)
    .single();
  expect(sErr).toBeNull();
  original = { widget_public_enabled: settings!.widget_public_enabled, widget_show_prices: settings!.widget_show_prices, booking_requests_enabled: settings!.booking_requests_enabled };

  // A vehicle the widget actually shows.
  const listed = (settings!.widget_vehicle_ids ?? []) as string[];
  let vQuery = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vQuery = vQuery.in('id', listed);
  const { data: vehicles, error: vErr } = await vQuery;
  expect(vErr).toBeNull();
  expect(vehicles?.length, 'demo widget needs at least one vehicle').toBe(1);
  vehicleId = vehicles![0].id;

  // A run that crashed can leave its E2E season behind; it would overlap this one.
  await db.from('rate_seasons').delete().eq('company_id', DEMO_COMPANY_ID).like('name', 'E2E-%')
    .lte('start_date', '2098-07-31').gte('end_date', '2098-07-01');
  const season = await db
    .from('rate_seasons')
    .insert({ company_id: DEMO_COMPANY_ID, name: `E2E-Widget-${RUN}`, start_date: '2098-07-01', end_date: '2098-07-31', min_nights: 1 })
    .select('id')
    .single();
  expect(season.error).toBeNull();
  seasonId = season.data!.id;

  const rate = await db
    .from('vehicle_rates')
    .insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: seasonId, price: 100 });
  expect(rate.error).toBeNull();

  const on = await db
    .from('company_settings')
    // The enquiry form (requests off): a run cancelled mid-way can leave requests switched on.
    .update({ widget_public_enabled: true, widget_show_prices: true, booking_requests_enabled: false })
    .eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  await db.from('rate_seasons').delete().eq('company_id', DEMO_COMPANY_ID).like('name', `E2E-%${RUN}`);
});

async function anonPricing(companyId = DEMO_COMPANY_ID): Promise<PricingData | null> {
  const { data, error } = await anon.rpc('get_widget_pricing', { p_company_id: companyId });
  expect(error).toBeNull();
  return (data ?? null) as PricingData | null;
}

test('anonymous visitors get the price list once prices are switched on', async () => {
  const p = await anonPricing();
  expect(p).not.toBeNull();
  expect(['night', 'day']).toContain(p!.unit);
  expect(p!.seasons.some((s) => s.id === seasonId)).toBe(true);
  expect(p!.rates.some((r) => r.vehicle_id === vehicleId && r.season_id === seasonId && Number(r.price) === 100)).toBe(true);
  // Only active charges are published.
  expect(p!.charges.every((c) => c.active !== false)).toBe(true);
});

test('no price list when prices are off, or for an unknown company', async () => {
  const off = await db.from('company_settings').update({ widget_show_prices: false }).eq('id', DEMO_COMPANY_ID);
  expect(off.error).toBeNull();
  try {
    expect(await anonPricing()).toBeNull();
  } finally {
    await db.from('company_settings').update({ widget_show_prices: true }).eq('id', DEMO_COMPANY_ID);
  }
  expect(await anonPricing('00000000-0000-4000-8000-000000000000')).toBeNull();
});

async function openFormWithDates(page: import('@playwright/test').Page) {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request availability / Enquire' }).first().click();
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(PICKUP);
  await page.locator('#wf-return').fill(RETURN);
}

test('the widget shows the estimated price for the chosen vehicle and dates', async ({ page }) => {
  const p = await anonPricing();
  const expected = quote(p!, { vehicleId, pickupDate: PICKUP, returnDate: RETURN });
  expect(expected.ok).toBe(true);
  if (!expected.ok) return;
  expect(expected.rental).toBe(100 * expected.units);

  await openFormWithDates(page);
  const box = page.getByTestId('widget-quote');
  await expect(box).toHaveAttribute('data-state', 'ok');
  await expect(box).toHaveAttribute('data-total', expected.total.toFixed(2));
  await expect(box.getByTestId('quote-line-rental')).toContainText(expected.unit === 'day' ? '6 days' : '5 nights');
});

test('the widget shows the minimum stay when the dates are too short', async ({ page }) => {
  // Item 25: the minimum stay is set on the van's row for the season.
  const upd = await db.from('vehicle_rates').update({ min_nights: 7 }).eq('vehicle_id', vehicleId).eq('season_id', seasonId);
  expect(upd.error).toBeNull();

  await openFormWithDates(page);
  const box = page.getByTestId('widget-quote');
  await expect(box).toHaveAttribute('data-state', 'min-stay');
  // Per-day companies see the minimum in days: the pickup and return days both count (7 nights = 8 days).
  const { data: st } = await db.from('company_settings').select('booking_price_unit').eq('id', DEMO_COMPANY_ID).single();
  await expect(box).toContainText(st?.booking_price_unit === 'day' ? '8 days' : '7 nights');
});
