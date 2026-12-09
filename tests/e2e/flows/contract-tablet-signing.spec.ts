import { test, expect, type Page } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import type { SupabaseClient } from '@supabase/supabase-js';

// Digital contracts, PR C2: the tablet signing screen.
// - The contract card on the booking shows the status and starts signing.
// - Five steps: check values (answer questions) → ID check → renter reads → renter consent + signature
//   → staff signature; then the contract is signed and the card offers the signed PDF.
// - Paper mode (per renter type, in Setup → Terms) hides tablet signing.
// Alpine demo company only: the same fixed Czech "individual" template as contract-signing.spec
// (publishing it again is "unchanged"), throwaway bookings deleted afterwards, settings put back.

test.describe.configure({ mode: 'serial' });
test.skip(DEMO_COMPANY_ID !== ALPINE_B_DEMO_ID, 'publishes E2E test documents: Demo B only, so the Alpine demo keeps its sample terms and contract');

const LOCALE = 'en';
const BODY = [
  '# E2E NÁJEMNÍ SMLOUVA',
  'Rezervace {{booking.number}}, nájemce {{renter.full_name}}.',
  'Zaplaceno: {{box:ask.paid}}  Počet nocí nad 10: {{ask.nights_over_10|0}}',
  '| Pronajímatel: {{signature:staff}} | Nájemce: {{signature:renter}} |',
].join('\n');

let db: SupabaseClient;
const bookings: TestBooking[] = [];
let saved: { contract_signing_mode: string; contract_signing_mode_company: string } | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data } = await db.from('company_settings').select('contract_signing_mode, contract_signing_mode_company').eq('id', DEMO_COMPANY_ID).single();
  saved = data;
  await db.from('company_settings').update({ contract_signing_mode: 'tablet' }).eq('id', DEMO_COMPANY_ID);
});

test.afterAll(async () => {
  if (!db) return;
  if (saved) await db.from('company_settings').update(saved).eq('id', DEMO_COMPANY_ID);
  if (bookings.length) await db.from('bookings').delete().in('id', bookings.map((b) => b.bookingId)).eq('company_id', DEMO_COMPANY_ID);
});

async function setup(page: Page): Promise<TestBooking> {
  await page.goto(`/${LOCALE}/staff/operations`);
  const pub = await page.request.post('/api/staff/legal/contracts', { data: { variant: 'individual', locale: 'cs', title: 'E2E smlouva (FO)', body: BODY } });
  expect(pub.status()).toBe(200);
  const booking = await createTestBooking(db);
  bookings.push(booking);
  return booking;
}

async function draw(page: Page, testId: string) {
  const pad = page.getByTestId(testId);
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 120);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(box.x + 30 + i * 15, box.y + 120 - (i % 2 ? 40 : 0), { steps: 2 });
  await page.mouse.up();
}

test('staff and renter sign the contract on the tablet, step by step', async ({ page }) => {
  const booking = await setup(page);
  await page.goto(`/${LOCALE}/staff/bookings/${booking.bookingId}`);
  // Vercel's preview toolbar (preview deployments only) covers the bottom corner where Next sits.
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId('contract-card');
  await expect(card).toHaveAttribute('data-status', 'none', { timeout: 20_000 });
  await expect(card).toHaveAttribute('data-mode', 'tablet');
  const lang = page.getByTestId('contract-card-locale');
  if (await lang.isVisible()) await lang.selectOption('cs');
  await page.getByTestId('contract-card-sign').click();

  // 1. Check: the template's questions, starting at their defaults.
  const flow = page.getByTestId('contract-signing');
  await expect(flow).toHaveAttribute('data-step', 'check');
  await expect(page.getByTestId('contract-value-ask.nights_over_10')).toHaveValue('0');
  await page.getByTestId('contract-value-ask.nights_over_10').fill('3');
  await page.getByTestId('contract-value-ask.paid').check();
  await page.getByTestId('contract-signing-next').click();

  // 2. ID check: both the type and the last 4 characters are required.
  await expect(flow).toHaveAttribute('data-step', 'id');
  await page.getByTestId('contract-signing-next').click();
  await expect(page.getByTestId('contract-signing-error')).toBeVisible();
  await page.getByTestId('contract-id-type').selectOption('passport');
  await page.getByTestId('contract-id-last4').fill('9z8y');
  await page.getByTestId('contract-signing-next').click();

  // 3. The renter reads the contract with the values filled in; the exact PDF can be opened.
  await expect(flow).toHaveAttribute('data-step', 'read');
  const text = page.getByTestId('contract-text');
  await expect(text).toContainText('E2E NÁJEMNÍ SMLOUVA');
  await expect(text).toContainText(booking.bookingNumber);
  await expect(text).toContainText('3');
  await expect(page.getByTestId('contract-open-pdf')).toHaveAttribute('href', /^blob:/);
  await page.getByTestId('contract-signing-next').click();

  // 4. Renter: consent (in the contract's language), name, signature.
  await expect(flow).toHaveAttribute('data-step', 'guest');
  await expect(page.getByTestId('contract-consent-text')).toContainText(booking.bookingNumber);
  await expect(page.getByTestId('contract-consent-text')).toContainText('elektronickým podpisem');
  await page.getByTestId('contract-signing-next').click();
  await expect(page.getByTestId('contract-signing-error')).toBeVisible();
  await page.getByTestId('contract-consent').check();
  await page.getByTestId('contract-guest-name').fill('E2E Tablet Renter');
  await draw(page, 'contract-guest-signature');
  await page.getByTestId('contract-signing-next').click();

  // 5. Staff: name and signature, then sign.
  await expect(flow).toHaveAttribute('data-step', 'staff');
  await page.getByTestId('contract-staff-name').fill('E2E Tablet Staff');
  await draw(page, 'contract-staff-signature');
  await page.getByTestId('contract-signing-next').click();
  await expect(flow).toHaveAttribute('data-step', 'done', { timeout: 30_000 });
  await expect(page.getByTestId('contract-signed')).toBeVisible();
  await page.getByTestId('contract-signing-close').click();

  await expect(card).toHaveAttribute('data-status', 'signed', { timeout: 20_000 });
  await expect(page.getByTestId('contract-card-pdf')).toHaveAttribute('href', /booking-documents/);
  await expect(page.getByTestId('contract-card-sign')).toHaveCount(0);

  // What was signed: the answers, the ID check and the consent shown to the renter.
  const { data: c } = await db.from('contracts').select('id, status, locale, field_values').eq('booking_id', booking.bookingId).neq('status', 'void').single();
  expect(c).toMatchObject({ status: 'signed', locale: 'cs' });
  expect(c!.field_values).toMatchObject({ 'ask.nights_over_10': '3', 'ask.paid': true, 'booking.number': booking.bookingNumber });
  const { data: sigs } = await db.from('contract_signatures')
    .select('signer_role, signer_name, consent_text, id_document_type, id_document_last4').eq('contract_id', c!.id);
  const guest = (sigs ?? []).find((s) => s.signer_role === 'guest');
  expect(guest).toMatchObject({ signer_name: 'E2E Tablet Renter', id_document_type: 'passport', id_document_last4: '9Z8Y' });
  expect(guest!.consent_text).toContain(booking.bookingNumber);
  expect((sigs ?? []).find((s) => s.signer_role === 'staff')).toMatchObject({ signer_name: 'E2E Tablet Staff' });
});

test('the contract route fills values from the booking and is limited to signed-in staff', async ({ page, playwright, baseURL }) => {
  const booking = await setup(page);
  const res = await page.request.post(`/api/staff/bookings/${booking.bookingId}/contract`, { data: { locale: 'cs' } });
  expect(res.status()).toBe(200);
  const out = await res.json();
  expect(out).toMatchObject({ locale: 'cs', variant: 'individual', mode: 'tablet' });
  expect(out.values['booking.number']).toBe(booking.bookingNumber);
  expect(out.questions.map((q: { name: string }) => q.name)).toEqual(['paid', 'nights_over_10']);
  const status = await (await page.request.get(`/api/staff/bookings/${booking.bookingId}/contract`)).json();
  expect(status).toMatchObject({ status: 'draft', contractId: out.contractId });

  expect((await page.request.get('/api/staff/bookings/00000000-0000-4000-8000-000000000000/contract')).status()).toBe(404);
  // Signed out, but still past Vercel's preview protection (so the answer comes from our route).
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.get(`/api/staff/bookings/${booking.bookingId}/contract`)).status()).toBe(401);
  expect((await ctx.post(`/api/staff/bookings/${booking.bookingId}/contract`, { data: {} })).status()).toBe(401);
  await ctx.dispose();
});

test('paper signing is set per renter type in Setup and hides tablet signing', async ({ page }) => {
  const booking = await setup(page);
  try {
    await page.goto(`/${LOCALE}/staff/settings/terms`);
    const individual = page.getByTestId('contract-signing-mode-individual');
    await expect(individual).toHaveValue('tablet', { timeout: 20_000 });
    await individual.selectOption('paper');
    await page.getByTestId('contract-defaults-save').click();
    await expect(page.getByTestId('contract-defaults-msg')).toBeVisible();
    const { data } = await db.from('company_settings').select('contract_signing_mode').eq('id', DEMO_COMPANY_ID).single();
    expect(data!.contract_signing_mode).toBe('paper');

    await page.goto(`/${LOCALE}/staff/bookings/${booking.bookingId}`);
    const card = page.getByTestId('contract-card');
    await expect(card).toHaveAttribute('data-mode', 'paper', { timeout: 20_000 });
    await expect(page.getByTestId('contract-card-paper')).toBeVisible();
    await expect(page.getByTestId('contract-card-sign')).toHaveCount(0);
  } finally {
    await db.from('company_settings').update({ contract_signing_mode: 'tablet' }).eq('id', DEMO_COMPANY_ID);
  }
});
