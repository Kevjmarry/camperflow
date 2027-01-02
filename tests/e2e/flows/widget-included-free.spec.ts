import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { ensureBaseRates, removeRates } from '../fixtures/widget-rates';

// Widget Extras step (Kevin 2026-12-25, EpicVans check):
// 1. "Included free" items (Pricing box 2, e.g. paddleboard, coffee maker, grill) come with every
//    rental: a green "Included in every rental" list at the top of Extras, no tick box, no price.
// 2. A device left out of the chosen package shows only in the package's choices, not a second
//    time greyed out under Extras.
// 3. Needs approval: set as Free says "Free · on request"; price 0 (by arrangement) says only "price on request".
// Demo companies only. Everything is named "E2E-INCFREE-…" and deleted afterwards; settings put back.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const BASE = Date.UTC(2097, 2, 1) + (Math.floor(Date.now() / 4096) % 300) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let vehicleId = '';
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
let freeItem = '';
let onRequest = '';
let freeAsk = '';
let prep = '';
let needsDev = '';
let dev = '';
let pkg = '';
const charges: string[] = [];
const extras: string[] = [];
let seededRates: string[] = [];

async function addExtra(tag: string, more: Record<string, unknown> = {}): Promise<string> {
  const r = await db.from('extras').insert({
    company_id: DEMO_COMPANY_ID, item_type: 'counted', name_i18n: { en: `E2E-INCFREE-${tag}-${RUN}` }, on_checklist: false, ...more,
  }).select('id').single();
  expect(r.error).toBeNull();
  extras.push(r.data!.id as string);
  return r.data!.id as string;
}
async function addCharge(row: Record<string, unknown>): Promise<string> {
  const r = await db.from('booking_charges').insert({ company_id: DEMO_COMPANY_ID, active: true, ...row }).select('id').single();
  expect(r.error).toBeNull();
  charges.push(r.data!.id as string);
  return r.data!.id as string;
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data: s } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  if (listed.length) vq = vq.in('id', listed);
  vehicleId = (await vq).data![0].id as string;
  seededRates = await ensureBaseRates(db); // Demo B has no prices: no estimate without them
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  // 1. Included free (like a paddleboard): calc "free".
  freeItem = await addExtra('paddle');
  await addCharge({ kind: 'extra', catalog_extra_id: freeItem, name_i18n: { en: `E2E-INCFREE-paddle-${RUN}` }, calc: 'free', amount: 0, max_quantity: 1 });
  // 3. Needs approval, price 0 (like EpicVans' airport transfer).
  onRequest = await addExtra('airport', { needs_approval: true });
  await addCharge({ kind: 'extra', catalog_extra_id: onRequest, name_i18n: { en: `E2E-INCFREE-airport-${RUN}` }, calc: 'per_booking', amount: 0, max_quantity: 1 });
  // 5. Included free, starts ticked (like EpicVans' grill / parking, 2026-12-26): the guest may untick.
  prep = await addExtra('grill', { default_selected: true });
  await addCharge({ kind: 'extra', catalog_extra_id: prep, name_i18n: { en: `E2E-INCFREE-grill-${RUN}` }, calc: 'free', amount: 0, max_quantity: 1 });
  // 4. Set as Free but needs approval (like EpicVans' Púchov station pickup, 2026-12-26).
  freeAsk = await addExtra('station', { needs_approval: true });
  await addCharge({ kind: 'extra', catalog_extra_id: freeAsk, name_i18n: { en: `E2E-INCFREE-station-${RUN}` }, calc: 'free', amount: 0, max_quantity: 1 });
  // 2. A package-only device the guest may leave out (like Starlink).
  dev = await addExtra('dev');
  pkg = await addCharge({ kind: 'package', name_i18n: { en: `E2E-INCFREE-pkg-${RUN}` }, calc: 'per_booking', amount: 99 });
  expect((await db.from('booking_package_items').insert([
    { company_id: DEMO_COMPANY_ID, package_id: pkg, catalog_extra_id: dev, quantity: 1, optional: true },
  ])).error).toBeNull();
  // 6. An extra that needs the package-only device (like Starlink unlimited data needs Starlink).
  needsDev = await addExtra('unlim', { requires: [dev] });
  await addCharge({ kind: 'extra', catalog_extra_id: needsDev, name_i18n: { en: `E2E-INCFREE-unlim-${RUN}` }, calc: 'per_booking', amount: 50, max_quantity: 1 });
});

test.afterAll(async () => {
  if (!db) return;
  if (charges.length) {
    await db.from('booking_package_items').delete().eq('company_id', DEMO_COMPANY_ID).in('package_id', charges);
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', charges);
  }
  if (extras.length) await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', extras);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  await removeRates(db, seededRates);
});

async function openExtrasStep(page: import('@playwright/test').Page) {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(d(30));
  await page.locator('#wf-return').fill(d(37));
  await page.getByTestId('request-adults').fill('2');
  await expect(page.getByTestId(`package-${pkg}`)).toBeVisible({ timeout: 30_000 });
}

test('included-free items: "Included in every rental" with a tick mark, no tick box, no price', async ({ page }) => {
  await openExtrasStep(page);
  const box = page.getByTestId('extras-included-free');
  await expect(box).toContainText('Included in every rental');
  const row = page.getByTestId(`included-free-${freeItem}`);
  await expect(row).toContainText(`E2E-INCFREE-paddle-${RUN}`);
  await expect(row.locator('input')).toHaveCount(0); // nothing to click
  await expect(row).not.toContainText('Free');
  // Not repeated as a normal extra row.
  await expect(page.getByTestId(`extra-row-${freeItem}`)).toHaveCount(0);
  await expect(page.getByTestId(`extra-qty-${freeItem}`)).toHaveCount(0);
  // Sits at the top of Extras, above the other extras.
  const boxY = (await box.boundingBox())!.y;
  const otherY = (await page.getByTestId(`extra-row-${onRequest}`).boundingBox())!.y;
  expect(boxY).toBeLessThan(otherY);
  await page.screenshot({ path: test.info().outputPath('included-free.png'), fullPage: true });
  await test.info().attach(`included free (${test.info().project.name})`, { path: test.info().outputPath('included-free.png'), contentType: 'image/png' });
});

test('needs approval: price 0 says "price on request" only; set as Free says "Free · on request", not ticked', async ({ page }) => {
  await openExtrasStep(page);
  // Set as Free + needs approval: an extra to ask for, not in the included box, not ticked.
  const ask = page.getByTestId(`extra-row-${freeAsk}`);
  await expect(ask).toContainText(`E2E-INCFREE-station-${RUN}`);
  await expect(page.getByTestId(`extra-price-${freeAsk}`)).toHaveText(/^\s*(·\s*)?Free · on request$/); // after the name's " · "
  await expect(ask.getByTestId('extra-on-request')).toHaveCount(0); // said once, not twice
  await expect(page.getByTestId(`included-free-${freeAsk}`)).toHaveCount(0);
  await expect(page.getByTestId(`extra-qty-${freeAsk}`)).not.toBeChecked();
  // Price 0, not set as Free (airport by arrangement): no "Free".
  const row = page.getByTestId(`extra-row-${onRequest}`);
  await expect(row).toContainText(`E2E-INCFREE-airport-${RUN}`);
  await expect(row.getByTestId('extra-on-request')).toBeVisible();
  await expect(page.getByTestId(`extra-price-${onRequest}`)).toHaveCount(0);
  await expect(row).not.toContainText('Free');
  // Still a tick box the guest can choose.
  // WebKit can drop the first tap while the step settles: tap again until it sticks.
  const tick = page.getByTestId(`extra-qty-${onRequest}`);
  await expect(async () => {
    if (!(await tick.isChecked())) await tick.click();
    await expect(tick).toBeChecked({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
});

test('package-only devices: not listed without the package (Kevin 2026-12-26); left out = only in the package choices', async ({ page }) => {
  await openExtrasStep(page);
  // Without the package: not listed at all, and an extra that needs the device is hidden too.
  await expect(page.getByTestId(`extra-pkgpart-row-${dev}`)).toHaveCount(0);
  await expect(page.getByTestId(`extra-row-${needsDev}`)).toHaveCount(0);
  await page.getByTestId(`package-${pkg}`).check();
  // With the package (device taken): the extra that needs it shows.
  await expect(page.getByTestId(`extra-row-${needsDev}`)).toBeVisible();
  await expect(page.getByTestId(`extra-pkgpart-row-${dev}`)).toHaveCount(0);
  // Ticked, then the device is left out: the hidden extra is dropped from the price too (review 2026-12-26).
  await page.getByTestId(`extra-qty-${needsDev}`).check();
  await expect(page.getByTestId('widget-quote')).toContainText(`E2E-INCFREE-unlim-${RUN}`, { timeout: 30_000 });
  // Left out: still only in the package's choices.
  const take = page.getByTestId(`package-take-${dev}`);
  await expect(take).toBeChecked();
  await take.uncheck();
  await expect(take).not.toBeChecked();
  await expect(page.getByTestId(`extra-pkgpart-row-${dev}`)).toHaveCount(0);
  await expect(page.getByTestId(`extra-row-${needsDev}`)).toHaveCount(0); // device left out: hidden again
  await expect(page.getByTestId('widget-quote')).not.toContainText(`E2E-INCFREE-unlim-${RUN}`);
  // The package's tick boxes sit on the right of the name.
  const takeBox = (await take.boundingBox())!;
  const nameBox = (await page.getByTestId('package-choices').getByText(`E2E-INCFREE-dev-${RUN}`).boundingBox())!;
  expect(takeBox.x).toBeGreaterThan(nameBox.x);
  // No package: not listed.
  await page.locator('#wf-package-none').check();
  await expect(page.getByTestId(`extra-pkgpart-row-${dev}`)).toHaveCount(0);
});

test('staff Pricing: a free item that needs approval sits under "Guests can add", not "Included free"', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing`);
  await page.getByTestId('pricing-tab-extras').click({ timeout: 60_000 }); // the page opens on Seasons
  await expect(page.getByTestId('extras-box-paid').locator(`[data-extra-id="${freeAsk}"]`)).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByTestId('extras-box-free').locator(`[data-extra-id="${freeAsk}"]`)).toHaveCount(0);
  await expect(page.getByTestId('extras-box-free').locator(`[data-extra-id="${freeItem}"]`)).toHaveCount(1);
});

test('included free + starts ticked: a ticked box the guest can untick; no €0 line in the estimate', async ({ page }) => {
  await openExtrasStep(page);
  const row = page.getByTestId(`included-free-${prep}`);
  await expect(row).toHaveAttribute('data-tickable', 'true');
  const tick = page.getByTestId(`included-free-tick-${prep}`);
  await expect(tick).toBeChecked();
  // Grouped with the other start-ticked items, box on the right.
  await expect(page.getByTestId('included-free-prepare').getByTestId(`included-free-${prep}`)).toHaveCount(1);
  await expect(page.getByTestId('included-free-plain').getByTestId(`included-free-${freeItem}`)).toHaveCount(1);
  const tb = (await tick.boundingBox())!;
  const nb = (await row.getByText(`E2E-INCFREE-grill-${RUN}`).boundingBox())!;
  expect(tb.x).toBeGreaterThan(nb.x);
  // The plain included item has no box.
  await expect(page.getByTestId(`included-free-${freeItem}`)).toHaveAttribute('data-tickable', 'false');
  // Not a priced line in the estimate.
  await expect(page.getByTestId('widget-quote')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('widget-quote')).not.toContainText(`E2E-INCFREE-grill-${RUN}`);
  // WebKit sometimes drops the tap while the estimate re-renders: retry until it is off.
  await expect(async () => {
    if (await tick.isChecked()) await tick.click();
    await expect(tick).not.toBeChecked({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
  await page.getByText(`E2E-INCFREE-grill-${RUN}`).click(); // the name ticks it again
  await expect(tick).toBeChecked();
});
