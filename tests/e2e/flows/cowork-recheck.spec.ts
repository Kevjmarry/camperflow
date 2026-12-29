import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';

// Epic's Cowork re-check (2026-12-18), five fixes:
//  (a) "Send request" for dates that aren't available is grey, not the live brand colour;
//  (b) dates typed in the form move the all-vans timeline to them (and mark them once a van is chosen);
//  (c) the guest's own dates use a dark "Your dates" colour, not the brand gold that means "Booked";
//  (d) staff Booking → Extras shows the extra's note and "On request" (e.g. pets), like the widget;
//  (e) on a phone with several vans, the van picked above the calendar is the form's van.
// Nothing is sent. Demo companies only; everything created is "E2E-RECHECK-…" and deleted, settings put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const BLOCK_LABEL = `E2E-RECHECK block ${RUN}`;
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let vehicleIds: string[] = [];
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
const seededRates: string[] = [];
let extraId = '';
let chargeId = '';
let bookingId = '';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name');
  if (listed.length) q = q.in('id', listed);
  const { data: v } = await q;
  vehicleIds = (v ?? []).map((r) => r.id as string);
  expect(vehicleIds.length, 'demo widget needs a vehicle').toBeGreaterThan(0);
  // Days without a price are closed in the widget: give vans without a base price a test one (removed after).
  for (const id of vehicleIds) {
    const { data: base } = await db.from('vehicle_rates').select('id').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', id).is('season_id', null).limit(1);
    if (base?.length) continue;
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: id, season_id: null, price: 100 }).select('id').single();
    expect(r.error).toBeNull();
    seededRates.push(r.data!.id as string);
  }
  const on = await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  if (bookingId) await db.from('bookings').delete().eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (chargeId) await db.from('booking_charges').delete().eq('id', chargeId).eq('company_id', DEMO_COMPANY_ID);
  if (extraId) await db.from('extras').delete().eq('id', extraId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('vehicle_blocks').delete().eq('company_id', DEMO_COMPANY_ID).eq('label', BLOCK_LABEL);
  if (seededRates.length) await db.from('vehicle_rates').delete().eq('company_id', DEMO_COMPANY_ID).in('id', seededRates);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

const bg = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => getComputedStyle(el).backgroundColor);

async function openForm(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
}

test('(a) dates that are not available: the send button is grey and disabled', async ({ page }) => {
  const vehicleId = vehicleIds[0];
  await page.goto(`/${LOCALE}/staff`);
  const res = await page.request.post('/api/staff/vehicle-blocks', {
    data: { vehicleId, blockType: 'unavailable', label: BLOCK_LABEL, startAt: `${ahead(160)}T00:00:00Z`, endAt: `${ahead(167)}T00:00:00Z` },
  });
  expect(res.ok(), await res.text()).toBe(true);

  await openForm(page, `/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  // Free dates first: the button wears the brand colour.
  // 14 nights: long enough for any season's minimum stay (under it the button is disabled too, 198).
  await page.locator('#wf-pickup').fill(ahead(180));
  await page.locator('#wf-return').fill(ahead(194));
  await expect(page.getByTestId('request-submit')).toBeEnabled();
  const live = await bg(page, 'request-submit');
  // Closed dates: disabled and grey.
  await page.locator('#wf-pickup').fill(ahead(161));
  await page.locator('#wf-return').fill(ahead(165));
  await expect(page.getByTestId('wf-dates-taken')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('request-submit')).toBeDisabled();
  const off = await bg(page, 'request-submit');
  expect(off).not.toBe(live);
  expect(off).toBe('rgb(209, 213, 219)');
  expect(await page.getByTestId('request-submit').evaluate((el) => getComputedStyle(el).cursor)).toBe('not-allowed');
});

test('(c) the guest\'s own dates are not the "Booked" colour, and the legend says "Your dates"', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); // month calendar (phone view)
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleIds[0]}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('legend-selected')).toContainText('Your dates');
  const freeDays = () => page.getByTestId('widget-day').evaluateAll((els) => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    return els.filter((e) => (e as HTMLElement).style.cursor === 'pointer' && (e.getAttribute('data-date') ?? '') > tomorrow)
      .map((e) => e.getAttribute('data-date')!);
  });
  let free = await freeDays();
  // Late in a month (or a closed season) the shown month may have too few free days: go forward.
  for (let i = 0; i < 6 && free.length < 2; i++) {
    const next = page.getByTestId('widget-month-next');
    if (!(await next.isVisible().catch(() => false)) || await next.isDisabled()) break;
    const from = await page.getByTestId('widget-months').getAttribute('data-from');
    await next.click();
    await expect(page.getByTestId('widget-months')).not.toHaveAttribute('data-from', from ?? '');
    free = await freeDays();
  }
  expect(free.length, 'two free days in the shown months').toBeGreaterThanOrEqual(2);
  const pickup = page.locator(`[data-testid="widget-day"][data-date="${free[0]}"]`);
  await pickup.click();
  await expect(pickup).toHaveAttribute('data-selected', 'pickup');
  const picked = await pickup.evaluate((el) => getComputedStyle(el).backgroundColor);
  // The "Booked" legend swatch is the brand colour: different from the guest's dates.
  const bookedSwatch = await page.getByText('Booked', { exact: true }).first().locator('div').first()
    .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bookedSwatch).not.toBe(picked);
  // Kevin 2026-12-25: the guest's dates are green; dark slate only when the brand itself is green.
  const [r, g, b] = (bookedSwatch.match(/[\d.]+/g) ?? []).slice(0, 3).map((v) => Number(v) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  const hue = d < 0.15 ? -1 : max === r ? (60 * ((g - b) / d) + 360) % 360 : max === g ? 60 * ((b - r) / d) + 120 : 60 * ((r - g) / d) + 240;
  expect(picked).toBe(hue >= 85 && hue <= 165 ? 'rgb(15, 23, 42)' : 'rgb(21, 128, 61)');
});

test('(b) dates typed in the form move the all-vans timeline to them', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the timeline is the desktop view');
  test.skip(vehicleIds.length < 2, 'the timeline needs 2+ vans in the widget');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  const tl = page.getByTestId('widget-timeline');
  await expect(tl).toBeVisible({ timeout: 60_000 });
  const before = await tl.evaluate((el) => el.scrollLeft);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
  // No van chosen yet: the timeline still moves to the typed dates. It opens at the first free
  // day and shows 7 days back + 90 ahead (32 px a day, 2 days of lead-in), so type dates well away
  // from where it opened and expect the scroll position of the pickup day (±2 days for time zones).
  const days = before > (5 + 45) * 32 ? 15 : 75;
  const from = ahead(days), to = ahead(days + 5);
  await page.locator('#wf-pickup').fill(from);
  await page.locator('#wf-return').fill(to);
  const max = await tl.evaluate((el) => el.scrollWidth - el.clientWidth);
  // Month by month (Kevin 2026-12-25): the view starts on the 1st of the pickup day's month.
  const expected = Math.min(Math.max(0, 7 + days - (Number(from.slice(8, 10)) - 1)) * 32, max);
  await expect.poll(async () => Math.abs((await tl.evaluate((el) => el.scrollLeft)) - expected), { timeout: 15_000 }).toBeLessThanOrEqual(64);
  // Van chosen: the typed range is marked on that van's row.
  await page.locator('#wf-vehicle').selectOption(vehicleIds[1]);
  const sel = page.locator(`[data-testid="timeline-selection"][data-vehicle="${vehicleIds[1]}"]`);
  await expect(sel).toHaveAttribute('data-from', from, { timeout: 15_000 });
  await expect(sel).toHaveAttribute('data-to', to);
  // The marked range is on screen.
  const box = await sel.boundingBox();
  const tlBox = await tl.boundingBox();
  expect(box && tlBox).toBeTruthy();
  expect(box!.x).toBeGreaterThanOrEqual(tlBox!.x - 1);
  expect(box!.x).toBeLessThan(tlBox!.x + tlBox!.width);
});

test('(e) phone with several vans: the van picked above the calendar is the form\'s van', async ({ page }) => {
  test.skip(vehicleIds.length < 2, 'needs 2+ vans in the widget');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  const pick = page.getByTestId('widget-phone-van');
  await expect(pick).toBeVisible({ timeout: 60_000 });
  await pick.selectOption(vehicleIds[1]);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#wf-vehicle')).toHaveValue(vehicleIds[1]);
  await pick.selectOption(vehicleIds[0]);
  await expect(page.locator('#wf-vehicle')).toHaveValue(vehicleIds[0]);
});

test('(d) staff Booking → Extras shows the extra\'s note and "On request"', async ({ page }) => {
  const NOTE = `Only after approval ${RUN}`;
  const x = await db.from('extras').insert({
    company_id: DEMO_COMPANY_ID, item_type: 'service', name_i18n: { en: `E2E-RECHECK-pet-${RUN}` },
    description_i18n: { en: NOTE }, needs_approval: true, on_checklist: false,
  }).select('id').single();
  expect(x.error).toBeNull();
  extraId = x.data!.id as string;
  const c = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: extraId, name_i18n: { en: `E2E-RECHECK-charge-${RUN}` },
    calc: 'per_booking', amount: 10, max_quantity: 1, active: true,
  }).select('id').single();
  expect(c.error).toBeNull();
  chargeId = c.data!.id as string;
  const b = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `${E2E_BOOKING_PREFIX}RECHECK-${RUN}`, status: 'draft', vehicle_id: vehicleIds[0],
    pickup_at: `${ahead(200)}T12:00:00Z`, return_at: `${ahead(203)}T09:00:00Z`, customer_name: 'E2E-RECHECK', customer_phone: '+000000000',
  }).select('id').single();
  expect(b.error).toBeNull();
  bookingId = b.data!.id as string;

  await page.goto(`/${LOCALE}/staff/bookings/${bookingId}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId('booking-extras');
  await expect(card).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await openExtras(page, card);
  await card.getByTestId('bx-edit').locator('summary').click();
  // The editor lists only the booking's extras; others come from the picker.
  if (!(await card.getByTestId(`bx-extra-${extraId}`).isVisible())) await card.getByTestId('bx-add-extra').selectOption(extraId);
  await expect(card.getByTestId(`bx-extra-note-${extraId}`)).toHaveText(NOTE);
  await expect(card.getByTestId(`bx-extra-on-request-${extraId}`)).toBeVisible();
});

test('Locations: the first extra place saves (the current address becomes place 1)', async ({ page }) => {
  // Cowork, 2026-12-19: with no places yet, "Add place" failed ("Could not save"): the two-row insert sent
  // place 1 without `active`, which then went in as NULL. Only runs when the company has no places yet.
  const { count } = await db.from('company_locations').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID);
  test.skip((count ?? 0) > 0, 'the demo company already has places');
  const NAME = `E2E-RECHECK site ${RUN}`;
  try {
    await page.goto(`/${LOCALE}/staff/company#locations`);
    const sec = page.getByTestId('locations-settings');
    await expect(sec).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await expect(sec).toHaveAttribute('data-count', '0');
    await sec.getByTestId('location-add').click();
    const add = sec.getByTestId('location-new');
    await add.getByTestId('location-new-name').fill(NAME);
    await add.getByTestId('location-new-address').fill('Test street 1, Test city');
    await sec.getByTestId('location-new-save').click();
    await expect(sec.getByTestId('locations-msg')).toHaveAttribute('data-ok', 'true', { timeout: 15_000 });
    await expect(sec).toHaveAttribute('data-count', '2');
    const { data } = await db.from('company_locations').select('name, active, sort_order').eq('company_id', DEMO_COMPANY_ID).order('sort_order');
    expect(data?.length).toBe(2);
    expect(data!.every((r) => r.active === true)).toBe(true);
    expect(data![1].name).toBe(NAME);
  } finally {
    // Back to no places, as before.
    await db.from('company_locations').delete().eq('company_id', DEMO_COMPANY_ID);
  }
});

/** Extras & packages is closed while payments are still being taken (Kevin 2026-12-29): open it. */
async function openExtras(page: import('@playwright/test').Page, card: import('@playwright/test').Locator) {
  await expect(page.getByTestId('booking-steps')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 }).catch(() => {});
  await expect(async () => {
    if (await card.getAttribute('data-open') !== 'true') await card.getByTestId('bx-toggle').click();
    await expect(card).toHaveAttribute('data-open', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}
