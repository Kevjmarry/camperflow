import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Full-app audit 2026-12-27, guest side: edge cases the other guest specs don't cover.
//  - A real link of ANOTHER booking (or the co-driver link) opens and changes nothing, in every
//    guest function and on every guest page, in the visitor's language, without a crash.
//  - Photo tickets refuse odd kinds and counts; booking code + e-mail refuses near misses.
//  - Every main guest page loads in all 5 languages with no script or server error.
//  - A cancelled booking: check-in, arrival and time-slot changes are locked.
// Three throwaway "E2E-" bookings in the demo company (far future), deleted afterwards.

test.describe.configure({ mode: 'serial' });

const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const MARK = `E2E-AUDIT-G-${RUN}`;
const WMARK = `E2E-WRITE-${RUN}`; // written by a wrong token; never the guest's own name
const EMAIL_A = `e2e-audit-${RUN}@example.com`;
const NIL = '00000000-0000-0000-0000-000000000000';
const LOCALES = ['en', 'sk', 'cs', 'pl', 'de'] as const;
type Locale = (typeof LOCALES)[number];
type Messages = { guestBooking: { notFoundTitle: string; statusValues: Record<string, string> } };
const MSG = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(readFileSync(`messages/${l}.json`, 'utf8')) as Messages])) as Record<Locale, Messages>;
const ERROR_SCREEN = /Application error|Unhandled Runtime Error|Internal Server Error/i;
// WebKit reports Next.js prefetches cancelled by the next navigation as errors: not app bugs.
const BROWSER_NOISE = /due to access control checks|_rsc=|Load failed|cancelled/i;

let db: SupabaseClient;
let anon: SupabaseClient;
let A: TestBooking; // main booking (has an e-mail and a marked name)
let B: TestBooking; // another booking: its link must never open A
let C: TestBooking; // cancelled booking
const tok: Record<string, string> = {};
let groupA = '';

type Rpc = { data: unknown; error: unknown };
/** No data came back: an error, null, an empty list or { ok: false }. */
const nothing = (r: Rpc) =>
  r.error != null || r.data == null || (Array.isArray(r.data) && r.data.length === 0)
  || (typeof r.data === 'object' && (r.data as { ok?: boolean }).ok === false);
const okFalse = (r: Rpc) => (r.data as { ok?: boolean } | null)?.ok !== true;
const errOf = (r: Rpc) => (r.data as { error?: string } | null)?.error;

/** Collects uncaught script errors and server errors (app or database) while a page is open. */
function watch(page: Page, origin: string) {
  const problems: string[] = [];
  page.on('pageerror', (e) => { if (!BROWSER_NOISE.test(e.message)) problems.push(`js: ${e.message}`); });
  page.on('response', (r) => {
    if (r.status() >= 500 && (r.url().startsWith(origin) || /supabase\.co\//.test(r.url()))) problems.push(`${r.status()} ${r.url().replace(/token=[0-9a-f-]+/gi, 'token=…')}`);
  });
  return problems;
}

async function open(page: Page, url: string) {
  await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  A = await createTestBooking(db);
  B = await createTestBooking(db);
  C = await createTestBooking(db);
  const upd = await db.from('bookings').update({ customer_name: MARK, customer_email: EMAIL_A })
    .eq('id', A.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(upd.error).toBeNull();
  for (const b of [A, B, C]) {
    const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
    expect(error).toBeNull();
    tok[b.bookingNumber] = data!.guest_access_token as string;
  }
  const cancel = await db.from('bookings').update({ status: 'cancelled' }).eq('id', C.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(cancel.error).toBeNull();
  const link = (await anon.rpc('guest_group_link', { p_code: A.bookingNumber, p_token: tok[A.bookingNumber] })).data as { ok: boolean; token: string };
  expect(link.ok).toBe(true);
  groupA = link.token;
});

test.afterAll(async () => {
  if (!db) return;
  for (const b of [A, B, C].filter(Boolean)) await db.from('bookings').delete().eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

// Guests are signed out: drop only the Supabase session; the Vercel preview bypass cookie stays.
test.beforeEach(async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ });
  await page.addInitScript(() => {
    try {
      Object.keys(localStorage).filter((k) => k.startsWith('sb-')).forEach((k) => localStorage.removeItem(k));
      localStorage.setItem('camperflow:install-dismissed', '1');
    } catch {}
  });
});

const READS = [
  'get_guest_booking', 'get_guest_trip_status', 'get_guest_trip_info', 'get_guest_payments', 'get_guest_slots',
  'get_guest_reports', 'get_guest_trip_photos', 'get_guest_addon_options', 'get_guest_rebook', 'guest_get_checkin',
] as const;

test('another booking\'s real link reads nothing from this booking, in every guest function', async () => {
  // Control: the booking's own link works.
  const own = await anon.rpc('get_guest_booking', { p_code: A.bookingNumber, p_token: tok[A.bookingNumber] });
  expect((own.data ?? []) as unknown[]).toHaveLength(1);

  const pairs: [string, string][] = [
    [A.bookingNumber, tok[B.bookingNumber]], // A's number + B's real token
    [B.bookingNumber, tok[A.bookingNumber]], // and the other way round
    [A.bookingNumber, NIL],
    [`' OR '1'='1`, tok[A.bookingNumber]],
    [`${A.bookingNumber}%`, tok[A.bookingNumber]],
  ];
  for (const [code, token] of pairs) {
    for (const fn of READS) {
      const r = await anon.rpc(fn, { p_code: code, p_token: token });
      expect(nothing(r), `${fn}(${code === A.bookingNumber ? 'A' : code === B.bookingNumber ? 'B' : code}, other token)`).toBe(true);
      expect(JSON.stringify(r.data ?? null)).not.toContain(MARK);
    }
    const card = await anon.rpc('get_guest_card_checkout', { p_code: code, p_token: token, p_payment_id: NIL });
    expect(nothing(card), 'get_guest_card_checkout').toBe(true);
  }
});

test('the co-driver link sees the trip but not payments, check-in, reports or photos, and changes nothing', async () => {
  const asGroup = await anon.rpc('get_guest_booking', { p_code: A.bookingNumber, p_token: groupA });
  expect((asGroup.data ?? []) as unknown[]).toHaveLength(1); // control: the trip itself opens
  for (const fn of ['get_guest_payments', 'get_guest_slots', 'get_guest_reports', 'get_guest_trip_photos', 'get_guest_addon_options', 'get_guest_rebook', 'guest_get_checkin']) {
    expect(nothing(await anon.rpc(fn, { p_code: A.bookingNumber, p_token: groupA })), fn).toBe(true);
  }
  const base = { p_code: A.bookingNumber, p_token: groupA };
  expect(okFalse(await anon.rpc('guest_save_checkin', { ...base, p_renter: { first_name: WMARK }, p_drivers: [] }))).toBe(true);
  expect(okFalse(await anon.rpc('guest_choose_slot', { ...base, p_kind: 'return', p_time: '10:00' }))).toBe(true);
  expect(okFalse(await anon.rpc('guest_submit_report', { ...base, p_kind: 'problem', p_details: { note: WMARK }, p_photos: [] }))).toBe(true);
  expect(okFalse(await anon.rpc('guest_cancel_addon_request', base))).toBe(true);
  expect(okFalse(await anon.rpc('guest_withdraw_trip_photo_consent', base))).toBe(true);
});

test('another booking\'s real link changes nothing: check-in, arrival, times, reports, photos, co-driver link', async () => {
  const before = await db.from('bookings').select('pickup_at, return_at, guest_group_token').eq('id', A.bookingId).single();
  expect(before.error).toBeNull();
  const base = { p_code: A.bookingNumber, p_token: tok[B.bookingNumber] };
  const writes: [string, Record<string, unknown>][] = [
    ['guest_save_arrival', { p_details: { arrival_time: '10:00', note: WMARK } }],
    ['guest_choose_slot', { p_kind: 'pickup', p_time: '10:00' }],
    ['guest_save_checkin', { p_renter: { first_name: WMARK, last_name: WMARK }, p_drivers: [] }],
    ['guest_group_link', { p_reset: true }],
    ['guest_withdraw_trip_photo_consent', {}],
    ['guest_cancel_addon_request', {}],
    ['guest_photo_ticket', { p_kind: 'problem', p_count: 1 }],
    ['guest_submit_report', { p_kind: 'problem', p_details: { note: WMARK }, p_photos: [] }],
    ['guest_add_trip_photos', { p_paths: [], p_consent_text: WMARK, p_locale: 'en' }],
  ];
  for (const [fn, args] of writes) {
    const r = await anon.rpc(fn, { ...base, ...args });
    expect(okFalse(r), `${fn} with another booking's token`).toBe(true);
  }
  const after = await db.from('bookings').select('pickup_at, return_at, guest_group_token').eq('id', A.bookingId).single();
  expect(after.data).toEqual(before.data);
  const checkin = (await anon.rpc('guest_get_checkin', { p_code: A.bookingNumber, p_token: tok[A.bookingNumber] })).data;
  expect(JSON.stringify(checkin ?? null)).not.toContain(WMARK);
  const reports = (await anon.rpc('get_guest_reports', { p_code: A.bookingNumber, p_token: tok[A.bookingNumber] })).data;
  expect(JSON.stringify(reports ?? null)).not.toContain(WMARK);
  // The co-driver link still works (it was not reset by the stranger).
  expect(((await anon.rpc('get_guest_booking', { p_code: A.bookingNumber, p_token: groupA })).data ?? []) as unknown[]).toHaveLength(1);
});

test('photo tickets refuse an unknown kind and a count of 0, below 0, one over the limit or far too many', async () => {
  const ticket = (kind: string, count: number) =>
    anon.rpc('guest_photo_ticket', { p_code: A.bookingNumber, p_token: tok[A.bookingNumber], p_kind: kind, p_count: count });
  for (const kind of ['selfie', '', 'PROBLEM', 'problem; drop table bookings']) {
    expect(errOf(await ticket(kind, 1)), `kind "${kind}"`).toBe('invalid_input');
  }
  for (const count of [0, -1, 7, 1000]) { // a problem report takes 1 to 6 photos
    expect(errOf(await ticket('problem', count)), `count ${count}`).toBe('invalid_input');
  }
});

test('booking code + e-mail: near misses, blank e-mails and wildcards find nothing', async () => {
  const get = (code: string, email: string) => anon.rpc('get_guest_access_token', { p_code: code, p_email: email });
  expect((await get(A.bookingNumber, EMAIL_A)).data).toBe(tok[A.bookingNumber]); // control
  expect((await get(` ${A.bookingNumber} `, EMAIL_A)).data).toBe(tok[A.bookingNumber]); // spaces around are fine
  for (const [code, email] of [
    [B.bookingNumber, EMAIL_A], // the right e-mail with another booking's number
    [B.bookingNumber, ''], [B.bookingNumber, '   '], // B has no e-mail: a blank one never matches
    [A.bookingNumber, `${EMAIL_A}x`], [A.bookingNumber, '%'], [A.bookingNumber, '%@example.com'],
    [`${A.bookingNumber.slice(0, -1)}%`, EMAIL_A],
  ]) {
    const r = await get(code, email);
    expect(r.data ?? null, `${code} / "${email}"`).toBeNull();
  }
});

test('guest pages opened with another booking\'s link say "not found" in the visitor\'s language, show nothing, never crash', async ({ page, baseURL }) => {
  test.setTimeout(6 * 60_000);
  const problems = watch(page, baseURL ?? '');
  const a = encodeURIComponent(A.bookingNumber);
  const q = `code=${a}&token=${tok[B.bookingNumber]}`;
  const urls = [
    ...['pickup', 'return', 'slots', 'photos', 'report', 'addons', 'arrival', 'pack'].map((p) => `guest/${p}?${q}`),
    `guest/bookings/${a}?token=${tok[B.bookingNumber]}`,
    `guest/bookings/${a}/checkin?token=${tok[B.bookingNumber]}`,
    `guest?code=${a}&token=not-a-uuid`,
    `guest?code=${a}&token=%E0%A4%A`, // broken % escape
  ];
  for (const [i, path] of urls.entries()) {
    const locale = LOCALES[i % LOCALES.length];
    const before = problems.length;
    await open(page, `/${locale}/${path}`);
    await expect(page.getByRole('heading', { name: MSG[locale].guestBooking.notFoundTitle }).first(), path).toBeVisible({ timeout: 30_000 });
    const body = await page.locator('body').innerText();
    expect(body, path).not.toContain(MARK);
    expect(body, path).not.toContain(EMAIL_A);
    expect(body, path).not.toMatch(ERROR_SCREEN);
    if (problems.length > before) problems.splice(before, 0, `on /${locale}/${path.replace(/token=[0-9a-f-]+/gi, 'token=…')}:`);
  }
  expect(problems, problems.join('\n')).toEqual([]);
});

test('with the right link, the main guest pages load in all 5 languages with no script or server error', async ({ page, baseURL }) => {
  test.setTimeout(10 * 60_000);
  const problems = watch(page, baseURL ?? '');
  const a = encodeURIComponent(A.bookingNumber);
  const t = tok[A.bookingNumber];
  const pages: { path: string; mustOpen: boolean; showsNumber?: boolean }[] = [
    { path: `guest?code=${a}&token=${t}`, mustOpen: true, showsNumber: true }, // dashboard
    { path: `guest/bookings/${a}?token=${t}`, mustOpen: true }, // booking + payments
    { path: `guest/pickup?code=${a}&token=${t}`, mustOpen: true },
    { path: `guest/return?code=${a}&token=${t}`, mustOpen: true },
    { path: `guest/bookings/${a}/checkin?token=${t}`, mustOpen: false }, // not found while check-in is off
  ];
  for (const locale of LOCALES) {
    for (const p of pages) {
      const before = problems.length;
      await open(page, `/${locale}/${p.path}`);
      const body = await page.locator('body').innerText();
      expect(body, `${locale} ${p.path}`).not.toMatch(ERROR_SCREEN);
      if (p.showsNumber) await expect(page.getByText(A.bookingNumber).first(), `${locale}: ${p.path.split('?')[0]}`).toBeVisible({ timeout: 30_000 });
      if (p.mustOpen) {
        await expect(page.getByRole('heading', { name: MSG[locale].guestBooking.notFoundTitle })).toHaveCount(0);
      }
      if (problems.length > before) problems.splice(before, 0, `on /${locale}/${p.path.split('?')[0]}:`);
    }
  }
  expect(problems, problems.join('\n')).toEqual([]);
});

test('a cancelled booking: the guest sees "cancelled"; check-in, arrival and time changes are locked', async ({ page, baseURL }) => {
  const base = { p_code: C.bookingNumber, p_token: tok[C.bookingNumber] };
  const row = ((await anon.rpc('get_guest_booking', base)).data ?? []) as { status: string }[];
  expect(row[0]?.status).toBe('cancelled');
  const checkin = (await anon.rpc('guest_get_checkin', base)).data as { locked?: boolean } | null;
  expect(checkin?.locked).toBe(true);
  expect(['locked', 'disabled']).toContain(errOf(await anon.rpc('guest_save_checkin', { ...base, p_renter: { first_name: MARK }, p_drivers: [] })));
  expect(['locked', 'disabled']).toContain(errOf(await anon.rpc('guest_save_arrival', { ...base, p_details: { arrival_time: '10:00' } })));
  expect(errOf(await anon.rpc('guest_choose_slot', { ...base, p_kind: 'return', p_time: '10:00' }))).toBe('locked');

  const problems = watch(page, baseURL ?? '');
  const c = encodeURIComponent(C.bookingNumber);
  await open(page, `/pl/guest/bookings/${c}?token=${tok[C.bookingNumber]}`);
  await expect(page.getByText(MSG.pl.guestBooking.statusValues.cancelled).first()).toBeVisible({ timeout: 30_000 });
  await open(page, `/de/guest/bookings/${c}/checkin?token=${tok[C.bookingNumber]}`);
  const form = page.getByTestId('checkin-form');
  await expect(form.or(page.getByTestId('checkin-not-found')).first()).toBeVisible({ timeout: 30_000 });
  if (await form.count()) {
    await expect(form).toHaveAttribute('data-locked', 'true');
    await expect(page.getByTestId('checkin-save')).toHaveCount(0);
  }
  expect(problems, problems.join('\n')).toEqual([]);
});
