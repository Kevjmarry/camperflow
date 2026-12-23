import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Pending widget requests on the vehicle timeline (Kevin 2026-12-22: Epic's request was only on
// Requests, not on the calendar). A pending request shows as a faded dashed bar on its van and dates
// on Bookings and Operations, with a "Request (on hold)" legend item; the bar opens Requests. Once the
// request is declined (or confirmed / expired) the bar is gone. Demo companies only; the request is
// named "E2E-TL-…" and deleted; widget settings are put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-TL-${RUN} Tester`;
const LABEL = `Request · E2E-TL-${RUN} T.`;
// Far enough ahead to be free, inside the timeline's two-year reach.
const START = Date.now() + (400 + (Math.floor(Date.now() / 1000) % 60)) * 86_400_000;
let shift = 0; // days added when the first window is taken
const day = (n: number) => new Date(START + (n + shift) * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let requestId = '';
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);

  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  const { data: vans } = await q;
  expect(vans?.length, 'demo widget needs a van').toBe(1);

  // Try a few windows: a leftover hold from an earlier run may sit on the first one.
  const termsId = await demoTermsId(db);
  let data: unknown = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (attempt) shift = attempt * 9;
    const res = await anon.rpc('submit_booking_request', {
      p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vans![0].id, p_pickup_date: day(0), p_return_date: day(4),
      p_guest_name: GUEST, p_guest_email: `delivered+${RUN}-tl@resend.dev`, p_locale: 'en', p_estimated_total: 300,
      p_terms_document_id: termsId,
    });
    expect(res.error).toBeNull();
    data = res.data;
    if ((data as { error?: string })?.error !== 'dates_taken') break;
  }
  expect(data, `submit_booking_request refused: ${JSON.stringify(data)}`).toMatchObject({ ok: true });
  requestId = (data as { id: string }).id;
});

test.afterAll(async () => {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-TL-%');
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+${RUN}-%`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

async function expectBar(page: import('@playwright/test').Page) {
  const bar = page.locator(`[data-testid="timeline-request"][data-request-id="${requestId}"]`);
  await expect(bar).toBeAttached({ timeout: 30_000 });
  await expect(bar).toContainText(LABEL);
  await expect(bar).toHaveAttribute('href', `/${LOCALE}/staff/requests`);
  await expect(bar).toHaveAttribute('title', /h left/);
  await expect(page.getByTestId('timeline-legend-request').first()).toBeVisible();
  // The bar sits on its van's row and spans the 4 nights (28 px a day).
  const width = await bar.evaluate((el) => (el as HTMLElement).offsetWidth);
  expect(width).toBeGreaterThanOrEqual(4 * 28 - 2);
  expect(width).toBeLessThanOrEqual(4 * 28 + 2);
  return bar;
}

test('a pending request shows on the Bookings timeline and opens Requests', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings`);
  const bar = await expectBar(page);
  await bar.scrollIntoViewIfNeeded();
  await bar.click();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/requests`));
  await expect(page.getByTestId(`request-card-${requestId}`)).toBeVisible({ timeout: 15_000 });
});

test('a pending request shows on the Operations timeline', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expectBar(page);
});

test('a declined request leaves the timeline', async ({ page }) => {
  const { error } = await db.from('booking_requests').update({ status: 'declined', decided_at: new Date().toISOString() })
    .eq('id', requestId).eq('company_id', DEMO_COMPANY_ID);
  expect(error).toBeNull();
  await page.goto(`/${LOCALE}/staff/bookings`);
  await expect(page.getByTestId('timeline-track')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(`[data-testid="timeline-request"][data-request-id="${requestId}"]`)).toHaveCount(0);
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByTestId('timeline-track').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(`[data-testid="timeline-request"][data-request-id="${requestId}"]`)).toHaveCount(0);
});
