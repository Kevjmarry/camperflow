import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Epic setup, PR 2 (migration 168): "Your documents" on the Company page and published-version
// actions on the T&Cs page.
// - Uploaded files are kept (private bucket company-documents), can be removed and re-uploaded.
// - "Read" suggests settings; ✓ keeps a value, ✗ clears it for the right one; only checked rows save.
// - "Make my contract template from this" opens the contract editor with a draft.
// - A published T&C version nobody has accepted can be deleted (the one before is current again);
//   one in use cannot; "Stop using" retires the current one.
// On preview the server reads with a small pattern reader instead of OpenAI (same checks).
// Alpine demo companies only; everything it changes is put back afterwards.

const LOCALE = 'en';
const TERMS = [
  'Rental terms and conditions (E2E).',
  'Minimum driver age is 24 years.',
  'The driver must have held a licence for at least 3 years.',
  'Pickup is from 14:30 on the first rental day.',
  'Return is by 10:00 on the last rental day.',
  'The price is per night.',
  'Questions: e2e-rentals@example.com',
].join('\n');
const CONTRACT = 'Rental contract (E2E)\nRenter: name, address, licence number.\nThe renter returns the vehicle clean.\nSigned:';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let originalSettings: Record<string, unknown> | null = null;
let originalEmail: string | null = null;
let demoHasPolishTerms = false;

async function removeE2EDocs() {
  const { data } = await db.from('company_documents').select('id, storage_path, file_name').eq('company_id', DEMO_COMPANY_ID).like('file_name', 'e2e-%');
  for (const d of data ?? []) {
    await db.storage.from('company-documents').remove([d.storage_path as string]);
    await db.from('company_documents').delete().eq('id', d.id);
  }
}
async function removePolishTerms() {
  // Newest first: deleting the current one restores the one before as a new row, so loop until none.
  for (let i = 0; i < 10; i++) {
    const { data } = await db.from('legal_documents').select('id').eq('company_id', DEMO_COMPANY_ID)
      .eq('kind', 'terms').eq('locale', 'pl').order('version', { ascending: false }).limit(1);
    if (!data?.length) return;
    const { error } = await db.rpc('delete_legal_version', { p_id: data[0].id });
    if (error) return;
  }
}

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data, error } = await db.from('company_settings')
    .select('pickup_time, dropoff_time, driver_min_age, driver_min_licence_years, booking_price_unit')
    .eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  originalSettings = data;
  originalEmail = ((await db.from('companies').select('email').eq('id', DEMO_COMPANY_ID).single()).data?.email ?? null) as string | null;
  await removeE2EDocs();
  // Not set yet, so the values read from the file need a decision (put back in afterAll).
  expect((await db.from('company_settings').update({ driver_min_age: null, pickup_time: null }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  // This spec uses Polish T&Cs for the delete/stop checks; the demo has none. If it has, skip those.
  // Its own leftovers (a stopped run) are removed first, so they never make it skip for good.
  const stale = await db.from('legal_documents').select('id', { count: 'exact', head: true })
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'terms').eq('locale', 'pl').neq('title', 'E2E regulamin');
  if ((stale.count ?? 0) === 0) await removePolishTerms();
  const pl = await db.from('legal_documents').select('id', { count: 'exact', head: true })
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'terms').eq('locale', 'pl');
  demoHasPolishTerms = (pl.count ?? 0) > 0;
});

test.afterAll(async () => {
  if (originalSettings) await db.from('company_settings').update(originalSettings).eq('id', DEMO_COMPANY_ID);
  await db.from('companies').update({ email: originalEmail }).eq('id', DEMO_COMPANY_ID);
  await removeE2EDocs();
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

async function openDocuments(page: Page) {
  // One place for documents (Kevin 2026-12-14): Terms & contracts → Your documents.
  await page.goto(`/${LOCALE}/staff/settings/terms#documents`);
  const box = page.getByTestId('your-docs');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  return box;
}

test('upload two documents, read them, ✓ keeps, ✗ clears for the right value, only checked rows save', async ({ page }) => {
  const box = await openDocuments(page);
  await box.getByTestId('your-docs-files').setInputFiles([
    { name: 'e2e-terms.txt', mimeType: 'text/plain', buffer: Buffer.from(TERMS) },
    { name: 'e2e-contract.txt', mimeType: 'text/plain', buffer: Buffer.from(CONTRACT) },
  ]);
  await expect(box.getByTestId('your-docs-pending-file')).toHaveCount(2);
  await box.getByTestId('your-docs-upload').click();
  await expect(box.getByTestId('your-docs-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });
  await expect(box.getByTestId('your-docs-doc')).toHaveCount(2);

  // The kinds were guessed from the file names and stored.
  await expect.poll(async () => {
    const { data } = await db.from('company_documents').select('file_name, kind').eq('company_id', DEMO_COMPANY_ID).like('file_name', 'e2e-%').order('file_name');
    return data;
  }).toEqual([{ file_name: 'e2e-contract.txt', kind: 'contract' }, { file_name: 'e2e-terms.txt', kind: 'terms' }]);

  await box.getByTestId('your-docs-read').click();
  await expect(box.getByTestId('your-docs-results')).toBeVisible({ timeout: 60_000 });

  // Make the values differ from the current settings so they need a decision.
  const row = (f: string) => box.getByTestId(`your-docs-row-${f}`);
  {
    await expect(box.getByTestId('your-docs-value-driver_min_age')).toHaveValue('24');
    await box.getByTestId('your-docs-keep-driver_min_age').click();
    await expect(row('driver_min_age')).toHaveAttribute('data-decision', 'keep');
    // Settings audit fix 9: each value says where it is changed later.
    await expect(box.getByTestId('your-docs-edited-in-driver_min_age')).toHaveAttribute('href', `/${LOCALE}/staff/company#driver-requirements`);
    await expect(box.getByTestId('your-docs-edited-in-pickup_time')).toHaveAttribute('href', `/${LOCALE}/staff/company#pickup-return`);
  }
  {
    await box.getByTestId('your-docs-wrong-pickup_time').click();
    await expect(row('pickup_time')).toHaveAttribute('data-decision', 'fix');
    const input = box.getByTestId('your-docs-value-pickup_time');
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
    await input.fill('15:00');
  }
  if (await row('email').count()) await expect(row('email')).toHaveAttribute('data-decision', 'open');

  await box.getByTestId('your-docs-save').click();
  await expect(box.getByTestId('your-docs-msg')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });

  const { data } = await db.from('company_settings').select('pickup_time, driver_min_age').eq('id', DEMO_COMPANY_ID).single();
  expect(data!.driver_min_age).toBe(24);
  expect(String(data!.pickup_time).startsWith('15:00')).toBe(true);
  // Left open (no ✓ / ✗): the email stays as it was.
  expect((await db.from('companies').select('email').eq('id', DEMO_COMPANY_ID).single()).data!.email).toBe(originalEmail);
  // Reading marks the files as read.
  const read = await db.from('company_documents').select('read_at').eq('company_id', DEMO_COMPANY_ID).like('file_name', 'e2e-%');
  expect((read.data ?? []).every((d) => d.read_at !== null)).toBe(true);

  // One place for documents: the list says what they fill in and links to each page.
  const next = box.getByTestId('your-docs-next');
  await expect(next).toBeVisible();
  for (const k of ['terms', 'contract', 'settings']) await expect(next.getByTestId(`your-docs-next-${k}`)).toHaveAttribute('data-done', /true|false/);
  await expect(next.getByTestId('your-docs-next-prices-link')).toHaveAttribute('href', `/${LOCALE}/staff/pricing#found-prices`);
  await expect(next.getByTestId('your-docs-next-extras-link')).toHaveAttribute('href', `/${LOCALE}/staff/pricing#found-extras`);
  await expect(next.getByTestId('your-docs-next-faq-link')).toHaveAttribute('href', `/${LOCALE}/staff/guest-content#found-faq`);
});

test('"Make my contract template from this" opens the contract editor with a draft', async ({ page }) => {
  const box = await openDocuments(page);
  const contract = box.getByTestId('your-docs-doc').filter({ hasText: 'e2e-contract.txt' });
  await contract.getByTestId('your-docs-contract').click();
  await expect(page).toHaveURL(/\/staff\/settings\/terms\?draft=1/, { timeout: 30_000 });
  await expect(page.getByTestId('contract-msg')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('contract-body')).toHaveValue(/\{\{signature:renter\}\}/);
  await expect(page.getByTestId('contract-variant')).toHaveValue('individual');
});

test('a stored document can be removed and uploaded again', async ({ page }) => {
  const box = await openDocuments(page);
  const terms = box.getByTestId('your-docs-doc').filter({ hasText: 'e2e-terms.txt' });
  await terms.getByTestId('your-docs-remove').click();
  await page.getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
  await expect(terms).toHaveCount(0, { timeout: 20_000 });
  await expect.poll(async () => (await db.from('company_documents').select('id', { count: 'exact', head: true })
    .eq('company_id', DEMO_COMPANY_ID).eq('file_name', 'e2e-terms.txt')).count).toBe(0);

  await box.getByTestId('your-docs-files').setInputFiles({ name: 'e2e-terms.txt', mimeType: 'text/plain', buffer: Buffer.from(`${TERMS}\nVersion 2.`) });
  await box.getByTestId('your-docs-upload').click();
  await expect(box.getByTestId('your-docs-doc').filter({ hasText: 'e2e-terms.txt' })).toHaveCount(1, { timeout: 30_000 });
});

test('the documents are private: another company folder and signed-out visitors are refused', async ({ playwright, baseURL }) => {
  const other = await db.storage.from('company-documents')
    .upload(`00000000-0000-4000-8000-000000000000/${crypto.randomUUID()}/e2e.txt`, Buffer.from('x'), { contentType: 'text/plain' });
  expect(other.error).not.toBeNull();

  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.post('/api/staff/documents/read', { data: { ids: [crypto.randomUUID()] } })).status()).toBe(401);
  expect((await ctx.post('/api/staff/documents/contract-draft', { data: { id: crypto.randomUUID() } })).status()).toBe(401);
  await ctx.dispose();
});

async function pdf(text: string) {
  const doc = await PDFDocument.create();
  const pg = doc.addPage([595, 842]);
  pg.drawText(text, { x: 40, y: 800, size: 11, font: await doc.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await doc.save());
}
// T&Cs are published from "Your documents" (the Terms page's own upload form is gone).
async function publishPolishTerms(page: Page, text: string, n: number) {
  const box = page.getByTestId('your-docs');
  const name = `e2e-regulamin-v${n}.pdf`;
  await box.getByTestId('your-docs-files').setInputFiles({ name, mimeType: 'application/pdf', buffer: await pdf(text) });
  const pending = box.getByTestId('your-docs-pending-file').filter({ hasText: name });
  await pending.getByTestId('your-docs-pending-kind').selectOption('terms');
  await pending.getByTestId('your-docs-pending-locale').selectOption('pl');
  await box.getByTestId('your-docs-upload').click();
  const doc = box.getByTestId('your-docs-doc').filter({ hasText: name });
  await expect(doc).toHaveCount(1, { timeout: 30_000 });
  await doc.getByTestId('your-docs-terms').click();
  await expect(doc.getByTestId('your-docs-doc-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });
}
const polish = async () => ((await db.from('legal_documents').select('version, retired_at').eq('company_id', DEMO_COMPANY_ID)
  .eq('kind', 'terms').eq('locale', 'pl').order('version')).data ?? []) as { version: number; retired_at: string | null }[];

test('a published T&C version nobody accepted can be deleted; the one before is current again; Stop using retires it', async ({ page }) => {
  test.skip(demoHasPolishTerms, 'demo has Polish T&Cs');
  try {
    await page.goto(`/${LOCALE}/staff/settings/terms`);
    await expect(page.getByTestId('terms-versions')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await publishPolishTerms(page, `E2E regulamin v1 ${Date.now()}`, 1);
    await expect(page.getByTestId('terms-row-pl-1')).toBeVisible({ timeout: 20_000 });
    await publishPolishTerms(page, `E2E regulamin v2 ${Date.now()}`, 2);
    await expect(page.getByTestId('terms-row-pl-2')).toBeVisible({ timeout: 20_000 });

    await page.getByTestId('terms-row-pl-2').getByTestId('legal-delete').click();
    await page.getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
    // v2 is gone; v1's text is current again as a new row (published rows are never edited in place).
    // It takes the next free number, 2 again: nobody accepted the deleted v2, so nothing points to it.
    await expect.poll(polish, { timeout: 20_000 }).toEqual([
      { version: 1, retired_at: expect.any(String) },
      { version: 2, retired_at: null },
    ]);
    // Reload so the row is the restored version, not the deleted one still on screen.
    await page.reload();
    await expect(page.getByTestId('terms-versions')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await expect(page.getByTestId('terms-row-pl-2')).toBeVisible({ timeout: 20_000 });

    await page.getByTestId('terms-row-pl-2').getByTestId('legal-stop').click();
    await page.getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
    await expect.poll(async () => (await polish()).every((r) => r.retired_at !== null), { timeout: 20_000 }).toBe(true);
  } finally {
    await removePolishTerms();
  }
});

test('a T&C version a guest has accepted cannot be deleted', async () => {
  const { data } = await db.from('terms_acceptances').select('legal_document_id').eq('company_id', DEMO_COMPANY_ID).limit(1);
  test.skip(!data?.length, 'no accepted T&Cs in the demo');
  const { error } = await db.rpc('delete_legal_version', { p_id: data![0].legal_document_id });
  expect(error?.message ?? '').toMatch(/in_use/);
});
