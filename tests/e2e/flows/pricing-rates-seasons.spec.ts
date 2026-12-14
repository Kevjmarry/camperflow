import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Booking system PR 1 — migration 093: seasons + vehicle prices.
// Alpine demo company only. Every season this spec creates is named "E2E-…" and dated
// in 2098/2099, and is deleted afterwards (deleting a season also deletes its prices).
// The spec never touches a vehicle's base price, so real demo prices stay as they are.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in the demo company
  db = staff.client;
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: profile } = await db
    .from('staff_profiles')
    .select('role, can_manage')
    .eq('auth_user_id', staff.userId)
    .maybeSingle();
  expect(profile?.role === 'admin' || profile?.can_manage === true, 'the e2e staff user must be an admin or have can_manage').toBe(true);

  const { data: vehicles, error } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  expect(error).toBeNull();
  expect(vehicles?.length, 'demo company needs at least one vehicle').toBe(1);
  vehicleId = vehicles![0].id;
});

test.afterAll(async () => {
  await db.from('rate_seasons').delete().eq('company_id', DEMO_COMPANY_ID).like('name', `E2E-%${RUN}`);
});

async function addSeason(name: string, start: string, end: string) {
  return db
    .from('rate_seasons')
    .insert({ company_id: DEMO_COMPANY_ID, name, start_date: start, end_date: end })
    .select('id')
    .single();
}

test('seasons can be added, but not overlapping ones', async () => {
  const first = await addSeason(`E2E-June-${RUN}`, '2099-06-01', '2099-06-30');
  expect(first.error).toBeNull();

  const overlap = await addSeason(`E2E-Overlap-${RUN}`, '2099-06-15', '2099-07-15');
  expect(overlap.error?.code).toBe('23P01');

  const adjacent = await addSeason(`E2E-July-${RUN}`, '2099-07-01', '2099-07-31');
  expect(adjacent.error).toBeNull();
});

test('a season price can be set; negative and duplicate prices are refused', async () => {
  const season = await addSeason(`E2E-Aug-${RUN}`, '2099-08-01', '2099-08-31');
  expect(season.error).toBeNull();
  const row = { company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: season.data!.id };

  const ok = await db.from('vehicle_rates').insert({ ...row, price: 123.45 }).select('price').single();
  expect(ok.error).toBeNull();
  expect(Number(ok.data!.price)).toBe(123.45);

  const duplicate = await db.from('vehicle_rates').insert({ ...row, price: 1 });
  expect(duplicate.error?.code).toBe('23505');

  const negative = await db.from('vehicle_rates').update({ price: -5 }).eq('season_id', season.data!.id).select('id');
  expect(negative.error?.code).toBe('23514');
});

test('anonymous visitors cannot read or write prices', async () => {
  for (const table of ['rate_seasons', 'vehicle_rates']) {
    const read = await anon.from(table).select('id').limit(1);
    expect(read.error, `${table} read`).not.toBeNull();
    expect(`${read.error?.code} ${read.error?.message}`).toMatch(/42501|permission denied/i);
  }
  const write = await anon
    .from('rate_seasons')
    .insert({ company_id: DEMO_COMPANY_ID, name: `E2E-Anon-${RUN}`, start_date: '2099-10-01', end_date: '2099-10-02' });
  expect(write.error).not.toBeNull();
});

test('staff cannot write prices for another company or a foreign vehicle', async () => {
  const otherCompany = await db
    .from('rate_seasons')
    .insert({ company_id: crypto.randomUUID(), name: `E2E-Other-${RUN}`, start_date: '2099-11-01', end_date: '2099-11-02' });
  expect(otherCompany.error).not.toBeNull();

  const foreignVehicle = await db
    .from('vehicle_rates')
    .insert({ company_id: DEMO_COMPANY_ID, vehicle_id: crypto.randomUUID(), price: 10 });
  expect(foreignVehicle.error).not.toBeNull();

  const others = await db.from('rate_seasons').select('id').neq('company_id', DEMO_COMPANY_ID);
  expect(others.error).toBeNull();
  expect(others.data ?? []).toHaveLength(0);
});

test('pricing page: add a season and a season price, both survive a reload', async ({ page }) => {
  const name = `E2E-UI-${RUN}`;
  await page.goto(`/${LOCALE}/staff/pricing`);
  await expect(page.getByTestId('season-form')).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

  await page.locator('#season_name').fill(name);
  await page.locator('#season_start').fill('2098-06-01');
  await page.locator('#season_end').fill('2098-06-30');
  await page.getByTestId('save-season').click();
  await expect(page.getByTestId('season-msg')).toHaveText('Saved');

  const { data: season } = await db.from('rate_seasons').select('id, min_nights').eq('company_id', DEMO_COMPANY_ID).eq('name', name).single();
  expect(season?.min_nights).toBeNull(); // item 25: no season-wide minimum
  await expect(page.getByTestId(`season-row-${season!.id}`)).toContainText(name);

  // Prices live on their own tab; the new season is a column there.
  await page.getByTestId('pricing-tab-prices').click();
  const priceInput = page.getByTestId(`season-price-${vehicleId}-${season!.id}`);
  await priceInput.fill('99.5');
  // Item 25: the minimum stay for this van in this season, typed in the company's unit.
  const { data: st } = await db.from('company_settings').select('booking_price_unit').eq('id', DEMO_COMPANY_ID).single();
  const perDay = st?.booking_price_unit === 'day';
  await page.getByTestId(`season-min-${vehicleId}-${season!.id}`).fill('4');
  await page.getByTestId('save-prices').click();
  await expect(page.getByTestId('prices-msg')).toHaveText('Saved');

  await page.reload();
  await expect(page.getByTestId(`season-price-${vehicleId}-${season!.id}`)).toHaveValue('99.5', { timeout: 60_000 });

  await expect(page.getByTestId(`season-min-${vehicleId}-${season!.id}`)).toHaveValue('4');
  const { data: rate } = await db.from('vehicle_rates').select('price, min_nights').eq('vehicle_id', vehicleId).eq('season_id', season!.id).single();
  expect(Number(rate?.price)).toBe(99.5);
  // Stored in nights: 4 days = 3 nights (the widget shows nights + 1 again).
  expect(rate?.min_nights).toBe(perDay ? 3 : 4);
});

test('a minimum without a price is refused with the van and season named', async ({ page }) => {
  const { data: season } = await db.from('rate_seasons').select('id, name').eq('company_id', DEMO_COMPANY_ID).eq('name', `E2E-UI-${RUN}`).single();
  test.skip(!season, 'season from the previous test missing');
  await page.goto(`/${LOCALE}/staff/pricing#prices`);
  const price = page.getByTestId(`season-price-${vehicleId}-${season!.id}`);
  await expect(price).toBeVisible({ timeout: 60_000 });
  await price.fill('');
  await page.getByTestId(`season-min-${vehicleId}-${season!.id}`).fill('5');
  await page.getByTestId('save-prices').click();
  await expect(page.getByTestId('prices-msg')).toContainText(season!.name);
  await expect(price).toBeFocused();
  const { data: rate } = await db.from('vehicle_rates').select('price').eq('vehicle_id', vehicleId).eq('season_id', season!.id).single();
  expect(Number(rate?.price)).toBe(99.5); // nothing saved
});
