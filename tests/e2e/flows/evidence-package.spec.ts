import { test, expect } from '@playwright/test';
import { createHash } from 'crypto';
import { deflateSync } from 'zlib';
import { unzipSync, strFromU8 } from 'fflate';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { createTestBooking, companyNowMs, type TestBooking } from '../fixtures/checklist-data';

// Evidence package (contracts Phase 4 D2): the booking's evidence ZIP holds the signed contract,
// signatures, the contract record with its event log, and MANIFEST-sha256.txt with a fingerprint
// for every file. Alpine demo company only: a throwaway booking with a contract signed on the
// "tablet" (same E2E template as contract-signing.spec.ts), deleted afterwards.

test.describe.configure({ mode: 'serial' });
test.skip(DEMO_COMPANY_ID !== ALPINE_B_DEMO_ID, 'publishes E2E test documents: Demo B only, so the Alpine demo keeps its sample terms and contract');

const BODY = [
  '# E2E NÁJEMNÍ SMLOUVA',
  'Rezervace {{booking.number}}, nájemce {{renter.full_name}}.',
  'Zaplaceno: {{box:ask.paid}}  Počet nocí nad 10: {{ask.nights_over_10|0}}',
  '| Pronajímatel: {{signature:staff}} | Nájemce: {{signature:renter}} |',
].join('\n');
const VALUES = { 'booking.number': 'E2E-SIGN', 'renter.full_name': 'E2E Renter', 'ask.paid': true, 'terms.version': 'E2E-1' };
const CONSENT = 'Přečetl/a jsem smlouvu a VOP verze E2E-1 a souhlasím s elektronickým podpisem.';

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

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

let db: SupabaseClient;
let booking: TestBooking | null = null;
let guestBooking: TestBooking | null = null;
let contractId = '';
let pdfSha = '';
let savedMode: { contract_signing_mode: string } | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data } = await db.from('company_settings').select('contract_signing_mode').eq('id', DEMO_COMPANY_ID).single();
  savedMode = data;
});

test.afterAll(async () => {
  if (!db) return;
  if (savedMode) await db.from('company_settings').update(savedMode).eq('id', DEMO_COMPANY_ID);
  if (booking) await db.from('bookings').delete().eq('id', booking.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (guestBooking) await db.from('bookings').delete().eq('id', guestBooking.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('a booking with a contract signed on the tablet', async ({ page }) => {
  const pub = await page.request.post('/api/staff/legal/contracts', { data: { variant: 'individual', locale: 'cs', title: 'E2E smlouva (FO)', body: BODY } });
  expect(pub.status()).toBe(200);
  booking = await createTestBooking(db);
  const start = await db.rpc('start_contract', { p_booking_id: booking.bookingId, p_variant: 'individual', p_locale: 'cs' });
  expect(start.data).toMatchObject({ ok: true, status: 'draft' });
  contractId = start.data.contract_id as string;

  // contract-signing.spec.ts may switch the company to paper for a moment: retry on paper_mode.
  let ok = false;
  for (let attempt = 0; attempt < 4 && !ok; attempt++) {
    await db.from('company_settings').update({ contract_signing_mode: 'tablet' }).eq('id', DEMO_COMPANY_ID);
    const shown = await page.request.post(`/api/staff/contracts/${contractId}/document`, { data: { values: VALUES } });
    const hash = shown.headers()['x-document-sha256'];
    const res = await page.request.post(`/api/staff/contracts/${contractId}/sign`, {
      data: {
        values: VALUES, guestName: 'E2E Renter', staffName: 'E2E Staff', guestSignature: makePng(1), staffSignature: makePng(2),
        consentText: CONSENT, presignSha256: hash, idDocumentType: 'id_card', idDocumentLast4: '12ab',
      },
    });
    if (res.status() === 200) { pdfSha = (await res.json()).pdfSha256; ok = true; }
    else await page.waitForTimeout(2000);
  }
  expect(ok, 'contract signed').toBe(true);
  expect(pdfSha).toMatch(/^[0-9a-f]{64}$/);
});

test('the evidence ZIP holds the contract records and a fingerprint for every file', async ({ page }) => {
  test.skip(!booking || !pdfSha, 'no signed contract');
  const res = await page.request.get(`/api/staff/bookings/${booking!.bookingId}/evidence-zip`);
  expect(res.status()).toBe(200);
  const files = unzipSync(new Uint8Array(await res.body()));
  const root = `booking-evidence-${booking!.bookingId}`;
  const names = Object.keys(files).filter((n) => !n.endsWith('/'));

  const pdf = files[`${root}/contract/1-signed/contract.pdf`];
  expect(pdf, 'signed contract PDF').toBeTruthy();
  expect(sha(pdf)).toBe(pdfSha);
  expect(names.filter((n) => n.startsWith(`${root}/contract/1-signed/signature-`))).toHaveLength(2);

  const record = JSON.parse(strFromU8(files[`${root}/contract/1-signed/contract-record.json`]));
  expect(record).toMatchObject({ id: contractId, status: 'signed', pdf_sha256: pdfSha });
  expect(record.signatures.map((s: { signer_role: string }) => s.signer_role).sort()).toEqual(['guest', 'staff']);
  expect(record.events.map((e: { event: string }) => e.event)).toContain('signed');
  expect(JSON.stringify(record)).not.toContain('image_path');

  // Manifest: every other file once, with the right fingerprint; the contract check says it matches.
  const manifest = strFromU8(files[`${root}/MANIFEST-sha256.txt`]);
  expect(manifest).toContain('matches the fingerprint recorded when it was signed');
  const listed = new Map(manifest.split('\n').filter((l) => /^[0-9a-f]{64}  /.test(l)).map((l) => [l.slice(66), l.slice(0, 64)]));
  const others = names.filter((n) => n !== `${root}/MANIFEST-sha256.txt`);
  expect(listed.size).toBe(others.length);
  for (const n of others) expect(listed.get(n.slice(root.length + 1)), n).toBe(sha(files[n]));
});

test('signed-out callers and other bookings get nothing', async ({ page, playwright, baseURL }) => {
  test.skip(!booking, 'no booking');
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.get(`/api/staff/bookings/${booking!.bookingId}/evidence-zip`)).status()).toBe(401);
  await ctx.dispose();
  expect((await page.request.get('/api/staff/bookings/00000000-0000-4000-8000-000000000000/evidence-zip')).status()).toBe(404);
});

test('what the guest reported from the trip page goes into the ZIP, with a fingerprint', async ({ page }) => {
  // On the company clock (migration 197): guests can report a problem only during the trip.
  const now = await companyNowMs(db);
  guestBooking = await createTestBooking(db, { pickupAt: new Date(now - 86_400_000), returnAt: new Date(now + 86_400_000) }, 'on_rent');
  const { data: b } = await db.from('bookings').select('guest_access_token').eq('id', guestBooking.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const anon = (await import('@supabase/supabase-js')).createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const sent = (await anon.rpc('guest_submit_report', {
    p_code: guestBooking.bookingNumber, p_token: b!.guest_access_token, p_kind: 'problem',
    p_details: { urgency: 'can_drive', description: 'E2E: the awning is torn.' }, p_photos: [],
  })).data as { ok: boolean; error?: string };
  expect(sent.ok, sent.error).toBe(true);

  const res = await page.request.get(`/api/staff/bookings/${guestBooking.bookingId}/evidence-zip`);
  expect(res.status()).toBe(200);
  const files = unzipSync(new Uint8Array(await res.body()));
  const root = `booking-evidence-${guestBooking.bookingId}`;
  const report = JSON.parse(strFromU8(files[`${root}/guest/1-problem/report.json`]));
  expect(report).toMatchObject({ kind: 'problem', details: { description: 'E2E: the awning is torn.' }, photo_files: [] });
  const manifest = strFromU8(files[`${root}/MANIFEST-sha256.txt`]);
  expect(manifest).toContain(`${sha(files[`${root}/guest/1-problem/report.json`])}  guest/1-problem/report.json`);
});
