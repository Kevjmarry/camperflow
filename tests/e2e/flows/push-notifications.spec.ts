import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Push notifications PR 1 (migration 102). Devices, personal and company settings, and the
// missed-handover queue. CI cannot receive a real push: delivery is checked by hand with
// "Send test notification". Everything created here is removed again in afterAll.

const LOCALE = 'en';
const TYPE = 'missed_handover';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let profileId: string;
const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`;
const bookings: TestBooking[] = [];
let originalPrefs: Record<string, unknown> | null = null;
let originalCompany: Record<string, unknown> | null = null;

async function companyNow(): Promise<Date> {
  const { data, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  if (error) throw error;
  return new Date(data as string);
}

/** A confirmed booking whose pickup was 30 h ago (an earlier company day) with no handover done. */
async function missedBooking(): Promise<TestBooking> {
  const now = await companyNow();
  const b = await createTestBooking(db, {
    pickupAt: new Date(now.getTime() - 30 * 3_600_000),
    returnAt: new Date(now.getTime() + 3 * 86_400_000),
  });
  bookings.push(b);
  return b;
}

async function queuedFor(bookingId: string) {
  const { data, error } = await db
    .from('push_outbox')
    .select('id, notification_type, payload, status')
    .eq('company_id', DEMO_COMPANY_ID)
    .eq('profile_id', profileId)
    .eq('dedupe_key', `${TYPE}:${bookingId}`);
  if (error) throw error;
  return data ?? [];
}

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
  originalCompany = (await db.from('company_notification_settings').select('*').eq('company_id', DEMO_COMPANY_ID).eq('notification_type', TYPE).maybeSingle()).data;
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('push_subscriptions').delete().eq('company_id', DEMO_COMPANY_ID).eq('endpoint', endpoint);
  for (const b of bookings) await db.from('bookings').delete().eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (originalPrefs) await db.from('staff_notification_prefs').upsert(originalPrefs, { onConflict: 'profile_id' });
  else await db.from('staff_notification_prefs').delete().eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId);
  if (originalCompany) await db.from('company_notification_settings').upsert(originalCompany, { onConflict: 'company_id,notification_type' });
  else await db.from('company_notification_settings').delete().eq('company_id', DEMO_COMPANY_ID).eq('notification_type', TYPE);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

test('staff can register their own device; anonymous visitors and fake push services cannot', async () => {
  const p256dh = 'BE2E' + 'A'.repeat(83);
  const reg = await db.rpc('register_push_subscription', {
    p_endpoint: endpoint, p_p256dh: p256dh, p_auth: 'e2eAuthSecret00', p_locale: 'en', p_user_agent: 'Playwright e2e',
  });
  expect(reg.error).toBeNull();

  const { data: mine } = await db.from('push_subscriptions').select('endpoint, profile_id, locale')
    .eq('company_id', DEMO_COMPANY_ID).eq('endpoint', endpoint);
  expect(mine).toHaveLength(1);
  expect(mine![0].profile_id).toBe(profileId);

  const evil = await db.rpc('register_push_subscription', {
    p_endpoint: 'https://evil.example.com/push/1', p_p256dh: p256dh, p_auth: 'e2eAuthSecret00', p_locale: 'en', p_user_agent: null,
  });
  expect(evil.error).not.toBeNull();

  const anonReg = await anon.rpc('register_push_subscription', {
    p_endpoint: `https://fcm.googleapis.com/fcm/send/e2e-anon-${randomUUID()}`, p_p256dh: p256dh, p_auth: 'e2eAuthSecret00', p_locale: 'en', p_user_agent: null,
  });
  expect(anonReg.error).not.toBeNull();

  // Only own devices are visible (none of another company's).
  const { data: all } = await db.from('push_subscriptions').select('profile_id, company_id');
  for (const d of all ?? []) {
    expect(d.profile_id).toBe(profileId);
    expect(d.company_id).toBe(DEMO_COMPANY_ID);
  }
});

test('the queue and delivery functions are locked down', async () => {
  const insert = await db.from('push_outbox').insert({
    company_id: DEMO_COMPANY_ID, profile_id: profileId, notification_type: TYPE, dedupe_key: `e2e:${randomUUID()}`,
  });
  expect(insert.error).not.toBeNull();

  const fakeSecret = 'x'.repeat(48);
  expect((await anon.rpc('claim_push_batch', { p_secret: fakeSecret, p_limit: 1 })).error).not.toBeNull();
  expect((await db.rpc('claim_push_batch', { p_secret: fakeSecret, p_limit: 1 })).error).not.toBeNull();
  expect((await anon.rpc('report_push_results', { p_secret: fakeSecret, p_results: {} })).error).not.toBeNull();
  expect((await anon.rpc('queue_missed_handover_pushes', { p_company_id: DEMO_COMPANY_ID })).error).not.toBeNull();
  // Staff may only queue for their own company.
  expect((await db.rpc('queue_missed_handover_pushes', { p_company_id: '00000000-0000-4000-8000-000000000000' })).error).not.toBeNull();
  expect((await db.rpc('queue_missed_handover_pushes', {})).error).not.toBeNull();
});

test('a missed handover queues exactly one push; muting the type stops it', async () => {
  // Make sure this person is in the audience, whatever their role. All-day quiet hours keep
  // the live delivery job from sending (and changing the status of) these test pushes.
  const set = await db.from('company_notification_settings').upsert(
    { company_id: DEMO_COMPANY_ID, notification_type: TYPE, enabled: true, audience: ['everyone'] },
    { onConflict: 'company_id,notification_type' },
  );
  expect(set.error).toBeNull();
  await db.from('staff_notification_prefs').upsert(
    { profile_id: profileId, company_id: DEMO_COMPANY_ID, muted_types: [], quiet_start: '00:00:00', quiet_end: '23:59:59' },
    { onConflict: 'profile_id' },
  );
  await db.rpc('register_push_subscription', {
    p_endpoint: endpoint, p_p256dh: 'BE2E' + 'A'.repeat(83), p_auth: 'e2eAuthSecret00', p_locale: 'en', p_user_agent: 'Playwright e2e',
  });

  const b1 = await missedBooking();
  const q1 = await db.rpc('queue_missed_handover_pushes', { p_company_id: DEMO_COMPANY_ID });
  expect(q1.error).toBeNull();
  const rows = await queuedFor(b1.bookingId);
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe('queued');
  expect(rows[0].payload.booking_number).toBe(b1.bookingNumber);
  expect(rows[0].payload.path).toBe(`/staff/checklists/${b1.handoverId}`);

  // Running the job again does not queue it twice.
  await db.rpc('queue_missed_handover_pushes', { p_company_id: DEMO_COMPANY_ID });
  expect(await queuedFor(b1.bookingId)).toHaveLength(1);

  // Muted: nothing for a new missed booking.
  await db.from('staff_notification_prefs').upsert(
    { profile_id: profileId, company_id: DEMO_COMPANY_ID, muted_types: [TYPE] },
    { onConflict: 'profile_id' },
  );
  const b2 = await missedBooking();
  await db.rpc('queue_missed_handover_pushes', { p_company_id: DEMO_COMPANY_ID });
  expect(await queuedFor(b2.bookingId)).toHaveLength(0);

  // Switched off for the company: nothing either.
  await db.from('staff_notification_prefs').upsert(
    { profile_id: profileId, company_id: DEMO_COMPANY_ID, muted_types: [] },
    { onConflict: 'profile_id' },
  );
  await db.from('company_notification_settings').update({ enabled: false })
    .eq('company_id', DEMO_COMPANY_ID).eq('notification_type', TYPE);
  const b3 = await missedBooking();
  await db.rpc('queue_missed_handover_pushes', { p_company_id: DEMO_COMPANY_ID });
  expect(await queuedFor(b3.bookingId)).toHaveLength(0);
});

test('the Notifications screen saves personal and company settings', async ({ page }) => {
  await db.from('staff_notification_prefs').upsert(
    { profile_id: profileId, company_id: DEMO_COMPANY_ID, muted_types: [], quiet_start: null, quiet_end: null },
    { onConflict: 'profile_id' },
  );
  await db.from('company_notification_settings').upsert(
    { company_id: DEMO_COMPANY_ID, notification_type: TYPE, enabled: true, audience: ['admins', 'managers'] },
    { onConflict: 'company_id,notification_type' },
  );

  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  await expect(page.getByTestId('push-device-status')).toBeVisible({ timeout: 30_000 });
  // Wait until the saved settings are loaded before changing anything.
  await expect(page.getByTestId('push-prefs')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await page.getByTestId('notif-expand-all').click(); // types sit in folded groups (2026-12-23)
  await expect(page.getByTestId(`pref-type-${TYPE}`)).toBeChecked({ timeout: 15_000 });

  // Personal: mute the type and set quiet hours.
  await page.getByTestId(`pref-type-${TYPE}`).uncheck();
  await page.getByTestId('pref-quiet').check();
  await page.getByTestId('pref-quiet-start').fill('21:30');
  await page.getByTestId('pref-quiet-end').fill('06:45');
  await page.getByTestId('notif-save').click(); // one Save for the page (2026-12-23)
  await expect(page.getByTestId('notif-saved')).toBeVisible();

  const { data: prefs } = await db.from('staff_notification_prefs').select('muted_types, quiet_start, quiet_end')
    .eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId).single();
  expect(prefs!.muted_types).toEqual([TYPE]);
  expect(String(prefs!.quiet_start).slice(0, 5)).toBe('21:30');
  expect(String(prefs!.quiet_end).slice(0, 5)).toBe('06:45');

  // Company: add the Cleaning team to the audience.
  await page.getByTestId(`company-audience-${TYPE}-cleaning`).check();
  await page.getByTestId('notif-save').click();
  await expect(page.getByTestId('notif-saved')).toBeVisible();

  const { data: company } = await db.from('company_notification_settings').select('enabled, audience')
    .eq('company_id', DEMO_COMPANY_ID).eq('notification_type', TYPE).single();
  expect(company!.enabled).toBe(true);
  expect([...company!.audience].sort()).toEqual(['admins', 'cleaning', 'managers']);
});

test('the status-bar icon for pushes is served as a transparent PNG', async ({ request }) => {
  const res = await request.get('/icons/badge-96.png');
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('image/png');
  const sw = await (await request.get('/sw.js')).text();
  expect(sw).toContain("badge: '/icons/badge-96.png'");
});
