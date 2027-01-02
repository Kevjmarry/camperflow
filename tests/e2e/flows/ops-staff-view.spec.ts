import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { companyNowMs } from '../fixtures/checklist-data';
import { hasNonManager, nonManagerPage } from '../fixtures/non-manager';

// Operations for cleaners and mechanics (Kevin 2027-01-01): a short page. No To do (payments,
// invoices, deposits, contracts), no guest reminders, no Check dates (prices), no new-requests or
// office-jobs lines, and no guest names or phones anywhere; vans, times and their own jobs stay.
// Managers keep the whole page. The non-manager login exists on Alpine Demo B only (WebKit run).

const LOCALE = 'en';
const DAY = 86_400_000;

let db: SupabaseClient;
let names: string[] = [];

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // the manager login: reads the guest names to look for
  const now = await companyNowMs(db);
  const { data } = await db.from('bookings').select('customer_name')
    .eq('company_id', DEMO_COMPANY_ID).in('status', ['confirmed', 'on_rent'])
    .lt('pickup_at', new Date(now + 14 * DAY).toISOString()).gt('return_at', new Date(now - 2 * DAY).toISOString())
    .limit(50);
  names = [...new Set((data ?? []).map((b) => (b.customer_name as string | null)?.trim() ?? '').filter((n) => n.length >= 5 && /\s/.test(n)))].slice(0, 8);
});

test('manager: the whole Operations page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByTestId('ops-today')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('ops-todo')).toBeVisible();
  await expect(page.getByTestId('check-dates')).toBeVisible();
});

test('cleaners and mechanics: no money, no guest contact details, no manager tiles', async ({ browser, baseURL, page: own }) => {
  test.skip(!hasNonManager(), 'no non-manager e2e login configured (Alpine Demo B run only)');
  const { ctx, page } = await nonManagerPage(browser, baseURL!, own.viewportSize());
  try {
    await page.goto(`/${LOCALE}/staff/operations`);
    const today = page.getByTestId('ops-today');
    await expect(today).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('#ops-section-timeline')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('ops-todo')).toHaveCount(0);
    await expect(page.locator('#ops-section-reminders')).toHaveCount(0);
    await expect(page.getByTestId('check-dates')).toHaveCount(0);
    await expect(page.getByTestId('setup-checklist')).toHaveCount(0);
    await expect(today.getByTestId('ops-today-requests')).toHaveCount(0);
    await expect(today.getByTestId('ops-today-office')).toHaveCount(0);
    await expect(today.getByTestId('ops-today-need-you')).toHaveCount(0);
    await expect(today.getByTestId('ops-today-report')).toHaveCount(0);
    await expect(page.getByTestId('ops-today-whatsapp')).toHaveCount(0);
    const text = (await page.locator('body').innerText()).toLowerCase(); // staff pages have no <main>
    for (const n of names) expect(text, `guest name "${n}" on the staff Operations page`).not.toContain(n.toLowerCase());
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  } finally {
    await ctx.close();
  }
});
