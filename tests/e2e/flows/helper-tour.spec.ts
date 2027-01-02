import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { tourFor, shouldAutoStart, TOURS } from '../../../lib/helper/tours';

// Page helper (migration 186, Kevin 2026-12-14): a red arrow + tip per page part; starts by itself
// on a page this person hasn't seen (helper on), "?" → "Show tips for this page" replays it even
// when off; Skip / Done mark the page seen; "Turn the helper off" is remembered (all devices).
// Uses the e2e login's own helper row, put back afterwards. Demo companies only.

const LOCALE = 'en';
let db: SupabaseClient;
let profileId = '';
let original: { enabled: boolean; seen: string[] } | null = null;

test.describe.configure({ mode: 'serial' });

const state = async () => (await db.from('staff_helper_state').select('enabled, seen').eq('profile_id', profileId).eq('company_id', DEMO_COMPANY_ID).single()).data as { enabled: boolean; seen: string[] };

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('profile_id').eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  profileId = me!.profile_id as string;
  const { data: row } = await db.from('staff_helper_state').select('enabled, seen').eq('profile_id', profileId).maybeSingle();
  original = row ? { enabled: row.enabled as boolean, seen: (row.seen as string[]) ?? [] } : null;
  const up = await db.from('staff_helper_state').upsert({ profile_id: profileId, company_id: DEMO_COMPANY_ID, enabled: true, seen: [] }, { onConflict: 'profile_id' });
  expect(up.error).toBeNull();
});

test.afterAll(async () => {
  if (!db || !profileId) return;
  // Put the row back; a person without a row before gets the helper off (like everyone already using CamperFlow).
  await db.from('staff_helper_state').update(original ?? { enabled: false, seen: [] }).eq('profile_id', profileId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('camperflow:install-dismissed', '1'); localStorage.setItem('cf:helper-e2e', '1'); } catch { /* storage blocked */ }
  });
});

const helperButton = (page: Page) => page.locator('[data-testid="helper-button"]:visible');

test('rules: one tour per page (locale ignored); starts by itself only when on and not seen', () => {
  expect(tourFor('/en/staff/company')?.id).toBe('company');
  expect(tourFor('/sk/staff/settings/terms')?.id).toBe('terms');
  // H2: the daily pages.
  expect(tourFor('/en/staff/operations')?.id).toBe('operations');
  expect(tourFor('/en/staff/bookings')?.id).toBe('bookings');
  expect(tourFor('/pl/staff/bookings/0b8c6c9e-1d2f-4e3a-9b4c-5d6e7f8a9b0c')?.id).toBe('booking');
  expect(tourFor('/en/staff/bookings/new')?.id).toBe('newBooking'); // settings audit fix 10
  expect(tourFor('/en/staff/bookings/import')).toBeNull();
  expect(tourFor('/en/staff/requests')?.id).toBe('requests');
  expect(tourFor('/en/staff/reports')?.id).toBe('reports');
  // Settings audit fix 10: the pages that had no tour.
  expect(tourFor('/en/staff/customers')?.id).toBe('customers');
  expect(tourFor('/en/staff/customers/0b8c6c9e-1d2f-4e3a-9b4c-5d6e7f8a9b0c')).toBeNull();
  expect(tourFor('/en/staff/vehicles/0b8c6c9e-1d2f-4e3a-9b4c-5d6e7f8a9b0c')?.id).toBe('vehicle');
  expect(tourFor('/en/staff/vehicles/0b8c6c9e-1d2f-4e3a-9b4c-5d6e7f8a9b0c/edit')).toBeNull();
  expect(tourFor('/en/staff/time-off')?.id).toBe('availability');
  expect(tourFor('/en/staff/availability')).toBeNull();
  expect(tourFor('/en/staff/team')?.id).toBe('team');
  expect(tourFor('/en/staff/addons')?.id).toBe('addons');
  expect(tourFor('/en/staff/settings/notifications')?.id).toBe('notifications');
  expect(tourFor('/en/staff/settings/messages')?.id).toBe('messages');
  expect(tourFor('/en/staff/settings/billing')?.id).toBe('billing');
  const company = tourFor('/de/staff/company');
  expect(shouldAutoStart({ loaded: true, enabled: true, seen: [] }, company)).toBe(true);
  expect(shouldAutoStart({ loaded: true, enabled: true, seen: ['company'] }, company)).toBe(false);
  expect(shouldAutoStart({ loaded: true, enabled: false, seen: [] }, company)).toBe(false);
  expect(shouldAutoStart({ loaded: false, enabled: true, seen: [] }, company)).toBe(false);
  expect(new Set(TOURS.map((t) => t.id)).size).toBe(TOURS.length);
});

test('every stop of every tour has a tip and "Explain more" in all 5 languages', () => {
  for (const lang of ['en', 'sk', 'cs', 'pl', 'de']) {
    const tours = JSON.parse(readFileSync(join(process.cwd(), 'messages', `${lang}.json`), 'utf8')).helper.tours as Record<string, Record<string, { tip?: string; more?: string }>>;
    for (const tour of TOURS) {
      for (const stop of tour.stops) {
        expect(tours[tour.id]?.[stop.key]?.tip, `${lang} ${tour.id}.${stop.key}.tip`).toBeTruthy();
        expect(tours[tour.id]?.[stop.key]?.more, `${lang} ${tour.id}.${stop.key}.more`).toBeTruthy();
      }
    }
  }
});

test('daily pages: Reports starts its tour by itself and walks through the reports', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/reports`);
  const helper = page.getByTestId('helper');
  await expect(helper).toHaveAttribute('data-tour', 'reports', { timeout: 60_000 });
  await expect(page.getByTestId('helper-tip')).toHaveText(/Earnings/);
  await page.getByTestId('helper-skip').click();
  await expect(helper).toHaveCount(0);
  await expect.poll(async () => (await state()).seen, { timeout: 15_000 }).toContain('reports');
  // Replayed once everything has loaded: the second stop is the new Occupancy report.
  await expect(page.getByTestId('occupancy-report')).toBeVisible({ timeout: 30_000 });
  await helperButton(page).click();
  await page.locator('[data-testid="helper-replay"]:visible').click();
  await expect(helper).toHaveAttribute('data-tour', 'reports', { timeout: 15_000 });
  await page.getByTestId('helper-next').click();
  await expect(page.getByTestId('helper-tip')).toHaveText(/Occupancy/, { timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(helper).toHaveCount(0);
});

test('starts by itself on an unseen page: arrow, ring, tip, Explain more, Next; Skip marks the page seen', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company`);
  const helper = page.getByTestId('helper');
  await expect(helper).toHaveAttribute('data-tour', 'company', { timeout: 60_000 });
  await expect(helper).toHaveAttribute('data-step', '0');
  await expect(page.getByTestId('helper-arrow')).toBeVisible();
  await expect(page.getByTestId('helper-ring')).toBeAttached();
  await expect(page.getByTestId('helper-tip')).toHaveText(/tabs/i);
  await page.getByTestId('helper-more').click();
  await expect(page.getByTestId('helper-more-text')).toBeVisible();
  await page.getByTestId('helper-next').click();
  await expect(helper).toHaveAttribute('data-step', '1');
  // The tip stays inside the screen on phones and desktop.
  const b = (await page.getByTestId('helper-bubble').boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  await page.getByTestId('helper-skip').click();
  await expect(helper).toHaveCount(0);
  await expect.poll(async () => (await state()).seen, { timeout: 15_000 }).toContain('company');

  // Seen: it doesn't start again.
  await page.reload();
  await expect(page.getByTestId('company-tabs')).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(3_000);
  await expect(page.getByTestId('helper')).toHaveCount(0);
});

test('larger text size (A+, extra large): the ring and arrow still sit on the part they point at', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('cf-text-size', '2'); } catch { /* storage blocked */ } });
  await page.goto(`/${LOCALE}/staff/reports`);
  await expect(page.locator('html')).toHaveAttribute('data-cf-text', '2');
  await expect(page.getByTestId('occupancy-report')).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1_000);
  const helper = page.getByTestId('helper');
  if (await helper.count() === 0) {
    await helperButton(page).click();
    await page.locator('[data-testid="helper-replay"]:visible').click();
  }
  await expect(helper).toHaveAttribute('data-tour', 'reports', { timeout: 15_000 });
  await page.getByTestId('helper-next').click(); // the Occupancy report
  await expect(page.getByTestId('helper-tip')).toHaveText(/Occupancy/, { timeout: 15_000 });
  await page.waitForTimeout(1_200); // scrolled into view, placed again
  const ring = (await page.getByTestId('helper-ring').boundingBox())!;
  const target = (await page.getByTestId('occupancy-report').boundingBox())!;
  // Same middle (within a few pixels) and about the same size: not shifted by the zoom.
  expect(Math.abs((ring.x + ring.width / 2) - (target.x + target.width / 2))).toBeLessThan(12);
  expect(Math.abs((ring.y + ring.height / 2) - (target.y + target.height / 2))).toBeLessThan(12);
  expect(Math.abs(ring.width - target.width)).toBeLessThan(24);
  const arrow = (await page.getByTestId('helper-arrow').boundingBox())!;
  expect(arrow.x + arrow.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  await page.keyboard.press('Escape');
  await expect(helper).toHaveCount(0);
});

test('"Turn the helper off" is remembered; ? → "Show tips for this page" still works; Esc closes; the switch turns it back on', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing`);
  await expect(page.getByTestId('helper')).toHaveAttribute('data-tour', 'pricing', { timeout: 60_000 });
  await page.getByTestId('helper-off').click();
  await expect(page.getByTestId('helper')).toHaveCount(0);
  await expect.poll(async () => (await state()).enabled, { timeout: 15_000 }).toBe(false);

  // Off: a new page doesn't start by itself.
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  await expect(page.getByTestId('terms-versions')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await page.waitForTimeout(3_000);
  await expect(page.getByTestId('helper')).toHaveCount(0);

  // ? → Show tips for this page.
  await helperButton(page).click();
  await expect(page.locator('[data-testid="helper-menu"]:visible')).toBeVisible();
  await expect(page.locator('[data-testid="helper-toggle"]:visible')).not.toBeChecked();
  await page.locator('[data-testid="helper-replay"]:visible').click();
  await expect(page.getByTestId('helper')).toHaveAttribute('data-tour', 'terms', { timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('helper')).toHaveCount(0);
  await expect.poll(async () => (await state()).seen, { timeout: 15_000 }).toContain('terms');

  // The switch turns it back on.
  await helperButton(page).click();
  await page.locator('[data-testid="helper-toggle"]:visible').check();
  await expect.poll(async () => (await state()).enabled, { timeout: 15_000 }).toBe(true);
});

test('new tours (settings audit fix 10): Team starts its tour by itself and points at the time-off rule', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/team`);
  const helper = page.getByTestId('helper');
  await expect(helper).toHaveAttribute('data-tour', 'team', { timeout: 60_000 });
  await expect(page.getByTestId('helper-tip')).toHaveText(/team member/i);
  await page.getByTestId('helper-next').click();
  await expect(page.getByTestId('helper-tip')).toHaveText(/time off/i, { timeout: 15_000 });
  await page.getByTestId('helper-skip').click();
  await expect(helper).toHaveCount(0);
  await expect.poll(async () => (await state()).seen, { timeout: 15_000 }).toContain('team');
});

test('a page without a tour says so in the ? menu', async ({ page }) => {
  // Customers got a tour in settings audit fix 10; the bookings import page still has none.
  await page.goto(`/${LOCALE}/staff/bookings/import`);
  await expect(helperButton(page)).toBeVisible({ timeout: 60_000 });
  await helperButton(page).click();
  await expect(page.locator('[data-testid="helper-replay"]:visible')).toBeDisabled();
});

test('the menu buttons say what they do: "Tips" instead of "?", "Search" instead of "/" (Kevin 2026-12-24)', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff`);
  await expect(helperButton(page)).toHaveText(/Tips/, { timeout: 60_000 });
  await expect(helperButton(page)).not.toHaveText(/\?/);
  const desktop = (page.viewportSize()?.width ?? 0) >= 768;
  if (desktop) {
    const search = page.getByTestId('settings-search-open-desktop');
    await expect(search).toContainText('Search');
    await expect(search.locator('kbd')).toHaveCount(0);
    // The "/" key still opens the search.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('/');
    await expect(page.getByTestId('settings-search-dialog')).toBeVisible({ timeout: 10_000 });
  }
  // The Tips button fits in the phone header without pushing anything off screen.
  const box = await helperButton(page).boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x + box!.width).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) + 1);
});
