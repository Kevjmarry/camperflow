import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { quote, type PricingData } from '../../../lib/booking/pricing';
import { oneWayFee, pairAllowed, returnSites, siteLabel, toWidgetLocations, vanAtSite } from '../../../lib/locations/locations';

// Locations (migration 194): pickup sites, one-way prices per pair, a home site per van. Pure checks
// first, then the database, a request that becomes a booking, the guest page and the staff screens.
// Demo companies only. Every site this spec adds is named "E2E-LOC …" and deleted afterwards
// (with 2 or more sites the widget asks for them, so nothing may be left behind); requests are
// "E2E-LOC-…" in 2097, and the demo settings and van home sites are put back as they were.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-LOC-${RUN}`;
const BASE = Date.UTC(2097, 0, 1) + (Date.now() % 200) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

// ── Pure checks ────────────────────────────────────────────────────────────────────────────────

test('locations helpers: vans by site, return choices, one-way fee', () => {
  expect(toWidgetLocations(null)).toBeNull();
  expect(toWidgetLocations({ locations: [{ id: 'a', name: 'A' }], pairs: [], vans: {} })).toBeNull();
  const locs = toWidgetLocations({
    locations: [
      { id: 'a', name: 'A', address: 'Street 1', map_link: null, pickup_time: null, return_time: null },
      { id: 'b', name: 'B', address: null, map_link: null, pickup_time: '10:00', return_time: null },
      { id: 'c', name: 'C', address: null, map_link: null, pickup_time: null, return_time: null },
    ],
    pairs: [{ from: 'a', to: 'b', fee: '150' }, { from: 'b', to: 'a', fee: 0 }],
    vans: { v1: 'a' },
  })!;
  expect(vanAtSite(locs, 'v1', 'a')).toBe(true);
  expect(vanAtSite(locs, 'v1', 'b')).toBe(false);
  expect(vanAtSite(locs, 'v2', 'c')).toBe(true); // no home site = every site
  expect(returnSites(locs, 'a').map((l) => l.id)).toEqual(['a', 'b']);
  expect(returnSites(locs, 'c').map((l) => l.id)).toEqual(['c']);
  expect(oneWayFee(locs, 'a', 'a')).toBe(0);
  expect(oneWayFee(locs, 'a', 'b')).toBe(150);
  expect(oneWayFee(locs, 'b', 'a')).toBe(0);
  expect(oneWayFee(locs, 'a', 'c')).toBeNull();
  expect(pairAllowed(locs, 'a', 'c')).toBe(false);
  expect(pairAllowed(locs, 'c', 'c')).toBe(true);
  expect(siteLabel({ name: 'A', address: 'Street 1' })).toBe('A, Street 1');
  expect(siteLabel(null)).toBe('');
});

test('the one-way fee is its own quote line and is never discounted', () => {
  const data: PricingData = {
    unit: 'night', currency: 'EUR', seasons: [], charges: [], overrides: [], package_items: [], today: '2027-01-10',
    rates: [{ vehicle_id: 'v', season_id: null, price: 100, min_nights: 1 }],
    discounts: [{ id: 'long', name: 'Long stay', value_type: 'percent', value: 10, min_nights: 5 }],
    oneWayFee: 150,
  };
  const q = quote(data, { vehicleId: 'v', pickupDate: '2027-04-01', returnDate: '2027-04-06', autoDiscounts: true });
  expect(q.ok).toBe(true);
  if (!q.ok) return;
  expect(q.lines.find((l) => l.kind === 'one_way')?.amount).toBe(150);
  expect(q.lines.find((l) => l.kind === 'discount')?.amount).toBe(-50); // 10 % of the 500 rental only
  expect(q.total).toBe(600);
  const none = quote({ ...data, oneWayFee: 0 }, { vehicleId: 'v', pickupDate: '2027-04-01', returnDate: '2027-04-06' });
  expect(none.ok && none.lines.some((l) => l.kind === 'one_way')).toBe(false);
});

// ── Database and screens ───────────────────────────────────────────────────────────────────────

test.describe('with the demo company', () => {
  test.describe.configure({ mode: 'serial' });

  let db: SupabaseClient;
  let anon: SupabaseClient;
  let vehicleId = '';
  let otherVehicleId = '';
  let originalHome: Record<string, string | null> = {};
  let original: Record<string, unknown> | null = null;
  let siteA = '';
  let siteB = '';
  let bookingId: string | null = null;
  let bookingNumber = '';
  let bookingToken = '';

  const cleanup = async () => {
    await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-LOC-%');
    if (bookingId) await db.from('bookings').delete().eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
    for (const [id, home] of Object.entries(originalHome)) await db.from('vehicles').update({ home_location_id: home }).eq('id', id).eq('company_id', DEMO_COMPANY_ID);
    await db.from('company_locations').delete().eq('company_id', DEMO_COMPANY_ID).like('name', 'E2E-LOC%');
  };

  test.beforeAll(async () => {
    db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
    anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    await db.from('company_locations').delete().eq('company_id', DEMO_COMPANY_ID).like('name', 'E2E-LOC%'); // a crashed run's leftovers
    const { data: s, error } = await db.from('company_settings').select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
    expect(error).toBeNull();
    original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
    const listed = (s!.widget_vehicle_ids ?? []) as string[];
    let vq = db.from('vehicles').select('id, home_location_id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(2);
    if (listed.length) vq = vq.in('id', listed);
    const { data: vans } = await vq;
    expect(vans?.length, 'demo widget needs two vehicles').toBe(2);
    vehicleId = vans![0].id as string;
    otherVehicleId = vans![1].id as string;
    originalHome = Object.fromEntries(vans!.map((v) => [v.id as string, (v.home_location_id as string | null) ?? null]));
    expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  });

  test.afterAll(async () => {
    await cleanup();
    if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  });

  test('the database checks sites and pairs; the widget gets sites only with 2 or more', async () => {
    const bad = await db.from('company_locations').insert({ company_id: DEMO_COMPANY_ID, name: 'E2E-LOC bad', map_link: 'javascript:alert(1)' });
    expect(bad.error?.code).toBe('23514');
    const a = await db.from('company_locations').insert({ company_id: DEMO_COMPANY_ID, name: 'E2E-LOC A', address: 'Alpine street 1', pickup_time: '09:30', sort_order: 0 }).select('id').single();
    expect(a.error).toBeNull();
    siteA = a.data!.id as string;
    // One site: nothing changes for guests.
    expect((await anon.rpc('get_widget_locations', { p_company_id: DEMO_COMPANY_ID })).data).toBeNull();

    const b = await db.from('company_locations').insert({ company_id: DEMO_COMPANY_ID, name: 'E2E-LOC B', address: 'Lake road 2', return_time: '17:00', sort_order: 1 }).select('id').single();
    expect(b.error).toBeNull();
    siteB = b.data!.id as string;
    const dup = await db.from('company_locations').insert({ company_id: DEMO_COMPANY_ID, name: 'e2e-loc a ' });
    expect(dup.error?.code).toBe('23505');
    const self = await db.from('company_location_fees').insert({ company_id: DEMO_COMPANY_ID, from_location_id: siteA, to_location_id: siteA, fee: 10 });
    expect(self.error?.code).toBe('23514');
    expect((await db.from('company_location_fees').insert({ company_id: DEMO_COMPANY_ID, from_location_id: siteA, to_location_id: siteB, fee: 150 })).error).toBeNull();
    expect((await db.from('vehicles').update({ home_location_id: siteA }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
    expect((await db.from('vehicles').update({ home_location_id: siteB }).eq('id', otherVehicleId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

    const w = toWidgetLocations((await anon.rpc('get_widget_locations', { p_company_id: DEMO_COMPANY_ID })).data);
    expect(w?.locations.map((l) => l.name)).toEqual(expect.arrayContaining(['E2E-LOC A', 'E2E-LOC B']));
    expect(w?.locations.find((l) => l.id === siteA)?.pickup_time).toBe('09:30');
    expect(w?.pairs.some((p) => p.from === siteA && p.to === siteB)).toBe(true);
    expect(w?.vans[vehicleId]).toBe(siteA);
    // Guests can't read the tables, and the internal helpers stay closed.
    expect((await anon.from('company_locations').select('id').limit(1)).error).not.toBeNull();
    expect((await anon.rpc('booking_locations_json', { p_booking: crypto.randomUUID() })).error).not.toBeNull();
    const none = await anon.rpc('set_request_locations', { p_request_id: crypto.randomUUID(), p_token: crypto.randomUUID(), p_pickup: siteA, p_return: siteB });
    expect(none.data).toMatchObject({ ok: false, error: 'not_found' });
  });

  test('a request keeps its sites and one-way fee, and the booking copies them with the site times', async ({ request }) => {
    // The API refuses a request without sites (before anything is saved or e-mailed).
    const form = { companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: d(10), returnDate: d(14), name: GUEST, email: `e2e+${RUN}@example.com`, phone: '+421900123456', locale: 'en', startedAt: Date.now() - 60_000 };
    const noSite = await request.post('/api/widget/request', { data: form });
    expect(noSite.status()).toBe(400);
    expect(await noSite.json()).toEqual({ error: 'location_invalid' });
    const elsewhere = await request.post('/api/widget/request', { data: { ...form, pickupLocationId: siteB, returnLocationId: siteB } });
    expect(await elsewhere.json()).toEqual({ error: 'location_invalid' }); // the van lives at A
    const notOffered = await request.post('/api/widget/request', { data: { ...form, vehicleId: otherVehicleId, pickupLocationId: siteB, returnLocationId: siteA } });
    expect(await notOffered.json()).toEqual({ error: 'location_invalid' }); // no B → A price

    const termsId = await demoTermsId(db);
    const sub = await anon.rpc('submit_booking_request', {
      p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: d(10), p_return_date: d(14),
      p_guest_name: GUEST, p_guest_email: `e2e+${RUN}@example.com`, p_locale: 'en', p_terms_document_id: termsId, p_adults: 2, p_children: 0,
    });
    expect(sub.error).toBeNull();
    const res = sub.data as { ok: boolean; id: string; token: string };
    expect(res.ok).toBe(true);
    const wrongVan = await anon.rpc('set_request_locations', { p_request_id: res.id, p_token: res.token, p_pickup: siteB, p_return: siteB });
    expect(wrongVan.data).toMatchObject({ ok: false, error: 'vehicle_elsewhere' });
    const kept = await anon.rpc('set_request_locations', { p_request_id: res.id, p_token: res.token, p_pickup: siteA, p_return: siteB });
    expect(kept.data).toMatchObject({ ok: true });
    expect(Number((kept.data as { fee: number }).fee)).toBe(150);
    const again = await anon.rpc('set_request_locations', { p_request_id: res.id, p_token: res.token, p_pickup: siteA, p_return: siteA });
    expect(again.data).toMatchObject({ ok: false }); // set once only
    const row = (await db.from('booking_requests').select('pickup_location_id, return_location_id, one_way_fee').eq('id', res.id).single()).data!;
    expect(row).toMatchObject({ pickup_location_id: siteA, return_location_id: siteB });
    expect(Number(row.one_way_fee)).toBe(150);

    const confirmed = await db.rpc('confirm_booking_request', { p_request_id: res.id, p_price: 650, p_note: null });
    expect(confirmed.error).toBeNull();
    expect(confirmed.data).toMatchObject({ ok: true });
    bookingId = (confirmed.data as { booking_id: string }).booking_id;
    const bk = (await db.from('bookings').select('booking_number, pickup_at, return_at, pickup_location_id, return_location_id, one_way_fee, guest_access_token')
      .eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID).single()).data!;
    expect(bk).toMatchObject({ pickup_location_id: siteA, return_location_id: siteB });
    expect(Number(bk.one_way_fee)).toBe(150);
    bookingNumber = bk.booking_number as string;
    bookingToken = bk.guest_access_token as string;
    const tz = ((await db.from('company_settings').select('company_timezone').eq('id', DEMO_COMPANY_ID).single()).data?.company_timezone as string) || 'UTC';
    const local = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
    expect(local(bk.pickup_at as string)).toBe('09:30'); // site A's own pickup time
    expect(local(bk.return_at as string)).toBe('17:00'); // site B's own return time

    const info = (await anon.rpc('get_guest_trip_info', { p_code: bookingNumber, p_token: bookingToken })).data as { locations?: { pickup: { name: string }; return: { name: string } } } | null;
    expect(info?.locations?.pickup.name).toBe('E2E-LOC A');
    expect(info?.locations?.return.name).toBe('E2E-LOC B');
  });

  test('guest page and booking page show the sites; staff can change them', async ({ page }) => {
    test.skip(!bookingId, 'needs the booking from the previous test');
    await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(bookingNumber)}&token=${bookingToken}`); // the cards live on the guest home
    const card = page.getByTestId('guest-locations');
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card.getByTestId('guest-site-pickup')).toContainText('Alpine street 1');
    await expect(card.getByTestId('guest-site-return')).toContainText('E2E-LOC B');

    await page.goto(`/${LOCALE}/staff/bookings/${bookingId}`);
    const box = page.getByTestId('booking-sites');
    await expect(box).toBeVisible({ timeout: 30_000 });
    await expect(box).toHaveAttribute('data-fee', '150');
    await expect(box.getByTestId('booking-sites-summary')).toContainText('E2E-LOC A → E2E-LOC B');
    // The price card, if the total includes the one-way fee, follows the change without a reload.
    const price = page.getByTestId('booking-agreed-price');
    const priceShown = await price.waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false);
    const before = priceShown ? { source: await price.getAttribute('data-source'), amount: Number(await price.getAttribute('data-amount')) } : null;
    await box.getByTestId('booking-sites-edit').click();
    await box.getByTestId('booking-sites-return').selectOption(siteA);
    await box.getByTestId('booking-sites-save').click();
    await expect(box.getByTestId('booking-sites-msg')).toBeVisible({ timeout: 15_000 });
    await expect(box).toHaveAttribute('data-return', siteA);
    await expect(box).toHaveAttribute('data-fee', '');
    if (before && (before.source === 'lines' || before.source === 'calculated')) {
      await expect.poll(async () => Number(await price.getAttribute('data-amount')), { timeout: 15_000 }).toBeCloseTo(before.amount - 150, 2);
    }
    const bk = (await db.from('bookings').select('return_location_id, one_way_fee').eq('id', bookingId!).eq('company_id', DEMO_COMPANY_ID).single()).data!;
    expect(bk.return_location_id).toBe(siteA);
    expect(bk.one_way_fee).toBeNull();
  });

  test('booking page: a note when the van lives at another site; a fixed price is offered the one-way fee', async ({ page }) => {
    test.skip(!bookingId, 'needs the booking from the earlier test');
    await page.goto(`/${LOCALE}/staff/bookings/${bookingId}`);
    const box = page.getByTestId('booking-sites');
    await expect(box).toHaveAttribute('data-return', siteA, { timeout: 30_000 });
    // The card sits in its own "Pickup & return" group above Money (settings audit fix 10).
    await expect(page.getByTestId('booking-group-sites').getByTestId('booking-sites')).toHaveCount(1);
    await expect(page.getByTestId('booking-group-money').getByTestId('booking-sites')).toHaveCount(0);
    await expect(box.getByTestId('booking-sites-van-elsewhere')).toHaveCount(0); // the van's home is A, pickup A
    await box.getByTestId('booking-sites-edit').click();
    await box.getByTestId('booking-sites-pickup').selectOption(siteB);
    await expect(box.getByTestId('booking-sites-van-elsewhere')).toContainText('E2E-LOC A');
    await box.getByTestId('booking-sites-pickup').selectOption(siteA);
    await expect(box.getByTestId('booking-sites-van-elsewhere')).toHaveCount(0);

    // A → B again: the price was confirmed on the request (650), so the 150 fee is offered, not added.
    await box.getByTestId('booking-sites-return').selectOption(siteB);
    await box.getByTestId('booking-sites-save').click();
    const offer = box.getByTestId('booking-sites-fee-offer');
    await expect(offer).toHaveAttribute('data-fee', '150', { timeout: 20_000 });
    const before = (await db.from('bookings').select('agreed_price').eq('id', bookingId!).eq('company_id', DEMO_COMPANY_ID).single()).data!;
    expect(before.agreed_price).toBeNull();
    await offer.getByTestId('booking-sites-add-fee').click();
    await expect(offer).toHaveAttribute('data-state', 'done', { timeout: 15_000 });
    const after = (await db.from('bookings').select('agreed_price, one_way_fee').eq('id', bookingId!).eq('company_id', DEMO_COMPANY_ID).single()).data!;
    expect(Number(after.agreed_price)).toBe(800);
    expect(Number(after.one_way_fee)).toBe(150);
    // The price card follows without a reload.
    await expect(page.getByTestId('booking-agreed-price')).toHaveAttribute('data-amount', '800', { timeout: 15_000 });
  });

  test('Company settings: sites and one-way prices save; the van page sets the home site', async ({ page }) => {
    await page.goto(`/${LOCALE}/staff/company#locations`);
    const sec = page.getByTestId('locations-settings');
    await expect(sec).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await expect(sec.getByTestId('location-fees')).toBeVisible();
    // Sites sit in Rental rules, right after Pickup & return (the #locations link opens that tab).
    await expect(page.getByTestId('company-tab-rules')).toHaveAttribute('aria-selected', 'true');
    expect(await page.evaluate(() => {
      const pr = document.querySelector('[data-testid="pickup-return"]');
      const loc = document.querySelector('[data-testid="locations-settings"]');
      return !!pr && !!loc && pr.closest('[data-tab]') === loc.closest('[data-tab]')
        && !!(pr.compareDocumentPosition(loc) & Node.DOCUMENT_POSITION_FOLLOWING);
    })).toBe(true);
    // Add a third site through the screen.
    await sec.getByTestId('location-add').click();
    const add = sec.getByTestId('location-new');
    await add.getByTestId('location-new-name').fill('E2E-LOC C');
    await add.getByTestId('location-new-map').fill('not a link');
    await sec.getByTestId('location-new-save').click();
    await expect(sec.getByTestId('locations-msg')).toHaveAttribute('data-ok', 'false');
    await add.getByTestId('location-new-map').fill('https://maps.example.com/c');
    await sec.getByTestId('location-new-save').click();
    await expect(sec.getByTestId('locations-msg')).toHaveAttribute('data-ok', 'true', { timeout: 15_000 });
    const c = (await db.from('company_locations').select('id').eq('company_id', DEMO_COMPANY_ID).eq('name', 'E2E-LOC C').single()).data!;
    // B → C costs 80; a bad price is refused first.
    const fee = sec.locator(`[data-testid="location-fee"][data-from="${siteB}"][data-to="${c.id}"]`).getByTestId('location-fee-input');
    await fee.fill('abc');
    await sec.getByTestId('location-fees-save').click();
    await expect(sec.getByTestId('locations-msg')).toHaveAttribute('data-ok', 'false');
    await fee.fill('80');
    await sec.getByTestId('location-fees-save').click();
    await expect(sec.getByTestId('locations-msg')).toHaveAttribute('data-ok', 'true', { timeout: 15_000 });
    const saved = (await db.from('company_location_fees').select('fee').eq('company_id', DEMO_COMPANY_ID).eq('from_location_id', siteB).eq('to_location_id', c.id).single()).data;
    expect(Number(saved?.fee)).toBe(80);

    await page.goto(`/${LOCALE}/staff/vehicles/${otherVehicleId}/edit`);
    const home = page.getByTestId('vehicle-home-site-select');
    await expect(home).toBeVisible({ timeout: 30_000 });
    await expect(home).toHaveValue(siteB);
    await home.selectOption(c.id);
    await expect(page.getByTestId('vehicle-home-site-state')).toHaveAttribute('data-state', 'saved', { timeout: 15_000 });
    const v = (await db.from('vehicles').select('home_location_id').eq('id', otherVehicleId).eq('company_id', DEMO_COMPANY_ID).single()).data;
    expect(v?.home_location_id).toBe(c.id);
  });

  test('widget: site pickers show only the vans at the pickup site', async ({ page }) => {
    await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
    const pick = page.getByTestId('widget-site-pickup');
    await expect(pick).toBeVisible({ timeout: 30_000 });
    await pick.selectOption(siteA);
    const ret = page.getByTestId('widget-site-return');
    // From A: back at A, or at B (A → B has a price); not C.
    await expect(ret.locator('option')).toHaveCount(2);
    await expect(ret.locator(`option[value="${siteB}"]`)).toHaveCount(1);
    await ret.selectOption(siteB);
    await expect(ret).toHaveValue(siteB);
    // At B only vans without a home site, or with home B, are offered: van 1 (home A) is not.
    await pick.selectOption(siteB);
    await expect(ret).toHaveValue(siteB);
    const vehicleName = (await db.from('vehicles').select('name').eq('id', vehicleId).single()).data?.name as string;
    const phoneVan = page.getByTestId('widget-phone-van');
    if (await phoneVan.count()) await expect(phoneVan.locator('option', { hasText: vehicleName })).toHaveCount(0);
    else await expect(page.getByText(vehicleName, { exact: true })).toHaveCount(0);
  });
});
