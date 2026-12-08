import { test, expect } from '@playwright/test';
import { whatsappLink } from '../../../lib/customers/whatsapp';

// WhatsApp click-to-chat on Customers list and client profile. Opens the staff member's own
// WhatsApp with a ready message; CamperFlow sends nothing. Read-only.

const LOCALE = 'en';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('link builder needs a country code and never guesses one', () => {
  expect(whatsappLink('+421 905 123 456')).toBe('https://wa.me/421905123456');
  expect(whatsappLink('00421905123456')).toBe('https://wa.me/421905123456');
  expect(whatsappLink('+49 (170) 123-4567', 'Hi Anna & co')).toBe('https://wa.me/491701234567?text=Hi%20Anna%20%26%20co');
  expect(whatsappLink('0905 123 456')).toBeNull();
  expect(whatsappLink('+12')).toBeNull();
  expect(whatsappLink('')).toBeNull();
  expect(whatsappLink(null)).toBeNull();
});

test('customers list and profile offer WhatsApp with a ready greeting', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers`);
  const links = page.locator('[data-testid^="customer-whatsapp-"]:visible');
  await expect(links.first()).toBeVisible({ timeout: 60_000 });
  await expect(links.first()).toHaveAttribute('href', /^https:\/\/wa\.me\/\d{8,15}$/);
  await expect(links.first()).toHaveAttribute('target', '_blank');

  const id = (await links.first().getAttribute('data-testid'))!.replace('customer-whatsapp-', '');
  await page.goto(`/${LOCALE}/staff/customers/${id}`);
  const button = page.getByTestId('customer-whatsapp');
  await expect(button).toBeVisible({ timeout: 60_000 });
  const href = (await button.getAttribute('href'))!;
  expect(href).toMatch(/^https:\/\/wa\.me\/\d{8,15}\?text=/);
  const text = decodeURIComponent(href.split('?text=')[1]);
  expect(text).toMatch(/^Hi /);
  // The offer sentence appears exactly when the profile shows an open returning-guest discount.
  const state = await page.getByTestId('customer-discount').getAttribute('data-state');
  expect(text.includes('% off your next trip')).toBe(state === 'active');
});
