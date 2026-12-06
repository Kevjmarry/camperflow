import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// "Speed up setup from your documents" on the Company page: a manager uploads their T&Cs, sees
// suggestions with the sentence each came from, and saves only what they tick. On preview the
// server reads the documents with a small pattern reader instead of OpenAI (same checks).
// Alpine demo companies only; the settings it changes are put back afterwards.

const LOCALE = 'en';
const TERMS = [
  'Rental terms and conditions (E2E).',
  'Minimum driver age is 24 years.',
  'The driver must have held a licence for at least 3 years.',
  'Pickup is from 14:30 on the first rental day.',
  'Return is by 10:00 on the last rental day.',
  'A deposit of 1000 EUR is paid at pickup and returned within 14 days.',
  'Questions: e2e-rentals@example.com',
].join('\n');

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let original: Record<string, unknown> | null = null;
let originalEmail: string | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data, error } = await db.from('company_settings')
    .select('pickup_time, dropoff_time, driver_min_age, driver_max_age, driver_min_licence_years')
    .eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data;
  originalEmail = ((await db.from('companies').select('email').eq('id', DEMO_COMPANY_ID).single()).data?.email ?? null) as string | null;
  // A max age below 24 would make the saved minimum invalid; this test doesn't change it.
  const max = (data as { driver_max_age: number | null }).driver_max_age;
  if (max !== null && max < 24) test.skip(true, 'demo max driver age below 24');
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('a manager reads their T&Cs, ticks two suggestions and only those are saved', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#import`);
  const box = page.getByTestId('doc-import');
  await expect(box).toHaveAttribute('open', '', { timeout: 30_000 }); // opened by the #import link

  await box.getByTestId('doc-import-files').setInputFiles({ name: 'terms.txt', mimeType: 'text/plain', buffer: Buffer.from(TERMS) });
  await box.getByTestId('doc-import-run').click();
  const results = box.getByTestId('doc-import-results');
  await expect(results).toBeVisible({ timeout: 60_000 });

  await expect(box.getByTestId('doc-import-value-driver_min_age')).toHaveValue('24');
  await expect(box.getByTestId('doc-import-value-driver_min_licence_years')).toHaveValue('3');
  await expect(box.getByTestId('doc-import-value-pickup_time')).toHaveValue('14:30');
  await expect(box.getByTestId('doc-import-value-dropoff_time')).toHaveValue('10:00');
  await expect(box.getByTestId('doc-import-value-email')).toHaveValue('e2e-rentals@example.com');
  await expect(box.getByTestId('doc-import-row-driver_min_age')).toContainText('Minimum driver age is 24 years');
  await expect(box.getByTestId('doc-import-note-note_deposit')).toContainText('1000 EUR');

  // Nothing ticked: nothing to save.
  await box.getByTestId('doc-import-save').click();
  await expect(box.getByTestId('doc-import-msg')).toHaveAttribute('data-ok', 'false');

  await box.getByTestId('doc-import-pick-driver_min_age').check();
  await box.getByTestId('doc-import-pick-pickup_time').check();
  await box.getByTestId('doc-import-save').click();
  await expect(box.getByTestId('doc-import-msg')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });

  const o = original as { dropoff_time: string | null; driver_min_licence_years: number | null };
  await expect.poll(async () => {
    const { data } = await db.from('company_settings')
      .select('pickup_time, dropoff_time, driver_min_age, driver_min_licence_years').eq('id', DEMO_COMPANY_ID).single();
    return data;
  }).toMatchObject({ driver_min_age: 24, driver_min_licence_years: o.driver_min_licence_years, dropoff_time: o.dropoff_time });
  const saved = (await db.from('company_settings').select('pickup_time').eq('id', DEMO_COMPANY_ID).single()).data!.pickup_time as string;
  expect(saved.startsWith('14:30')).toBe(true);
  // Unticked: the email stays as it was.
  expect((await db.from('companies').select('email').eq('id', DEMO_COMPANY_ID).single()).data!.email).toBe(originalEmail);
});

test('a PDF is read too', async ({ page }) => {
  const pdf = await PDFDocument.create();
  const pg = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  TERMS.split('\n').forEach((line, i) => pg.drawText(line, { x: 40, y: 800 - i * 20, size: 11, font }));
  const bytes = Buffer.from(await pdf.save());

  await page.goto(`/${LOCALE}/staff/company#import`);
  const box = page.getByTestId('doc-import');
  await expect(box).toHaveAttribute('open', '', { timeout: 30_000 });
  await box.getByTestId('doc-import-files').setInputFiles({ name: 'terms.pdf', mimeType: 'application/pdf', buffer: bytes });
  await box.getByTestId('doc-import-run').click();
  await expect(box.getByTestId('doc-import-results')).toBeVisible({ timeout: 60_000 });
  await expect(box.getByTestId('doc-import-value-driver_min_age')).toHaveValue('24');
  await expect(box.getByTestId('doc-import-value-pickup_time')).toHaveValue('14:30');
});

test('files that cannot be read are named, and nothing is suggested', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#import`);
  const box = page.getByTestId('doc-import');
  await expect(box).toHaveAttribute('open', '', { timeout: 30_000 });
  await box.getByTestId('doc-import-files').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) });
  await box.getByTestId('doc-import-run').click();
  await expect(box.getByTestId('doc-import-file-errors')).toContainText('photo.png', { timeout: 30_000 });
  await expect(box.getByTestId('doc-import-results')).toHaveAttribute('data-count', '0');
});

test('signed-out callers are refused', async ({ playwright, baseURL }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  const res = await ctx.post('/api/staff/onboarding/extract', {
    multipart: { files: { name: 'terms.txt', mimeType: 'text/plain', buffer: Buffer.from(TERMS) } },
  });
  expect(res.status()).toBe(401);
  await ctx.dispose();
});
