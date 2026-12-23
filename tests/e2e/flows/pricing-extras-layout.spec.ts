import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Extras & fees redesign (Kevin 2026-12-14, no DB change): the tab is grouped by when something is
// charged (1 every booking, 2 included free, 3 guests can add, 4 packages, 5 deposit and km); fees and
// extras are one line until Edit; an extra's name and price are one form with one Save; the cap
// ("max per booking") sits next to the price instead of under "More options".
// Demo company only; everything this spec creates is named "E2E-XL-…" and deleted afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const name = (what: string) => `E2E-XL-${what}-${RUN}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let feeId = '';

const extraByName = async (n: string) => {
  const { data } = await db.from('extras').select('id, name_i18n').eq('company_id', DEMO_COMPANY_ID);
  return (data ?? []).find((x) => Object.values((x.name_i18n ?? {}) as Record<string, string>).includes(n))?.id ?? '';
};
const priceOf = async (extraId: string) =>
  (await db.from('booking_charges').select('calc, amount, max_amount, per_person, active')
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'extra').eq('catalog_extra_id', extraId).maybeSingle()).data;

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in the demo company
  db = staff.client;
  const fee = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'fee', name_i18n: { en: name('Fee') }, calc: 'per_unit', amount: 10, max_amount: 70, active: true,
  }).select('id').single();
  expect(fee.error).toBeNull();
  feeId = fee.data!.id;
});

test.afterAll(async () => {
  const { data } = await db.from('extras').select('id, name_i18n').eq('company_id', DEMO_COMPANY_ID);
  const ids = (data ?? []).filter((x) => Object.values((x.name_i18n ?? {}) as Record<string, string>).some((v) => v?.includes(`E2E-XL-`) && v.includes(RUN))).map((x) => x.id);
  if (ids.length) {
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('catalog_extra_id', ids);
    await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', ids);
  }
  if (feeId) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).eq('id', feeId);
});

test.beforeEach(async ({ page }) => {
  // The "install the app" banner and the Vercel toolbar can cover buttons near the bottom.
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  await expect(page.getByTestId('extras-order')).toBeVisible({ timeout: 60_000 });
});

test('a fee is one line with its price and cap; Edit shows the cap next to the price, the rest under Advanced', async ({ page }) => {
  const card = page.getByTestId(`charge-card-${feeId}`);
  await expect(card).toHaveAttribute('data-open', 'false', { timeout: 30_000 });
  await expect(card).toContainText(name('Fee'));
  await expect(card.getByTestId('charge-summary')).toContainText(/10\.00 per (day|night)/);
  await expect(card.getByTestId('charge-summary')).toContainText(/max .*70\.00 per booking/);

  await card.getByTestId('charge-edit').click();
  await expect(card).toHaveAttribute('data-open', 'true');
  await expect(card.getByTestId('charge-max')).toBeVisible();
  await expect(card.getByTestId('charge-max')).toHaveValue('70');
  await expect(card.getByTestId('charge-per-person')).toBeVisible();
  await expect(card.getByTestId('charge-vat')).toBeHidden();
  await card.getByTestId('charge-more').locator('summary').first().click();
  await expect(card.getByTestId('charge-vat')).toBeVisible();
  await expect(card.getByTestId('charge-contract-code')).toBeVisible();
  await card.getByTestId('charge-close').click();
  await expect(card).toHaveAttribute('data-open', 'false');
});

test('an included item: name and "Free" in one form, one Save; it lands in box 2 as a closed line', async ({ page }) => {
  const box = page.getByTestId('extras-box-free');
  await box.getByTestId('catalog-add-free').click();
  const card = box.getByTestId('catalog-extra-new');
  await card.getByTestId('catalog-name').fill(name('Rack'));
  await expect(card.getByTestId('charge-calc')).toHaveValue('free');
  await expect(card.getByTestId('charge-offer')).toBeChecked();
  await card.getByTestId('catalog-save').click();

  let id = '';
  await expect.poll(async () => (id = await extraByName(name('Rack'))), { timeout: 20_000 }).not.toBe('');
  await expect.poll(async () => priceOf(id), { timeout: 15_000 }).toMatchObject({ calc: 'free', active: true });

  const saved = page.getByTestId('extras-box-free').locator(`[data-extra-id="${id}"]`);
  await expect(saved).toHaveAttribute('data-open', 'false', { timeout: 20_000 });
  await expect(saved.getByTestId('extra-summary')).toHaveText('Included free');
});

test('a paid extra: per day with a maximum per booking, set and saved in one go; it lands in box 3', async ({ page }) => {
  const box = page.getByTestId('extras-box-paid');
  await box.getByTestId('catalog-add-extra').click();
  const card = box.getByTestId('catalog-extra-new');
  await card.getByTestId('catalog-name').fill(name('Pet'));
  await card.getByTestId('charge-calc').selectOption('per_unit');
  await card.getByTestId('charge-amount').fill('10');
  await card.getByTestId('charge-max').fill('70');
  await expect(card.getByTestId('charge-offer')).toBeChecked();
  await card.getByTestId('catalog-save').click();

  let id = '';
  await expect.poll(async () => (id = await extraByName(name('Pet'))), { timeout: 20_000 }).not.toBe('');
  await expect.poll(async () => {
    const p = await priceOf(id);
    return p ? [p.calc, Number(p.amount), Number(p.max_amount), p.active] : null;
  }, { timeout: 15_000 }).toEqual(['per_unit', 10, 70, true]);

  const saved = page.getByTestId('extras-box-paid').locator(`[data-extra-id="${id}"]`);
  await expect(saved.getByTestId('extra-summary')).toContainText(/10\.00 per (day|night) · max .*70\.00 per booking/, { timeout: 20_000 });
  await expect(saved.getByTestId('catalog-saved-note')).toBeVisible();
});

test('a wrong price stops the Save before anything is stored', async ({ page }) => {
  const box = page.getByTestId('extras-box-paid');
  await box.getByTestId('catalog-add-extra').click();
  const card = box.getByTestId('catalog-extra-new');
  await card.getByTestId('catalog-name').fill(name('Bad'));
  await card.getByTestId('charge-amount').fill('5');
  await card.getByTestId('charge-max').fill('2');
  await card.getByTestId('charge-more').locator('summary').first().click();
  await card.getByTestId('charge-min').fill('4'); // minimum above the maximum
  await card.getByTestId('catalog-save').click();
  await expect(card.getByTestId('charge-msg')).toContainText('minimum');
  expect(await extraByName(name('Bad'))).toBe('');
});

test('box 5 shows the deposit from Company settings with a link there, and the kilometres', async ({ page }) => {
  const box = page.getByTestId('deposit-km');
  await expect(box).toBeVisible();
  await expect(box.getByTestId('deposit-km-deposit')).toHaveAttribute('data-loaded', 'true', { timeout: 20_000 });
  await expect(box.getByTestId('deposit-km-change')).toHaveAttribute('href', `/${LOCALE}/staff/company#deposit-settings`);
  await expect(box.getByTestId('mileage-settings')).toHaveAttribute('data-loaded', 'true', { timeout: 20_000 });
  await expect(box.getByTestId('mileage-km-per-day')).toBeVisible();
});
