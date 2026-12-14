import { test, expect } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { isPublicIp, checkUrl, htmlToText } from '../../../lib/onboarding/fetchPage';
import { checkLists, dryRunLists } from '../../../lib/onboarding/extractLists';

// Epic setup items 20 + 32b: FAQ, extras and prices found in the company's stored documents, and FAQ
// imported from its website. Rows are only suggestions: the manager ticks ✓ / ✗, and prices and FAQ
// still need the page's Save. The website fetch refuses private addresses. Previews use the pattern
// reader (no OpenAI). One throwaway document and the extras it creates are removed afterwards.
// Demo companies only.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };
const DOC = [
  'Price list and questions',
  `Extra: E2E Bike rack ${RUN} - 15 EUR per booking`,
  `Extra: E2E Chairs ${RUN} - free`,
  'E2E Peak (1.7.-31.8.): 145 EUR per night, minimum 7 nights',
  `Can we bring a dog ${RUN}?`,
  'Yes, small dogs are welcome for a cleaning fee.',
].join('\n');

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let docId: string | null = null;
let docPath: string | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
});

test.afterAll(async () => {
  if (!db) return;
  if (docId) await db.from('company_documents').delete().eq('id', docId).eq('company_id', DEMO_COMPANY_ID);
  if (docPath) await db.storage.from('company-documents').remove([docPath]);
  const { data: ex } = await db.from('extras').select('id').eq('company_id', DEMO_COMPANY_ID).like('name', `%${RUN}%`);
  const ids = (ex ?? []).map((x) => x.id as string);
  if (ids.length) {
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('catalog_extra_id', ids);
    await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', ids);
  }
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

test('website fetch: only public http(s) addresses on normal ports', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) {
    expect(isPublicIp(ip), ip).toBe(false);
  }
  expect(isPublicIp('8.8.8.8')).toBe(true);
  expect(isPublicIp('2606:4700:4700::1111')).toBe(true);
  for (const u of ['file:///etc/passwd', 'ftp://example.com/', 'http://localhost/', 'http://127.0.0.1/', 'http://[::1]/', 'http://example.com:8080/', 'http://user:pw@example.com/', 'http://10.0.0.1/faq', 'not a url']) {
    expect(checkUrl(u), u).toBeNull();
  }
  expect(checkUrl('https://www.epicvans.sk/faq')?.hostname).toBe('www.epicvans.sk');
});

test('readers: page text without scripts; made-up rows are dropped', () => {
  const text = htmlToText('<html><script>evil()</script><h2>Can I smoke?</h2><p>No&nbsp;smoking.</p></html>');
  expect(text).toBe('Can I smoke?\nNo smoking.');
  const docs = [{ name: 'a.txt', text: DOC }];
  const found = checkLists(dryRunLists(docs), docs, ['faq', 'extras', 'prices']);
  expect(found.faq.map((f) => f.question)).toEqual([`Can we bring a dog ${RUN}?`]);
  expect(found.extras.map((x) => [x.per, x.price])).toEqual([['booking', 15], ['free', 0]]);
  expect(found.prices[0]).toMatchObject({ price: 145, min_stay: 7, dates: '1.7.-31.8.' });
  const fake = checkLists({ faq: [{ question: 'Is it made up?', answer: 'Yes' }], extras: [{ name: 'X', price: 5, per: 'booking', quote: 'not in the text' }] }, docs, ['faq', 'extras']);
  expect(fake.faq).toHaveLength(0);
  expect(fake.extras).toHaveLength(0);
  expect(checkLists(dryRunLists(docs), docs, ['faq']).extras).toHaveLength(0); // only the kinds asked for
});

test('the import route refuses private addresses and callers without a login', async ({ page, playwright, baseURL }) => {
  await page.goto(`/${LOCALE}/staff`);
  for (const url of ['http://127.0.0.1/', 'http://169.254.169.254/latest/meta-data/', 'file:///etc/passwd', 'http://localhost:3000/']) {
    const res = await page.request.post('/api/staff/documents/lists', { data: { source: 'url', url } });
    expect(res.status(), url).toBe(400);
  }
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] }, extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {} });
  expect((await ctx.post('/api/staff/documents/lists', { data: { source: 'docs', kinds: ['faq'] } })).status()).toBe(401);
  await ctx.dispose();
});

test('extras from documents: ✓ rows are created with their price, ✗ rows are not', async ({ page }) => {
  const bytes = Buffer.from(DOC);
  docPath = `${DEMO_COMPANY_ID}/${randomUUID()}/e2e-imports-${RUN}.txt`;
  const up = await db.storage.from('company-documents').upload(docPath, bytes, { contentType: 'text/plain' });
  expect(up.error).toBeNull();
  const ins = await db.from('company_documents').insert({
    company_id: DEMO_COMPANY_ID, kind: 'price_list', locale: 'en', file_name: `e2e-imports-${RUN}.txt`, storage_path: docPath,
    mime_type: 'text/plain', size_bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  }).select('id').single();
  expect(ins.error).toBeNull();
  docId = ins.data!.id as string;

  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  const panel = page.getByTestId('found-extras');
  await panel.getByTestId('found-extras-docs').click({ timeout: 60_000 });
  const rows = panel.getByTestId('found-extras-row');
  await expect(rows.filter({ hasText: RUN })).toHaveCount(2, { timeout: 60_000 });
  const bike = rows.filter({ hasText: 'Bike rack' }).first();
  const chairs = rows.filter({ hasText: 'Chairs' }).first();
  await bike.getByTestId('found-extras-ok').click();
  await chairs.getByTestId('found-extras-no').click();
  await expect(bike).toHaveAttribute('data-mark', 'ok');
  await panel.getByTestId('found-extras-add').click();
  await expect(panel.getByTestId('found-extras-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });

  const { data } = await db.from('extras').select('id, name').eq('company_id', DEMO_COMPANY_ID).like('name', `%${RUN}%`);
  expect((data ?? []).map((x) => x.name)).toEqual([`E2E Bike rack ${RUN}`]);
  const ch = await db.from('booking_charges').select('calc, amount, active').eq('company_id', DEMO_COMPANY_ID).eq('catalog_extra_id', data![0].id).single();
  expect(ch.data).toMatchObject({ calc: 'per_booking', amount: 15, active: true });
});

test('prices from documents fill the chosen van and season; nothing is saved until Save prices', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#prices`);
  const panel = page.getByTestId('found-prices');
  await panel.getByTestId('found-prices-docs').click({ timeout: 60_000 });
  const row = panel.getByTestId('found-prices-row').filter({ has: page.locator('input[value="145"]') }).first();
  await expect(row).toBeVisible({ timeout: 60_000 });
  const van = row.getByTestId('found-prices-vehicle_id');
  const vanId = await van.locator('option').nth(1).getAttribute('value');
  await van.selectOption(vanId!);
  const season = row.getByTestId('found-prices-season_id');
  const seasonOptions = await season.locator('option').count();
  test.skip(seasonOptions < 2, 'the demo company has no seasons');
  const seasonId = await season.locator('option').nth(1).getAttribute('value');
  await season.selectOption(seasonId!);
  const before = await db.from('vehicle_rates').select('price').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vanId!).eq('season_id', seasonId!).maybeSingle();
  await row.getByTestId('found-prices-ok').click();
  await panel.getByTestId('found-prices-add').click();
  await expect(page.getByTestId(`season-price-${vanId}-${seasonId}`)).toHaveValue('145');
  const after = await db.from('vehicle_rates').select('price').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vanId!).eq('season_id', seasonId!).maybeSingle();
  expect(after.data?.price ?? null).toBe(before.data?.price ?? null);
});

test('FAQ from documents goes into the FAQ list (saved with the page)', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/guest-content#guide`);
  const panel = page.getByTestId('found-faq');
  await page.locator('details', { has: panel }).locator('summary').click({ timeout: 60_000 });
  await panel.getByTestId('found-faq-docs').click();
  const row = panel.getByTestId('found-faq-row').filter({ has: page.locator(`input[value="Can we bring a dog ${RUN}?"]`) });
  await expect(row).toHaveCount(1, { timeout: 60_000 });
  await panel.getByTestId('found-faq-accept-all').click();
  await panel.getByTestId('found-faq-add').click();
  await expect(page.locator(`input[value="Can we bring a dog ${RUN}?"]`).first()).toBeVisible();
  await expect(panel.getByTestId('found-faq-row')).toHaveCount(0);
});
