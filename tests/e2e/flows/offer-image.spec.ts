import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { offerHtml, offerImageOk, offerText } from '../../../lib/customers/offer';

// Offer e-mails with a picture, a language and a discount code (migration 217). Previews run with
// EMAIL_DRY_RUN, so nothing is really sent. Demo companies only: one "E2E-OfferImg-<run>" client
// and one E2E code discount, deleted afterwards with the uploaded picture (the send log keeps its row).

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const CODE = `E2EX${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
const SUBJECT = `E2E offer image ${RUN}`;
// 40 × 20 red PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAACgAAAAUCAIAAABwJOjsAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAMElEQVRIiWM4YKk9IIhh1GLL0aA+MJq4tEezk+VoAXJgtMjUHq0kLEerRe3hXy0CANTpkK7QJIU8AAAAAElFTkSuQmCC', 'base64');

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let customerId = '';
let discountId = '';
let imagePath = '';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const c = await db.from('customers').insert({ company_id: DEMO_COMPANY_ID, full_name: `E2E-OfferImg-Dana-${RUN}`, email: `e2e-offerimg-${RUN}@example.com` })
    .select('id').single();
  expect(c.error).toBeNull();
  customerId = c.data!.id as string;
  const d = await db.from('discounts').insert({ company_id: DEMO_COMPANY_ID, name: `E2E Xmas ${RUN}`, kind: 'code', value_type: 'percent', value: 15, code: CODE, active: true })
    .select('id').single();
  expect(d.error).toBeNull();
  discountId = d.data!.id as string;
});

test.afterAll(async () => {
  if (customerId) await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).eq('id', customerId);
  if (discountId) await db.from('discounts').delete().eq('company_id', DEMO_COMPANY_ID).eq('id', discountId);
  if (imagePath) await db.storage.from('offer-images').remove([imagePath]);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('the HTML e-mail escapes everything and links only the company\'s own pictures', () => {
  const parts = {
    message: 'Hi <b>Anna</b>,\n\nMerry & bright', companyName: 'Epic "Vans"', footer: 'Footer', unsubscribeLabel: 'Unsubscribe',
    unsubscribeUrl: 'https://x.test/u?t=1&a=2', imageUrl: 'https://s.test/storage/v1/object/public/offer-images/c1/a.jpg', imageAlt: 'Epic',
    code: { code: 'XMAS15', value: '15 % off', until: '6 January 2027' }, codeLabel: 'Your code', untilLabel: 'Valid until 6 January 2027',
  };
  const html = offerHtml(parts);
  expect(html).toContain('Hi &lt;b&gt;Anna&lt;/b&gt;,');
  expect(html).toContain('Merry &amp; bright');
  expect(html).toContain('Epic &quot;Vans&quot;');
  expect(html).toContain('XMAS15');
  expect(html).toContain('<img src="https://s.test/storage/v1/object/public/offer-images/c1/a.jpg"');
  expect(html).not.toContain('<b>');
  const text = offerText(parts);
  expect(text).toContain('Your code: XMAS15 (15 % off)');
  expect(text).toContain('Unsubscribe: https://x.test/u?t=1&a=2');

  const base = 'https://s.test';
  expect(offerImageOk(`${base}/storage/v1/object/public/offer-images/c1/a.jpg`, base, 'c1')).toBe(true);
  expect(offerImageOk(`${base}/storage/v1/object/public/offer-images/c2/a.jpg`, base, 'c1')).toBe(false);
  expect(offerImageOk(`${base}/storage/v1/object/public/offer-images/c1/../c2/a.jpg`, base, 'c1')).toBe(false);
  expect(offerImageOk('https://evil.test/a.jpg', base, 'c1')).toBe(false);
});

test('the offer API refuses pictures from elsewhere and unknown codes', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers`);
  const base = { customerIds: [customerId], subject: 'x', message: 'x' };
  const otherImg = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/offer-images/00000000-0000-4000-8000-000000000001/a.jpg`;
  expect((await page.request.post('/api/staff/customers/offer', { data: { ...base, imageUrl: otherImg } })).status()).toBe(400);
  expect((await page.request.post('/api/staff/customers/offer', { data: { ...base, imageUrl: 'https://evil.test/a.jpg' } })).status()).toBe(400);
  expect((await page.request.post('/api/staff/customers/offer', { data: { ...base, discountId: '00000000-0000-4000-8000-000000000001' } })).status()).toBe(400);
});

test('write an offer with a language, a picture and a code, then send it', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers`);
  await expect(page.getByTestId('offer-start')).toBeVisible({ timeout: 60_000 });
  await page.locator('input[type="text"]').first().fill(RUN);
  await page.getByTestId('offer-start').click();
  await page.locator(`[data-testid="offer-pick-${customerId}"]:visible`).check();
  await page.getByTestId('offer-write').click();
  await expect(page.getByTestId('offer-composer')).toBeVisible();

  // Language: the company's guest languages, first one chosen.
  const lang = page.getByTestId('offer-language');
  await expect(lang).toBeVisible();
  expect(await lang.locator('option').count()).toBeGreaterThan(0);
  const firstLang = await lang.locator('option').first().getAttribute('value');
  await expect(lang).toHaveValue(firstLang!);

  // Picture: uploaded to the company's own folder and previewed.
  await page.getByTestId('offer-image-input').setInputFiles({ name: 'xmas.png', mimeType: 'image/png', buffer: PNG });
  const preview = page.getByTestId('offer-image-preview');
  await expect(preview).toBeVisible({ timeout: 30_000 });
  const src = (await preview.getAttribute('src'))!;
  expect(src).toContain(`/offer-images/${DEMO_COMPANY_ID}/`);
  imagePath = decodeURIComponent(src.split('/offer-images/')[1]);

  // Code: this run's code is offered.
  const code = page.getByTestId('offer-code');
  await expect(code.locator(`option[value="${discountId}"]`)).toHaveText(new RegExp(CODE));
  await code.selectOption(discountId);

  await page.locator('#offer_subject').fill(SUBJECT);
  await page.getByTestId('offer-preview').click();
  await expect(page.getByTestId('offer-check')).toHaveAttribute('data-recipients', '1', { timeout: 30_000 });
  await page.getByTestId('offer-send').click();
  await expect(page.getByTestId('offer-result')).toHaveAttribute('data-sent', '1', { timeout: 60_000 });
  await expect(page.getByTestId('offer-result')).toHaveAttribute('data-failed', '0');

  const { data: log } = await db.from('customer_offer_sends').select('image_url').eq('company_id', DEMO_COMPANY_ID).eq('subject', SUBJECT);
  expect(log).toHaveLength(1);
  expect(log![0].image_url).toBe(src);
});
