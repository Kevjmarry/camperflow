import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Push notifications PR 2 (migration 103): booking and handover pushes for staff.
// Alpine demo company only. Requests use guest names starting "E2E-" and dates in 2098;
// everything created here (device, requests, bookings, settings) is removed or restored.

const LOCALE = 'en';
const TYPES = ['new_booking_request', 'request_expiring', 'handover_tomorrow', 'return_today', 'overdue_return', 'booking_cancelled'];
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-PushGuest-${RUN}`;
const BASE = Date.UTC(2098, 0, 1) + (Date.now() % 200) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let profileId: string;
let vehicleId: string;
let termsId: string;
const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`;
const bookings: TestBooking[] = [];
let originalPrefs: Record<string, unknown> | null = null;
let originalTypeSettings: Record<string, unknown>[] = [];
let originalFlags: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;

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
  return b;
}

async function outbox(type: string, id: string) {
  const { data, error } = await db
    .from('push_outbox')
    .select('id, status, payload, last_error')
    .eq('company_id', DEMO_COMPANY_ID)
    .eq('profile_id', profileId)
    .eq('dedupe_key', `${type}:${id}`);
  if (error) throw error;
  return data ?? [];
}

async function submitRequest(pickup: string, ret: string, client?: SupabaseClient): Promise<string> {
  const { data, error } = await (client ?? anon).rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID,
    p_vehicle_id: vehicleId,
    p_pickup_date: pickup,
    p_return_date: ret,
    p_guest_name: GUEST,
    p_guest_email: `e2e+${RUN}-${randomUUID().slice(0, 8)}@example.com`,
    p_locale: 'en',
    p_terms_document_id: termsId,
  });
  expect(error).toBeNull();
  const res = data as { ok: boolean; id?: string; error?: string };
  expect(res.ok, `submit failed: ${res.error}`).toBe(true);
  return res.id!;
}

const queueReminders = () => db.rpc('queue_booking_reminder_pushes', { p_company_id: DEMO_COMPANY_ID });
const skipStale = () => db.rpc('skip_stale_pushes', { p_company_id: DEMO_COMPANY_ID });

test.beforeAll(async () => {
  let userId: string;
  ({ client: db, userId } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: profile, error } = await db
    .from('staff_profiles').select('profile_id').eq('auth_user_id', userId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  profileId = profile.profile_id;

  originalPrefs = (await db.from('staff_notification_prefs').select('*').eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId).maybeSingle()).data;
  originalTypeSettings = (await db.from('company_notification_settings').select('*').eq('company_id', DEMO_COMPANY_ID).in('notification_type', TYPES)).data ?? [];

  const { data: settings } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  originalFlags = { widget_public_enabled: settings!.widget_public_enabled, booking_requests_enabled: settings!.booking_requests_enabled };
  const listed = (settings!.widget_vehicle_ids ?? []) as string[];
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vq = vq.in('id', listed);
  vehicleId = (await vq).data![0].id;
  termsId = await demoTermsId(db); // the demo company has published T&C (migration 105)
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  // A device, everyone in the audience, nothing muted. All-day quiet hours keep the live
  // delivery job from sending (and changing the status of) this person's test pushes.
  expect((await db.rpc('register_push_subscription', {
    p_endpoint: endpoint, p_p256dh: 'BE2E' + 'B'.repeat(83), p_auth: 'e2eAuthSecret00', p_locale: 'en', p_user_agent: 'Playwright e2e',
  })).error).toBeNull();
  expect((await db.from('company_notification_settings').upsert(
    TYPES.map((t) => ({ company_id: DEMO_COMPANY_ID, notification_type: t, enabled: true, audience: ['everyone'] })),
    { onConflict: 'company_id,notification_type' },
  )).error).toBeNull();
  expect((await db.from('staff_notification_prefs').upsert(
    { profile_id: profileId, company_id: DEMO_COMPANY_ID, muted_types: [], quiet_start: '00:00:00', quiet_end: '23:59:59' },
    { onConflict: 'profile_id' },
  )).error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('push_subscriptions').delete().eq('company_id', DEMO_COMPANY_ID).eq('endpoint', endpoint);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-PushGuest-%');
  for (const b of bookings) await db.from('bookings').delete().eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('company_notification_settings').delete().eq('company_id', DEMO_COMPANY_ID).in('notification_type', TYPES);
  if (originalTypeSettings.length) await db.from('company_notification_settings').upsert(originalTypeSettings, { onConflict: 'company_id,notification_type' });
  if (originalPrefs) await db.from('staff_notification_prefs').upsert(originalPrefs, { onConflict: 'profile_id' });
  else await db.from('staff_notification_prefs').delete().eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId);
  if (originalFlags) await db.from('company_settings').update(originalFlags).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
  // The fake device is removed again if a push service rejects it: register it every time.
  await db.rpc('register_push_subscription', {
    p_endpoint: endpoint, p_p256dh: 'BE2E' + 'B'.repeat(83), p_auth: 'e2eAuthSecret00', p_locale: 'en', p_user_agent: 'Playwright e2e',
  });
});

test('the new functions are not open to anonymous visitors or other companies', async () => {
  const other = '00000000-0000-4000-8000-000000000000';
  expect((await anon.rpc('queue_booking_reminder_pushes', { p_company_id: DEMO_COMPANY_ID })).error).not.toBeNull();
  expect((await anon.rpc('skip_stale_pushes', { p_company_id: DEMO_COMPANY_ID })).error).not.toBeNull();
  expect((await db.rpc('queue_booking_reminder_pushes', { p_company_id: other })).error).not.toBeNull();
  expect((await db.rpc('skip_stale_pushes', { p_company_id: other })).error).not.toBeNull();
  expect((await db.rpc('push_enqueue', {
    p_company_id: DEMO_COMPANY_ID, p_type: 'booking_cancelled', p_dedupe: 'e2e', p_payload: {},
  })).error).not.toBeNull();
});

test('a new booking request queues a push straight away; answering it drops the push', async () => {
  const id = await submitRequest(d(0), d(4));
  const rows = await outbox('new_booking_request', id);
  expect(rows).toHaveLength(1);
  expect(rows[0].payload.guest_name).toBe(GUEST);
  expect(rows[0].payload.path).toBe('/staff/requests');

  expect((await db.from('booking_requests').update({ status: 'declined' }).eq('id', id).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await skipStale()).error).toBeNull();
  const after = await outbox('new_booking_request', id);
  expect(after[0].status).toBe('skipped');
  expect(after[0].last_error).toBe('stale');
});

test('a request sent through the staff test link is TEST from the start and queues no push (178)', async () => {
  const { data: s } = await db.from('company_settings').select('widget_test_token, widget_test_expires_at').eq('id', DEMO_COMPANY_ID).single();
  const token = randomUUID();
  expect((await db.from('company_settings').update({ widget_test_token: token, widget_test_expires_at: new Date(Date.now() + 3_600_000).toISOString() }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const withHeader = (value: string) => createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { 'x-cf-widget-test': value } },
  });
  try {
    const testId = await submitRequest(d(20), d(23), withHeader(token));
    expect((await db.from('booking_requests').select('is_test').eq('id', testId).eq('company_id', DEMO_COMPANY_ID).single()).data?.is_test).toBe(true);
    expect(await outbox('new_booking_request', testId)).toHaveLength(0);

    // A wrong token changes nothing: a normal request with its push.
    const realId = await submitRequest(d(30), d(33), withHeader(randomUUID()));
    expect((await db.from('booking_requests').select('is_test').eq('id', realId).eq('company_id', DEMO_COMPANY_ID).single()).data?.is_test).toBe(false);
    expect(await outbox('new_booking_request', realId)).toHaveLength(1);
  } finally {
    await db.from('company_settings').update({ widget_test_token: s!.widget_test_token, widget_test_expires_at: s!.widget_test_expires_at }).eq('id', DEMO_COMPANY_ID);
  }
});

test('a request with less than 12 hours left queues "request expires soon" once', async () => {
  const id = await submitRequest(d(10), d(14));
  const soon = new Date(Date.now() + 2 * 3_600_000).toISOString();
  expect((await db.from('booking_requests').update({ expires_at: soon }).eq('id', id).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await queueReminders()).error).toBeNull();
  await queueReminders();
  const rows = await outbox('request_expiring', id);
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe('queued');
});

test('handover tomorrow is queued; cancelling the booking drops it and does not notify whoever cancelled', async () => {
  const b = await booking(24, 24 * 5);
  expect((await queueReminders()).error).toBeNull();
  const rows = await outbox('handover_tomorrow', b.bookingId);
  expect(rows).toHaveLength(1);
  expect(rows[0].payload.path).toBe(`/staff/checklists/${b.handoverId}`);

  expect((await db.from('bookings').update({ status: 'cancelled' }).eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  // The person who cancelled gets no "booking cancelled" push about their own action.
  expect(await outbox('booking_cancelled', b.bookingId)).toHaveLength(0);
  await skipStale();
  expect((await outbox('handover_tomorrow', b.bookingId))[0].status).toBe('skipped');
});

test('return today and overdue return are queued once each', async () => {
  const today = await booking(-48, 0, 'on_rent');
  const overdue = await booking(-72, -2, 'on_rent');
  expect((await queueReminders()).error).toBeNull();
  await queueReminders();

  const t = await outbox('return_today', today.bookingId);
  expect(t).toHaveLength(1);
  expect(t[0].payload.path).toBe(`/staff/checklists/${today.returnId}`);
  expect(await outbox('overdue_return', today.bookingId)).toHaveLength(0);

  expect(await outbox('overdue_return', overdue.bookingId)).toHaveLength(1);
});

test('the Notifications screen lists every notification type', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  await expect(page.getByTestId('push-prefs')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await page.getByTestId('notif-expand-all').click(); // types sit in folded groups (2026-12-23)
  for (const type of [...TYPES, 'missed_handover']) {
    await expect(page.getByTestId(`pref-type-${type}`)).toBeVisible();
    await expect(page.getByTestId(`company-type-${type}`)).toBeVisible();
  }
});
