import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Booking system PR 4 — migration 097: booking requests.
// Alpine demo company only. Requests go in through submit_booking_request() as anon, so no
// emails are sent (only the API route sends emails, and here it is only called in ways that
// stop before sending). Every request this spec creates has a guest name starting "E2E-",
// dates in 2098 and is deleted afterwards; the demo settings are put back as they were.

const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Guest-${RUN}`;
// Per-run base date in 2098, so leftovers of a crashed run never collide with this one.
const BASE = Date.UTC(2098, 0, 1) + (Date.now() % 200) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
const mail = (tag: string) => `e2e+${RUN}-${tag}@example.com`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let bookingId: string | null = null;
let termsId: string;
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;

async function cleanup() {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-%');
}

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in the demo company
  db = staff.client;
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: settings, error } = await db
    .from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids')
    .eq('id', DEMO_COMPANY_ID)
    .single();
  expect(error).toBeNull();
  original = { widget_public_enabled: settings!.widget_public_enabled, booking_requests_enabled: settings!.booking_requests_enabled };

  const listed = (settings!.widget_vehicle_ids ?? []) as string[];
  let vQuery = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vQuery = vQuery.in('id', listed);
  const { data: vehicles } = await vQuery;
  expect(vehicles?.length, 'demo widget needs at least one vehicle').toBe(1);
  vehicleId = vehicles![0].id;

  termsId = await demoTermsId(db); // the demo company has published T&C (migration 105)
  await cleanup();
  const on = await db
    .from('company_settings')
    .update({ widget_public_enabled: true, booking_requests_enabled: true })
    .eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  await cleanup();
  if (bookingId) await db.from('bookings').delete().eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

type SubmitResult = { ok: boolean; id?: string; token?: string; error?: string };

async function submit(pickup: string, ret: string, email: string, extra: Record<string, unknown> = {}): Promise<SubmitResult> {
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID,
    p_vehicle_id: vehicleId,
    p_pickup_date: pickup,
    p_return_date: ret,
    p_guest_name: GUEST,
    p_guest_email: email,
    p_locale: 'en',
    p_terms_document_id: termsId,
    ...extra,
  });
  expect(error).toBeNull();
  return data as SubmitResult;
}

test('anonymous visitors cannot read or write the requests table', async () => {
  const read = await anon.from('booking_requests').select('id').limit(1);
  expect(read.error).not.toBeNull();
  const write = await anon.from('booking_requests').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, pickup_date: d(0), return_date: d(1), guest_name: GUEST, guest_email: mail('x'),
  });
  expect(write.error).not.toBeNull();
});

test('a valid request is stored as pending and holds the dates for 48 hours', async () => {
  const res = await submit(d(0), d(3), mail('A').toUpperCase());
  expect(res).toMatchObject({ ok: true });

  const { data: row, error } = await db
    .from('booking_requests')
    .select('status, guest_email, pickup_date, return_date, expires_at, created_at')
    .eq('id', res.id!)
    .single();
  expect(error).toBeNull();
  expect(row!.status).toBe('pending');
  expect(row!.guest_email).toBe(mail('a'));
  expect([row!.pickup_date, row!.return_date]).toEqual([d(0), d(3)]);
  const holdHours = (Date.parse(row!.expires_at) - Date.parse(row!.created_at)) / 3_600_000;
  expect(holdHours).toBeCloseTo(48, 1);
});

test('overlapping dates are refused; back-to-back dates are fine', async () => {
  expect(await submit(d(2), d(5), mail('b'))).toEqual({ ok: false, error: 'dates_taken' });
  expect(await submit(d(-2), d(1), mail('b'))).toEqual({ ok: false, error: 'dates_taken' });
  expect(await submit(d(3), d(6), mail('b'))).toMatchObject({ ok: true }); // pickup on the other's return day
});

test('dates overlapping an existing booking are refused', async () => {
  const { data: booking, error } = await db
    .from('bookings')
    .insert({
      company_id: DEMO_COMPANY_ID,
      booking_number: `${E2E_BOOKING_PREFIX}REQ-${RUN}`,
      status: 'draft',
      pickup_at: `${d(40)}T12:00:00Z`,
      return_at: `${d(45)}T12:00:00Z`,
      vehicle_id: vehicleId,
      customer_name: 'E2E Test Customer',
      customer_phone: '+000000000',
    })
    .select('id')
    .single();
  expect(error).toBeNull();
  bookingId = booking!.id;

  expect(await submit(d(42), d(44), mail('c'))).toEqual({ ok: false, error: 'dates_taken' });
  expect(await submit(d(38), d(41), mail('c'))).toEqual({ ok: false, error: 'dates_taken' });
  expect(await submit(d(45), d(48), mail('c'))).toMatchObject({ ok: true }); // pickup on the booking's return day
});

test('an expired request no longer holds its dates', async () => {
  const first = await submit(d(60), d(63), mail('d'));
  expect(first).toMatchObject({ ok: true });
  const aged = await db.from('booking_requests').update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq('id', first.id!);
  expect(aged.error).toBeNull();

  expect(await submit(d(61), d(62), mail('e'))).toMatchObject({ ok: true });
  const { data: old } = await db.from('booking_requests').select('status').eq('id', first.id!).single();
  expect(old!.status).toBe('expired');
});

test('one email can hold at most 2 pending requests per company', async () => {
  expect(await submit(d(80), d(82), mail('f'))).toMatchObject({ ok: true });
  expect(await submit(d(90), d(92), mail('f'))).toMatchObject({ ok: true });
  expect(await submit(d(100), d(102), mail('f'))).toEqual({ ok: false, error: 'too_many' });
});

test('bad input is refused', async () => {
  expect(await submit(d(120), d(120), mail('g'))).toEqual({ ok: false, error: 'invalid_dates' });
  expect(await submit('2000-01-01', '2000-01-05', mail('g'))).toEqual({ ok: false, error: 'invalid_dates' });
  expect(await submit(d(120), d(122), 'not-an-email')).toEqual({ ok: false, error: 'invalid_input' });
  expect(await submit(d(120), d(122), mail('g'), { p_locale: 'xx' })).toEqual({ ok: false, error: 'invalid_input' });

  const { data } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: '00000000-0000-4000-8000-000000000000',
    p_pickup_date: d(120), p_return_date: d(122), p_guest_name: GUEST, p_guest_email: mail('g'),
  });
  expect(data).toEqual({ ok: false, error: 'unknown_vehicle' });
});

test('the notification details can be claimed once, and only with the token', async () => {
  const res = await submit(d(140), d(142), mail('h'));
  expect(res).toMatchObject({ ok: true });

  const wrong = await anon.rpc('claim_booking_request_notification', { p_request_id: res.id, p_token: '00000000-0000-4000-8000-000000000000' });
  expect(wrong.error).toBeNull();
  expect(wrong.data).toBeNull();

  const right = await anon.rpc('claim_booking_request_notification', { p_request_id: res.id, p_token: res.token });
  expect(right.error).toBeNull();
  expect(right.data).toHaveProperty('vehicle_name');
  expect(right.data).toHaveProperty('company_name');

  const again = await anon.rpc('claim_booking_request_notification', { p_request_id: res.id, p_token: res.token });
  expect(again.data).toBeNull();
});

test('nothing is accepted while the company has requests switched off', async () => {
  const off = await db.from('company_settings').update({ booking_requests_enabled: false }).eq('id', DEMO_COMPANY_ID);
  expect(off.error).toBeNull();
  try {
    expect(await submit(d(160), d(162), mail('i'))).toEqual({ ok: false, error: 'disabled' });
  } finally {
    await db.from('company_settings').update({ booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  }
});

test('the API route ignores bots and checks the form', async ({ request }) => {
  const form = {
    companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: d(170), returnDate: d(180), // 238: the route checks the minimum stay under every rule
    name: GUEST, email: mail('j'), phone: '+421900123456', locale: 'en', startedAt: Date.now() - 60_000,
  };
  const count = async () =>
    (await db.from('booking_requests').select('id', { count: 'exact', head: true }).eq('guest_email', mail('j'))).count;

  // Honeypot filled in, or the form sent too fast: looks fine to the bot, nothing stored.
  const bot = await request.post('/api/widget/request', { data: { ...form, website: 'http://spam.example' } });
  expect(bot.status()).toBe(200);
  const fast = await request.post('/api/widget/request', { data: { ...form, startedAt: Date.now() } });
  expect(fast.status()).toBe(200);
  expect(await count()).toBe(0);

  const badDates = await request.post('/api/widget/request', { data: { ...form, returnDate: d(170) } });
  expect(badDates.status()).toBe(400);

  // Switched off: refused by the database function, before any email is sent.
  await db.from('company_settings').update({ booking_requests_enabled: false }).eq('id', DEMO_COMPANY_ID);
  try {
    const off = await request.post('/api/widget/request', { data: form });
    expect(off.status()).toBe(403);
    expect(await off.json()).toEqual({ error: 'disabled' });
  } finally {
    await db.from('company_settings').update({ booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  }
  expect(await count()).toBe(0);
});
