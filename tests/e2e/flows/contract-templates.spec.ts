import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Digital contracts, Phase 2 PR B (migrations 107/108): contract templates, their PDF preview, contract
// defaults, the company's own contract codes for extras/packages/fees, and the contract functions.
// Alpine demo company only. The test template is Czech + company with a fixed text, so after the
// first run publishing it again is "unchanged" and no new versions pile up. One throwaway booking
// (deleted afterwards, its contracts go with it); contract defaults are put back afterwards.

const LOCALE = 'en';
const BODY = [
  '# E2E SMLOUVA',
  '## Článek 1 | Strany',
  '| PRONAJÍMATEL | NÁJEMCE |',
  '| Alpine demo | {{renter.company_name}} |',
  'Rezervace {{booking.number}}, vozidlo {{vehicle.make_model}} ({{vehicle.plate}}).',
  'GPS: {{box:vehicle.gps}} Ano {{box:!vehicle.gps}} Ne',
  'Stav km: {{ask.km_start|0}}, zaplaceno: {{box:ask.paid}}',
  '{{extras.table}}',
  '| Podpis: {{signature:staff}} | Podpis: {{signature:renter}} |',
].join('\n');

test.describe.configure({ mode: 'serial' });
test.skip(DEMO_COMPANY_ID !== ALPINE_B_DEMO_ID, 'publishes E2E test documents: Demo B only, so the Alpine demo keeps its sample terms and contract');

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking | null = null;
let savedDefaults: Record<string, unknown> | null = null;
const createdCharges: string[] = [];

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data } = await db.from('company_settings')
    .select('contract_pickup_place, contract_pickup_time, contract_return_time').eq('id', DEMO_COMPANY_ID).single();
  savedDefaults = data;
});

test.afterAll(async () => {
  if (!db) return;
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (savedDefaults) await db.from('company_settings').update(savedDefaults).eq('id', DEMO_COMPANY_ID);
  if (createdCharges.length) await db.from('booking_charges').delete().in('id', createdCharges).eq('company_id', DEMO_COMPANY_ID);
});

test('managers publish a contract template; the same text again is "unchanged"', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/terms`); // sets up the session for page.request
  const first = await page.request.post('/api/staff/legal/contracts', { data: { variant: 'company', locale: 'cs', title: 'E2E smlouva', body: BODY } });
  expect(first.status()).toBe(200);
  const a = await first.json();
  expect(a.version).toBeGreaterThanOrEqual(1);

  const again = await page.request.post('/api/staff/legal/contracts', { data: { variant: 'company', locale: 'cs', title: 'E2E smlouva', body: BODY } });
  expect(await again.json()).toMatchObject({ unchanged: true, version: a.version });

  const { data: cur } = await db.from('legal_documents').select('version, template_body, retired_at, sha256')
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'contract').eq('variant', 'company').eq('locale', 'cs').is('retired_at', null).single();
  expect(cur).toMatchObject({ version: a.version, template_body: BODY });
  expect(cur!.sha256).toMatch(/^[0-9a-f]{64}$/);
});

test('templates with unknown fields or without both signatures are refused', async ({ page, playwright, baseURL }) => {
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  const bad = await page.request.post('/api/staff/legal/contracts', {
    data: { variant: 'company', locale: 'cs', title: 'E2E', body: BODY.replace('{{signature:renter}}', '{{nope.field}}') },
  });
  expect(bad.status()).toBe(400);
  const out = await bad.json();
  expect(out.error).toBe('template_problems');
  expect(out.problems).toEqual(expect.arrayContaining([
    { code: 'missing_signature', key: 'renter' },
    { code: 'unknown_field', key: 'nope.field' },
  ]));

  // Extras must use a contract code the company set on the Pricing page.
  const noCode = await page.request.post('/api/staff/legal/contracts', {
    data: { variant: 'company', locale: 'cs', title: 'E2E', body: `${BODY}
VIP: {{box:extra.zz_no_such_code}} {{extra.zz_no_such_code.price}}` },
  });
  expect(noCode.status()).toBe(400);
  expect((await noCode.json()).problems).toEqual([{ code: 'unknown_extra', key: 'zz_no_such_code' }]);

  // The database refuses it too, even when called directly.
  const direct = await db.rpc('publish_contract_template', { p_variant: 'company', p_locale: 'cs', p_title: 'E2E', p_body: BODY.replace('{{signature:staff}}', '') });
  expect(direct.error?.message).toContain('invalid_input');

  // No session: refused.
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.post('/api/staff/legal/contracts', { data: { variant: 'company', locale: 'cs', title: 'E2E', body: BODY } })).status()).toBe(401);
  expect((await ctx.post('/api/staff/legal/contracts/preview', { data: { locale: 'cs', body: BODY } })).status()).toBe(401);
  await ctx.dispose();
});

test('nobody writes templates directly; a published template never changes', async () => {
  const anonCall = await anon.rpc('publish_contract_template', { p_variant: 'company', p_locale: 'cs', p_title: 'E2E', p_body: BODY });
  expect(anonCall.error).not.toBeNull();

  const insert = await db.from('legal_documents').insert({
    company_id: DEMO_COMPANY_ID, kind: 'contract', variant: 'company', locale: 'cs', version: 999, title: 'E2E', template_body: BODY, sha256: 'a'.repeat(64),
  });
  expect(insert.error).not.toBeNull();

  const { data: upd } = await db.from('legal_documents').update({ template_body: `${BODY}\nchanged` })
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'contract').eq('variant', 'company').eq('locale', 'cs').select('id');
  expect(upd ?? []).toHaveLength(0);
});

test('the preview renders a PDF with a made-up booking', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  const res = await page.request.post('/api/staff/legal/contracts/preview', { data: { locale: 'cs', body: BODY } });
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/pdf');
  const pdf = await res.body();
  expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  expect(pdf.length).toBeGreaterThan(2000);
});

test('the editor shows problems, previews, and saves the contract defaults', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  const section = page.getByTestId('contracts-section');
  await expect(section).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });

  // Choosing type and language opens the current version.
  await page.getByTestId('contract-variant').selectOption('company');
  await page.getByTestId('contract-locale').selectOption('cs');
  await expect(page.getByTestId('contract-body')).toHaveValue(BODY);
  await expect(page.getByTestId('contract-title')).toHaveValue('E2E smlouva');

  // Problems are listed before anything is sent.
  await page.getByTestId('contract-body').fill(BODY.replace('{{signature:staff}}', '{{box:nope}}'));
  await page.getByTestId('contract-publish').click();
  const problems = page.getByTestId('contract-problems');
  await expect(problems.locator('[data-code="missing_signature"]')).toBeVisible();
  await expect(problems.locator('[data-code="unknown_box"]')).toBeVisible();

  // Same text as published: "unchanged".
  await page.getByTestId('contract-body').fill(BODY);
  await page.getByTestId('contract-publish').click();
  await expect(page.getByTestId('contract-msg')).toContainText('No changes', { timeout: 15_000 });

  // The preview button renders the PDF (it opens in a new tab).
  page.context().on('page', (p) => { p.close().catch(() => {}); });
  const [preview] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/staff/legal/contracts/preview'), { timeout: 30_000 }),
    page.getByTestId('contract-preview').click(),
  ]);
  expect(preview.status()).toBe(200);
  await expect(page.getByTestId('contract-error')).toHaveCount(0);

  // Contract defaults: only the signing mode here; place and times live on Company → Pickup & return.
  await expect(page.getByTestId('contract-defaults-company-link')).toHaveAttribute('href', `/${LOCALE}/staff/company#pickup-return`);
  await page.getByTestId('contract-defaults-save').click();
  await expect(page.getByTestId('contract-defaults-msg')).toBeVisible({ timeout: 15_000 });
});

test('contracts: one open per booking, drafts editable, signing needs the files, managers void', async () => {
  tb = await createTestBooking(db);

  const start = await db.rpc('start_contract', { p_booking_id: tb.bookingId, p_variant: 'company', p_locale: 'cs' });
  expect(start.data).toMatchObject({ ok: true, status: 'draft' });
  const id = start.data.contract_id as string;
  const again = await db.rpc('start_contract', { p_booking_id: tb.bookingId, p_variant: 'company', p_locale: 'cs' });
  expect(again.data).toMatchObject({ ok: true, contract_id: id });

  // No template for this type + language: refused.
  const none = await db.rpc('start_contract', { p_booking_id: tb.bookingId, p_variant: 'individual', p_locale: 'pl' });
  const hasPl = await db.from('legal_documents').select('id').eq('company_id', DEMO_COMPANY_ID).eq('kind', 'contract')
    .eq('variant', 'individual').eq('locale', 'pl').is('retired_at', null);
  if ((hasPl.data ?? []).length === 0) expect(none.data).toMatchObject({ ok: false, error: 'no_template' });

  expect((await db.rpc('save_contract_draft', { p_contract_id: id, p_values: { 'travel.countries': 'Rakousko' } })).data).toEqual({ ok: true });

  const prefix = `${DEMO_COMPANY_ID}/${tb.bookingId}/contracts/${id}/`;
  const sign = (paths: [string, string, string]) => db.rpc('sign_contract', {
    p_contract_id: id, p_values: {}, p_guest_name: 'E2E Guest', p_staff_name: 'E2E Staff',
    p_guest_signature_path: paths[0], p_staff_signature_path: paths[1], p_pdf_path: paths[2], p_pdf_sha256: 'b'.repeat(64),
    p_consent_text: 'E2E consent', p_presign_sha256: 'c'.repeat(64), p_id_document_type: 'id_card', p_id_document_last4: '1234',
  });
  expect((await sign([`${prefix}g.png`, `${prefix}s.png`, `${prefix}c.pdf`])).data).toMatchObject({ ok: false, error: 'file_missing' });
  expect((await sign(['other/g.png', `${prefix}s.png`, `${prefix}c.pdf`])).data).toMatchObject({ ok: false, error: 'invalid_input' });

  // Nobody changes contracts directly, and anonymous visitors see nothing.
  const { data: direct } = await db.from('contracts').update({ status: 'signed' }).eq('id', id).select('id');
  expect(direct ?? []).toHaveLength(0);
  expect((await anon.from('contracts').select('id').limit(1)).data ?? []).toHaveLength(0);
  expect((await anon.rpc('start_contract', { p_booking_id: tb.bookingId, p_variant: 'company', p_locale: 'cs' })).error).not.toBeNull();

  // Files for another company's folder are refused by storage.
  const up = await db.storage.from('booking-documents').upload(`00000000-0000-4000-8000-000000000000/${tb.bookingId}/contracts/${id}/x.png`, Buffer.from('x'), { contentType: 'image/png' });
  expect(up.error).not.toBeNull();

  expect((await db.rpc('void_contract', { p_contract_id: id, p_reason: 'E2E test' })).data).toEqual({ ok: true });
  const fresh = await db.rpc('start_contract', { p_booking_id: tb.bookingId, p_variant: 'company', p_locale: 'cs' });
  expect(fresh.data).toMatchObject({ ok: true, status: 'draft' });
  expect(fresh.data.contract_id).not.toBe(id);

  const { data: events } = await db.from('contract_events').select('event').eq('contract_id', id).order('at');
  expect((events ?? []).map((e) => e.event)).toEqual(['created', 'voided']);
});

test('extras, packages and fees get a contract code (unique per company, lowercase slug)', async ({ page }) => {
  const RUN = Date.now().toString(36);
  const code = `e2e_${RUN}`;
  // The Pricing page wants a name in each of the company's languages.
  const names = (n: string) => ({ en: n, sk: n, cs: n, de: n, pl: n });
  const a = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'package', name_i18n: names(`E2E-VIP-${RUN}`), calc: 'per_booking', amount: 1, active: false, contract_code: code,
  }).select('id').single();
  expect(a.error).toBeNull();
  createdCharges.push(a.data!.id);
  // The same code twice in one company is refused…
  const b = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'fee', name_i18n: names(`E2E-FEE-${RUN}`), calc: 'per_booking', amount: 1, active: false, contract_code: code,
  }).select('id').single();
  if (b.data) createdCharges.push(b.data.id);
  expect(b.error).not.toBeNull();
  // …and so is a code that is not a lowercase slug.
  const c = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'fee', name_i18n: names(`E2E-X-${RUN}`), calc: 'per_booking', amount: 1, active: false, contract_code: 'VIP!',
  }).select('id').single();
  if (c.data) createdCharges.push(c.data.id);
  expect(c.error).not.toBeNull();

  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  const card = page.getByTestId(`charge-card-${a.data!.id}`);
  // Fees are one line until Edit; the contract code is under Advanced.
  await card.getByTestId('charge-edit').click({ timeout: 60_000 });
  await card.getByTestId('charge-more').locator('summary').first().click();
  const input = card.getByTestId('charge-contract-code');
  await expect(input).toHaveValue(code, { timeout: 60_000 });
  await input.fill(`${code}_x`);
  await card.getByTestId('charge-save').click();
  await expect(card.getByTestId('charge-msg')).toHaveText('Saved');
  const { data } = await db.from('booking_charges').select('contract_code').eq('id', a.data!.id).single();
  expect(data!.contract_code).toBe(`${code}_x`);

  // The template editor offers the company's codes as chips.
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  await expect(page.getByTestId('contract-codes')).toContainText(`{{box:extra.${code}_x}}`, { timeout: 60_000 });

  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  const card2 = page.getByTestId(`charge-card-${a.data!.id}`);
  await card2.getByTestId('charge-edit').click({ timeout: 60_000 });
  await card2.getByTestId('charge-more').locator('summary').first().click();
  await card2.getByTestId('charge-contract-code').fill('');
  await card2.getByTestId('charge-save').click();
  await expect(card2.getByTestId('charge-msg')).toHaveText('Saved');
  const { data: cleared } = await db.from('booking_charges').select('contract_code').eq('id', a.data!.id).single();
  expect(cleared!.contract_code).toBeNull();
});
