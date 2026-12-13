import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { quote, type PricingData } from '../../../lib/booking/pricing';

// Migration 141 (season calendar, PR A): a season can have several date ranges, e.g. Low =
// March–April and October, with one price per vehicle. Demo companies only. Every season this
// spec creates is named "E2E-…-<run>" and dated in 2097 (ranges and prices go with it on delete);
// the widget switches it turns on are put back afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const LOW = `E2E-Low-${RUN}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let original: { widget_public_enabled: boolean; widget_show_prices: boolean } | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: settings, error } = await db.from('company_settings')
    .select('widget_public_enabled, widget_show_prices, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: settings!.widget_public_enabled, widget_show_prices: settings!.widget_show_prices };
  const listed = (settings!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  const { data: vehicles } = await q;
  expect(vehicles?.length, 'demo widget needs a vehicle').toBe(1);
  vehicleId = vehicles![0].id;
});

test.afterAll(async () => {
  await db.from('rate_seasons').delete().eq('company_id', DEMO_COMPANY_ID).like('name', `E2E-%${RUN}`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('pricing page: one season with two date ranges', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#seasons`);
  await expect(page.getByTestId('season-form')).toBeVisible({ timeout: 60_000 });
  await page.locator('#season_name').fill(LOW);
  await page.locator('#season_start').fill('2097-03-01');
  await page.locator('#season_end').fill('2097-04-30');
  await page.getByTestId('season-range-add').click();
  await page.locator('#season_start_1').fill('2097-10-01');
  await page.locator('#season_end_1').fill('2097-10-31');
  await expect(page.getByTestId('season-min-moved')).toBeVisible(); // item 25: minimum stay is set per van
  await page.getByTestId('save-season').click();
  await expect(page.getByTestId('season-msg')).toHaveText('Saved');

  const { data: season } = await db.from('rate_seasons').select('id, start_date, end_date, min_nights')
    .eq('company_id', DEMO_COMPANY_ID).eq('name', LOW).single();
  expect(season).toMatchObject({ start_date: '2097-03-01', end_date: '2097-10-31', min_nights: null });
  const { data: ranges } = await db.from('rate_season_ranges').select('start_date, end_date').eq('season_id', season!.id).order('start_date');
  expect(ranges).toEqual([
    { start_date: '2097-03-01', end_date: '2097-04-30' },
    { start_date: '2097-10-01', end_date: '2097-10-31' },
  ]);
  await expect(page.getByTestId(`season-row-${season!.id}`)).toContainText('2097-03-01 → 2097-04-30, 2097-10-01 → 2097-10-31');
});

test('a range that overlaps another season is refused', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#seasons`);
  await expect(page.getByTestId('season-form')).toBeVisible({ timeout: 60_000 });
  await page.locator('#season_name').fill(`E2E-Clash-${RUN}`);
  await page.locator('#season_start').fill('2097-04-15'); // inside Low's first range
  await page.locator('#season_end').fill('2097-05-15');
  await page.getByTestId('save-season').click();
  await expect(page.getByTestId('season-msg')).toHaveText('This season overlaps another season.');
  const { count } = await db.from('rate_seasons').select('id', { count: 'exact', head: true }).eq('name', `E2E-Clash-${RUN}`);
  expect(count).toBe(0);
});

test('the season price applies in both ranges, in the widget price list', async () => {
  const { data: season } = await db.from('rate_seasons').select('id').eq('company_id', DEMO_COMPANY_ID).eq('name', LOW).single();
  const ins = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: season!.id, price: 123, min_nights: 1 }); // the van's own minimum would block the 3-night check
  expect(ins.error).toBeNull();
  const on = await db.from('company_settings').update({ widget_public_enabled: true, widget_show_prices: true }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();

  const { data, error } = await anon.rpc('get_widget_pricing', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  test.skip(data === null, 'the demo company has no online booking add-on: the widget sends no prices');
  const pricing = data as PricingData;
  expect(pricing.seasons.filter((s) => s.id === season!.id)).toHaveLength(2);

  for (const [pickupDate, returnDate] of [['2097-03-10', '2097-03-13'], ['2097-10-10', '2097-10-13']]) {
    const q = quote(pricing, { vehicleId, pickupDate, returnDate });
    expect(q.ok, `${pickupDate}: ${JSON.stringify(q)}`).toBe(true);
    if (q.ok) expect(q.lines[0]).toMatchObject({ kind: 'rental', amount: 3 * 123 });
  }
});

test('a season written the old way (one start and end) still gets its range', async () => {
  const { data: s, error } = await db.from('rate_seasons')
    .insert({ company_id: DEMO_COMPANY_ID, name: `E2E-Old-${RUN}`, start_date: '2097-07-01', end_date: '2097-07-31' })
    .select('id').single();
  expect(error).toBeNull();
  const upd = await db.from('rate_seasons').update({ end_date: '2097-08-15' }).eq('id', s!.id);
  expect(upd.error).toBeNull();
  const { data: ranges } = await db.from('rate_season_ranges').select('start_date, end_date').eq('season_id', s!.id);
  expect(ranges).toEqual([{ start_date: '2097-07-01', end_date: '2097-08-15' }]);
});
