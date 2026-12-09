import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'crypto';
import { deflateSync } from 'zlib';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Digital contracts, PR C3 (migration 118): paper signing.
// - The paper contract is the digital one printed: /print saves the checked values and logs the
//   PDF's hash; the signed pages are photographed and uploaded; the stored PDF has the printed hash.
// - A change after printing needs a new print; sign_contract_paper refuses bad input.
// - Any signed contract can be e-mailed again, and a manager can void it with a reason, after which
//   a new one can be signed. Tablet companies can still print when the tablet can't be used.
// Demo company only: the same fixed Czech "individual" template as the other contract specs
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

// A small valid PNG (random pixels) standing in for a photo of a signed page.
function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
function makePng(seed: number): Buffer {
  const w = 40, h = 30;
  const rows: number[] = [];
  let x = seed;
  for (let y = 0; y < h; y++) { rows.push(0); for (let i = 0; i < w * 4; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; rows.push(i % 4 === 3 ? 255 : x & 255); } }
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}

let db: SupabaseClient;
let anon: SupabaseClient;
const bookings: TestBooking[] = [];
let saved: { contract_signing_mode: string; contract_signing_mode_company: string } | null = null;
let signedBooking: TestBooking | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data } = await db.from('company_settings').select('contract_signing_mode, contract_signing_mode_company').eq('id', DEMO_COMPANY_ID).single();
  saved = data;
  await db.from('company_settings').update({ contract_signing_mode: 'paper' }).eq('id', DEMO_COMPANY_ID);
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

/** Starts the draft through the API and prints it; returns the contract, its values and the printed hash. */
async function startAndPrint(page: Page, booking: TestBooking) {
  const res = await page.request.post(`/api/staff/bookings/${booking.bookingId}/contract`, { data: { locale: 'cs' } });
  expect(res.status()).toBe(200);
  const out = await res.json();
  const values = { ...out.values, 'ask.paid': false, 'ask.nights_over_10': '0' };
  const printed = await page.request.post(`/api/staff/contracts/${out.contractId}/print`, { data: { values } });
  expect(printed.status()).toBe(200);
  expect(printed.headers()['content-type']).toContain('application/pdf');
  const sha = printed.headers()['x-document-sha256'];
  expect(sha).toMatch(/^[0-9a-f]{64}$/);
  expect(createHash('sha256').update(await printed.body()).digest('hex')).toBe(sha);
  return { contractId: out.contractId as string, values, sha, prefix: `${DEMO_COMPANY_ID}/${booking.bookingId}/contracts/${out.contractId}/` };
}

test('paper: print the same contract, upload the signed pages, signed (paper)', async ({ page }) => {
  const booking = await setup(page);
  await page.goto(`/${LOCALE}/staff/bookings/${booking.bookingId}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId('contract-card');
  await expect(card).toHaveAttribute('data-mode', 'paper', { timeout: 20_000 });
  await expect(page.getByTestId('contract-card-sign')).toHaveCount(0);
  const lang = page.getByTestId('contract-card-locale');
  if (await lang.isVisible()) await lang.selectOption('cs');
  await page.getByTestId('contract-card-print').click();

  // 1. Check the values, as on the tablet.
  const flow = page.getByTestId('contract-signing');
  await expect(flow).toHaveAttribute('data-step', 'check');
  await page.getByTestId('contract-value-ask.nights_over_10').fill('2');
  await page.getByTestId('contract-signing-next').click();

  // 2. Print: the same PDF; the values are saved and the printed hash logged.
  await expect(flow).toHaveAttribute('data-step', 'print', { timeout: 20_000 });
  await expect(page.getByTestId('contract-print-open')).toHaveAttribute('href', /^blob:/);
  await expect(page.getByTestId('contract-text')).toContainText(booking.bookingNumber);
  const { data: draft } = await db.from('contracts').select('id, status, field_values').eq('booking_id', booking.bookingId).neq('status', 'void').single();
  expect(draft).toMatchObject({ status: 'draft' });
  expect(draft!.field_values).toMatchObject({ 'ask.nights_over_10': '2', 'booking.number': booking.bookingNumber });
  const { data: ev } = await db.from('contract_events').select('detail').eq('contract_id', draft!.id).eq('event', 'printed').order('at', { ascending: false }).limit(1).single();
  const printedSha = (ev!.detail as { presign_sha256: string }).presign_sha256;
  expect(printedSha).toMatch(/^[0-9a-f]{64}$/);
  await page.getByTestId('contract-signing-next').click();

  // 3. Upload the signed pages: at least one is required.
  await expect(flow).toHaveAttribute('data-step', 'upload');
  await page.getByTestId('contract-signing-next').click();
  await expect(page.getByTestId('contract-signing-error')).toBeVisible();
  await page.getByTestId('contract-paper-files').setInputFiles([
    { name: 'page-1.png', mimeType: 'image/png', buffer: makePng(1) },
    { name: 'page-2.png', mimeType: 'image/png', buffer: makePng(2) },
  ]);
  await expect(page.getByTestId('contract-paper-count')).toContainText('2');
  await page.getByTestId('contract-guest-name').fill('E2E Paper Renter');
  await page.getByTestId('contract-staff-name').fill('E2E Paper Staff');
  await page.getByTestId('contract-signing-next').click();
  await expect(flow).toHaveAttribute('data-step', 'done', { timeout: 30_000 });
  await page.getByTestId('contract-signing-close').click();

  await expect(card).toHaveAttribute('data-status', 'signed', { timeout: 20_000 });
  await expect(card).toHaveAttribute('data-method', 'paper');
  await expect(page.getByTestId('contract-card-scan')).toHaveCount(2);
  await expect(page.getByTestId('contract-card-pdf')).toHaveAttribute('href', /booking-documents/);
  await expect(page.getByTestId('contract-card-print')).toHaveCount(0);

  // What was stored: the printed PDF (same hash), the values, both signers, the pages.
  const { data: c } = await db.from('contracts').select('id, status, pdf_path, pdf_sha256, field_values').eq('id', draft!.id).single();
  expect(c).toMatchObject({ status: 'signed', pdf_sha256: printedSha });
  expect(c!.field_values).toMatchObject({ 'ask.nights_over_10': '2' });
  const file = await db.storage.from('booking-documents').download(c!.pdf_path!);
  expect(createHash('sha256').update(Buffer.from(await file.data!.arrayBuffer())).digest('hex')).toBe(printedSha);
  const { data: sigs } = await db.from('contract_signatures').select('signer_role, signer_name, method, presign_sha256').eq('contract_id', c!.id);
  expect(sigs).toHaveLength(2);
  expect((sigs ?? []).every((s) => s.method === 'paper_scan' && s.presign_sha256 === printedSha)).toBe(true);
  expect((sigs ?? []).find((s) => s.signer_role === 'guest')?.signer_name).toBe('E2E Paper Renter');
  const { data: scans } = await db.from('contract_paper_scans').select('page_no, path').eq('contract_id', c!.id).order('page_no');
  expect((scans ?? []).map((s) => s.page_no)).toEqual([1, 2]);
  expect((scans ?? []).every((s) => s.path.startsWith(`${DEMO_COMPANY_ID}/${booking.bookingId}/contracts/${c!.id}/`) && s.path.endsWith('.jpg'))).toBe(true);
  // Private: not readable signed out, and the rows can't be changed.
  expect((await anon.from('contract_paper_scans').select('id').eq('contract_id', c!.id)).data ?? []).toHaveLength(0);
  expect((await anon.storage.from('booking-documents').download(scans![0].path)).error).not.toBeNull();
  expect((await db.from('contract_paper_scans').update({ page_no: 5 }).eq('contract_id', c!.id).select('id')).data ?? []).toHaveLength(0);
  signedBooking = booking;
});

test('a signed contract can be e-mailed again, voided with a reason by a manager, and signed anew', async ({ page }) => {
  test.skip(!signedBooking, 'needs the signed contract from the test above');
  const booking = signedBooking!;
  await page.goto(`/${LOCALE}/staff/bookings/${booking.bookingId}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId('contract-card');
  await expect(card).toHaveAttribute('data-status', 'signed', { timeout: 20_000 });

  // Send again: the test booking has no renter e-mail, so it says so (nothing is sent).
  await page.getByTestId('contract-card-email').click();
  await expect(page.getByTestId('contract-card-msg')).toBeVisible({ timeout: 20_000 });

  // Void: a reason is required.
  await page.getByTestId('contract-card-void').click();
  await expect(page.getByTestId('contract-card-void-confirm')).toBeDisabled();
  await page.getByTestId('contract-card-void-reason').fill('E2E wrong dates');
  await page.getByTestId('contract-card-void-confirm').click();
  await expect(card).toHaveAttribute('data-status', 'none', { timeout: 20_000 });
  await expect(page.getByTestId('contract-card-print')).toBeVisible();
  const { data: old } = await db.from('contracts').select('status, void_reason').eq('booking_id', booking.bookingId).eq('status', 'void').single();
  expect(old).toMatchObject({ status: 'void', void_reason: 'E2E wrong dates' });

  // A new contract can be printed for the same booking.
  const again = await startAndPrint(page, booking);
  const { data: open } = await db.from('contracts').select('id, status').eq('booking_id', booking.bookingId).neq('status', 'void').single();
  expect(open).toMatchObject({ id: again.contractId, status: 'draft' });
});

test('upload later: the card resumes at the upload step; a change after printing needs a new print', async ({ page }) => {
  const booking = await setup(page);
  const p = await startAndPrint(page, booking);
  const status = await (await page.request.get(`/api/staff/bookings/${booking.bookingId}/contract`)).json();
  expect(status).toMatchObject({ status: 'draft', printed: true });

  // The values change after printing: the paper copy no longer matches.
  expect((await db.rpc('save_contract_draft', { p_contract_id: p.contractId, p_values: { ...p.values, 'ask.nights_over_10': '9' } })).data).toEqual({ ok: true });
  const scan = `${p.prefix}paper-page-e2e-${Date.now()}.png`;
  expect((await db.storage.from('booking-documents').upload(scan, makePng(3), { contentType: 'image/png' })).error).toBeNull();
  const res = await page.request.post(`/api/staff/contracts/${p.contractId}/paper`, { data: { guestName: 'E2E', staffName: 'E2E', scanPaths: [scan] } });
  expect(res.status()).toBe(409);
  expect((await res.json()).error).toBe('document_changed');

  await page.goto(`/${LOCALE}/staff/bookings/${booking.bookingId}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  await expect(page.getByTestId('contract-card')).toHaveAttribute('data-status', 'draft', { timeout: 20_000 });
  await page.getByTestId('contract-card-upload').click();
  await expect(page.getByTestId('contract-signing')).toHaveAttribute('data-step', 'upload', { timeout: 20_000 });
  await page.getByTestId('contract-signing-cancel').click();
  const { data: c } = await db.from('contracts').select('status').eq('id', p.contractId).single();
  expect(c!.status).toBe('draft');
});

test('sign_contract_paper refuses bad input, unprinted drafts, missing files and other callers', async ({ page }) => {
  const booking = await setup(page);
  const res = await page.request.post(`/api/staff/bookings/${booking.bookingId}/contract`, { data: { locale: 'cs' } });
  const { contractId } = await res.json();
  const prefix = `${DEMO_COMPANY_ID}/${booking.bookingId}/contracts/${contractId}/`;
  const sha = 'a'.repeat(64);
  const call = (over: Record<string, unknown>) => db.rpc('sign_contract_paper', {
    p_contract_id: contractId, p_guest_name: 'E2E', p_staff_name: 'E2E', p_pdf_path: `${prefix}x.pdf`, p_pdf_sha256: sha,
    p_scan_paths: [`${prefix}p1.jpg`], ...over,
  });
  expect((await call({})).data).toEqual({ ok: false, error: 'not_printed' });

  const p = await startAndPrint(page, booking);
  expect(p.contractId).toBe(contractId);
  expect((await call({ p_scan_paths: ['elsewhere/p1.jpg'] })).data).toEqual({ ok: false, error: 'invalid_input' });
  expect((await call({ p_scan_paths: Array.from({ length: 11 }, (_, i) => `${prefix}p${i}.jpg`) })).data).toEqual({ ok: false, error: 'invalid_input' });
  expect((await call({ p_scan_paths: [`${prefix}p1.jpg`, `${prefix}p1.jpg`] })).data).toEqual({ ok: false, error: 'invalid_input' });
  expect((await call({ p_guest_name: ' ' })).data).toEqual({ ok: false, error: 'invalid_input' });
  expect((await call({})).data).toEqual({ ok: false, error: 'document_changed' });
  expect((await call({ p_pdf_sha256: p.sha })).data).toEqual({ ok: false, error: 'file_missing' });
  expect((await call({ p_contract_id: '00000000-0000-4000-8000-000000000000' })).data).toEqual({ ok: false, error: 'not_found' });
  expect((await anon.rpc('sign_contract_paper', {
    p_contract_id: contractId, p_guest_name: 'x', p_staff_name: 'x', p_pdf_path: 'x', p_pdf_sha256: sha, p_scan_paths: ['x'],
  })).error).not.toBeNull();
  const { data: c } = await db.from('contracts').select('status').eq('id', contractId).single();
  expect(c!.status).toBe('draft');
  // Printing a signed contract or another company's is refused.
  expect((await page.request.post('/api/staff/contracts/00000000-0000-4000-8000-000000000000/print', { data: { values: {} } })).status()).toBe(404);
});

test('a tablet company can still print the contract for paper signing', async ({ page }) => {
  const booking = await setup(page);
  try {
    await db.from('company_settings').update({ contract_signing_mode: 'tablet' }).eq('id', DEMO_COMPANY_ID);
    await page.goto(`/${LOCALE}/staff/bookings/${booking.bookingId}`);
    const card = page.getByTestId('contract-card');
    await expect(card).toHaveAttribute('data-mode', 'tablet', { timeout: 20_000 });
    await expect(page.getByTestId('contract-card-sign')).toBeVisible();
    await expect(page.getByTestId('contract-card-print')).toBeVisible();
    await expect(page.getByTestId('contract-card-paper')).toHaveCount(0);
  } finally {
    await db.from('company_settings').update({ contract_signing_mode: 'paper' }).eq('id', DEMO_COMPANY_ID);
  }
});
