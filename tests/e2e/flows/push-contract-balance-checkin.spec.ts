import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Migration 152: three staff pushes. contract_unsigned (pickup within 48 h, no signed contract),
// balance_due (the Operations balance-invoice reminder rules) and checkin_done (guest sent the
// online check-in). Demo companies only. Every booking, device and setting used here is removed
// or restored afterwards; all-day quiet hours keep the live delivery job from sending test pushes.

const LOCALE = 'en';
const TYPES = ['contract_unsigned', 'balance_due', 'checkin_done'];
const DAY = 86_400_000;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let profileId: string;
let nowAt: Date;
const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`;
const bookings: TestBooking[] = [];
let originalPrefs: Record<string, unknown> | null = null;
let originalTypeSettings: Record<string, unknown>[] = [];
let originalBalanceOn: boolean | null | undefined;

async function outbox(dedupe: string) {
  const { data, error } = await db.from('push_outbox').select('id, status, payload')
    .eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId).eq('dedupe_key', dedupe);
  if (error) throw error;
  return data ?? [];
}

async function queue() {
  const { error } = await db.rpc('queue_contract_balance_pushes', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
}

async function skipStale() {
  expect((await db.rpc('skip_stale_pushes', { p_company_id: DEMO_COMPANY_ID })).error).toBeNull();
}

async function booking(pickupInMs: number): Promise<TestBooking> {
  const pickupAt = new Date(nowAt.getTime() + pickupInMs);
  const b = await createTestBooking(db, { pickupAt, returnAt: new Date(pickupAt.getTime() + 3 * DAY) });
  bookings.push(b);
  return b;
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
  const { data: now, error: nowErr } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  if (nowErr) throw nowErr;
  nowAt = new Date(now as string); // the demo-aware company clock the job uses

  originalPrefs = (await db.from('staff_notification_prefs').select('*').eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId).maybeSingle()).data;
  originalTypeSettings = (await db.from('company_notification_settings').select('*').eq('company_id', DEMO_COMPANY_ID).in('notification_type', TYPES)).data ?? [];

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
  for (const b of bookings) await db.from('bookings').delete().eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (originalBalanceOn !== undefined) {
    await db.from('company_settings').update({ final_payment_reminders_enabled: originalBalanceOn }).eq('id', DEMO_COMPANY_ID);
  }
  await db.from('company_notification_settings').delete().eq('company_id', DEMO_COMPANY_ID).in('notification_type', TYPES);
  if (originalTypeSettings.length) await db.from('company_notification_settings').upsert(originalTypeSettings, { onConflict: 'company_id,notification_type' });
  if (originalPrefs) await db.from('staff_notification_prefs').upsert(originalPrefs, { onConflict: 'profile_id' });
  else await db.from('staff_notification_prefs').delete().eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId);
});

test('contract not signed: pickup within 48 hours queues one push, dropped once the booking is off', async () => {
  const { data: hasAddon } = await db.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: 'digital_contracts' });
  const { count } = await db.from('legal_documents').select('id', { count: 'exact', head: true })
    .eq('company_id', DEMO_COMPANY_ID).eq('kind', 'contract').is('retired_at', null);
  const b = await booking(DAY); // pickup tomorrow on the company clock
  await queue();
  const rows = await outbox(`contract_unsigned:${b.bookingId}`);
  if (!hasAddon || !count) {
    expect(rows, 'no push for a company that does not use contracts').toHaveLength(0);
    return;
  }
  expect(rows).toHaveLength(1);
  expect(rows[0].payload).toMatchObject({ booking_id: b.bookingId, booking_number: b.bookingNumber, path: `/staff/bookings/${b.bookingId}` });

  await queue(); // never twice
  expect(await outbox(`contract_unsigned:${b.bookingId}`)).toHaveLength(1);

  expect((await db.from('bookings').update({ status: 'cancelled' }).eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await skipStale();
  expect((await outbox(`contract_unsigned:${b.bookingId}`))[0].status).toBe('skipped');
});

test('a pickup further than 48 hours away gets no contract push', async () => {
  const b = await booking(5 * DAY);
  await queue();
  expect(await outbox(`contract_unsigned:${b.bookingId}`)).toHaveLength(0);
});

test('balance due: the Operations reminder rules queue one push, dropped once the invoice is sent', async () => {
  const { data: cs, error } = await db.from('company_settings')
    .select('final_payment_reminders_enabled, final_payment_due_days').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  originalBalanceOn = cs!.final_payment_reminders_enabled as boolean | null;
  if (cs!.final_payment_reminders_enabled !== true) {
    expect((await db.from('company_settings').update({ final_payment_reminders_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  }
  const dueDays = Number(cs!.final_payment_due_days ?? 30);
  const b = await booking(Math.max(3, Math.min(dueDays - 1, 10)) * DAY);
  // Split payment; an imported booking's created date can't trigger "late bookings pay in full".
  expect((await db.from('bookings').update({ payment_type: 'split', source_type: 'bookingmood_csv' })
    .eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  await queue();
  const rows = await outbox(`balance_due:${b.bookingId}`);
  expect(rows).toHaveLength(1);
  expect(rows[0].payload).toMatchObject({ booking_id: b.bookingId, path: `/staff/bookings/${b.bookingId}#reminders` });

  expect((await db.from('bookings').update({ balance_invoice_sent: true }).eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await skipStale();
  expect((await outbox(`balance_due:${b.bookingId}`))[0].status).toBe('skipped');
});

test('balance due (migration 219): a "Not set" booking gets the push; 100% upfront and special arrangements do not', async () => {
  const { data: cs } = await db.from('company_settings').select('final_payment_reminders_enabled, final_payment_due_days').eq('id', DEMO_COMPANY_ID).single();
  if (originalBalanceOn === undefined) originalBalanceOn = cs!.final_payment_reminders_enabled as boolean | null;
  if (cs!.final_payment_reminders_enabled !== true) {
    expect((await db.from('company_settings').update({ final_payment_reminders_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  }
  const inDays = Math.max(3, Math.min(Number(cs!.final_payment_due_days ?? 30) - 1, 10)) * DAY;
  const notSet = await booking(inDays);
  const full = await booking(inDays);
  const special = await booking(inDays);
  for (const [b, patch] of [[notSet, {}], [full, { payment_type: 'full' }], [special, { free_stay: true }]] as const) {
    expect((await db.from('bookings').update({ payment_type: null, source_type: 'bookingmood_csv', ...patch })
      .eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  }
  await queue();
  expect(await outbox(`balance_due:${notSet.bookingId}`)).toHaveLength(1);
  expect(await outbox(`balance_due:${full.bookingId}`)).toHaveLength(0);
  expect(await outbox(`balance_due:${special.bookingId}`)).toHaveLength(0);
});

test('guest online check-in queues one push, not again on a later edit', async () => {
  // Check-in is refused after return in REAL time; the demo clock can be in the past, so this
  // booking uses the fixture's far-future dates instead of the company clock.
  const b = await createTestBooking(db);
  bookings.push(b);
  const { data: tok } = await db.from('bookings').select('guest_access_token').eq('id', b.bookingId).single();
  const renter = {
    renter_type: 'individual', full_name: 'E2E Renter', date_of_birth: '1990-05-01', id_document_number: 'EA123456',
    street: 'Testova 1', postal_code: '81101', city: 'Bratislava', country: 'Slovakia', phone: '+421900000000', email: 'e2e-renter@example.com',
  };
  const save = (r: Record<string, unknown>) =>
    anon.rpc('guest_save_checkin', { p_code: b.bookingNumber, p_token: tok!.guest_access_token, p_renter: r, p_drivers: [] });

  expect((await save(renter)).data).toMatchObject({ ok: true });
  const rows = await outbox(`checkin_done:${b.bookingId}`);
  expect(rows).toHaveLength(1);
  expect(rows[0].payload).toMatchObject({ booking_id: b.bookingId, booking_number: b.bookingNumber, path: `/staff/bookings/${b.bookingId}` });

  expect((await save({ ...renter, city: 'Košice' })).data).toMatchObject({ ok: true });
  expect(await outbox(`checkin_done:${b.bookingId}`)).toHaveLength(1);
});

test('signed-out visitors cannot run the queue', async () => {
  const { error } = await anon.rpc('queue_contract_balance_pushes', { p_company_id: DEMO_COMPANY_ID });
  expect(error).not.toBeNull();
});

test('the Notifications screen lists the three types', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  await expect(page.getByTestId('push-prefs')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await page.getByTestId('notif-expand-all').click(); // types sit in folded groups (2026-12-23)
  for (const type of TYPES) {
    await expect(page.getByTestId(`pref-type-${type}`)).toBeVisible();
    await expect(page.getByTestId(`company-type-${type}`)).toBeVisible();
  }
});

test('balance due (migration 220): no push when CamperFlow handles the balance (guest payments, automatic balance)', async () => {
  const cols = 'final_payment_reminders_enabled, final_payment_due_days, payments_enabled, payment_own_invoice, payment_auto_balance';
  const { data: cs } = await db.from('company_settings').select(cols).eq('id', DEMO_COMPANY_ID).single();
  if (originalBalanceOn === undefined) originalBalanceOn = cs!.final_payment_reminders_enabled as boolean | null;
  const originalPay = { payments_enabled: cs!.payments_enabled, payment_own_invoice: cs!.payment_own_invoice, payment_auto_balance: cs!.payment_auto_balance };
  try {
    expect((await db.from('company_settings').update({ final_payment_reminders_enabled: true, payments_enabled: true, payment_own_invoice: false, payment_auto_balance: true })
      .eq('id', DEMO_COMPANY_ID)).error).toBeNull();
    const inDays = Math.max(3, Math.min(Number(cs!.final_payment_due_days ?? 30) - 1, 10)) * DAY;
    const paidFull = await booking(inDays);   // one "full" payment request: nothing left for staff
    const firstOpen = await booking(inDays);  // first payment still open: staff are reminded
    for (const b of [paidFull, firstOpen]) {
      expect((await db.from('bookings').update({ payment_type: null, source_type: 'bookingmood_csv' })
        .eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
    }
    const full = await db.rpc('create_payment_request', { p_booking_id: paidFull.bookingId, p_kind: 'full', p_amount: 500, p_due_date: null, p_method: null, p_note: null });
    expect(full.error).toBeNull();
    const first = await db.rpc('create_payment_request', { p_booking_id: firstOpen.bookingId, p_kind: 'first', p_amount: 200, p_due_date: null, p_method: null, p_note: null });
    expect(first.error).toBeNull();
    await queue();
    expect(await outbox(`balance_due:${paidFull.bookingId}`)).toHaveLength(0);
    expect(await outbox(`balance_due:${firstOpen.bookingId}`)).toHaveLength(1);
  } finally {
    await db.from('company_settings').update(originalPay).eq('id', DEMO_COMPANY_ID);
  }
});
