import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { sharedSpans } from '../../../lib/booking/closedDays';
import { withoutClosed } from '../../../lib/widget/availability';

// Closed season (Kevin 2026-12-25): days closed in Pricing → Season calendar → Closed are saved as a
// "Closed" block per van, as before, but they are shown as grey striped "Closed" days, not a red
// block that looks like a booking: on the staff timeline and in the widget. Still not bookable.
// Demo companies only; the test's block is deleted afterwards.

const LOCALE = 'en';
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let vehicleId = '';
let from = '';
let to = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s } = await db.from('company_settings').select('widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  const listed = (s?.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  vehicleId = ((await q).data?.[0]?.id as string) ?? '';
  if (!vehicleId) return;
  // Three days with no booking or block on this van (a day either side free too).
  const [{ data: busy }, { data: blocks }] = await Promise.all([
    db.from('bookings').select('pickup_at, return_at').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vehicleId)
      .neq('status', 'cancelled').gte('return_at', new Date().toISOString()),
    db.from('vehicle_blocks').select('start_at, end_at').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vehicleId)
      .gte('end_at', new Date().toISOString()),
  ]);
  const spans = [...(busy ?? []).map((b) => [b.pickup_at, b.return_at]), ...(blocks ?? []).map((b) => [b.start_at, b.end_at])]
    .map(([a, b]) => [String(a).slice(0, 10), String(b).slice(0, 10)]);
  for (let d = 20; d < 120 && !from; d++) {
    const a = ahead(d - 1), b = ahead(d + 4);
    if (!spans.some(([s, e]) => s <= b && e >= a)) { from = ahead(d); to = ahead(d + 3); }
  }
});

test.afterAll(async () => {
  if (!db || !from) return;
  await db.from('vehicle_blocks').delete().eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vehicleId)
    .eq('label', 'Closed').eq('start_at', new Date(`${from}T00:00:00Z`).toISOString());
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('closed days are grey "Closed" on the staff timeline and in the widget, and still not bookable', async ({ page }) => {
  test.skip(!vehicleId || !from, 'no free days on the demo van');
  await page.goto(`/${LOCALE}/staff`);
  const res = await page.request.post('/api/staff/vehicle-blocks', {
    data: { vehicleId, blockType: 'unavailable', label: 'Closed', startAt: `${from}T00:00:00Z`, endAt: `${to}T00:00:00Z` },
  });
  expect(res.ok(), await res.text()).toBe(true);

  // Staff timeline: a grey "Closed" band (not a red block) and "Closed" in the key.
  await page.goto(`/${LOCALE}/staff/operations`);
  const closed = page.getByTestId('ops-tl-closed').first();
  await expect(closed).toBeAttached({ timeout: 60_000 });
  await expect(closed).toContainText('Closed');
  expect(await closed.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('repeating-linear-gradient');
  await expect(page.getByTestId('timeline-legend-closed')).toContainText('Closed');

  // Widget month calendar (phone): the days say "Closed" and can't be tapped.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  const mid = new Date(Date.parse(`${from}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const day = page.locator(`[data-testid="widget-day"][data-date="${mid}"]`);
  for (let i = 0; i < 6 && !(await day.count()); i++) await page.getByTestId('widget-month-next').click();
  await expect(day).toHaveAttribute('data-state', 'closed');
  await expect(day).toHaveAttribute('title', 'Closed');
  await expect(page.getByTestId('legend-closed')).toContainText('Closed');
  await day.click();
  await expect(day).not.toHaveAttribute('data-selected', /.+/);
});

test('closed days with no price still show "Closed": the no-price block is cut around them', () => {
  const unpriced = [{ vehicleId: 'v', startAt: '2027-01-01T12:00:00Z', endAt: '2027-02-01T12:00:00Z' }];
  const closed = [{ vehicleId: 'v', startAt: '2027-01-14T00:00:00Z', endAt: '2027-01-17T00:00:00Z' },
    { vehicleId: 'other', startAt: '2027-01-02T00:00:00Z', endAt: '2027-01-05T00:00:00Z' }];
  expect(withoutClosed(unpriced, closed)).toEqual([
    { vehicleId: 'v', startAt: '2027-01-01T12:00:00.000Z', endAt: '2027-01-14T00:00:00.000Z' },
    { vehicleId: 'v', startAt: '2027-01-17T00:00:00.000Z', endAt: '2027-02-01T12:00:00.000Z' },
  ]);
  expect(withoutClosed(unpriced, [])).toEqual([{ vehicleId: 'v', startAt: '2027-01-01T12:00:00.000Z', endAt: '2027-02-01T12:00:00.000Z' }]);
});

test('the company\'s shared closed days: only days closed on every van count (used for new vans and the one band)', () => {
  expect(sharedSpans([[[0, 10]], [[5, 20]], [[2, 8], [9, 30]]])).toEqual([[5, 8], [9, 10]]);
  expect(sharedSpans([[[0, 10]], []])).toEqual([]);
  expect(sharedSpans([[[0, 5], [5, 9]]])).toEqual([[0, 9]]); // touching blocks join
  expect(sharedSpans([])).toEqual([]);
});

test('closed on every van: one grey "Closed" band across all vans on the staff timeline and the widget timeline', async ({ page, isMobile }) => {
  test.skip(!from, 'no free days on the demo van');
  const { data: vans } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active');
  test.skip((vans?.length ?? 0) < 2, 'needs 2+ vans');
  const start = new Date(`${from}T00:00:00Z`).toISOString(), end = new Date(`${to}T00:00:00Z`).toISOString();
  const ids: string[] = [];
  try {
    for (const v of vans!) {
      const r = await db.from('vehicle_blocks').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: v.id, source_type: 'manual',
        source_booking_id: `manual_e2e_cc_${crypto.randomUUID()}`, source_reference: null, label: 'Closed', block_type: 'unavailable',
        start_at: start, end_at: end }).select('id').single();
      expect(r.error).toBeNull();
      ids.push(r.data!.id as string);
    }
    await page.goto(`/${LOCALE}/staff/operations`);
    await expect(page.getByTestId('ops-tl-company-closed').first()).toBeAttached({ timeout: 60_000 });
    await expect(page.getByTestId('ops-tl-company-closed').first()).toContainText('Closed');
    if (!isMobile) {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
      const tl = page.getByTestId('widget-timeline');
      await expect(tl.or(page.getByTestId('widget-day').first())).toBeVisible({ timeout: 60_000 });
      if (await tl.count()) await expect(page.getByTestId('timeline-company-closed').first()).toBeAttached();
    }
  } finally {
    if (ids.length) await db.from('vehicle_blocks').delete().eq('company_id', DEMO_COMPANY_ID).in('id', ids);
  }
});
