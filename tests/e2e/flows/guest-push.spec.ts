import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Push notifications PR 4 (migration 127): guest pushes. Alpine demo company only. Devices are
// fake push-service URLs; bookings, devices and company settings are removed or restored.
// If the live delivery job picks up a test push, the fake device is dropped as "gone", so each
// test registers its device right before it queues anything.

const LOCALE = 'en';
const GUEST_TYPES = ['guest_checkin_reminder', 'guest_pickup_tomorrow', 'guest_return_tomorrow', 'guest_staff_reply'];
const P256DH = 'BE2E' + 'G'.repeat(83);
const AUTH = 'e2eGuestAuth000';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
const bookings: TestBooking[] = [];
let originalSettings: Record<string, unknown>[] = [];

const fakeEndpoint = () => `https://fcm.googleapis.com/fcm/send/e2e-guest-${randomUUID()}`;

async function companyNow(): Promise<Date> {
  const { data, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  if (error) throw error;
  return new Date(data as string);
}

async function booking(pickupOffsetH: number, returnOffsetH: number, status: 'confirmed' | 'on_rent' = 'confirmed') {
  const now = await companyNow();
  const b = await createTestBooking(db, {
    pickupAt: new Date(now.getTime() + pickupOffsetH * 3_600_000),
    returnAt: new Date(now.getTime() + returnOffsetH * 3_600_000),
  }, status);
  bookings.push(b);
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  return { ...b, token: data.guest_access_token as string };
}

async function register(code: string, token: string, endpoint = fakeEndpoint()) {
  const { data, error } = await anon.rpc('register_guest_push', {
    p_code: code, p_token: token, p_endpoint: endpoint, p_p256dh: P256DH, p_auth: AUTH, p_locale: 'en',
  });
  expect(error).toBeNull();
  return { res: data as { ok: boolean; error?: string }, endpoint };
}

async function guestOutbox(bookingId: string, type: string) {
  const { data, error } = await db.from('guest_push_outbox')
    .select('id, status, payload, dedupe_key')
    .eq('company_id', DEMO_COMPANY_ID).eq('booking_id', bookingId).eq('notification_type', type);
  if (error) throw error;
  return data ?? [];
}

async function setGuestType(type: string, enabled: boolean) {
  expect((await db.from('company_notification_settings').upsert(
    { company_id: DEMO_COMPANY_ID, notification_type: type, enabled, audience: [] },
    { onConflict: 'company_id,notification_type' },
  )).error).toBeNull();
}

const queueGuest = () => db.rpc('queue_guest_reminder_pushes', { p_company_id: DEMO_COMPANY_ID });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  originalSettings = (await db.from('company_notification_settings').select('*')
    .eq('company_id', DEMO_COMPANY_ID).in('notification_type', GUEST_TYPES)).data ?? [];
  for (const type of GUEST_TYPES) await setGuestType(type, true);
});

test.afterAll(async () => {
  if (!db) return;
  // Deleting a booking also deletes its guest devices, queued guest pushes, reports and renter.
  for (const b of bookings) await db.from('bookings').delete().eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('company_notification_settings').delete().eq('company_id', DEMO_COMPANY_ID).in('notification_type', GUEST_TYPES);
  if (originalSettings.length) await db.from('company_notification_settings').upsert(originalSettings, { onConflict: 'company_id,notification_type' });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

test('guest devices need the trip token, are capped at 5 and can be removed', async () => {
  const b = await booking(48, 24 * 5);
  expect((await register(b.bookingNumber, randomUUID())).res).toMatchObject({ ok: false, error: 'not_found' });
  expect((await register(b.bookingNumber, b.token, 'https://evil.example.com/push')).res).toMatchObject({ ok: false, error: 'invalid_input' });

  const endpoints: string[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await register(b.bookingNumber, b.token);
    if (!r.res.ok) { // diagnostics: what the lookup sees for this booking
      const row = (await db.from('bookings').select('status, return_at, booking_number, guest_access_token').eq('id', b.bookingId).single()).data;
      const look = await db.rpc('guest_push_booking', { p_code: b.bookingNumber, p_token: b.token });
      console.log('guest-push diag', JSON.stringify({ code: b.bookingNumber, token: b.token, row, look: look.data, lookErr: look.error?.message }));
    }
    expect(r.res, `device ${i + 1}: ${r.res.error}`).toMatchObject({ ok: true });
    endpoints.push(r.endpoint);
  }
  expect((await register(b.bookingNumber, b.token)).res).toMatchObject({ ok: false, error: 'too_many' });
  expect((await register(b.bookingNumber, b.token, endpoints[0])).res).toMatchObject({ ok: true }); // same device again

  const status = (await anon.rpc('get_guest_push', { p_code: b.bookingNumber, p_token: b.token, p_endpoint: endpoints[0] })).data;
  expect(status).toMatchObject({ available: true });
  expect((await anon.rpc('unregister_guest_push', { p_code: b.bookingNumber, p_token: b.token, p_endpoint: endpoints[0] })).data).toMatchObject({ ok: true });
  expect((await anon.rpc('get_guest_push', { p_code: b.bookingNumber, p_token: b.token, p_endpoint: endpoints[0] })).data)
    .toMatchObject({ registered: false });
  // A wrong token learns nothing.
  expect((await anon.rpc('get_guest_push', { p_code: b.bookingNumber, p_token: randomUUID(), p_endpoint: endpoints[1] })).data)
    .toMatchObject({ available: false, registered: false });
});

test('the guest push functions are not open to anonymous visitors or other companies', async () => {
  expect((await anon.rpc('queue_guest_reminder_pushes', { p_company_id: DEMO_COMPANY_ID })).error).not.toBeNull();
  expect((await anon.rpc('skip_stale_guest_pushes', { p_company_id: DEMO_COMPANY_ID })).error).not.toBeNull();
  expect((await db.rpc('queue_guest_reminder_pushes', { p_company_id: '00000000-0000-4000-8000-000000000000' })).error).not.toBeNull();
  expect((await anon.rpc('claim_guest_push_batch', { p_secret: 'wrong-secret', p_limit: 1 })).error).not.toBeNull();
  expect((await anon.from('guest_push_subscriptions').select('id').limit(1)).data ?? []).toHaveLength(0);
  expect((await anon.from('guest_push_outbox').select('id').limit(1)).data ?? []).toHaveLength(0);
});

test('check-in reminder and "trip starts tomorrow" are queued once; sending check-in drops the reminder', async () => {
  const b = await booking(24, 24 * 4);
  expect((await register(b.bookingNumber, b.token)).res).toMatchObject({ ok: true });
  expect((await queueGuest()).error).toBeNull();
  await queueGuest();

  const checkin = await guestOutbox(b.bookingId, 'guest_checkin_reminder');
  expect(checkin).toHaveLength(1);
  expect(checkin[0].payload).toMatchObject({ link: 'checkin' });
  expect(checkin[0].payload).not.toHaveProperty('token');
  const tomorrow = await guestOutbox(b.bookingId, 'guest_pickup_tomorrow');
  expect(tomorrow).toHaveLength(1);
  expect(tomorrow[0].payload).toMatchObject({ link: 'trip' });

  expect((await db.from('booking_renters').insert({
    booking_id: b.bookingId, company_id: DEMO_COMPANY_ID, full_name: 'E2E Guest Push', submitted_at: new Date().toISOString(),
  })).error).toBeNull();
  expect((await db.rpc('skip_stale_guest_pushes', { p_company_id: DEMO_COMPANY_ID })).error).toBeNull();
  expect((await guestOutbox(b.bookingId, 'guest_checkin_reminder'))[0].status).not.toBe('queued');
});

test('"return tomorrow" is queued, with the self-return hint matching the company setting', async () => {
  const b = await booking(-48, 24, 'on_rent');
  expect((await register(b.bookingNumber, b.token)).res).toMatchObject({ ok: true });
  expect((await queueGuest()).error).toBeNull();
  const rows = await guestOutbox(b.bookingId, 'guest_return_tomorrow');
  expect(rows).toHaveLength(1);
  const { data: cs } = await db.from('company_settings').select('guest_self_return_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(rows[0].payload.self_return).toBe(cs?.guest_self_return_enabled === true);
});

test('a guest push switched off by the company is not queued', async () => {
  await setGuestType('guest_pickup_tomorrow', false);
  try {
    const b = await booking(24, 24 * 3);
    expect((await register(b.bookingNumber, b.token)).res).toMatchObject({ ok: true });
    await queueGuest();
    expect(await guestOutbox(b.bookingId, 'guest_pickup_tomorrow')).toHaveLength(0);
  } finally {
    await setGuestType('guest_pickup_tomorrow', true);
  }
});

test('a staff reply to a guest report queues a push to the guest straight away', async () => {
  const b = await booking(-48, 48, 'on_rent');
  expect((await register(b.bookingNumber, b.token)).res).toMatchObject({ ok: true });
  const sent = (await anon.rpc('guest_submit_report', {
    p_code: b.bookingNumber, p_token: b.token, p_kind: 'problem',
    p_details: { urgency: 'can_drive', description: 'E2E: the fridge is not cooling.' }, p_photos: [],
  })).data as { ok: boolean; error?: string };
  expect(sent.ok, `report failed: ${sent.error}`).toBe(true);
  const { data: report } = await db.from('guest_reports').select('id').eq('booking_id', b.bookingId).eq('company_id', DEMO_COMPANY_ID).single();

  expect((await db.rpc('staff_handle_guest_report', { p_id: report!.id, p_status: 'handled', p_reply: 'E2E: please check the fuse.' })).error).toBeNull();
  const rows = await guestOutbox(b.bookingId, 'guest_staff_reply');
  expect(rows).toHaveLength(1);
  expect(rows[0].payload).toMatchObject({ link: 'report', report_id: report!.id });
});

test('managers switch guest pushes on the Notifications screen; the trip page shows the reminders card state', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  const section = page.getByTestId('push-guest');
  await expect(section).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  for (const type of GUEST_TYPES) await expect(page.getByTestId(`guest-type-${type}`)).toBeVisible();

  await page.getByTestId('guest-type-guest_return_tomorrow').uncheck();
  await page.getByTestId('guest-save').click();
  await expect(page.getByTestId('guest-saved')).toBeVisible();
  const { data } = await db.from('company_notification_settings').select('enabled')
    .eq('company_id', DEMO_COMPANY_ID).eq('notification_type', 'guest_return_tomorrow').single();
  expect(data!.enabled).toBe(false);
  await setGuestType('guest_return_tomorrow', true);

  const b = await booking(72, 24 * 6);
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(b.bookingNumber)}&token=${b.token}`);
  const card = page.getByTestId('guest-push');
  await expect(card).not.toHaveAttribute('data-state', 'loading', { timeout: 30_000 });
  const state = await card.getAttribute('data-state');
  // Browsers without web push (or iPhone outside the home-screen app) get no card.
  expect(['off', 'unsupported', 'unavailable']).toContain(state);
  if (state === 'off') await expect(page.getByTestId('guest-push-enable')).toBeVisible();
});
