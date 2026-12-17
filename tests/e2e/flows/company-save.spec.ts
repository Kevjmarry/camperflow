import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Company page: one Save for every tab (Epic setup items 2, 3, 10, 11, 12).
// - One click saves fields on several tabs and the sections inside them (ID photos here).
// - Only changed fields are written: a value saved elsewhere after the page loaded survives.
// - A wrong value on a hidden tab opens that tab and names the field (no silent block).
// - The tab is kept in the address (#tab-…), so a reload stays on it.
// - Leaving through a menu link with unsaved changes asks first.
// - The page coming back into view (token refresh) keeps the typing.
// Alpine demo companies only; every value changed here is put back afterwards.

const LOCALE = 'en';
const SAVE = (page: Page) => page.getByTestId('company-save-bar').locator('button[type="submit"]');

let db: SupabaseClient;
let original: { companies: Record<string, unknown>; settings: Record<string, unknown> };

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const [{ data: c }, { data: s }] = await Promise.all([
    db.from('companies').select('name, address, vat_id').eq('id', DEMO_COMPANY_ID).single(),
    db.from('company_settings').select('contract_pickup_place, pre_arrival_days_before_pickup, id_photo_retention_days, map_link').eq('id', DEMO_COMPANY_ID).single(),
  ]);
  original = { companies: c as Record<string, unknown>, settings: s as Record<string, unknown> };
});

test.afterAll(async () => {
  await db.from('companies').update(original.companies).eq('id', DEMO_COMPANY_ID);
  await db.from('company_settings').update(original.settings).eq('id', DEMO_COMPANY_ID);
});

async function openCompany(page: Page, hash = '') {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  await page.goto(`/${LOCALE}/staff/company${hash}`);
  await expect(page.getByTestId('company-save-bar')).toHaveAttribute('data-dirty', 'false', { timeout: 60_000 });
  await expect(page.getByTestId('id-photo-retention')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
}

test('one Save saves every tab and section, and only what changed', async ({ page }) => {
  await openCompany(page);
  const tag = Date.now().toString(36);

  // Saved elsewhere after the page loaded (document import, another device): must survive.
  const newerVat = `E2E-NEWER-${tag}`;
  await db.from('companies').update({ vat_id: newerVat }).eq('id', DEMO_COMPANY_ID);

  await page.locator('#address').fill(`E2E address ${tag}`);
  await expect(page.getByTestId('company-tab-dirty-company')).toBeVisible();

  await page.getByTestId('company-tab-rules').click();
  await page.locator('#contract_pickup_place').fill(`E2E place ${tag}`);
  const days = original.settings.id_photo_retention_days === 31 ? '32' : '31';
  await page.getByTestId('id-photo-retention-days').fill(days);
  await expect(page.getByTestId('company-tab-dirty-rules')).toBeVisible();

  await page.getByTestId('company-tab-reminders').click();
  const pre = String(((original.settings.pre_arrival_days_before_pickup as number | null) ?? 3) === 4 ? 5 : 4);
  await page.locator('#pre_arrival_days_before_pickup').fill(pre);
  await expect(page.getByTestId('company-tab-dirty-reminders')).toBeVisible();

  await SAVE(page).click();
  await expect(page.getByTestId('company-saved')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('company-save-bar')).toHaveAttribute('data-dirty', 'false');
  await expect(page.locator('[data-testid^="company-tab-dirty-"]')).toHaveCount(0);

  const [{ data: c }, { data: s }] = await Promise.all([
    db.from('companies').select('address, vat_id').eq('id', DEMO_COMPANY_ID).single(),
    db.from('company_settings').select('contract_pickup_place, pre_arrival_days_before_pickup, id_photo_retention_days').eq('id', DEMO_COMPANY_ID).single(),
  ]);
  expect(c).toMatchObject({ address: `E2E address ${tag}`, vat_id: newerVat });
  expect(s).toMatchObject({ contract_pickup_place: `E2E place ${tag}`, pre_arrival_days_before_pickup: Number(pre), id_photo_retention_days: Number(days) });
});

test('a wrong value on a hidden tab opens that tab and names the field', async ({ page }) => {
  await openCompany(page);
  await page.locator('#map_link').fill('not a link');
  await page.getByTestId('company-tab-rules').click();
  await SAVE(page).click();

  await expect(page.getByTestId('company-tab-company')).toHaveAttribute('aria-selected', 'true');
  const label = ((await page.locator('label[for="map_link"]').textContent()) ?? '').trim();
  await expect(page.getByTestId('company-error')).toContainText(label);
  await expect(page.locator('#map_link')).toBeFocused();
  const { data } = await db.from('company_settings').select('map_link').eq('id', DEMO_COMPANY_ID).single();
  expect(data?.map_link ?? null).toBe(original.settings.map_link ?? null);
});

test('the open tab is kept in the address, so a reload stays on it', async ({ page }) => {
  await openCompany(page);
  await page.getByTestId('company-tab-reminders').click();
  await expect(page).toHaveURL(/#tab-reminders$/);
  await page.reload();
  await expect(page.getByTestId('company-tab-reminders')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
});

test('leaving through a menu link with unsaved changes asks first', async ({ page }) => {
  await openCompany(page);
  await page.locator('#name').fill(`${original.companies.name} (unsaved e2e)`);
  // The leave check is set up once the page knows about the change: wait for that, not a race.
  await expect(page.getByTestId('company-save-bar')).toHaveAttribute('data-dirty', 'true');
  let browserDialogs = 0;
  page.on('dialog', (d) => { browserDialogs++; void d.dismiss(); }); // the app asks in its own dialog now
  await page.locator(`a[href="/${LOCALE}/staff"]`).first().click();
  await expect(page.getByTestId('confirm-dialog')).toContainText('unsaved');
  await page.getByTestId('confirm-cancel').click();
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);
  expect(browserDialogs).toBe(0);
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/company`));
  await expect(page.locator('#name')).toHaveValue(`${original.companies.name} (unsaved e2e)`);
});

test('coming back to the page keeps what was typed', async ({ page }) => {
  await openCompany(page);
  const typed = `${original.companies.name} (typing e2e)`;
  await page.locator('#name').fill(typed);
  // The tab is hidden and shown again: Supabase checks the session then (token refresh / SIGNED_IN).
  await page.evaluate(() => {
    const set = (v: string) => Object.defineProperty(document, 'visibilityState', { value: v, configurable: true });
    set('hidden'); document.dispatchEvent(new Event('visibilitychange'));
    set('visible'); document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
  });
  await page.waitForTimeout(3000);
  await expect(page.locator('#name')).toHaveValue(typed);
});
