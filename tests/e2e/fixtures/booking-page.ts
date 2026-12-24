import { expect, type Page } from '@playwright/test';

// Staff booking page helpers.

/**
 * Opens the folded "Reminders, payment & internal notes" part of the booking page.
 * A click that lands before the page is ready does nothing (seen on the WebKit runner),
 * so click again until the fold says it is open.
 */
export async function openBookingMore(page: Page) {
  const toggle = page.getByTestId('booking-more-toggle');
  await expect(async () => {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click({ timeout: 10_000 });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
}
