import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Kevin's list, PR A (2026-12-08):
// #5 Requests (and Pricing) use the same page width as the other staff pages.
// #2 Operations reminders offer WhatsApp to the booking's customer with the message pre-filled.
// #9 Terms page shows the current version per language; older ones are folded away.

const LOCALE = 'en';
const PHONE = '+421 905 000 333';

let db: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('Requests is as wide as Customers', async ({ page }) => {
  const width = async (path: string) => {
    await page.goto(`/${LOCALE}/staff/${path}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    const box = await page.locator('.page-container-inner').first().boundingBox();
    return box?.width ?? 0;
  };
  const vw = page.viewportSize()!.width;
  const requests = await width('requests');
  const customers = await width('customers');
  // Both containers fill the same width (1400px max, or the screen on smaller devices).
  expect(Math.abs(requests - customers)).toBeLessThan(4);
  expect(requests).toBeGreaterThan(Math.min(vw, 1400) * 0.8);
});

test('a reminder links to WhatsApp with the customer and the message', async ({ page }) => {
  // A booking with pickup tomorrow (company time) gets the pre-arrival reminder.
  const { data: now, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  const t = new Date(now as string).getTime();
  tb = await createTestBooking(db, { pickupAt: new Date(t + 26 * 3_600_000), returnAt: new Date(t + 5 * 86_400_000) });
  const u = await db.from('bookings').update({ customer_phone: PHONE, prearrival_reminder_enabled: true, prearrival_whatsapp_sent: false })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(u.error).toBeNull();

  await page.goto(`/${LOCALE}/staff/operations`);
  const wa = page.locator(`[data-testid^="reminder-whatsapp-"][href*="421905000333"], [data-testid^="nextup-whatsapp-"][href*="421905000333"]`).first();
  await expect(wa).toBeAttached({ timeout: 60_000 });
  const href = (await wa.getAttribute('href'))!;
  expect(href).toMatch(/^https:\/\/wa\.me\/421905000333\?text=/);
  expect(decodeURIComponent(href.split('?text=')[1]).length).toBeGreaterThan(10);
  await expect(wa).toHaveAttribute('target', '_blank');
});

test('terms page shows the current version and folds older ones', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  await expect(page.getByTestId('terms-versions')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  const { data: docs } = await db.from('legal_documents').select('version, retired_at')
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'terms').eq('locale', 'en');
  const current = (docs ?? []).find((d) => !d.retired_at);
  const older = (docs ?? []).filter((d) => d.retired_at);
  test.skip(!current, 'demo company has no English terms');
  await expect(page.getByTestId(`terms-row-en-${current!.version}`)).toBeVisible();
  if (older.length) {
    const fold = page.getByTestId('terms-older-en');
    await expect(fold).toContainText(`(${older.length})`);
    await expect(page.getByTestId(`terms-row-en-${older[0].version}`)).toBeHidden();
    await fold.locator('summary').click();
    await expect(page.getByTestId(`terms-row-en-${older[0].version}`)).toBeVisible();
  }
});
