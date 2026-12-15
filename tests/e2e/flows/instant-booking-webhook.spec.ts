import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Instant booking, part 3: the Stripe Connect webhook books a paid instant request, and the
// Requests page shows how it went. Stripe itself can't be driven from a test, so: the webhook
// refuses unsigned calls, and the card's three states (waiting for the card payment, booked,
// paid but not booked → refund in Stripe) are shown from the request's markers. One "E2E-"
// request in 2098 is deleted afterwards. Demo companies only.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const BASE = Date.UTC(2098, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let requestId = '';
let canManage = false;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role').eq('auth_user_id', user!.id).single();
  canManage = me!.role === 'admin' || me!.role === 'manager';
  const { data: s } = await db.from('company_settings').select('widget_public_enabled, booking_requests_enabled').eq('id', DEMO_COMPANY_ID).single();
  if (!s?.widget_public_enabled || !s?.booking_requests_enabled) {
    await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  }
  const { data: van } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).is('retired_at', null).order('name').limit(1).single();
  const sub = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: van!.id, p_pickup_date: d(0), p_return_date: d(14),
    p_guest_name: `E2E-InstantHook-${RUN}`, p_guest_email: `delivered+${RUN}-hook@resend.dev`, p_locale: 'en',
    p_estimated_total: 1400, p_terms_document_id: await demoTermsId(db),
  });
  if (s && (!s.widget_public_enabled || !s.booking_requests_enabled)) {
    await db.from('company_settings').update(s).eq('id', DEMO_COMPANY_ID);
  }
  expect(sub.error).toBeNull();
  requestId = (sub.data as { id: string }).id;
});

test.afterAll(async () => {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', `E2E-InstantHook-${RUN}%`);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('the Connect webhook refuses calls without a valid Stripe signature', async ({ request }) => {
  const fake = { type: 'checkout.session.completed', account: 'acct_test', data: { object: { payment_status: 'paid', metadata: { camperflow_instant_request_id: requestId, camperflow_total: '1400.00' } } } };
  const none = await request.post('/api/webhooks/stripe-connect', { data: fake });
  expect([400, 503]).toContain(none.status());
  const bad = await request.post('/api/webhooks/stripe-connect', { data: fake, headers: { 'stripe-signature': 't=1,v1=deadbeef' } });
  expect([400, 503]).toContain(bad.status());
  const { data } = await db.from('booking_requests').select('status, instant_paid_at, booking_id').eq('id', requestId).single();
  expect(data).toEqual({ status: 'pending', instant_paid_at: null, booking_id: null });
});

test('the Requests card: waiting for the card payment, then paid but not booked (refund in Stripe)', async ({ page }) => {
  test.skip(!canManage, 'the e2e login cannot manage requests');
  const card = page.getByTestId(`request-card-${requestId}`);
  const box = page.getByTestId(`request-instant-${requestId}`);

  // A plain request has no instant box.
  await page.goto(`/${LOCALE}/staff/requests`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(box).toHaveCount(0);

  expect((await db.from('booking_requests').update({ instant: true }).eq('id', requestId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.reload();
  await expect(box).toHaveAttribute('data-state', 'waiting', { timeout: 60_000 });
  await expect(box).toContainText('paying the deposit by card');

  expect((await db.from('booking_requests').update({
    instant_paid_at: new Date().toISOString(), instant_amount: 420, instant_total: 1400, instant_issue: 'dates_taken',
  }).eq('id', requestId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.reload();
  await expect(box).toHaveAttribute('data-state', 'issue', { timeout: 60_000 });
  await expect(box).toContainText('dates were taken');
  await expect(box).toContainText('Stripe dashboard');
  await expect(box).toContainText('420');
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(extra).toBeLessThanOrEqual(1);

  // Booked: the deposit is shown as paid.
  expect((await db.from('booking_requests').update({ instant_issue: null }).eq('id', requestId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.reload();
  await expect(box).toHaveAttribute('data-state', 'paid', { timeout: 60_000 });
  await expect(box).toContainText('Booked instantly');
});
