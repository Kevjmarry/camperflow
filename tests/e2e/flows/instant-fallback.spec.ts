import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Migration 190: when the card payment can't be started (Stripe unavailable), the widget API turns
// the guest's instant request back into an ordinary booking request (usual 48-hour hold) instead of
// leaving the guest's own dates blocked. instant_fallback needs the request's secret token and only
// works on a pending, unpaid instant request sent in the last 10 minutes. One "E2E-" request in 2099
// is deleted afterwards. Demo companies only.

const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const BASE = Date.UTC(2099, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let anon: SupabaseClient;
let canManage = false;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).single();
  canManage = me!.role === 'admin' || me!.can_manage === true;
});

test.afterAll(async () => {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', `E2E-Fallback-${RUN}%`);
});

test('an unpaid instant request goes back to an ordinary request, only with its token', async () => {
  test.skip(!canManage, 'the e2e login cannot manage requests');
  const { data: s } = await db.from('company_settings').select('widget_public_enabled, booking_requests_enabled').eq('id', DEMO_COMPANY_ID).single();
  await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  const { data: van } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).is('retired_at', null).order('name').limit(1).single();
  const sub = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: van!.id, p_pickup_date: d(0), p_return_date: d(14),
    p_guest_name: `E2E-Fallback-${RUN}`, p_guest_email: `delivered+${RUN}-fallback@resend.dev`, p_locale: 'en',
    p_estimated_total: 1400, p_terms_document_id: await demoTermsId(db),
  });
  if (s) await db.from('company_settings').update(s).eq('id', DEMO_COMPANY_ID);
  expect(sub.error).toBeNull();
  const req = sub.data as { ok: boolean; id: string; token: string };
  expect(req.ok).toBe(true);

  // Not instant: nothing to do.
  expect((await anon.rpc('instant_fallback', { p_request_id: req.id, p_token: req.token })).data).toBe(false);

  // As start_instant_request leaves it (the demo has no Stripe account, so set by a manager here).
  const short = new Date(Date.now() + 30 * 60_000).toISOString();
  expect((await db.from('booking_requests').update({ instant: true, instant_total: 1400, instant_amount: 420, expires_at: short })
    .eq('id', req.id).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  expect((await anon.rpc('instant_fallback', { p_request_id: req.id, p_token: '00000000-0000-4000-8000-000000000000' })).data).toBe(false);
  expect((await anon.rpc('instant_fallback', { p_request_id: req.id, p_token: req.token })).data).toBe(true);
  const { data: row } = await db.from('booking_requests').select('status, instant, instant_amount, expires_at, created_at').eq('id', req.id).single();
  expect(row).toMatchObject({ status: 'pending', instant: false, instant_amount: null });
  const hours = (Date.parse(row!.expires_at) - Date.parse(row!.created_at)) / 3_600_000;
  expect(hours).toBeCloseTo(48, 1); // the usual hold again

  // Paid requests are never turned back.
  await db.from('booking_requests').update({ instant: true, instant_paid_at: new Date().toISOString() }).eq('id', req.id).eq('company_id', DEMO_COMPANY_ID);
  expect((await anon.rpc('instant_fallback', { p_request_id: req.id, p_token: req.token })).data).toBe(false);
});
