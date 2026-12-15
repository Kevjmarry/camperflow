import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { robotsAllows, scoreLink, extractLinks, markPhotos, detectBookingWidgets } from '../../../lib/onboarding/crawlSite';
import { checkLists } from '../../../lib/onboarding/extractLists';

// "Set up from your website": the manager types the company's website in Your documents; CamperFlow
// reads it (home page + useful pages, robots.txt respected) and keeps it as a document, so the
// settings check and the "Found in your documents" lists (prices, extras, FAQ and now vans) read it.
// A ticked van's photo is copied from the site into CamperFlow. The live read uses example.com (a
// public test page); the stored "example.com website.txt" is deleted afterwards. The photo copy
// uses one demo van's own public photo and puts the van's photo back. Demo companies only.

const LOCALE = 'en';
const SITE_DOC = 'example.com website.txt';
let db: SupabaseClient;
let canManage = false;

test.describe.configure({ mode: 'serial' });

async function removeSiteDocs() {
  const { data } = await db.from('company_documents').select('id, storage_path').eq('company_id', DEMO_COMPANY_ID).eq('file_name', SITE_DOC);
  for (const d of data ?? []) {
    await db.storage.from('company-documents').remove([d.storage_path as string]);
    await db.from('company_documents').delete().eq('id', d.id).eq('company_id', DEMO_COMPANY_ID);
  }
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).single();
  canManage = me!.role === 'admin' || me!.can_manage === true;
  await removeSiteDocs();
});

test.afterAll(async () => {
  if (db) await removeSiteDocs();
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('the reader: robots.txt, useful links first, photos kept as lines, vans only with a photo from the page', () => {
  const robots = 'User-agent: *\nDisallow: /admin\nAllow: /admin/public\n\nUser-agent: BadBot\nDisallow: /';
  expect(robotsAllows(robots, '/cennik')).toBe(true);
  expect(robotsAllows(robots, '/admin/x')).toBe(false);
  expect(robotsAllows(robots, '/admin/public/a')).toBe(true);
  expect(robotsAllows('User-agent: *\nDisallow: /', '/')).toBe(false);
  expect(robotsAllows('User-agent: *\nDisallow: /\n\nUser-agent: CamperFlow-setup\nAllow: /', '/')).toBe(true);
  expect(robotsAllows('', '/anything')).toBe(true);

  expect(scoreLink('https://x.sk/cennik', 'Cenník')).toBeGreaterThan(scoreLink('https://x.sk/o-meste', 'Mesto'));
  expect(scoreLink('https://x.sk/blog/novinky', 'Blog')).toBe(-1);

  const base = new URL('https://www.vans.example/');
  const html = '<a href="/prices">Prices</a><a href="https://vans.example/terms.pdf">T&amp;C</a><a href="https://other.example/x">x</a>'
    + '<a href="mailto:a@b.c">mail</a><a href="/photo.jpg">pic</a><a href="/prices#top">Prices again</a>';
  const links = extractLinks(html, base);
  expect(links.pages.map((l) => l.url)).toEqual(['https://www.vans.example/prices']);
  expect(links.pdfs.map((l) => l.url)).toEqual(['https://vans.example/terms.pdf']);

  const marked = markPhotos('<img src="/vans/laika.jpg" alt="Laika Ecovip"><img src="/logo.png"><img src="/tiny.jpg" width="40"><img data-src="https://cdn.example/b.webp">', base);
  expect(marked.count).toBe(2);
  expect(marked.html).toContain('[photo: https://www.vans.example/vans/laika.jpg | Laika Ecovip]');
  expect(marked.html).toContain('[photo: https://cdn.example/b.webp]');

  // A booking tool's widget: its prices load inside it, so the manager is told.
  expect(detectBookingWidgets('<script src="https://widget.bookingmood.com/embed.js"></script>')).toEqual(['Bookingmood']);
  expect(detectBookingWidgets('<iframe src="https://checkout.lodgify.com/x"></iframe><a href="https://booking.smoobu.com/1">Book</a>')).toEqual(['Lodgify', 'Smoobu']);
  expect(detectBookingWidgets('<p>We used to use bookingmood.com</p>')).toEqual([]); // plain text is not a widget

  const text = 'Our vans\nLaika Ecovip 690, 4 seats, 4 berths\n[photo: https://www.vans.example/vans/laika.jpg | Laika]';
  const lists = checkLists({ vans: [
    { name: 'Laika Ecovip 690', make: 'Laika', model: 'Ecovip 690', year: 2022, seats: 4, berths: 4, photo: 'https://www.vans.example/vans/laika.jpg', quote: 'Laika Ecovip 690, 4 seats, 4 berths' },
    { name: 'Made-up van', photo: 'https://evil.example/x.jpg', quote: 'Laika Ecovip 690, 4 seats, 4 berths' },
    { name: 'Not on the page', quote: 'A van we never mentioned' },
  ] }, [{ name: 'site', text }], ['vans']);
  expect(lists.vans).toHaveLength(2);
  expect(lists.vans[0]).toMatchObject({ name: 'Laika Ecovip 690', year: 2022, seats: 4, photo: 'https://www.vans.example/vans/laika.jpg' });
  expect(lists.vans[1]).toMatchObject({ name: 'Made-up van', photo: null }); // a photo not on the page is dropped
});

test('the website route refuses bad and private addresses', async ({ page }) => {
  test.skip(!canManage, 'the e2e login cannot manage the company');
  await page.goto(`/${LOCALE}/staff`);
  const post = (url: string) => page.request.post('/api/staff/documents/website', { data: { url } });
  expect((await post('ftp://example.com')).status()).toBe(400);
  expect((await post('http://127.0.0.1/')).status()).toBe(400);
  expect((await post('http://192.168.1.10/')).status()).toBe(400);
  expect((await post('https://example.com:8443/')).status()).toBe(400);
  const photo = await page.request.post('/api/staff/vehicles/photo-from-url', { data: { vehicleId: '00000000-0000-4000-8000-000000000000', url: 'https://example.com/a.jpg' } });
  expect(photo.status()).toBe(404); // not a van of this company
});

test('Your documents: "Read my website" keeps the site as a document', async ({ page }) => {
  test.skip(!canManage, 'the e2e login cannot manage the company');
  await page.goto(`/${LOCALE}/staff/settings/terms#documents`);
  const box = page.getByTestId('your-docs');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  const site = box.getByTestId('your-docs-website');
  await expect(site).toBeVisible();
  await site.getByTestId('your-docs-website-url').fill('example.com');
  await site.getByTestId('your-docs-website-read').click();
  await expect(site.getByTestId('your-docs-website-msg')).toHaveAttribute('data-ok', 'true', { timeout: 60_000 });
  await expect(box.getByTestId('your-docs-doc').filter({ hasText: SITE_DOC })).toHaveCount(1, { timeout: 30_000 });
  await expect(site.getByTestId('your-docs-website-widget')).toHaveCount(0); // example.com has no booking widget

  const { data } = await db.from('company_documents').select('kind, storage_path, mime_type').eq('company_id', DEMO_COMPANY_ID).eq('file_name', SITE_DOC).single();
  expect(data).toMatchObject({ kind: 'other', mime_type: 'text/plain' });
  const { data: file } = await db.storage.from('company-documents').download(data!.storage_path as string);
  const text = await file!.text();
  expect(text).toContain('=== https://example.com/');
  expect(text).toContain('Example Domain');
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(extra).toBeLessThanOrEqual(1);
});

test('Vehicles: the vans list reads the documents (nothing to add from example.com)', async ({ page }) => {
  test.skip(!canManage, 'the e2e login cannot manage the company');
  await page.goto(`/${LOCALE}/staff/vehicles`);
  const panel = page.getByTestId('found-vans');
  await expect(panel).toBeVisible({ timeout: 60_000 });
  await panel.getByTestId('found-vans-docs').click();
  await expect(panel.getByTestId('found-vans-msg').or(panel.getByTestId('found-vans-row').first())).toBeVisible({ timeout: 60_000 });
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(extra).toBeLessThanOrEqual(1);
});

test("a van's photo is copied from a public address into CamperFlow", async ({ page }) => {
  test.skip(!canManage, 'the e2e login cannot manage the company');
  const { data: van } = await db.from('vehicles').select('id, photo_url').eq('company_id', DEMO_COMPANY_ID)
    .not('photo_url', 'is', null).like('photo_url', 'https://%/vehicle-photos/%').limit(1).maybeSingle();
  test.skip(!van, 'no demo van with a stored photo');
  await page.goto(`/${LOCALE}/staff`);
  let copied: string | null = null;
  try {
    const res = await page.request.post('/api/staff/vehicles/photo-from-url', { data: { vehicleId: van!.id, url: van!.photo_url } });
    expect(res.status()).toBe(200);
    copied = ((await res.json()) as { photo_url: string }).photo_url;
    expect(copied).toMatch(new RegExp(`/vehicle-photos/${van!.id}/\\d+-website\\.(jpg|png|webp)$`));
    const { data: now } = await db.from('vehicles').select('photo_url').eq('id', van!.id).single();
    expect(now!.photo_url).toBe(copied);
  } finally {
    await db.from('vehicles').update({ photo_url: van!.photo_url }).eq('id', van!.id).eq('company_id', DEMO_COMPANY_ID);
    if (copied) await db.storage.from('vehicle-photos').remove([copied.split('/vehicle-photos/')[1]]);
  }
});
