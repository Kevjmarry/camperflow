import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { deflateSync } from 'node:zlib';
import { balancedColumns } from '../../../lib/widget/balancedColumns';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Photo galleries (migration 212): up to 8 more photos with translated captions per extra and per
// package. The widget shows "See photos (n)", which opens a swipeable row right in the extras step
// (no pop-up); opening it neither picks the package nor ticks the extra. Without a gallery nothing
// new shows. The database refuses a 9th photo, another company's folder and bad captions.
// Managers add, caption, reorder and remove photos on the Pricing page.
// Demo companies only. Everything is named "E2E-GALLERY-…" and deleted afterwards; settings put back.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const BASE = Date.UTC(2097, 2, 1) + (Math.floor(Date.now() / 4096) % 300) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let vehicleId = '';
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
let bed = '';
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
  const path = `${DEMO_COMPANY_ID}/e2e-gallery-${name}-${RUN}.png`;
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

  // Leftovers of an earlier run that stopped before its clean-up (Kevin saw one in the demo widget,
  // 2026-12-23): remove them first. Runs in one company are serial, so none of these is live.
  const oldCharges = ((await db.from('booking_charges').select('id').eq('company_id', DEMO_COMPANY_ID)
    .like('name_i18n->>en', 'E2E-GALLERY-%')).data ?? []).map((r) => r.id as string);
  if (oldCharges.length) {
    await db.from('booking_package_items').delete().eq('company_id', DEMO_COMPANY_ID).in('package_id', oldCharges);
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', oldCharges);
  }
  await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).like('name_i18n->>en', 'E2E-GALLERY-%');

  const b = await db.from('extras').insert({
    company_id: DEMO_COMPANY_ID, item_type: 'counted', name_i18n: { en: `E2E-GALLERY-bed-${RUN}` }, on_checklist: false,
  }).select('id').single();
  expect(b.error).toBeNull();
  bed = b.data!.id as string;
  extras.push(bed);
  const c = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: bed, name_i18n: { en: `E2E-GALLERY-bed-${RUN}` },
    calc: 'per_booking', amount: 20, max_quantity: 1, active: true,
  }).select('id').single();
  expect(c.error).toBeNull();
  charges.push(c.data!.id);
  const p = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'package', name_i18n: { en: `E2E-GALLERY-pkg-${RUN}` }, description_i18n: { en: 'Line one\n• Line two' }, calc: 'per_booking', amount: 149, active: true,
  }).select('id').single();
  expect(p.error).toBeNull();
  pkg = p.data!.id;
  charges.push(pkg);
  expect((await db.from('booking_package_items').insert([
    { company_id: DEMO_COMPANY_ID, package_id: pkg, catalog_extra_id: bed, quantity: 1, optional: false },
  ])).error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  if (charges.length) {
    const left = await db.from('booking_charges').select('gallery').eq('company_id', DEMO_COMPANY_ID).in('id', charges);
    for (const r of left.data ?? []) for (const g of (r.gallery ?? []) as { path: string }[]) photos.push(g.path);
    await db.from('booking_package_items').delete().eq('company_id', DEMO_COMPANY_ID).in('package_id', charges);
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', charges);
  }
  if (extras.length) await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', extras);
  if (photos.length) await db.storage.from('extra-photos').remove([...new Set(photos)]);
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

test('database: gallery limits (8 photos, own folder, caption languages and length)', async () => {
  const ok = { path: `${DEMO_COMPANY_ID}/e2e-gallery-x-${RUN}.jpg`, caption_i18n: { en: 'Fine' } };
  const upd = (table: string, id: string, gallery: unknown) => db.from(table).update({ gallery }).eq('company_id', DEMO_COMPANY_ID).eq('id', id);
  expect((await upd('extras', bed, Array(8).fill(ok))).error).toBeNull();
  expect((await upd('extras', bed, Array(9).fill(ok))).error).not.toBeNull();
  expect((await upd('booking_charges', pkg, [{ path: '00000000-0000-4000-8000-000000000000/x.jpg' }])).error).not.toBeNull();
  expect((await upd('booking_charges', pkg, [{ ...ok, caption_i18n: { xx: 'bad language' } }])).error).not.toBeNull();
  expect((await upd('booking_charges', pkg, [{ ...ok, caption_i18n: { en: 'x'.repeat(121) } }])).error).not.toBeNull();
  expect((await upd('booking_charges', pkg, { path: ok.path })).error).not.toBeNull(); // not a list
  expect((await upd('booking_charges', pkg, [ok])).error).toBeNull();
  // Back to empty.
  expect((await upd('extras', bed, [])).error).toBeNull();
  expect((await upd('booking_charges', pkg, [])).error).toBeNull();
});

test('widget: no gallery shows nothing new; a package gallery is inside its one "What\'s included" link; an extra\'s opens with "See photos"', async ({ page }) => {
  const { data, error } = await db.rpc('get_widget_request_options', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  type Opts = { packages: { id: string; gallery?: unknown[] }[]; extras: { catalog_extra_id: string; gallery?: unknown[] }[] };
  const before = data as Opts;
  expect(before.packages.find((x) => x.id === pkg)!.gallery).toEqual([]); // 212 applied
  expect(before.extras.find((x) => x.catalog_extra_id === bed)!.gallery).toEqual([]);

  await openExtrasStep(page);
  await expect(page.getByTestId(`package-included-${pkg}`)).toHaveCount(0);
  await expect(page.getByTestId(`extra-gallery-${bed}-toggle`)).toHaveCount(0);

  const p1 = await addPhoto('p1'), p2 = await addPhoto('p2'), x1 = await addPhoto('x1');
  expect((await db.from('booking_charges').update({ gallery: [
    { path: p1, caption_i18n: { en: `Lake view ${RUN}`, de: `Seeblick ${RUN}` } }, { path: p2, caption_i18n: null },
  ] }).eq('company_id', DEMO_COMPANY_ID).eq('id', pkg)).error).toBeNull();
  // The part has its own photo too: with a package gallery it must not be shown a second time (Kevin 2026-12-25).
  expect((await db.from('extras').update({ gallery: [{ path: x1 }], photo_path: x1 }).eq('company_id', DEMO_COMPANY_ID).eq('id', bed)).error).toBeNull();

  await page.setViewportSize({ width: 390, height: 844 }); // phone width: the grid still fits, nothing scrolls sideways
  await openExtrasStep(page);
  // Kevin 2026-12-23: one link for the package, "What's included · 2 photos" (no separate "See photos").
  await expect(page.getByTestId(`package-gallery-${pkg}-toggle`)).toHaveCount(0);
  const toggle = page.getByTestId(`package-included-${pkg}`);
  await expect(toggle).toHaveText("What's included · 2 photos");
  await toggle.click();
  const row = page.getByTestId(`package-gallery-${pkg}`);
  await expect(row.getByTestId(`package-gallery-${pkg}-photo`)).toHaveCount(2);
  await expect(row.locator('img').first()).toHaveAttribute('src', /extra-photos/);
  await expect(row.getByTestId(`package-gallery-${pkg}-caption`)).toHaveText(`Lake view ${RUN}`);
  // Kevin 2026-12-24: one grid, every photo whole and side by side (no ‹ › strip); tap to enlarge.
  await expect(page.getByTestId(`package-gallery-${pkg}-count`)).toHaveCount(0);
  const photos = row.getByTestId(`package-gallery-${pkg}-photo`);
  await row.scrollIntoViewIfNeeded();
  const [a, b, r] = [await photos.nth(0).boundingBox(), await photos.nth(1).boundingBox(), await row.boundingBox()];
  expect(Math.abs(a!.y - b!.y)).toBeLessThan(2); // side by side
  expect(b!.x + b!.width).toBeLessThanOrEqual(r!.x + r!.width + 1); // whole, not cut off
  await photos.nth(1).click();
  await expect(page.getByTestId('wf-photo-large')).toBeVisible();
  await page.getByTestId('wf-photo-large').click();
  await expect(page.getByTestId('wf-photo-large')).toHaveCount(0);
  await expect(page.getByTestId(`package-${pkg}`)).not.toBeChecked();
  // Line breaks in the description show as line breaks (Kevin 2026-12-26).
  await expect(page.getByTestId(`package-desc-${pkg}`)).toHaveCSS('white-space', 'pre-line');
  // Only the gallery's photos; no part list under a gallery (Kevin 2026-12-26).
  await expect(row.locator('img')).toHaveCount(2);
  await expect(page.getByTestId(`package-panel-part-photo-${bed}`)).toHaveCount(0);
  await expect(page.getByTestId(`package-panel-${pkg}`).locator(`li[data-testid="package-panel-part-${bed}"]`)).toHaveCount(0);
  await test.info().attach('package panel (phone 390)', { body: await page.getByTestId(`package-panel-${pkg}`).screenshot(), contentType: 'image/png' });
  // The row stays inside the form: no sideways page scroll.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await expect(toggle).toHaveText('Hide what’s included');
  await toggle.click();
  await expect(row).toHaveCount(0);

  // An extra's gallery opens without ticking the extra.
  const box = page.getByTestId(`extra-qty-${bed}`);
  await expect(box).not.toBeChecked();
  await page.getByTestId(`extra-gallery-${bed}-toggle`).click();
  await expect(page.getByTestId(`extra-gallery-${bed}-photo`)).toHaveCount(1);
  await expect(box).not.toBeChecked();

  // A narrow frame (a website's sidebar, big phone text): still two photos per row.
  await page.setViewportSize({ width: 300, height: 700 });
  await toggle.click();
  await row.scrollIntoViewIfNeeded();
  const [n1, n2] = [await photos.nth(0).boundingBox(), await photos.nth(1).boundingBox()];
  expect(Math.abs(n1!.y - n2!.y)).toBeLessThan(2);
  await toggle.click();

  // Computer width: how it looks there (screenshot in the report).
  await page.setViewportSize({ width: 1280, height: 900 });
  await toggle.click();
  await test.info().attach('package panel (computer 1280)', { body: await page.getByTestId(`package-panel-${pkg}`).screenshot(), contentType: 'image/png' });
  await toggle.click();

  // Kevin 2026-12-25: once the package is picked, its parts are not listed again in Extras.
  await expect(page.getByTestId(`extra-row-${bed}`)).toBeVisible();
  await page.getByTestId(`package-${pkg}`).check();
  await expect(page.getByTestId(`extra-row-${bed}`)).toHaveCount(0);
  await page.locator('#wf-package-none').check();
  await expect(page.getByTestId(`extra-row-${bed}`)).toBeVisible();

  await db.from('booking_charges').update({ gallery: [] }).eq('company_id', DEMO_COMPANY_ID).eq('id', pkg);
  await db.from('extras').update({ gallery: [], photo_path: null }).eq('company_id', DEMO_COMPANY_ID).eq('id', bed);
});

test('managers add, caption, reorder and remove gallery photos on the Pricing page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId(`charge-card-${pkg}`);
  await card.getByTestId('charge-edit').click({ timeout: 60_000 });
  const ed = card.getByTestId(`gallery-editor-${pkg}`);
  await expect(ed).toHaveAttribute('data-count', '0', { timeout: 20_000 });
  await ed.getByTestId('gallery-file').setInputFiles([
    { name: 'a.png', mimeType: 'image/png', buffer: png() },
    { name: 'b.png', mimeType: 'image/png', buffer: png() },
  ]);
  await expect(ed).toHaveAttribute('data-count', '2', { timeout: 30_000 });
  const read = async () => ((await db.from('booking_charges').select('gallery').eq('id', pkg).single()).data!.gallery ?? []) as
    { path: string; caption_i18n?: Record<string, string> | null }[];
  const first = await read();
  expect(first).toHaveLength(2);
  for (const g of first) { expect(g.path.startsWith(`${DEMO_COMPANY_ID}/`)).toBe(true); photos.push(g.path); }

  // Caption: typed in English, saved on leaving the box, other languages filled automatically.
  const cap = ed.getByTestId('gallery-caption').first();
  await cap.fill(`Starlink on the roof ${RUN}`);
  await cap.blur();
  await expect(ed.getByTestId('gallery-msg')).toContainText(/Saved/, { timeout: 30_000 });
  await expect.poll(async () => (await read())[0].caption_i18n?.en ?? '', { timeout: 20_000 }).toBe(`Starlink on the roof ${RUN}`);
  const langs = Object.entries((await read())[0].caption_i18n ?? {}).filter(([, v]) => !!v).map(([l]) => l);
  expect(langs.length).toBeGreaterThanOrEqual(1);

  // Two captions typed straight after each other (each waits for its translation) both stay saved
  // (Cowork lost captions this way, 2026-12-23).
  const caps = ed.getByTestId('gallery-caption');
  await caps.nth(1).fill(`Projector ${RUN}`);
  await caps.nth(1).blur();
  await caps.nth(0).fill(`Starlink dish ${RUN}`);
  await caps.nth(0).blur();
  await expect.poll(async () => (await read()).map((g) => g.caption_i18n?.en ?? ''), { timeout: 30_000 })
    .toEqual([`Starlink dish ${RUN}`, `Projector ${RUN}`]);

  // Move the captioned photo down, then remove the other one.
  await ed.getByTestId('gallery-down').first().click();
  await expect.poll(async () => (await read())[1].path, { timeout: 20_000 }).toBe(first[0].path);
  // Wait until the editor shows the new order too (the other photo, with its caption, is first now).
  await expect(ed.getByTestId('gallery-caption').first()).toHaveValue(`Projector ${RUN}`, { timeout: 20_000 });
  await expect(ed.getByTestId('gallery-remove').first()).toBeEnabled();
  await ed.getByTestId('gallery-remove').first().click();
  await expect(ed).toHaveAttribute('data-count', '1', { timeout: 20_000 });
  expect((await read()).map((g) => g.path)).toEqual([first[0].path]);
});

test('photo groups split into even rows (Kevin 2026-12-26): 8 → 4 + 4, 6 → 3 + 3', () => {
  expect(balancedColumns(8, 7)).toBe(4);
  expect(balancedColumns(6, 5)).toBe(3);
  expect(balancedColumns(6, 4)).toBe(3);
  expect(balancedColumns(9, 7)).toBe(5);
  expect(balancedColumns(3, 7)).toBe(7); // fits on one row: unchanged
  expect(balancedColumns(8, 2)).toBe(2); // phone: 2 per row
});
