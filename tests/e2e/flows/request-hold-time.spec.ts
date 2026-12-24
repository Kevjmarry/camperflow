import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Per-company request hold time (migration 215, Kevin 2026-12-22): a manager picks 24 h / 48 h /
// 72 h / 5 days / 7 days on the widget settings; a new request holds its dates that long; anon can
// read only that value (widget text, e-mails); Requests says the company's hold time. Other values
// are refused. Demo companies only: requests "E2E-HOLD-…" are deleted and the settings put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const START = Date.now() + (500 + (Math.floor(Date.now() / 1000) % 60)) * 86_400_000;
const day = (n: number) => new Date(START + n * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId = '';
let termsId = '';
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean; request_hold_hours: number } | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, request_hold_hours, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled, request_hold_hours: s!.request_hold_hours };
  await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  const { data: vans } = await q;
  vehicleId = vans![0].id;
  termsId = await demoTermsId(db);
});

test.afterAll(async () => {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-HOLD-%');
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+${RUN}-%`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

async function submit(offset: number, tag: string) {
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: day(offset), p_return_date: day(offset + 3),
    p_guest_name: `E2E-HOLD-${RUN}-${tag}`, p_guest_email: `delivered+${RUN}-${tag}@resend.dev`, p_locale: 'en',
    p_estimated_total: 300, p_terms_document_id: termsId,
  });
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: true });
  const id = (data as { id: string }).id;
  const { data: r } = await db.from('booking_requests').select('created_at, expires_at').eq('id', id).single();
  return (Date.parse(r!.expires_at) - Date.parse(r!.created_at)) / 3_600_000;
}

test('a new request holds its dates for the company hold time', async () => {
  await db.from('company_settings').update({ request_hold_hours: 72 }).eq('id', DEMO_COMPANY_ID);
  expect(await submit(0, 'a')).toBeCloseTo(72, 1);
  await db.from('company_settings').update({ request_hold_hours: 24 }).eq('id', DEMO_COMPANY_ID);
  expect(await submit(10, 'b')).toBeCloseTo(24, 1);
});

test('only the listed hold times are accepted, and anon can read the value only', async () => {
  const bad = await db.from('company_settings').update({ request_hold_hours: 50 }).eq('id', DEMO_COMPANY_ID);
  expect(bad.error).not.toBeNull();
  await db.from('company_settings').update({ request_hold_hours: 72 }).eq('id', DEMO_COMPANY_ID);
  const { data, error } = await anon.from('company_settings').select('request_hold_hours').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  expect(data!.request_hold_hours).toBe(72);
  const write = await anon.from('company_settings').update({ request_hold_hours: 168 }).eq('id', DEMO_COMPANY_ID).select('id');
  expect(write.error ?? (write.data?.length === 0 ? 'none' : null)).toBeTruthy();
});

test('a manager sets the hold time on Requests; the widget settings show it read-only with a link', async ({ page }) => {
  // Settings audit fix 10: the hold time is set where the requests are.
  await page.goto(`/${LOCALE}/staff/requests#request-hold-time`);
  const select = page.getByTestId('requests-hold-hours');
  await expect(select).toHaveValue('72', { timeout: 30_000 });
  await expect(select.locator('option')).toHaveText(['24 hours', '48 hours', '72 hours', '5 days', '7 days']);
  await select.selectOption('120');
  await expect(page.getByTestId('requests-hold-msg')).toHaveText('Saved.', { timeout: 15_000 });
  await expect.poll(async () => (await db.from('company_settings').select('request_hold_hours').eq('id', DEMO_COMPANY_ID).single()).data?.request_hold_hours, { timeout: 15_000 }).toBe(120);
  await expect(page.getByText('The dates are held for 5 days', { exact: false })).toBeVisible();

  await page.goto(`/${LOCALE}/staff/addons`);
  await expect(page.getByTestId('request-hold-readonly')).toContainText('5 days', { timeout: 30_000 });
  await expect(page.getByTestId('request-hold-hours')).toHaveCount(0);
  await expect(page.getByTestId('request-hold-requests-link')).toHaveAttribute('href', `/${LOCALE}/staff/requests#request-hold-time`);
});
