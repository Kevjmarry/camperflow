import { test, expect } from '@playwright/test';
import { createHash } from 'crypto';
import { deflateSync } from 'zlib';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Digital contracts, PR C1 (migration 109): tablet signing on the server.
// - /document returns the contract the renter sees, with a repeatable SHA-256, and logs 'viewed'.
// - /sign refuses a changed document, records consent, ID check and the pre-sign hash, stores the
//   files (which can't then be overwritten or deleted), and locks the contract.
// - 'paper' mode refuses tablet signing.
// Alpine demo company only: one Czech "individual" template (fixed text, so publishing it again is
// "unchanged"), throwaway bookings that are deleted afterwards, the signing mode put back.

test.describe.configure({ mode: 'serial' });
test.skip(DEMO_COMPANY_ID !== ALPINE_B_DEMO_ID, 'publishes E2E test documents: Demo B only, so the Alpine demo keeps its sample terms and contract');

const LOCALE = 'en';
const BODY = [
  '# E2E NÁJEMNÍ SMLOUVA',
  'Rezervace {{booking.number}}, nájemce {{renter.full_name}}.',
  'Zaplaceno: {{box:ask.paid}}  Počet nocí nad 10: {{ask.nights_over_10|0}}',
  '| Pronajímatel: {{signature:staff}} | Nájemce: {{signature:renter}} |',
].join('\n');
const VALUES = { 'booking.number': 'E2E-SIGN', 'renter.full_name': 'E2E Renter', 'ask.paid': true, 'terms.version': 'E2E-1' };
const CONSENT = 'Přečetl/a jsem smlouvu a VOP verze E2E-1 a souhlasím s elektronickým podpisem.';

// A small valid PNG (random pixels), as the tablet's signature pad would send.
function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
function makePng(seed: number): string {
  const w = 24, h = 12;
  const rows: number[] = [];
  let x = seed;
  for (let y = 0; y < h; y++) { rows.push(0); for (let i = 0; i < w * 4; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; rows.push(x & 255); } }
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString('base64')}`;
}

let db: SupabaseClient;
let anonClient: SupabaseClient;
const bookings: TestBooking[] = [];
let savedMode: { contract_signing_mode: string; contract_signing_mode_company: string } | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anonClient = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data } = await db.from('company_settings').select('contract_signing_mode, contract_signing_mode_company').eq('id', DEMO_COMPANY_ID).single();
  savedMode = data;
  await db.from('company_settings').update({ contract_signing_mode: 'tablet' }).eq('id', DEMO_COMPANY_ID);
});

test.afterAll(async () => {
  if (!db) return;
  if (savedMode) await db.from('company_settings').update(savedMode).eq('id', DEMO_COMPANY_ID);
  if (bookings.length) await db.from('bookings').delete().in('id', bookings.map((b) => b.bookingId)).eq('company_id', DEMO_COMPANY_ID);
});

async function newContract(page: import('@playwright/test').Page): Promise<{ id: string; booking: TestBooking }> {
  const pub = await page.request.post('/api/staff/legal/contracts', { data: { variant: 'individual', locale: 'cs', title: 'E2E smlouva (FO)', body: BODY } });
  expect(pub.status()).toBe(200);
  const booking = await createTestBooking(db);
  bookings.push(booking);
  const start = await db.rpc('start_contract', { p_booking_id: booking.bookingId, p_variant: 'individual', p_locale: 'cs' });
  expect(start.data).toMatchObject({ ok: true, status: 'draft' });
  return { id: start.data.contract_id as string, booking };
}

const signBody = (presignSha256: string, over: Record<string, unknown> = {}) => ({
  values: VALUES, guestName: 'E2E Renter', staffName: 'E2E Staff',
  guestSignature: makePng(1), staffSignature: makePng(2),
  consentText: CONSENT, presignSha256, idDocumentType: 'id_card', idDocumentLast4: '12ab', ...over,
});

test('the contract shown before signing has a repeatable fingerprint and is logged as viewed', async ({ page, playwright, baseURL }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const { id } = await newContract(page);

  const a = await page.request.post(`/api/staff/contracts/${id}/document`, { data: { values: VALUES } });
  expect(a.status()).toBe(200);
  expect(a.headers()['content-type']).toContain('application/pdf');
  const hash = a.headers()['x-document-sha256'];
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(createHash('sha256').update(await a.body()).digest('hex')).toBe(hash);
  const b = await page.request.post(`/api/staff/contracts/${id}/document`, { data: { values: VALUES } });
  expect(b.headers()['x-document-sha256']).toBe(hash);
  const changed = await page.request.post(`/api/staff/contracts/${id}/document`, { data: { values: { ...VALUES, 'ask.paid': false } } });
  expect(changed.headers()['x-document-sha256']).not.toBe(hash);

  const { data: events } = await db.from('contract_events').select('event').eq('contract_id', id);
  expect((events ?? []).filter((e) => e.event === 'viewed').length).toBeGreaterThanOrEqual(2);

  expect((await page.request.post(`/api/staff/contracts/${id}/document`, { data: { values: [1, 2] } })).status()).toBe(400);
  // Signed out, but still past Vercel's preview protection (so the answer comes from our route).
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.post(`/api/staff/contracts/${id}/document`, { data: { values: VALUES } })).status()).toBe(401);
  expect((await ctx.post(`/api/staff/contracts/${id}/sign`, { data: signBody(hash) })).status()).toBe(401);
  await ctx.dispose();
});

test('signing needs the exact document shown, then records the evidence and locks everything', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const { id, booking } = await newContract(page);
  const shown = await page.request.post(`/api/staff/contracts/${id}/document`, { data: { values: VALUES } });
  const hash = shown.headers()['x-document-sha256'];

  // The values changed after the renter saw the contract: refused.
  const changed = await page.request.post(`/api/staff/contracts/${id}/sign`, { data: signBody(hash, { values: { ...VALUES, 'ask.paid': false } }) });
  expect(changed.status()).toBe(409);
  expect((await changed.json()).error).toBe('document_changed');
  // Missing consent or ID check, or a signature that isn't a PNG: refused.
  for (const over of [{ consentText: '' }, { idDocumentType: 'library_card' }, { idDocumentLast4: '12345' }, { guestSignature: 'data:image/png;base64,AAAA' }]) {
    expect((await page.request.post(`/api/staff/contracts/${id}/sign`, { data: signBody(hash, over) })).status()).toBe(400);
  }

  const ok = await page.request.post(`/api/staff/contracts/${id}/sign`, { data: signBody(hash) });
  expect(ok.status()).toBe(200);
  const out = await ok.json();
  expect(out.ok).toBe(true);
  expect(out.pdfSha256).toMatch(/^[0-9a-f]{64}$/);

  const { data: c } = await db.from('contracts').select('status, pdf_path, pdf_sha256, signed_at').eq('id', id).single();
  expect(c).toMatchObject({ status: 'signed', pdf_sha256: out.pdfSha256 });
  expect(c!.pdf_path).toContain(`${DEMO_COMPANY_ID}/${booking.bookingId}/contracts/${id}/`);

  const { data: sigs } = await db.from('contract_signatures')
    .select('signer_role, signer_name, method, consent_text, consent_at, presign_sha256, id_document_type, id_document_last4, id_checked_by')
    .eq('contract_id', id).order('signer_role');
  expect(sigs).toHaveLength(2);
  const guest = sigs!.find((s) => s.signer_role === 'guest')!;
  expect(guest).toMatchObject({ signer_name: 'E2E Renter', method: 'tablet', consent_text: CONSENT, presign_sha256: hash, id_document_type: 'id_card', id_document_last4: '12AB' });
  expect(guest.consent_at).not.toBeNull();
  expect(guest.id_checked_by).not.toBeNull();
  expect(sigs!.find((s) => s.signer_role === 'staff')).toMatchObject({ signer_name: 'E2E Staff', presign_sha256: hash });

  // The stored PDF is exactly the one recorded.
  const file = await db.storage.from('booking-documents').download(c!.pdf_path!);
  expect(file.error).toBeNull();
  expect(createHash('sha256').update(Buffer.from(await file.data!.arrayBuffer())).digest('hex')).toBe(out.pdfSha256);

  // Stored files can't be overwritten or deleted; the contract can't be signed twice or edited.
  const over = await db.storage.from('booking-documents').upload(c!.pdf_path!, Buffer.from('%PDF-fake'), { contentType: 'application/pdf', upsert: true });
  expect(over.error).not.toBeNull();
  await db.storage.from('booking-documents').remove([c!.pdf_path!]);
  expect((await db.storage.from('booking-documents').download(c!.pdf_path!)).error).toBeNull();
  const again = await page.request.post(`/api/staff/contracts/${id}/sign`, { data: signBody(hash) });
  expect(again.status()).toBe(409);
  expect((await db.rpc('save_contract_draft', { p_contract_id: id, p_values: { x: 'y' } })).data).not.toEqual({ ok: true });

  const { data: events } = await db.from('contract_events').select('event, detail').eq('contract_id', id).order('at');
  const names = (events ?? []).map((e) => e.event);
  expect(names[0]).toBe('created');
  expect(names).toContain('viewed');
  const signed = (events ?? []).find((e) => e.event === 'signed');
  expect(signed?.detail).toMatchObject({ pdf_sha256: out.pdfSha256, presign_sha256: hash, method: 'tablet' });

  // Anonymous visitors see none of it.
  expect((await anonClient.from('contract_signatures').select('id').eq('contract_id', id)).data ?? []).toHaveLength(0);
  expect((await anonClient.storage.from('booking-documents').download(c!.pdf_path!)).error).not.toBeNull();
});

test('a company on paper signing cannot sign on the tablet', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  const { id } = await newContract(page);
  const hash = (await page.request.post(`/api/staff/contracts/${id}/document`, { data: { values: VALUES } })).headers()['x-document-sha256'];

  await db.from('company_settings').update({ contract_signing_mode: 'paper' }).eq('id', DEMO_COMPANY_ID);
  try {
    const res = await page.request.post(`/api/staff/contracts/${id}/sign`, { data: signBody(hash) });
    expect(res.status()).toBe(409);
    expect((await res.json()).error).toBe('paper_mode');
    // The database refuses it too, even when called directly.
    const prefix = `${DEMO_COMPANY_ID}/x/`;
    const direct = await db.rpc('sign_contract', {
      p_contract_id: id, p_values: {}, p_guest_name: 'A', p_staff_name: 'B',
      p_guest_signature_path: `${prefix}a.png`, p_staff_signature_path: `${prefix}b.png`, p_pdf_path: `${prefix}c.pdf`,
      p_pdf_sha256: 'a'.repeat(64), p_consent_text: 'x', p_presign_sha256: 'b'.repeat(64), p_id_document_type: 'id_card', p_id_document_last4: '1',
    });
    expect(direct.data).toMatchObject({ ok: false, error: 'paper_mode' });
  } finally {
    await db.from('company_settings').update({ contract_signing_mode: 'tablet' }).eq('id', DEMO_COMPANY_ID);
  }
  const { data: c } = await db.from('contracts').select('status').eq('id', id).single();
  expect(c!.status).toBe('draft');
});
