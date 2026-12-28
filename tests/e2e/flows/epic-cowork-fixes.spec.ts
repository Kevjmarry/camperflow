import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { quote, type PricingData } from '../../../lib/booking/pricing';

// Fixes from Epic's Cowork check (2026-12-17):
//  (a) the widget request form shows no price for closed (blocked) dates and won't send;
//  (e) deleting a season asks in an in-app dialog, not the browser's confirm box;
//  per-person extras show their pieces per guest; dates typed in the form show in the calendar.
// (b, the Bookingmood return date, is in bookingmood-import.spec.ts.)
// Demo companies only; the test's block and season are deleted afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const BLOCK_LABEL = `E2E closed estimate ${RUN}`;
const SEASON_NAME = `E2E dialog season ${RUN}`;

// About four months ahead: inside every booking window, clear of today's bookings.
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const CLOSED_FROM = ahead(120);
const CLOSED_TO = ahead(127); // block covers CLOSED_FROM .. CLOSED_TO (end exclusive)

let db: SupabaseClient;
let vehicleId = '';
let seededRateId = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID)
    .eq('lifecycle_status', 'active').order('name').limit(1);
  vehicleId = (data?.[0]?.id as string) ?? '';
  if (!vehicleId) return;
  // Days without a price are closed in the widget; Demo B's van may have none, so give it a test base price (removed after).
  const { data: base } = await db.from('vehicle_rates').select('id').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vehicleId).is('season_id', null).limit(1);
  if (!base?.length) {
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: null, price: 100 }).select('id').single();
    expect(r.error).toBeNull();
    seededRateId = r.data!.id as string;
  }
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('vehicle_blocks').delete().eq('company_id', DEMO_COMPANY_ID).eq('label', BLOCK_LABEL);
  await db.from('rate_seasons').delete().eq('company_id', DEMO_COMPANY_ID).eq('name', SEASON_NAME);
  if (seededRateId) await db.from('vehicle_rates').delete().eq('id', seededRateId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('widget: closed dates show "not available" instead of a price, and the request can\'t be sent', async ({ page }) => {
  test.skip(!vehicleId, 'the demo company has no active van');
  await page.goto(`/${LOCALE}/staff`);
  const res = await page.request.post('/api/staff/vehicle-blocks', {
    data: { vehicleId, blockType: 'unavailable', label: BLOCK_LABEL, startAt: `${CLOSED_FROM}T00:00:00Z`, endAt: `${CLOSED_TO}T00:00:00Z` },
  });
  expect(res.ok(), await res.text()).toBe(true);

  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(ahead(121));
  await page.locator('#wf-return').fill(ahead(125));
  await page.getByTestId('request-adults').fill('2');

  await expect(page.getByTestId('wf-dates-taken')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('widget-quote')).toHaveCount(0);
  await expect(page.getByTestId('request-submit')).toBeDisabled();

  // Free dates after the block: the price is back and the form can be sent.
  await page.locator('#wf-pickup').fill(ahead(140));
  await page.locator('#wf-return').fill(ahead(145));
  await expect(page.getByTestId('wf-dates-taken')).toHaveCount(0);
  await expect(page.getByTestId('request-submit')).toBeEnabled();
});

test('deleting a season asks in the app\'s own dialog; Cancel keeps it, OK deletes it', async ({ page }) => {
  const Y = new Date().getFullYear() + 6;
  const { data: s, error } = await db.from('rate_seasons')
    .insert({ company_id: DEMO_COMPANY_ID, name: SEASON_NAME, start_date: `${Y}-01-10`, end_date: `${Y}-01-12` })
    .select('id').single();
  expect(error).toBeNull();
  let dialogs = 0;
  page.on('dialog', (d) => { dialogs++; void d.dismiss(); }); // the browser's box must not appear

  await page.goto(`/${LOCALE}/staff/pricing#seasons`);
  const row = page.getByTestId(`season-row-${s!.id}`);
  await expect(row).toBeVisible({ timeout: 60_000 });

  await row.getByRole('button', { name: 'Delete' }).click();
  const dialog = page.getByTestId('confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(SEASON_NAME);
  await dialog.getByTestId('confirm-cancel').click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toBeVisible();

  await row.getByRole('button', { name: 'Delete' }).click();
  await page.getByTestId('confirm-dialog').getByTestId('confirm-ok').click();
  await expect(row).toHaveCount(0, { timeout: 30_000 });
  expect((await db.from('rate_seasons').select('id').eq('id', s!.id).eq('company_id', DEMO_COMPANY_ID)).data ?? []).toHaveLength(0);
  expect(dialogs).toBe(0);
});

test('a per-person extra counts its pieces per guest (bedding for 2 adults = × 2)', () => {
  const data = {
    unit: 'day' as const, currency: 'EUR', seasons: [], minStayRule: 'pickup' as const, overrides: [], package_items: [],
    rates: [{ vehicle_id: 'v', season_id: null, price: 100, min_nights: null }],
    charges: [{ id: 'bed', kind: 'extra' as const, catalog_extra_id: 'bedding', name_i18n: null, description_i18n: null, calc: 'per_booking', amount: 25, max_quantity: 1, per_person: true, active: true }],
  };
  const q = quote(data as unknown as PricingData, { vehicleId: 'v', pickupDate: '2031-04-12', returnDate: '2031-04-18', extras: { bedding: 1 }, adults: 2 });
  expect(q.ok).toBe(true);
  const line = q.ok ? q.lines.find((l) => l.kind === 'extra') : undefined;
  expect(line).toMatchObject({ quantity: 1, persons: 2, amount: 50 });
});

test('dates typed in the request form are highlighted in the calendar', async ({ page, isMobile }) => {
  test.skip(!vehicleId, 'the demo company has no active van');
  // Both days in one month (the phone calendar shows one month): the 10th and 15th, ~5 months ahead.
  const from = `${ahead(150).slice(0, 8)}10`, to = `${ahead(150).slice(0, 8)}15`;
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(from);
  await page.locator('#wf-return').fill(to);
  // One van: the month calendar on phones, the timeline on wider screens (Kevin 2026-12-23); both mark the typed days.
  if (await page.getByTestId('widget-timeline').count()) {
    const one = page.locator(`[data-testid="timeline-selection"][data-vehicle="${vehicleId}"]`);
    await expect(one).toHaveAttribute('data-from', from, { timeout: 15_000 });
    await expect(one).toHaveAttribute('data-to', to);
  } else {
    await expect(page.locator(`[data-testid="widget-day"][data-date="${from}"]`)).toHaveAttribute('data-selected', 'pickup', { timeout: 15_000 });
    await expect(page.locator(`[data-testid="widget-day"][data-date="${to}"]`)).toHaveAttribute('data-selected', 'return');
  }
  if (isMobile) return;
  // Desktop, all vans: the timeline marks the typed range (only when the company shows 2+ vans).
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  const tl = page.getByTestId('widget-timeline');
  await expect(tl.or(page.getByTestId('widget-day').first())).toBeVisible({ timeout: 60_000 });
  if ((await tl.count()) === 0) return;
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(from);
  await page.locator('#wf-return').fill(to);
  const sel = page.locator(`[data-testid="timeline-selection"][data-vehicle="${vehicleId}"]`);
  await expect(sel).toHaveAttribute('data-from', from, { timeout: 15_000 });
  await expect(sel).toHaveAttribute('data-to', to);
});
