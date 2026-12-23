import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 151: a guest's message from the Help page queues the "Guest sent a message" push.
// Demo companies only. The booking, messages, device and settings used here are removed or
// restored afterwards. All-day quiet hours keep the live delivery job from sending the test push.

const LOCALE = 'en';
const TYPE = 'guest_message';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let profileId: string;
let tb: TestBooking | null = null;
const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`;
let originalPrefs: Record<string, unknown> | null = null;
let originalTypeSettings: Record<string, unknown>[] = [];

test.beforeAll(async () => {
  let userId: string;
  ({ client: db, userId } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data: profile, error } = await db
    .from('staff_profiles').select('profile_id').eq('auth_user_id', userId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  profileId = profile.profile_id;

  originalPrefs = (await db.from('staff_notification_prefs').select('*').eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId).maybeSingle()).data;
  originalTypeSettings = (await db.from('company_notification_settings').select('*').eq('company_id', DEMO_COMPANY_ID).eq('notification_type', TYPE)).data ?? [];

  expect((await db.rpc('register_push_subscription', {
    p_endpoint: endpoint, p_p256dh: 'BE2E' + 'B'.repeat(83), p_auth: 'e2eAuthSecret00', p_locale: 'en', p_user_agent: 'Playwright e2e',
  })).error).toBeNull();
  expect((await db.from('company_notification_settings').upsert(
    { company_id: DEMO_COMPANY_ID, notification_type: TYPE, enabled: true, audience: ['everyone'] },
    { onConflict: 'company_id,notification_type' },
  )).error).toBeNull();
  expect((await db.from('staff_notification_prefs').upsert(
    { profile_id: profileId, company_id: DEMO_COMPANY_ID, muted_types: [], quiet_start: '00:00:00', quiet_end: '23:59:59' },
    { onConflict: 'profile_id' },
  )).error).toBeNull();

  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('push_subscriptions').delete().eq('company_id', DEMO_COMPANY_ID).eq('endpoint', endpoint);
  if (tb) {
    await db.from('guest_feedback').delete().eq('company_id', DEMO_COMPANY_ID).eq('booking_code', tb.bookingNumber);
    await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  }
  await db.from('company_notification_settings').delete().eq('company_id', DEMO_COMPANY_ID).eq('notification_type', TYPE);
  if (originalTypeSettings.length) await db.from('company_notification_settings').upsert(originalTypeSettings, { onConflict: 'company_id,notification_type' });
  if (originalPrefs) await db.from('staff_notification_prefs').upsert(originalPrefs, { onConflict: 'profile_id' });
  else await db.from('staff_notification_prefs').delete().eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId);
});

test('a guest message queues one push that opens the client or the booking', async ({ page }) => {
  const { data: b, error } = await db.from('bookings').select('guest_access_token, customer_id')
    .eq('id', tb!.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();

  const res = await page.request.post('/api/guest/feedback', {
    data: { code: tb!.bookingNumber, token: b!.guest_access_token, message: `E2E guest message ${randomUUID()}` },
  });
  expect(res.status()).toBe(200);

  const { data: fb } = await db.from('guest_feedback').select('id')
    .eq('company_id', DEMO_COMPANY_ID).eq('booking_code', tb!.bookingNumber).single();
  const rows = (await db.from('push_outbox').select('status, payload')
    .eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId).eq('dedupe_key', `${TYPE}:${fb!.id}`)).data ?? [];
  expect(rows).toHaveLength(1);
  const path = b!.customer_id ? `/staff/customers/${b!.customer_id}` : `/staff/bookings/${tb!.bookingId}`;
  expect(rows[0].payload).toMatchObject({ booking_id: tb!.bookingId, booking_number: tb!.bookingNumber, path });
  expect(JSON.stringify(rows[0].payload)).not.toContain('E2E guest message'); // no message text on a lock screen
});

test('the Notifications screen lists the new type', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  await expect(page.getByTestId('push-prefs')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await page.getByTestId('notif-expand-all').click(); // types sit in folded groups (2026-12-23)
  await expect(page.getByTestId(`pref-type-${TYPE}`)).toBeVisible();
  await expect(page.getByTestId(`company-type-${TYPE}`)).toBeVisible();
});
