import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Sticky booking bar + computer hover (polish 2026-12-26). When the booking heading scrolls away,
// a slim bar keeps the booking number, guest name and status at the top; tapping it goes back up.
// On computers (mouse), list rows and buttons answer a hover. Demo companies only; the throwaway
// booking is deleted afterwards.

const LOCALE = 'en';

let db: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function openBooking(page: Page) {
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  await expect(page.getByTestId('booking-actions')).toBeVisible({ timeout: 60_000 });
  // Let the late cards render so the page is at its full length.
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => { /* long polling */ });
}

test('the booking bar appears when the heading scrolls away, stays clear of the nav, and taps back to the top', async ({ page }) => {
  await openBooking(page);
  const bar = page.getByTestId('booking-sticky-header');

  // At the top: the normal heading is on screen, the bar is hidden.
  await expect(bar).toHaveAttribute('data-visible', 'false');
  await expect(page.getByRole('heading', { level: 1, name: tb!.bookingNumber })).toBeInViewport();

  // Scroll to the bottom: the bar shows the booking number.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(bar).toHaveAttribute('data-visible', 'true', { timeout: 10_000 });
  await expect(bar).toBeVisible();
  await expect(page.getByTestId('booking-sticky-number')).toHaveText(tb!.bookingNumber);

  // Small (one line, ~44 px + iPhone inset), at the top, and not over any staff nav on screen.
  const barBox = (await bar.boundingBox())!;
  expect(barBox.y).toBeLessThanOrEqual(1);
  expect(barBox.height).toBeLessThanOrEqual(100);
  const viewport = page.viewportSize()!;
  for (const sel of ['nav.mobile-bottom-nav', 'nav.staff-top-nav', 'nav.staff-mobile-header']) {
    const nav = page.locator(sel).first();
    if (!(await nav.isVisible().catch(() => false))) continue;
    const navBox = await nav.boundingBox();
    if (!navBox || navBox.y + navBox.height <= 0 || navBox.y >= viewport.height) continue; // scrolled off screen
    expect(overlaps(barBox, navBox), `sticky bar overlaps ${sel}`).toBe(false);
  }

  // Tap it: back to the top, and it hides again.
  await bar.getByRole('button').click();
  await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 10_000 }).toBeLessThan(5);
  await expect(bar).toHaveAttribute('data-visible', 'false', { timeout: 10_000 });
  await expect(page.getByRole('heading', { level: 1, name: tb!.bookingNumber })).toBeInViewport();
});

test('computer only: hovering a booking list row or a button changes its colour', async ({ page, isMobile }) => {
  test.skip(isMobile, 'hover feedback is for mouse / trackpad only');

  const colours = (el: Element) => {
    const s = getComputedStyle(el);
    return `${s.backgroundColor}|${s.borderTopColor}|${s.filter}`;
  };

  // A booking list row (the test booking is far in the future: open its year group if it is closed).
  await page.goto(`/${LOCALE}/staff/bookings`);
  const table = page.locator('.desktop-table');
  await expect(table).toBeVisible({ timeout: 60_000 });
  const { data: b } = await db.from('bookings').select('pickup_at').eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const year = String(new Date(b!.pickup_at as string).getUTCFullYear());
  const row = table.locator('tbody tr', { has: page.locator(`a[href$="/staff/bookings/${tb!.bookingId}"]`) });
  if (!(await row.isVisible().catch(() => false))) {
    await table.locator('tbody button', { hasText: year }).first().click();
  }
  await expect(row).toBeVisible({ timeout: 30_000 });
  await page.mouse.move(0, 0);
  const before = await row.evaluate(colours);
  await row.locator('td').last().hover();
  await expect.poll(() => row.evaluate(colours), { timeout: 5_000 }).not.toBe(before);

  // A button: the secondary buttons on the booking page.
  await openBooking(page);
  const btn = page.getByTestId('booking-actions-more'); // Usability PR 4: a secondary button on the top row
  await page.mouse.move(0, 0);
  const btnBefore = await btn.evaluate(colours);
  await btn.hover();
  await expect.poll(() => btn.evaluate(colours), { timeout: 5_000 }).not.toBe(btnBefore);
});
