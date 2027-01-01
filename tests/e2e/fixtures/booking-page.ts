import { expect, type Locator, type Page } from '@playwright/test';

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

/** Usability PR 4: opens a payment row's More (reminder, edit / more time, withdraw, QR, voucher release, refund due). */
export async function openPaymentMore(row: Locator) {
  const toggle = row.getByTestId('payment-more');
  await expect(async () => {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click({ timeout: 10_000 });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
}

/** Usability PR 4: unfolds a payment row's e-mail list ("E-mails: 2 sent ›"). */
export async function openPaymentEmails(row: Locator) {
  const toggle = row.getByTestId('payment-emails-toggle');
  await expect(async () => {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click({ timeout: 10_000 });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 3_000 });
  }).toPass({ timeout: 30_000 });
}

/**
 * Usability PR 4 (Kevin 2026-12-31): opens the booking page's "More ⋯" menu (Checklists ↓, Contract ↓,
 * Share, Cancel, the evidence downloads, revert and Delete). Clicks again until it says it is open.
 */
export async function openBookingActions(page: Page) {
  const toggle = page.getByTestId('booking-actions-more');
  await expect(async () => {
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click({ timeout: 10_000 });
    await expect(toggle).toHaveAttribute('aria-expanded', 'true', { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
}
