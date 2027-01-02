import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Usability audit PR 5 (Kevin 2026-12-31): "Check dates" on Operations and New booking (free vans
// and prices from the one calculator, one tap to book), New booking offers only free vans and has no
// Status field ("Block dates (no guest)" stays), the van page opens with "Needs attention" (report a
// problem, close dates) and folds its specs, Reports opens with "Money to do" and a row of tabs,
// the Google Ads file moved to the widget settings, gift vouchers have their own page, and offers
// get quick-pick audiences with a live "Goes to N · M skipped" line. Demo companies only; the test
// booking, problem and closed dates are removed afterwards.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = Date.now();
const PROBLEM = `E2E problem ${RUN}`;
let db: SupabaseClient;
let manager = false;
let tb: TestBooking | null = null;
let bookedVan: string | null = null;
let pickupDay = '';

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).single();
  manager = me!.role === 'admin' || me!.can_manage === true;
  tb = await createTestBooking(db).catch(() => null); // far future, 7 days, on a free van when there is one
  if (tb) {
    const { data: b } = await db.from('bookings').select('vehicle_id, pickup_at').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
    bookedVan = (b?.vehicle_id as string | null) ?? null;
    pickupDay = String(b?.pickup_at ?? '').slice(0, 10);
    if (bookedVan) { // a sold or archived van is never offered: the checks below need an active one
      const { data: v } = await db.from('vehicles').select('lifecycle_status').eq('id', bookedVan).eq('company_id', DEMO_COMPANY_ID).single();
      if (v?.lifecycle_status !== 'active') bookedVan = null;
    }
  }
});

test.afterAll(async () => {
  if (!db) return;
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('vehicle_issues').update({ resolved: true }).eq('company_id', DEMO_COMPANY_ID).eq('title', PROBLEM);
  await db.from('vehicle_issues').delete().eq('company_id', DEMO_COMPANY_ID).eq('title', PROBLEM);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

async function openCheck(page: Page, from: string, to: string) {
  const box = page.getByTestId('check-dates');
  await expect(box).toBeVisible({ timeout: 60_000 });
  await box.getByTestId('check-dates-summary').click();
  // Typed again until it sticks: dates typed before the page is ready are lost.
  await expect(async () => {
    await box.getByTestId('check-dates-from').fill(from);
    await box.getByTestId('check-dates-to').fill(to);
    await expect(box.getByTestId('check-dates-from')).toHaveValue(from);
    await expect(box.getByTestId('check-dates-count')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  return box;
}

test('Operations: Check dates lists free vans with a price; a booked van is not free; Book fills New booking', async ({ page }) => {
  test.skip(!manager, 'managers only');
  test.skip(!tb || !bookedVan, 'no demo van was free for the test booking');
  const from = addDays(pickupDay, 1);
  const to = addDays(pickupDay, 3);
  await page.goto(`/${LOCALE}/staff/operations`);
  const box = await openCheck(page, from, to);
  await expect(box.getByTestId('check-dates-count')).toContainText(/\d+ of \d+ vans free/);
  await expect(box.getByTestId(`check-dates-free-${bookedVan}`)).toHaveCount(0);
  await expect(box.getByTestId('check-dates-busy')).toBeVisible();

  const firstFree = box.locator('[data-testid^="check-dates-free-"]').first();
  test.skip(!(await firstFree.count()), 'every demo van is booked on these dates');
  await expect(firstFree.getByTestId('check-dates-price')).not.toBeEmpty();
  const vanId = (await firstFree.getAttribute('data-testid'))!.replace('check-dates-free-', '');

  // Kevin 2027-01-02: the list says what the totals hold (VAT, the fees on every booking), and each
  // priced van unfolds its costs: the lines add up to the listed price, with km, packages and extras.
  const priced = box.locator('[data-testid^="check-dates-free-"]').filter({ has: page.getByTestId('check-dates-more') }).first();
  if (await priced.count()) {
    await expect(box.getByTestId('check-dates-vat')).toContainText('VAT');
    await expect(priced.getByTestId('check-dates-lines')).toBeHidden();
    await priced.getByTestId('check-dates-more-summary').click();
    await expect(priced.getByTestId('check-dates-lines')).toContainText('Rental');
    const listed = (await priced.getByTestId('check-dates-price').innerText()).trim();
    await expect(priced.getByTestId('check-dates-total')).toContainText(listed);
    const fees = await priced.getByTestId('check-dates-lines').locator('li').count();
    if (fees > 1) await expect(box.getByTestId('check-dates-vat')).toContainText('fees added to every booking');
    // Nothing spills sideways on a phone with the costs open.
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }
  const book = firstFree.getByTestId('check-dates-book');
  await expect(book).toHaveAttribute('href', `/${LOCALE}/staff/bookings/new?vehicleId=${vanId}&date=${from}&to=${to}`);
  await book.click();
  await expect(page).toHaveURL(/\/staff\/bookings\/new\?/, { timeout: 30_000 });
  await expect(page.locator('input[name="pickup_at"]')).toHaveValue(new RegExp(`^${from}T`), { timeout: 60_000 });
  await expect(page.locator('input[name="return_at"]')).toHaveValue(new RegExp(`^${to}T`));
  await expect(page.locator('select[name="vehicle_id"]')).toHaveValue(vanId);
});

test('New booking: no Status field, "Block dates (no guest)" stays, and a van booked on the dates sits apart from the free ones', async ({ page }) => {
  test.skip(!manager, 'managers only');
  await page.goto(`/${LOCALE}/staff/bookings/new`);
  const vehicle = page.locator('select[name="vehicle_id"]');
  await expect(vehicle.locator('option').nth(1)).toBeAttached({ timeout: 60_000 });
  await expect(page.locator('#status')).toHaveCount(0);
  const block = page.getByTestId('booking-new-block');
  await expect(block).not.toBeChecked();
  await block.check();
  await expect(page.getByText('Optional for blocked bookings').first()).toBeVisible();
  await block.uncheck();

  // Check dates sits on New booking too.
  await expect(page.getByTestId('check-dates')).toBeVisible();

  test.skip(!tb || !bookedVan, 'no demo van was free for the test booking');
  await page.locator('input[name="pickup_at"]').fill(`${addDays(pickupDay, 1)}T12:00`);
  await page.locator('input[name="return_at"]').fill(`${addDays(pickupDay, 3)}T10:00`);
  // Free vans come first; the booked one is listed under "Booked on these dates".
  await expect(page.getByTestId('booking-new-booked-vans').locator(`option[value="${bookedVan}"]`)).toHaveCount(1, { timeout: 15_000 });
  await expect(vehicle.locator(`:scope > option[value="${bookedVan}"]`)).toHaveCount(0);
});

test('Van page: Needs attention first, specs folded, Report a problem lands under Problems, Close dates saves', async ({ page }) => {
  test.skip(!manager, 'managers only');
  const { data: vans } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  const vanId = vans?.[0]?.id as string | undefined;
  test.skip(!vanId, 'no active demo van');
  await page.goto(`/${LOCALE}/staff/vehicles/${vanId}`);
  const box = page.getByTestId('vehicle-attention');
  await expect(box).toBeVisible({ timeout: 60_000 });
  const specs = page.getByTestId('vehicle-specs');
  await expect(specs).not.toHaveAttribute('open', '');
  expect((await box.boundingBox())!.y).toBeLessThan((await specs.boundingBox())!.y);
  await expect(page.locator('#issues')).toContainText('Problems');

  await box.getByTestId('vehicle-report-problem').click();
  await box.getByTestId('vehicle-problem-title').fill(PROBLEM);
  await box.getByTestId('vehicle-problem-save').click();
  await expect(box.getByTestId('vehicle-attention-msg')).toHaveText('Problem saved.', { timeout: 15_000 });
  await expect(page.locator('#issues')).toContainText(PROBLEM);
  await expect(box.getByTestId('vehicle-attention-problems')).toBeVisible();

  // Close dates far ahead, then remove them again.
  const day = addDays('2097-01-01', RUN % 300);
  await box.getByTestId('vehicle-close-dates').click();
  await box.getByTestId('vehicle-close-from').fill(day);
  await box.getByTestId('vehicle-close-to').fill(addDays(day, 2));
  await box.getByTestId('vehicle-close-save').click();
  await expect(box.getByTestId('vehicle-attention-msg')).toHaveText('Dates closed.', { timeout: 15_000 });
  const { data: blocks } = await db.from('vehicle_blocks').select('id, label').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vanId!)
    .gte('start_at', `${addDays(day, -1)}T00:00:00Z`).lt('start_at', `${addDays(day, 1)}T00:00:00Z`);
  expect(blocks?.length).toBe(1);
  expect(blocks![0].label).toBe('Closed');
  const del = await page.request.delete(`/api/staff/vehicle-blocks/${blocks![0].id}`);
  expect(del.ok()).toBe(true);
});

test('Reports: Money to do first, one row of tabs; the Google Ads file moved to the widget settings', async ({ page }) => {
  test.skip(!manager, 'managers only');
  await page.goto(`/${LOCALE}/staff/reports`);
  const money = page.getByTestId('money-todo');
  await expect(money).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  const jump = page.getByTestId('reports-jump');
  await expect(jump.getByTestId('reports-jump-earnings')).toBeVisible();
  expect((await money.boundingBox())!.y).toBeLessThan((await page.getByTestId('earnings-report').boundingBox())!.y);
  await jump.getByTestId('reports-jump-occupancy').click();
  await expect(page.getByTestId('occupancy-report')).toBeInViewport({ timeout: 10_000 });
  await expect(page.getByTestId('reports-export-google')).toHaveCount(0);
});

test('Vouchers have their own page; Pricing has no Vouchers tab', async ({ page }) => {
  test.skip(!manager, 'managers only');
  await page.goto(`/${LOCALE}/staff/pricing`);
  await expect(page.getByTestId('pricing-tabs')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('pricing-tab-vouchers')).toHaveCount(0);
  await page.goto(`/${LOCALE}/staff/vouchers`);
  await expect(page.getByTestId('vouchers-page')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('vouchers-settings')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
});

test('Customers: an offer audience in one tap, with a live "Goes to N · M skipped" line', async ({ page }) => {
  test.skip(!manager, 'managers only');
  await page.goto(`/${LOCALE}/staff/customers`);
  const start = page.getByTestId('offer-start');
  await expect(start).toBeVisible({ timeout: 60_000 });
  await start.click();
  await expect(page.getByTestId('offer-presets')).toBeVisible();
  await page.getByTestId('offer-preset-everyone').click();
  const bar = page.getByTestId('offer-bar');
  await expect(bar).toBeVisible({ timeout: 15_000 });
  const count = Number(await bar.getByTestId('offer-count').getAttribute('data-count'));
  const reach = bar.getByTestId('offer-reach');
  const n = Number(await reach.getAttribute('data-n'));
  const skipped = Number(await reach.getAttribute('data-skipped'));
  expect(n + skipped).toBe(count);
  await expect(reach).toHaveText(`Goes to ${n} · ${skipped} skipped`);
  await start.click(); // cancel: nothing is sent
  await expect(bar).toHaveCount(0);
});
