import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { whatsappLink } from '../../../lib/customers/whatsapp';

// WhatsApp click-to-chat on Customers list and client profile. Opens the staff member's own
// WhatsApp with a ready message; CamperFlow sends nothing. One "E2E-WA-<run>" client with an
// international number (Demo B's clients have none); deleted afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

let db: SupabaseClient;
let customerId = '';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const c = await db.from('customers').insert({ company_id: DEMO_COMPANY_ID, full_name: `Wanda E2E-WA-${RUN}`, phone: '+421 905 000 222' })
    .select('id').single();
  expect(c.error).toBeNull();
  customerId = c.data!.id as string;
});

test.afterAll(async () => {
  if (customerId) await db.from('customers').delete().eq('id', customerId).eq('company_id', DEMO_COMPANY_ID);
});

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
  await expect(page.locator('input[type="text"]').first()).toBeVisible({ timeout: 60_000 });
  await page.locator('input[type="text"]').first().fill(RUN); // only this run's client
  const link = page.locator(`[data-testid="customer-whatsapp-${customerId}"]:visible`);
  await expect(link).toBeVisible({ timeout: 30_000 });
  await expect(link).toHaveAttribute('href', 'https://wa.me/421905000222');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('data-whatsapp', 'true');
  await expect(link).toHaveCSS('background-color', 'rgb(37, 211, 102)');

  await page.goto(`/${LOCALE}/staff/customers/${customerId}`);
  const button = page.getByTestId('customer-whatsapp');
  await expect(button).toBeVisible({ timeout: 60_000 });
  await expect(button).toHaveCSS('background-color', 'rgb(37, 211, 102)');
  const href = (await button.getAttribute('href'))!;
  expect(href).toMatch(/^https:\/\/wa\.me\/421905000222\?text=/);
  const text = decodeURIComponent(href.split('?text=')[1]);
  expect(text).toMatch(/^Hi Wanda, /);
  // No finished trip, so no returning-guest offer in the message.
  expect(text.includes('% off your next trip')).toBe(false);
});
