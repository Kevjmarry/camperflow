import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { demoTermsId } from '../fixtures/terms';

// Bug-audit fixes: no double bookings (migration 134), and a made-up estimate sent with a guest
// request is flagged on the request card. Demo companies only; every booking and request made
// here is named "E2E-…" and deleted afterwards, and the demo settings are put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Safety-${RUN}`;
const HOUR = 3_600_000;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let vehicleId: string;
let pickupAt: number;
let returnAt: number;
const extra: string[] = [];
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
let addedRateId: string | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  tb = await createTestBooking(db); // far-future, confirmed, on a vehicle that is free then
  const { data } = await db.from('bookings').select('vehicle_id, pickup_at, return_at').eq('id', tb.bookingId).single();
  vehicleId = data!.vehicle_id as string;
  pickupAt = Date.parse(data!.pickup_at as string);
  returnAt = Date.parse(data!.return_at as string);
});

test.afterAll(async () => {
  for (const id of [...extra, tb?.bookingId].filter(Boolean)) {
    await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  }
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).eq('guest_name', GUEST);
  if (addedRateId) await db.from('vehicle_rates').delete().eq('id', addedRateId).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

const add = async (status: string, from: number, to: number, tag: string) => {
  const res = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `${E2E_BOOKING_PREFIX}SAFE-${tag}-${RUN}`, status, vehicle_id: vehicleId,
    pickup_at: new Date(from).toISOString(), return_at: new Date(to).toISOString(),
    customer_name: GUEST, customer_phone: '+000000000',
  }).select('id').single();
  if (res.data?.id) extra.push(res.data.id as string);
  return res;
};

test('the database refuses a second booking of the same vehicle at the same time', async () => {
  const clash = await add('confirmed', pickupAt + 24 * HOUR, returnAt + 24 * HOUR, 'clash');
  expect(clash.error?.code).toBe('23P01');
  expect(clash.error?.message).toContain(tb.bookingNumber); // names the booking in the way
});

test('back-to-back bookings, drafts and cancelled bookings are fine', async () => {
  expect((await add('confirmed', returnAt, returnAt + 48 * HOUR, 'next')).error).toBeNull(); // pickup at the return time
  expect((await add('draft', pickupAt, returnAt, 'draft')).error).toBeNull();
  expect((await add('cancelled', pickupAt, returnAt, 'cancelled')).error).toBeNull();
});

test('a draft can\'t be confirmed onto a taken time, and a booking can\'t be moved onto one', async () => {
  const draft = extra[1]; // the overlapping draft from the test above
  const confirm = await db.from('bookings').update({ status: 'confirmed' }).eq('id', draft).eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(confirm.error?.code).toBe('23P01');

  const next = extra[0]; // the back-to-back booking
  const move = await db.from('bookings').update({ pickup_at: new Date(returnAt - 24 * HOUR).toISOString() })
    .eq('id', next).eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(move.error?.code).toBe('23P01');
});

test('saving a booking without moving it is never blocked', async () => {
  // Same status and times, like the booking page's Save: the check is skipped.
  const res = await db.from('bookings').update({ status: 'confirmed', notes: 'E2E safety' })
    .eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(res.error).toBeNull();
  expect(res.data).toHaveLength(1);
});

test('the request card warns when the estimate sent with a request is not today\'s price', async ({ page }) => {
  const { data: s } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  // A widget vehicle with a base price, so the card can work out today's price. The demo
  // vehicles may have none: then one is added for this test and removed afterwards.
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vq = vq.in('id', listed);
  const widgetVehicle = (await vq).data![0].id as string;
  const { data: rate } = await db.from('vehicle_rates').select('id, min_nights')
    .eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', widgetVehicle).is('season_id', null).maybeSingle();
  if (!rate) {
    const added = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: widgetVehicle, price: 100 }).select('id').single();
    expect(added.error).toBeNull();
    addedRateId = added.data!.id as string;
  }
  const nights = Math.max(7, Number(rate?.min_nights ?? 1));
  const base = Date.UTC(2098, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * 86_400_000;
  const day = (n: number) => new Date(base + n * 86_400_000).toISOString().slice(0, 10);

  // Sent straight to the database with a made-up total, as a malicious caller could.
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: widgetVehicle, p_pickup_date: day(0), p_return_date: day(nights),
    p_guest_name: GUEST, p_guest_email: `delivered+${RUN}@resend.dev`, p_locale: 'en', p_estimated_total: 1,
    p_terms_document_id: await demoTermsId(db),
  });
  expect(error).toBeNull();
  const id = (data as { id: string }).id;

  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${id}`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card.getByTestId('request-estimate-differs')).toBeVisible({ timeout: 20_000 });
});
