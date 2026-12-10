import { test, expect, type Locator } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// WhatsApp for current renters: a button in the booking page's quick actions and a link on the
// Operations "On rent now" rows. One E2E booking, on rent around the company's (demo-aware) now,
// with an international phone number; deleted afterwards.

const LOCALE = 'en';
const PHONE = '+421 905 000 111';

let db: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data: now, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  const t = new Date(now as string).getTime();
  tb = await createTestBooking(db, { pickupAt: new Date(t - 2 * 86_400_000), returnAt: new Date(t + 3 * 86_400_000) }, 'on_rent');
  // Only the phone: the name stays "E2E Test Customer" from the fixture.
  const u = await db.from('bookings').update({ customer_phone: PHONE })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(u.error).toBeNull();
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

// Every WhatsApp link in CamperFlow is the shared WhatsAppLink: WhatsApp green (#25D366), white text.
async function expectWhatsAppGreen(link: Locator) {
  await expect(link).toHaveAttribute('data-whatsapp', 'true');
  await expect(link).toHaveCSS('background-color', 'rgb(37, 211, 102)');
  await expect(link).toHaveCSS('color', 'rgb(255, 255, 255)');
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('the booking page offers WhatsApp with the booking number', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  const wa = page.getByTestId('booking-action-whatsapp');
  await expect(wa).toBeVisible({ timeout: 60_000 });
  const href = (await wa.getAttribute('href'))!;
  expect(href).toMatch(/^https:\/\/wa\.me\/421905000111\?text=/);
  expect(decodeURIComponent(href.split('?text=')[1])).toBe(`Hi E2E, about your booking ${tb!.bookingNumber}:`);
  await expect(wa).toHaveAttribute('target', '_blank');
  await expectWhatsAppGreen(wa);
});

test('Operations "On rent now" rows link to WhatsApp', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const row = page.getByTestId(`on-rent-row-${tb!.bookingId}`);
  const showAll = page.getByTestId('on-rent-show-all');
  await expect(row.or(showAll).first()).toBeVisible({ timeout: 60_000 });
  if (!(await row.isVisible()) && (await showAll.isVisible())) await showAll.click();
  await expect(row).toBeVisible();
  const link = row.locator(`[data-testid^="on-rent-whatsapp-"]:visible`);
  await expect(link).toHaveCount(1);
  await expect(link).toHaveAttribute('href', /^https:\/\/wa\.me\/421905000111\?text=Hi%20E2E%2C/);
  await expectWhatsAppGreen(link);
});

test('guest help, pickup and return pages show the same green WhatsApp button', async ({ page }) => {
  const s = await db.from('company_settings').select('contact_whatsapp').eq('id', DEMO_COMPANY_ID).single();
  expect(s.error).toBeNull();
  test.skip(!s.data?.contact_whatsapp, 'demo company has no guest WhatsApp number');
  const b = await db.from('bookings').select('guest_access_token').eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(b.error).toBeNull();
  const q = `code=${encodeURIComponent(tb!.bookingNumber)}&token=${b.data!.guest_access_token}`;
  for (const path of ['help', 'pickup', 'return']) {
    await page.goto(`/${LOCALE}/guest/${path}?${q}`);
    const wa = page.locator('[data-testid="guest-whatsapp"]:visible').first();
    await expect(wa, path).toBeVisible({ timeout: 60_000 });
    await expect(wa).toHaveAttribute('href', /^https:\/\/wa\.me\/\d{8,15}$/);
    await expectWhatsAppGreen(wa);
  }
});
