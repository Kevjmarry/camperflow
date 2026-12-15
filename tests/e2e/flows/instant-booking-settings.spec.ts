import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Instant booking, part 1 (migration 189): the settings on Company → Payments and the database
// guards. The demo company has no connected Stripe account, so instant booking never actually
// runs for it: the box lists what's missing and the widget functions say "not instant".
// Settings are put back afterwards; one "E2E-" request in 2096 is deleted. Demo companies only.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const BASE = Date.UTC(2096, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
const COLS = 'instant_booking_enabled, instant_booking_vehicle_ids, instant_deposit_type, instant_deposit_value, instant_min_days, booking_requests_enabled, widget_public_enabled';

let db: SupabaseClient;
let anon: SupabaseClient;
let admin = false;
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role').eq('auth_user_id', user!.id).single();
  admin = me!.role === 'admin';
  const { data, error } = await db.from('company_settings').select(COLS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data as Record<string, unknown>;
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', `E2E-Instant-${RUN}%`);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('the database refuses a bad deposit rule; anon cannot read the settings', async () => {
  test.skip(!admin, 'the e2e login is not a company admin');
  const bad = async (patch: Record<string, unknown>) => (await db.from('company_settings').update(patch).eq('id', DEMO_COMPANY_ID)).error;
  expect(await bad({ instant_deposit_type: 'percent', instant_deposit_value: 150 })).not.toBeNull();
  expect(await bad({ instant_deposit_type: 'weekly' })).not.toBeNull();
  expect(await bad({ instant_deposit_value: 0 })).not.toBeNull();
  expect(await bad({ instant_min_days: 400 })).not.toBeNull();
  expect(await bad({ instant_deposit_type: 'fixed', instant_deposit_value: 250, instant_min_days: 3 })).toBeNull();
  const peek = await anon.from('company_settings').select('instant_booking_enabled').eq('id', DEMO_COMPANY_ID);
  expect(peek.error !== null || (peek.data ?? []).length === 0).toBe(true);
});

test('the widget functions: not instant without a connected Stripe account; wrong token refused; confirming is server-only', async () => {
  test.skip(!admin, 'the e2e login is not a company admin');
  expect((await db.from('company_settings').update({ instant_booking_enabled: true, booking_requests_enabled: true, widget_public_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const cfg = await anon.rpc('get_widget_instant', { p_company_id: DEMO_COMPANY_ID });
  expect(cfg.error).toBeNull();
  expect(cfg.data).toBeNull(); // the demo company has no connected Stripe account

  const { data: van } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).is('retired_at', null).order('name').limit(1).single();
  const sub = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: van!.id, p_pickup_date: d(0), p_return_date: d(14),
    p_guest_name: `E2E-Instant-${RUN}`, p_guest_email: `delivered+${RUN}-instant@resend.dev`, p_locale: 'en',
    p_estimated_total: 1400, p_terms_document_id: await demoTermsId(db),
  });
  expect(sub.error).toBeNull();
  const req = sub.data as { ok: boolean; id: string; token: string };
  expect(req.ok).toBe(true);
  const wrong = await anon.rpc('start_instant_request', { p_request_id: req.id, p_token: '00000000-0000-4000-8000-000000000000', p_total: 1400, p_amount: 420 });
  expect(wrong.data).toMatchObject({ ok: false, error: 'not_found' });
  const tooMuch = await anon.rpc('start_instant_request', { p_request_id: req.id, p_token: req.token, p_total: 100, p_amount: 420 });
  expect(tooMuch.data).toMatchObject({ ok: false, error: 'invalid_input' });
  const notInstant = await anon.rpc('start_instant_request', { p_request_id: req.id, p_token: req.token, p_total: 1400, p_amount: 420 });
  expect(notInstant.data).toMatchObject({ ok: false, error: 'not_instant' });
  const { data: row } = await db.from('booking_requests').select('instant, status').eq('id', req.id).single();
  expect(row).toEqual({ instant: false, status: 'pending' });

  // Only the Stripe webhook (server) can turn a paid request into a booking.
  const args = { p_request_id: req.id, p_company_id: DEMO_COMPANY_ID, p_total: 1400, p_paid: 420, p_currency: 'EUR', p_ref: 'pi_test' };
  expect((await anon.rpc('confirm_instant_request', args)).error).not.toBeNull();
  expect((await db.rpc('confirm_instant_request', args)).error).not.toBeNull();
});

test('Company → Payments: the box says what is missing; turned on, its rule saves with the page', async ({ page }) => {
  test.skip(!admin, 'the e2e login is not a company admin');
  // Start switched off: the switch can't be turned on while something is missing.
  expect((await db.from('company_settings').update({ instant_booking_enabled: false, instant_booking_vehicle_ids: null, instant_deposit_type: 'percent', instant_deposit_value: 30, instant_min_days: 0 }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/company#instant-booking`);
  const box = page.getByTestId('instant-booking');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(box).toHaveAttribute('data-ready', 'false');
  await expect(box.getByTestId('instant-missing-connect')).toBeVisible();
  await expect(box.getByTestId('instant-on')).toBeDisabled();

  // Already on (set before the account was disconnected, say): the rule can still be changed and saved.
  expect((await db.from('company_settings').update({ instant_booking_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.reload();
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(box.getByTestId('instant-on')).toBeChecked();
  await expect(box.getByTestId('instant-refund-note')).toBeVisible();
  await box.getByTestId('instant-deposit-type').selectOption('fixed');
  await box.getByTestId('instant-deposit-value').fill('300');
  await box.getByTestId('instant-min-days').fill('7');
  const { data: vans } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).is('retired_at', null).order('name').limit(1);
  await box.getByTestId('instant-vans-chosen').check();
  await box.getByTestId(`instant-van-${vans![0].id}`).check();
  await expect(box).toHaveAttribute('data-dirty', 'true');
  await page.getByTestId('company-save-bar').locator('button[type="submit"]').click();
  await expect(box.getByTestId('instant-msg')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });
  const { data } = await db.from('company_settings').select('instant_booking_enabled, instant_booking_vehicle_ids, instant_deposit_type, instant_deposit_value, instant_min_days').eq('id', DEMO_COMPANY_ID).single();
  expect(data).toMatchObject({ instant_booking_enabled: true, instant_booking_vehicle_ids: [vans![0].id], instant_deposit_type: 'fixed', instant_min_days: 7 });
  expect(Number(data!.instant_deposit_value)).toBe(300);

  // A percent over 100 is caught before saving.
  await box.getByTestId('instant-deposit-type').selectOption('percent');
  await box.getByTestId('instant-deposit-value').fill('120');
  await page.getByTestId('company-save-bar').locator('button[type="submit"]').click();
  await expect(box.getByTestId('instant-msg')).toHaveAttribute('data-ok', 'false', { timeout: 20_000 });
  // Nothing sticks out sideways on the phone.
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(extra).toBeLessThanOrEqual(1);
});
