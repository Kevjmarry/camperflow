import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Widget: when the guest picks a package, the extras it includes show "Included in …", ticked and
// locked, and the price summary lists them at 0 (they are not sent as separate extras, so stock is
// not counted twice). Picking "no package" gives the guest's own choices back.
// A package-only part (in the catalogue, not offered on its own; migration 201) is named in the
// package's choices and in "Includes".
// Demo companies only. Everything is named "E2E-PKGINC-…" and deleted afterwards; settings put back.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const BASE = Date.UTC(2096, 0, 1) + (Math.floor(Date.now() / 4096) % 300) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let vehicleId = '';
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
let bed = '';
let other = '';
let dev = '';
let pkg = '';
const charges: string[] = [];
const extras: string[] = [];

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data: s } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vq = vq.in('id', listed);
  vehicleId = (await vq).data![0].id as string;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  const addExtra = async (key: string, perPerson: boolean) => {
    const x = await db.from('extras').insert({
      company_id: DEMO_COMPANY_ID, item_type: 'counted', name_i18n: { en: `E2E-PKGINC-${key}-${RUN}` }, on_checklist: false,
    }).select('id').single();
    expect(x.error).toBeNull();
    extras.push(x.data!.id);
    const c = await db.from('booking_charges').insert({
      company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: x.data!.id, name_i18n: { en: `E2E-PKGINC-${key}-${RUN}` },
      calc: 'per_booking', amount: 25, max_quantity: 1, per_person: perPerson, active: true,
    }).select('id').single();
    expect(c.error).toBeNull();
    charges.push(c.data!.id);
    return x.data!.id as string;
  };
  bed = await addExtra('bed', true);   // per person, like bedding
  other = await addExtra('other', false);
  const p = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'package', name_i18n: { en: `E2E-PKGINC-pkg-${RUN}` }, calc: 'per_booking', amount: 199, active: true,
  }).select('id').single();
  expect(p.error).toBeNull();
  pkg = p.data!.id;
  charges.push(pkg);
  expect((await db.from('booking_package_items').insert({
    company_id: DEMO_COMPANY_ID, package_id: pkg, catalog_extra_id: bed, quantity: 1, per_person: true,
  })).error).toBeNull();
  // Package-only device (like Epic's Starlink): catalogue only, 10 nights/days free, then 5, guest may leave it out.
  const x = await db.from('extras').insert({
    company_id: DEMO_COMPANY_ID, item_type: 'counted', name_i18n: { en: `E2E-PKGINC-dev-${RUN}` }, on_checklist: false,
  }).select('id').single();
  expect(x.error).toBeNull();
  dev = x.data!.id as string;
  extras.push(dev);
  expect((await db.from('booking_package_items').insert({
    company_id: DEMO_COMPANY_ID, package_id: pkg, catalog_extra_id: dev, quantity: 1, included_units: 10, extension_amount: 5, optional: true,
  })).error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  if (charges.length) {
    await db.from('booking_package_items').delete().eq('company_id', DEMO_COMPANY_ID).in('package_id', charges);
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', charges);
  }
  if (extras.length) await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', extras);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('a package\'s extras show as included, ticked, locked and at 0; no package gives the choice back', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(d(40));
  await page.locator('#wf-return').fill(d(54));
  await page.getByTestId('request-adults').fill('2');

  const bedBox = page.getByTestId(`extra-qty-${bed}`);
  await expect(bedBox).not.toBeChecked();
  await expect(page.getByTestId(`extra-included-${bed}`)).toHaveCount(0);

  // The package includes bed: ticked, locked, "Included in …"; the other extra stays free to pick.
  await page.getByTestId(`package-${pkg}`).check();
  await expect(page.getByTestId(`extra-included-${bed}`)).toContainText(`Included in E2E-PKGINC-pkg-${RUN}`);
  await expect(bedBox).toBeChecked();
  await expect(bedBox).toBeDisabled();
  await expect(page.getByTestId(`extra-row-${bed}`)).toHaveAttribute('data-included', '2');
  await expect(page.getByTestId(`extra-qty-${other}`)).toBeEnabled();
  await expect(page.getByTestId(`extra-included-${other}`)).toHaveCount(0);

  // Price summary (when the van has a price for these dates): the package's parts listed under it
  // as "included" (the package-only device too), no charged bed line.
  const quote = page.getByTestId('widget-quote');
  if (await quote.isVisible({ timeout: 15_000 }).catch(() => false) && (await quote.getAttribute('data-state')) === 'ok') {
    const inc = quote.locator(`[data-testid="quote-line-included"][data-id="${bed}"]`);
    await expect(inc).toContainText(`E2E-PKGINC-bed-${RUN} × 2`);
    await expect(inc).toContainText('included');
    await expect(quote.locator(`[data-testid="quote-line-included"][data-id="${dev}"]`)).toContainText(`E2E-PKGINC-dev-${RUN}`);
    await expect(quote.getByTestId('quote-line-extra')).toHaveCount(0);
    await expect(quote.getByTestId('quote-line-package')).toHaveCount(1);
  }

  // No package: back to the guest's own (empty) choice, and the box can be ticked again.
  await page.locator('#wf-package-none').check();
  await expect(page.getByTestId(`extra-included-${bed}`)).toHaveCount(0);
  await expect(bedBox).not.toBeChecked();
  await expect(bedBox).toBeEnabled();
  await bedBox.check();
  await expect(bedBox).toBeChecked();
});

test('a package-only part is named: in the widget options, the package choices and "Includes"', async ({ page }) => {
  const { data, error } = await db.rpc('get_widget_request_options', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  expect((data as { rule_names?: Record<string, { name_i18n: { en?: string } | null }> }).rule_names?.[dev]?.name_i18n?.en).toBe(`E2E-PKGINC-dev-${RUN}`);

  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(d(40));
  await page.locator('#wf-return').fill(d(54)); // 14 nights: past the 10 included
  await page.getByTestId('request-adults').fill('2');
  await page.getByTestId(`package-${pkg}`).check();

  await expect(page.getByTestId(`package-${pkg}`).locator('xpath=ancestor::label')).toContainText(`E2E-PKGINC-dev-${RUN}`);
  const take = page.getByTestId(`package-take-${dev}`);
  await expect(take).toBeChecked();
  const choice = take.locator('xpath=ancestor::label');
  await expect(choice).toContainText(`E2E-PKGINC-dev-${RUN}`);
  await expect(choice).toContainText(/10/); // included for 10 nights/days, then more
});
