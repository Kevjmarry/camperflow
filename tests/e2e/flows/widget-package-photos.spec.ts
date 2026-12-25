import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { deflateSync } from 'node:zlib';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Package photos (migration 208): a package can have one photo (extra-photos bucket), its parts show
// their extra's photo (package-only parts too, via rule_names), the widget has a "What's included?"
// panel with bigger photos, and every thumbnail enlarges on tap. With no photos nothing new shows.
// Managers add and remove the package photo on the Pricing page.
// Demo companies only. Everything is named "E2E-PKGPHOTO-…" and deleted afterwards; settings put back.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const BASE = Date.UTC(2096, 6, 1) + (Math.floor(Date.now() / 4096) % 300) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let vehicleId = '';
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
let bed = '';
let dev = '';
let pkg = '';
const charges: string[] = [];
const extras: string[] = [];
const photos: string[] = [];

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
function png(): Buffer {
  const w = 16, h = 16;
  const rows: number[] = [];
  for (let y = 0; y < h; y++) { rows.push(0); for (let x = 0; x < w; x++) rows.push(200, 120, 40, 255); }
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}
async function addPhoto(name: string): Promise<string> {
  const path = `${DEMO_COMPANY_ID}/e2e-pkgphoto-${name}-${RUN}.png`;
  expect((await db.storage.from('extra-photos').upload(path, png(), { contentType: 'image/png' })).error).toBeNull();
  photos.push(path);
  return path;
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
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  // Bed: offered on its own and in the package. Device: package-only (like Epic's Starlink).
  const b = await db.from('extras').insert({
    company_id: DEMO_COMPANY_ID, item_type: 'counted', name_i18n: { en: `E2E-PKGPHOTO-bed-${RUN}` }, on_checklist: false,
  }).select('id').single();
  expect(b.error).toBeNull();
  bed = b.data!.id as string;
  extras.push(bed);
  const c = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: bed, name_i18n: { en: `E2E-PKGPHOTO-bed-${RUN}` },
    calc: 'per_booking', amount: 20, max_quantity: 1, active: true,
  }).select('id').single();
  expect(c.error).toBeNull();
  charges.push(c.data!.id);
  const x = await db.from('extras').insert({
    company_id: DEMO_COMPANY_ID, item_type: 'counted', name_i18n: { en: `E2E-PKGPHOTO-dev-${RUN}` }, on_checklist: false,
  }).select('id').single();
  expect(x.error).toBeNull();
  dev = x.data!.id as string;
  extras.push(dev);
  const p = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'package', name_i18n: { en: `E2E-PKGPHOTO-pkg-${RUN}` }, calc: 'per_booking', amount: 149, active: true,
  }).select('id').single();
  expect(p.error).toBeNull();
  pkg = p.data!.id;
  charges.push(pkg);
  expect((await db.from('booking_package_items').insert([
    { company_id: DEMO_COMPANY_ID, package_id: pkg, catalog_extra_id: bed, quantity: 1, optional: false },
    { company_id: DEMO_COMPANY_ID, package_id: pkg, catalog_extra_id: dev, quantity: 2, optional: true },
  ])).error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  if (charges.length) {
    await db.from('booking_package_items').delete().eq('company_id', DEMO_COMPANY_ID).in('package_id', charges);
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', charges);
  }
  if (extras.length) await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', extras);
  if (photos.length) await db.storage.from('extra-photos').remove(photos);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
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

test('no photos: the package looks as before (no thumbnail, no "What\'s included?")', async ({ page }) => {
  const { data, error } = await db.rpc('get_widget_request_options', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  const opts = data as { packages: { id: string; photo_path?: string | null }[]; rule_names?: Record<string, { photo_path?: string | null }> };
  const row = opts.packages.find((x) => x.id === pkg)!;
  expect('photo_path' in row).toBe(true); // 208 applied
  expect(row.photo_path).toBeNull();
  expect(opts.rule_names?.[dev]?.photo_path ?? null).toBeNull();

  await openExtrasStep(page);
  await expect(page.getByTestId(`package-photo-${pkg}`)).toHaveCount(0);
  await expect(page.getByTestId(`package-included-${pkg}`)).toHaveCount(0);
  await expect(page.getByTestId(`extra-photo-${bed}`)).toHaveCount(0);
});

test('Extras list: prices shown; package-only parts listed greyed out "Only in …" (Kevin 2026-12-25), gone from the list once the package is picked', async ({ page }) => {
  await openExtrasStep(page);
  await expect(page.getByTestId(`extra-price-${bed}`)).toContainText('20');
  await expect(page.getByTestId(`package-price-${pkg}`)).toContainText('149');
  // The package-only part is in the Extras list, not ticked, "Only in …" until the package is picked.
  const part = page.getByTestId(`extra-pkgpart-${dev}`);
  await expect(page.getByTestId(`extra-pkgpart-row-${dev}`)).toContainText(`E2E-PKGPHOTO-dev-${RUN}`);
  await expect(part).not.toBeChecked();
  await expect(page.getByTestId(`extra-pkgpart-note-${dev}`)).toHaveText(`Only in E2E-PKGPHOTO-pkg-${RUN}`);
  await expect(part).toBeDisabled(); // greyed out: no tick without the package
  await page.getByTestId(`package-${pkg}`).check();
  // Kevin 2026-12-25: what the picked package includes is not listed again in Extras.
  await expect(page.getByTestId(`extra-pkgpart-row-${dev}`)).toHaveCount(0);
  await expect(page.getByTestId(`extra-row-${bed}`)).toHaveCount(0);
  // No package: back in the list, "Only in …".
  await page.locator('#wf-package-none').check();
  await expect(part).not.toBeChecked();
  await expect(page.getByTestId(`extra-pkgpart-note-${dev}`)).toHaveText(`Only in E2E-PKGPHOTO-pkg-${RUN}`);
});

test('a package photo must sit in the company\'s own folder', async () => {
  const bad = await db.from('booking_charges').update({ photo_path: `00000000-0000-4000-8000-000000000000/x.jpg` })
    .eq('id', pkg).eq('company_id', DEMO_COMPANY_ID);
  expect(bad.error).not.toBeNull();
});

test('with photos: package and part thumbnails, "What\'s included?" with bigger photos, tap to enlarge', async ({ page }) => {
  const pPath = await addPhoto('pkg');
  const bPath = await addPhoto('bed');
  const dPath = await addPhoto('dev');
  expect((await db.from('booking_charges').update({ photo_path: pPath }).eq('id', pkg).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await db.from('extras').update({ photo_path: bPath }).eq('id', bed).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await db.from('extras').update({ photo_path: dPath }).eq('id', dev).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  const { data } = await db.rpc('get_widget_request_options', { p_company_id: DEMO_COMPANY_ID });
  const opts = data as { packages: { id: string; photo_path?: string | null }[]; rule_names?: Record<string, { photo_path?: string | null }> };
  expect(opts.packages.find((x) => x.id === pkg)!.photo_path).toBe(pPath);
  expect(opts.rule_names?.[dev]?.photo_path).toBe(dPath); // package-only part

  await openExtrasStep(page);
  // Package thumbnail; tapping it shows the big photo and does not pick the package.
  const thumb = page.getByTestId(`package-photo-${pkg}`);
  await expect(thumb.locator('img')).toHaveAttribute('src', /extra-photos/);
  await thumb.click();
  await expect(page.getByTestId('wf-photo-large')).toHaveCount(1);
  await expect(page.getByTestId(`package-${pkg}`)).not.toBeChecked();
  await page.getByTestId('wf-photo-large').click();
  await expect(page.getByTestId('wf-photo-large')).toHaveCount(0);

  // "What's included?": bigger package photo and each part with its photo (package-only part too).
  const more = page.getByTestId(`package-included-${pkg}`);
  await expect(more).toHaveText("What's included?");
  await more.click();
  const panel = page.getByTestId(`package-panel-${pkg}`);
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId(`package-panel-photo-${pkg}`).locator('img')).toHaveAttribute('src', /extra-photos/);
  await expect(panel.getByTestId(`package-panel-part-${bed}`)).toContainText(`E2E-PKGPHOTO-bed-${RUN}`);
  await expect(panel.getByTestId(`package-panel-part-${dev}`)).toContainText(`E2E-PKGPHOTO-dev-${RUN} × 2`);
  await panel.getByTestId(`package-panel-part-photo-${dev}`).click();
  await expect(panel.getByTestId('wf-photo-large')).toBeVisible();
  await panel.getByTestId('wf-photo-large').click();
  await more.click();
  await expect(panel).toHaveCount(0);

  // Picking the package: its optional part shows a thumbnail in the choices.
  await page.getByTestId(`package-${pkg}`).check();
  await expect(page.getByTestId(`package-take-photo-${dev}`)).toBeVisible();

  // An extra's own thumbnail enlarges too, without ticking the extra.
  await page.locator('#wf-package-none').check();
  const box = page.getByTestId(`extra-qty-${bed}`);
  await expect(box).not.toBeChecked();
  await page.getByTestId(`extra-photo-${bed}`).click();
  await expect(page.getByTestId(`extra-row-${bed}`).getByTestId('wf-photo-large')).toBeVisible();
  await expect(box).not.toBeChecked();

  // Clean the paths off the rows (files are removed in afterAll).
  await db.from('booking_charges').update({ photo_path: null }).eq('id', pkg).eq('company_id', DEMO_COMPANY_ID);
  await db.from('extras').update({ photo_path: null }).eq('company_id', DEMO_COMPANY_ID).in('id', [bed, dev]);
});

test('managers add and remove a package photo on the Pricing page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId(`charge-card-${pkg}`);
  await card.getByTestId('charge-edit').click({ timeout: 60_000 });
  const box = card.getByTestId('package-photo');
  const photo = box.getByTestId('catalog-photo');
  await expect(photo).toHaveAttribute('data-has-photo', 'false');
  await photo.getByTestId('catalog-photo-file').setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: png() });
  await expect(photo).toHaveAttribute('data-has-photo', 'true', { timeout: 20_000 });
  await expect(photo.getByTestId('catalog-photo-img')).toHaveAttribute('src', /extra-photos/);
  const saved = (await db.from('booking_charges').select('photo_path').eq('id', pkg).single()).data!.photo_path as string;
  expect(saved.startsWith(`${DEMO_COMPANY_ID}/`)).toBe(true);
  photos.push(saved);
  await photo.getByTestId('catalog-photo-remove').click();
  await expect(photo).toHaveAttribute('data-has-photo', 'false', { timeout: 20_000 });
  expect((await db.from('booking_charges').select('photo_path').eq('id', pkg).single()).data!.photo_path).toBeNull();
});

test('database: deleting several seasons at once drops them from a fee; a foreign season is still refused (208)', async () => {
  const two = await db.from('rate_seasons').insert([
    { company_id: DEMO_COMPANY_ID, name: `E2E-PKGPHOTO-del-a-${RUN}`, start_date: '2099-09-01', end_date: '2099-09-10' },
    { company_id: DEMO_COMPANY_ID, name: `E2E-PKGPHOTO-del-b-${RUN}`, start_date: '2099-09-11', end_date: '2099-09-20' },
  ]).select('id');
  expect(two.error).toBeNull();
  const ids = (two.data ?? []).map((r) => r.id as string);
  const fee = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'fee', name_i18n: { en: `E2E-PKGPHOTO-fee-${RUN}` }, calc: 'per_booking', amount: 5, active: false,
    season_ids: ids,
  }).select('id').single();
  expect(fee.error).toBeNull();
  charges.push(fee.data!.id);
  // One statement deletes both seasons (what a demo reset does).
  expect((await db.from('rate_seasons').delete().eq('company_id', DEMO_COMPANY_ID).in('id', ids)).error).toBeNull();
  const after = await db.from('booking_charges').select('season_ids').eq('id', fee.data!.id).single();
  expect(after.data!.season_ids).toEqual([]);
  const foreign = await db.from('booking_charges').update({ season_ids: ['00000000-0000-4000-8000-000000000208'] })
    .eq('id', fee.data!.id).eq('company_id', DEMO_COMPANY_ID);
  expect(foreign.error).not.toBeNull();
});
