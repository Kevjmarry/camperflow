import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'crypto';
import { demoStaffClient, requireEnv, ALPINE_DEMO_ID, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Migration 250 (Kevin 2027-01-02): the staff pushes added with the step plans.
//   1. pay_recorded: the person is told when a payment to them is recorded.
//   2. time_off_decided: the person is told when a manager approves or declines their time off.
//   3. time_off_cancelled: managers are told when someone cancels time off that was approved.
//   4. The "time off request" push opens the Team page.
// Demo companies only. Tests 2–4 need the non-manager login (Alpine Demo B, the WebKit run).
// Every payout, time-off block, device and setting made here is removed or restored afterwards.

const TYPES = ['pay_recorded', 'time_off_decided', 'time_off_cancelled', 'staff_time_off'];
const RUN = Date.now().toString(36);
const NOTE = `E2E-Push250-${RUN}`;
const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

test.describe.configure({ mode: 'serial' });

type Person = { client: SupabaseClient; profileId: string; endpoint: string; prefs: Record<string, unknown> | null };

let db: SupabaseClient;
let boss: Person;
let worker: Person | null = null;
let manager = false;
let approvalOriginal: boolean | null = null;
let typeSettingsOriginal: Record<string, unknown>[] = [];
let payoutId = '';

// A test device, nothing muted, and all-day quiet hours so the live delivery job leaves these rows alone.
async function prepare(client: SupabaseClient, profileId: string): Promise<Person> {
  const endpoint = `https://fcm.googleapis.com/fcm/send/e2e-${randomUUID()}`;
  const prefs = (await client.from('staff_notification_prefs').select('*').eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId).maybeSingle()).data;
  expect((await client.rpc('register_push_subscription', {
    p_endpoint: endpoint, p_p256dh: 'BE2E' + 'B'.repeat(83), p_auth: 'e2eAuthSecret00', p_locale: 'en', p_user_agent: 'Playwright e2e',
  })).error).toBeNull();
  expect((await client.from('staff_notification_prefs').upsert(
    { profile_id: profileId, company_id: DEMO_COMPANY_ID, muted_types: [], quiet_start: '00:00:00', quiet_end: '23:59:59' },
    { onConflict: 'profile_id' },
  )).error).toBeNull();
  return { client, profileId, endpoint, prefs };
}

async function restore(p: Person) {
  await p.client.from('push_subscriptions').delete().eq('company_id', DEMO_COMPANY_ID).eq('endpoint', p.endpoint);
  if (p.prefs) await p.client.from('staff_notification_prefs').upsert(p.prefs, { onConflict: 'profile_id' });
  else await p.client.from('staff_notification_prefs').delete().eq('company_id', DEMO_COMPANY_ID).eq('profile_id', p.profileId);
}

// A person reads only their own queue (RLS), so each side is checked with its own login.
async function outbox(p: Person, dedupe: string) {
  const { data, error } = await p.client.from('push_outbox').select('notification_type, payload')
    .eq('company_id', DEMO_COMPANY_ID).eq('profile_id', p.profileId).eq('dedupe_key', dedupe);
  if (error) throw error;
  return (data ?? []) as { notification_type: string; payload: Record<string, unknown> }[];
}

test.beforeAll(async () => {
  let userId: string;
  ({ client: db, userId } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data: me, error } = await db.from('staff_profiles').select('profile_id, role, can_manage')
    .eq('auth_user_id', userId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  manager = me.role === 'admin' || me.can_manage === true;

  approvalOriginal = (await db.from('company_settings').select('staff_time_off_approval').eq('id', DEMO_COMPANY_ID).single()).data?.staff_time_off_approval ?? null;
  typeSettingsOriginal = (await db.from('company_notification_settings').select('*').eq('company_id', DEMO_COMPANY_ID).in('notification_type', TYPES)).data ?? [];
  if (manager) {
    expect((await db.from('company_notification_settings').upsert(
      TYPES.map((t) => ({ company_id: DEMO_COMPANY_ID, notification_type: t, enabled: true, audience: ['everyone'] })),
      { onConflict: 'company_id,notification_type' },
    )).error).toBeNull();
  }
  boss = await prepare(db, me.profile_id as string);

  // The non-manager login (Alpine Demo B only), when it belongs to this run's company.
  const email = process.env.E2E_NONMANAGER_EMAIL;
  const password = process.env.E2E_NONMANAGER_PASSWORD;
  if (email && password) {
    const staff = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: auth, error: signInError } = await staff.auth.signInWithPassword({ email, password });
    expect(signInError).toBeNull();
    const { data: p } = await staff.from('staff_profiles').select('profile_id, company_id, role, can_manage').eq('auth_user_id', auth.user!.id).single();
    expect([ALPINE_DEMO_ID, DEMO_COMPANY_ID], 'the non-manager login must be in a demo company').toContain(p!.company_id);
    expect(p!.role === 'admin' || p!.can_manage, 'the login must not be a manager').toBe(false);
    if (p!.company_id === DEMO_COMPANY_ID) worker = await prepare(staff, p!.profile_id as string);
  }
});

test.afterAll(async () => {
  if (!db) return;
  if (payoutId) await db.from('staff_payouts').delete().eq('id', payoutId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('staff_unavailability').delete().eq('company_id', DEMO_COMPANY_ID).eq('note', NOTE);
  if (worker) await restore(worker);
  if (boss) await restore(boss);
  if (manager) {
    await db.from('company_notification_settings').delete().eq('company_id', DEMO_COMPANY_ID).in('notification_type', TYPES);
    if (typeSettingsOriginal.length) await db.from('company_notification_settings').upsert(typeSettingsOriginal, { onConflict: 'company_id,notification_type' });
  }
  if (approvalOriginal !== null) await db.from('company_settings').update({ staff_time_off_approval: approvalOriginal }).eq('id', DEMO_COMPANY_ID);
});

test('pay recorded: the person paid gets one push that opens My pay', async () => {
  test.skip(!manager, 'managers only (recording a payment is a manager action)');
  const today = day(0);
  const ins = await db.from('staff_payouts').insert({
    company_id: DEMO_COMPANY_ID, profile_id: boss.profileId, amount: 37.5, paid_on: today, period_from: today, period_to: today, note: NOTE,
  }).select('id').single();
  expect(ins.error, JSON.stringify(ins.error)).toBeNull();
  payoutId = ins.data!.id as string;

  const rows = await outbox(boss, `pay_recorded:${payoutId}`);
  expect(rows).toHaveLength(1);
  expect(rows[0].notification_type).toBe('pay_recorded');
  expect(Number(rows[0].payload.amount)).toBe(37.5);
  expect(rows[0].payload.expiry_date).toBe(today);
  expect(rows[0].payload.path).toBe('/staff/pay');
});

test('time off: the request opens Team for managers; the answer reaches the person; a cancelled approval reaches managers', async () => {
  test.skip(!manager, 'the e2e login is not a manager');
  test.skip(!worker, 'no non-manager e2e login in this company (Alpine Demo B run only)');
  const w = worker!;
  expect((await db.from('company_settings').update({ staff_time_off_approval: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  const ask = async (n: number) => {
    const { data, error } = await w.client.rpc('request_time_off', { p_start: day(n), p_end: day(n), p_part: 'full', p_note: NOTE });
    expect(error).toBeNull();
    const r = data as { id?: string; status?: string; error?: string };
    expect(r.error, JSON.stringify(r)).toBeUndefined();
    expect(r.status).toBe('pending');
    return r.id!;
  };

  // The request: managers are told, and the push opens the Team page (where the approvals are).
  const a = await ask(75);
  const asked = await outbox(boss, `staff_time_off:${a}`);
  expect(asked).toHaveLength(1);
  expect(asked[0].payload.path).toBe('/staff/team');

  // Approved: the person is told, once, with the dates and a link to their Time off page.
  expect((await db.rpc('decide_time_off', { p_id: a, p_approve: true })).data).toEqual({ ok: true });
  const yes = await outbox(w, `time_off_decided:${a}`);
  expect(yes).toHaveLength(1);
  expect(yes[0].notification_type).toBe('time_off_decided');
  expect(yes[0].payload.approved).toBe(true);
  expect(yes[0].payload.pickup_date).toBe(day(75));
  expect(yes[0].payload.return_date).toBe(day(75));
  expect(yes[0].payload.path).toBe('/staff/time-off');
  expect(await outbox(boss, `time_off_decided:${a}`)).toHaveLength(0); // not the manager who answered

  // Declined: the same push type, marked as not approved.
  const b = await ask(77);
  expect((await db.rpc('decide_time_off', { p_id: b, p_approve: false, p_reason: 'E2E busy day' })).data).toEqual({ ok: true });
  const no = await outbox(w, `time_off_decided:${b}`);
  expect(no).toHaveLength(1);
  expect(no[0].payload.approved).toBe(false);

  // The person cancels the approved block: managers are told and the push opens Team.
  expect((await w.client.rpc('cancel_time_off', { p_id: a })).data).toEqual({ ok: true });
  const gone = await outbox(boss, `time_off_cancelled:${a}`);
  expect(gone).toHaveLength(1);
  expect(gone[0].notification_type).toBe('time_off_cancelled');
  expect(gone[0].payload.pickup_date).toBe(day(75));
  expect(gone[0].payload.path).toBe('/staff/team');
  expect(String(gone[0].payload.guest_name ?? '').length).toBeGreaterThan(0);
  expect(await outbox(w, `time_off_cancelled:${a}`)).toHaveLength(0); // not the person who cancelled

  // A manager cancelling an approved block tells nobody (they already know).
  const c = await ask(79);
  expect((await db.rpc('decide_time_off', { p_id: c, p_approve: true })).data).toEqual({ ok: true });
  expect((await db.rpc('cancel_time_off', { p_id: c })).data).toEqual({ ok: true });
  expect(await outbox(boss, `time_off_cancelled:${c}`)).toHaveLength(0);
});
