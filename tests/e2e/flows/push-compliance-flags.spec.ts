import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, companyNowMs, type TestBooking } from '../fixtures/checklist-data';

// Push notifications PR 3 (migration 126): vehicle documents due or expired, flagged vehicle
// issues and guest reports. Alpine demo company only. Every document row, issue, booking,
// setting and device created here is removed or restored afterwards. Documents use
// non-blocking types (general and habitation service), so no vehicle's readiness changes.

const LOCALE = 'en';
const TYPES = ['compliance_due_soon', 'compliance_expired', 'vehicle_issue_reported', 'guest_report'];

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let profileId: string;
let tz = 'UTC';
const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`;
const complianceIds: string[] = [];
const restoreDocs: { id: string; expiry_date: string | null }[] = []; // demo rows borrowed when no vehicle is free
const issueIds: string[] = [];
const bookings: TestBooking[] = [];
let originalPrefs: Record<string, unknown> | null = null;
let originalTypeSettings: Record<string, unknown>[] = [];

async function companyToday(offsetDays = 0): Promise<string> {
  const { data, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  if (error) throw error;
  const t = new Date(new Date(data as string).getTime() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
}

async function outbox(dedupe: string) {
  const { data, error } = await db
    .from('push_outbox')
    .select('id, status, payload, last_error')
    .eq('company_id', DEMO_COMPANY_ID)
    .eq('profile_id', profileId)
    .eq('dedupe_key', dedupe);
  if (error) throw error;
  return data ?? [];
}

async function setMuted(types: string[]) {
  expect((await db.from('staff_notification_prefs').upsert(
    { profile_id: profileId, company_id: DEMO_COMPANY_ID, muted_types: types, quiet_start: '00:00:00', quiet_end: '23:59:59' },
    { onConflict: 'profile_id' },
  )).error).toBeNull();
}

// A demo vehicle with no newer row of this document type than `expiry` (older rows are history).
async function blocksOf(slug: string): Promise<boolean> {
  const { data, error } = await db.from('compliance_types').select('blocks_readiness').eq('slug', slug).eq('is_system', true).single();
  if (error) throw error;
  return data.blocks_readiness as boolean;
}

async function addDocument(slug: string, expiry: string): Promise<{ id: string; vehicleId: string }> {
  const { data: type, error: typeError } = await db
    .from('compliance_types').select('id').eq('slug', slug).eq('is_system', true).single();
  if (typeError) throw typeError;
  const { data: vehicles } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name');
  for (const v of vehicles ?? []) {
    const { data: newer } = await db.from('vehicle_compliance').select('id')
      .eq('vehicle_id', v.id).eq('compliance_type_id', type.id).gte('expiry_date', expiry).limit(1);
    if (newer && newer.length) continue;
    const { data, error } = await db.from('vehicle_compliance')
      .insert({ vehicle_id: v.id, compliance_type_id: type.id, expiry_date: expiry, notes: 'E2E push test' })
      .select('id').single();
    if (error?.code === 'P0001') continue; // the live DB allows only one record of some types per vehicle
    if (error) throw error;
    complianceIds.push(data.id);
    return { id: data.id, vehicleId: v.id };
  }
  // Every vehicle already has its one record of this type: borrow one (restored in afterAll).
  for (const v of vehicles ?? []) {
    const { data: rows } = await db.from('vehicle_compliance').select('id, expiry_date')
      .eq('vehicle_id', v.id).eq('compliance_type_id', type.id);
    if (!rows || rows.length !== 1) continue;
    const { error } = await db.from('vehicle_compliance').update({ expiry_date: expiry }).eq('id', rows[0].id);
    if (error) throw error;
    restoreDocs.push({ id: rows[0].id, expiry_date: rows[0].expiry_date });
    return { id: rows[0].id, vehicleId: v.id };
  }
  throw new Error(`no demo vehicle free for a ${slug} row expiring ${expiry}`);
}

const queueDocs = () => db.rpc('queue_compliance_pushes', { p_company_id: DEMO_COMPANY_ID });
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
  const { data: cs } = await db.from('company_settings').select('company_timezone').eq('id', DEMO_COMPANY_ID).single();
  try {
    new Intl.DateTimeFormat('en', { timeZone: cs?.company_timezone || 'UTC' });
    tz = cs?.company_timezone || 'UTC';
  } catch { tz = 'UTC'; }

  originalPrefs = (await db.from('staff_notification_prefs').select('*').eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId).maybeSingle()).data;
  originalTypeSettings = (await db.from('company_notification_settings').select('*').eq('company_id', DEMO_COMPANY_ID).in('notification_type', TYPES)).data ?? [];

  // A device, everyone in the audience, nothing muted. All-day quiet hours keep the live
  // delivery job from sending (and changing the status of) this person's test pushes.
  expect((await db.rpc('register_push_subscription', {
    p_endpoint: endpoint, p_p256dh: 'BE2E' + 'B'.repeat(83), p_auth: 'e2eAuthSecret00', p_locale: 'en', p_user_agent: 'Playwright e2e',
  })).error).toBeNull();
  expect((await db.from('company_notification_settings').upsert(
    TYPES.map((t) => ({ company_id: DEMO_COMPANY_ID, notification_type: t, enabled: true, audience: ['everyone'] })),
    { onConflict: 'company_id,notification_type' },
  )).error).toBeNull();
  await setMuted([]);
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('push_subscriptions').delete().eq('company_id', DEMO_COMPANY_ID).eq('endpoint', endpoint);
  if (complianceIds.length) await db.from('vehicle_compliance').delete().in('id', complianceIds);
  for (const r of restoreDocs) await db.from('vehicle_compliance').update({ expiry_date: r.expiry_date }).eq('id', r.id);
  if (issueIds.length) await db.from('vehicle_issues').delete().in('id', issueIds);
  for (const b of bookings) await db.from('bookings').delete().eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('company_notification_settings').delete().eq('company_id', DEMO_COMPANY_ID).in('notification_type', TYPES);
  if (originalTypeSettings.length) await db.from('company_notification_settings').upsert(originalTypeSettings, { onConflict: 'company_id,notification_type' });
  if (originalPrefs) await db.from('staff_notification_prefs').upsert(originalPrefs, { onConflict: 'profile_id' });
  else await db.from('staff_notification_prefs').delete().eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
  // The fake device is removed again if a push service rejects it: register it every time.
  await db.rpc('register_push_subscription', {
    p_endpoint: endpoint, p_p256dh: 'BE2E' + 'B'.repeat(83), p_auth: 'e2eAuthSecret00', p_locale: 'en', p_user_agent: 'Playwright e2e',
  });
});

test('the document check is not open to anonymous visitors or other companies', async () => {
  expect((await anon.rpc('queue_compliance_pushes', { p_company_id: DEMO_COMPANY_ID })).error).not.toBeNull();
  expect((await db.rpc('queue_compliance_pushes', { p_company_id: '00000000-0000-4000-8000-000000000000' })).error).not.toBeNull();
  expect((await db.rpc('queue_compliance_pushes', {})).error).not.toBeNull(); // all companies: cron only
});

test('a document due in 10 days queues one push; renewing it drops the push', async () => {
  const expiry = await companyToday(10);
  const doc = await addDocument('general-service', expiry);
  expect((await queueDocs()).error).toBeNull();
  await queueDocs();

  const rows = await outbox(`compliance_due_soon:${doc.id}:${expiry}`);
  expect(rows).toHaveLength(1);
  expect(rows[0].status).toBe('queued');
  // 'blocks' mirrors the system type's blocks_readiness flag (set in the live data).
  expect(rows[0].payload).toMatchObject({ type_slug: 'general-service', blocks: await blocksOf('general-service'), path: `/staff/vehicles/${doc.vehicleId}` });

  const renewed = await companyToday(400);
  expect((await db.from('vehicle_compliance').update({ expiry_date: renewed }).eq('id', doc.id)).error).toBeNull();
  expect((await skipStale()).error).toBeNull();
  const after = await outbox(`compliance_due_soon:${doc.id}:${expiry}`);
  expect(after[0].status).toBe('skipped');
  expect(after[0].last_error).toBe('stale');
});

test('a document expiring today queues "expired"; a muted type queues nothing', async () => {
  const today = await companyToday(0);
  const doc = await addDocument('habitation-service', today);
  expect((await queueDocs()).error).toBeNull();
  const rows = await outbox(`compliance_expired:${doc.id}:${today}`);
  expect(rows).toHaveLength(1);
  expect(rows[0].payload.blocks).toBe(await blocksOf('habitation-service'));
  expect(await outbox(`compliance_due_soon:${doc.id}:${today}`)).toHaveLength(0);

  await setMuted(['compliance_due_soon']);
  try {
    const expiry = await companyToday(5);
    const muted = await addDocument('general-service', expiry);
    await queueDocs();
    expect(await outbox(`compliance_due_soon:${muted.id}:${expiry}`)).toHaveLength(0);
  } finally {
    await setMuted([]);
  }
});

test('a flagged vehicle issue is not pushed to the person who flagged it', async () => {
  const { data: vehicle } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1).single();
  // The live table has more required columns than the migrations show: start from an existing demo
  // issue's plain fields (never its people, sources or ids), then set our own.
  const { data: sample } = await db.from('vehicle_issues').select('*').eq('company_id', DEMO_COMPANY_ID).limit(1).maybeSingle();
  const base = Object.fromEntries(Object.entries(sample ?? {})
    .filter(([k]) => !/^(id|created_at|updated_at)$|^resolved|^source_|_by$|^reported|_id$/.test(k)));
  const { data: issue, error } = await db.from('vehicle_issues')
    .insert({ ...base, company_id: DEMO_COMPANY_ID, vehicle_id: vehicle!.id, title: 'E2E push test issue', severity: 'low', resolved: false, blocking: false })
    .select('id').single();
  expect(error).toBeNull(); // the push trigger never blocks saving the issue
  issueIds.push(issue!.id);
  expect(await outbox(`vehicle_issue_reported:${issue!.id}`)).toHaveLength(0);
  expect((await db.from('vehicle_issues').update({ resolved: true }).eq('id', issue!.id)).error).toBeNull();
});

test('a guest asking for help queues a push; handling the report drops it', async () => {
  const now = await companyNowMs(db);
  const b = await createTestBooking(db, { pickupAt: new Date(now - 2 * 86_400_000), returnAt: new Date(now + 2 * 86_400_000) }, 'on_rent');
  bookings.push(b);
  const { data: tk } = await db.from('bookings').select('guest_access_token').eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const res = (await anon.rpc('guest_submit_report', {
    p_code: b.bookingNumber, p_token: tk!.guest_access_token, p_kind: 'problem',
    p_details: { urgency: 'need_help', description: 'E2E: the engine warning light is on.' }, p_photos: [],
  })).data as { ok: boolean; id?: string; error?: string };
  expect(res.ok, `submit failed: ${res.error}`).toBe(true);

  const { data: report } = await db.from('guest_reports').select('id').eq('booking_id', b.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const rows = await outbox(`guest_report:${report!.id}`);
  expect(rows).toHaveLength(1);
  expect(rows[0].payload).toMatchObject({ kind: 'problem', urgency: 'need_help', path: `/staff/bookings/${b.bookingId}` });

  expect((await db.rpc('staff_handle_guest_report', { p_id: report!.id, p_status: 'handled', p_reply: null })).error).toBeNull();
  await skipStale();
  expect((await outbox(`guest_report:${report!.id}`))[0].status).toBe('skipped');
});

test('the Notifications screen lists the new types', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  await expect(page.getByTestId('push-prefs')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await page.getByTestId('notif-expand-all').click(); // types sit in folded groups (2026-12-23)
  for (const type of TYPES) {
    await expect(page.getByTestId(`pref-type-${type}`)).toBeVisible();
    await expect(page.getByTestId(`company-type-${type}`)).toBeVisible();
  }
});
