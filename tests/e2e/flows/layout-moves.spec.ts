import { test, expect } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';

// Morning list 2026-12-17 (Kevin approved): Company Settings → Rental rules and Pricing → Rules link
// to each other, and the booking page groups its cards under "Money" and "From the guest" (a group
// whose cards are all empty shows no heading). Read-only. Demo companies only.

const LOCALE = 'en';

test.beforeAll(async () => {
  await demoStaffClient(); // aborts unless the user is in a demo company
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('Rental rules and Pricing → Rules point to each other', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#tab-rules`);
  await expect(page.getByTestId('company-tab-rules')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  const toPricing = page.getByTestId('see-also-pricing-rules');
  await expect(toPricing).toBeVisible();
  await toPricing.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/pricing#rules$`), { timeout: 30_000 });
  await expect(page.getByTestId('pricing-tab-rules')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  const toRental = page.getByTestId('see-also-rental-rules');
  await expect(toRental).toBeVisible();
  await toRental.getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/company#tab-rules$`), { timeout: 30_000 });
  await expect(page.getByTestId('company-tab-rules')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('pickup-return')).toBeVisible();
});

test('booking page: price and payments under "Money"; a heading only over a group with cards', async ({ page }) => {
  const { client: db } = await demoStaffClient();
  const { data: rows } = await db.from('bookings').select('id, booking_number').eq('company_id', DEMO_COMPANY_ID)
    .neq('status', 'cancelled').order('pickup_at', { ascending: false }).limit(20);
  const b = (rows ?? []).find((r) => !String(r.booking_number).startsWith(E2E_BOOKING_PREFIX));
  test.skip(!b, 'the demo company has no bookings');
  await page.goto(`/${LOCALE}/staff/bookings/${b!.id}`);
  const money = page.getByTestId('booking-group-money');
  await expect(money).toBeVisible({ timeout: 60_000 });
  await expect(money.getByRole('heading', { name: 'Money' })).toBeVisible();
  await expect(money.getByTestId('booking-agreed-price')).toBeVisible({ timeout: 30_000 });
  // Each group either shows its heading over at least one card, or isn't shown at all.
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  for (const id of ['booking-group-sites', 'booking-group-money', 'booking-group-guest']) {
    const state = await page.getByTestId(id).evaluate((el) => ({
      shown: getComputedStyle(el).display !== 'none',
      cards: [...el.children].filter((c) => !c.classList.contains('booking-group-title')).length,
    }));
    expect(state.shown, id).toBe(state.cards > 0);
  }
  // Nothing sideways on the phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});
