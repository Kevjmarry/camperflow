import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { quote, hasPrice, type PricingData } from '../../../lib/booking/pricing';
import { lastBookableDate, windowBlocks } from '../../../lib/widget/availability';
import { loadRequestStats } from '../../../lib/finance/requestStats';

// Booking widget spec (migration 176, EpicVans 2026-12-13): booking window with month paging,
// unpriced days unavailable, minimum-stay rule per company, search embed (?mode=search), one van
// at a time on phones, and the staff "Test your widget" link (TEST requests, no e-mails, one-click
// delete). Demo company only; settings put back and test requests removed afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-WSpec-${RUN}`;
const DAY = 86_400_000;
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

let db: SupabaseClient;
let anon: SupabaseClient;
let original: Record<string, unknown> | null = null;
let vehicleIds: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, widget_booking_months, min_stay_rule, widget_test_token, widget_test_expires_at, widget_vehicle_ids')
    .eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  const { widget_vehicle_ids, ...rest } = data as Record<string, unknown> & { widget_vehicle_ids: string[] | null };
  original = rest;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: 'delivered@resend.dev' })
    .eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name');
  if (widget_vehicle_ids?.length) vq = vq.in('id', widget_vehicle_ids);
  vehicleIds = ((await vq).data ?? []).map((v) => v.id as string);
  expect(vehicleIds.length).toBeGreaterThan(0);
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-WSpec-%');
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => { await page.addInitScript(NO_INSTALL_BANNER); });

test('rules: longest minimum across seasons, unpriced days, booking window', () => {
  const P: PricingData = { unit: 'night', currency: 'EUR', charges: [], overrides: [], package_items: [],
    seasons: [{ id: 'lo', start_date: '2030-06-01', end_date: '2030-06-30', min_nights: null }, { id: 'hi', start_date: '2030-07-01', end_date: '2030-08-31', min_nights: null }],
    rates: [{ vehicle_id: 'v', season_id: 'lo', price: 100, min_nights: 3 }, { vehicle_id: 'v', season_id: 'hi', price: 150, min_nights: 7 }] };
  const trip = { vehicleId: 'v', pickupDate: '2030-06-27', returnDate: '2030-07-02' };
  expect(quote(P, trip).ok).toBe(true); // pickup season: 3 nights
  expect(quote({ ...P, minStayRule: 'longest' }, trip)).toEqual({ ok: false, reason: 'min_stay', minNights: 7 });
  expect(hasPrice(P, 'v', '2030-05-31')).toBe(false);
  expect(hasPrice(P, 'v', '2030-06-15')).toBe(true);
  expect(lastBookableDate('2026-12-13', 18)).toBe('2028-06-13');
  expect(lastBookableDate('2026-08-31', 6)).toBe('2027-02-28');
  expect(windowBlocks(['v'], '2030-05-28', '2030-06-05', P)[0]).toEqual({ vehicleId: 'v', startAt: '2030-05-28T12:00:00Z', endAt: '2030-06-01T12:00:00Z' });
});

test('staff set the booking rules and make a test link', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/addons`);
  const card = page.getByTestId('widget-rules');
  await expect(card).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await card.getByTestId('widget-rules-months').fill('40');
  await card.getByTestId('widget-rules-save').click();
  await expect(card.getByTestId('widget-rules-msg')).toHaveAttribute('data-ok', 'false');
  await card.getByTestId('widget-rules-months').fill('6');
  await card.getByTestId('widget-rules-min-stay').selectOption('longest');
  await card.getByTestId('widget-rules-save').click();
  await expect(card.getByTestId('widget-rules-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });
  const { data } = await db.from('company_settings').select('widget_booking_months, min_stay_rule').eq('id', DEMO_COMPANY_ID).single();
  expect(data).toEqual({ widget_booking_months: 6, min_stay_rule: 'longest' });
  const rules = await anon.rpc('get_widget_rules', { p_company_id: DEMO_COMPANY_ID });
  expect(rules.data).toEqual({ booking_months: 6, min_stay_rule: 'longest' });

  await card.getByTestId('widget-test-link').click();
  await expect(card.getByTestId('widget-test-link-url')).toBeVisible({ timeout: 30_000 });
  const href = await card.getByTestId('widget-test-link-url').getAttribute('href');
  expect(href).toMatch(new RegExp(`/widget/${DEMO_COMPANY_ID}\\?test=[0-9a-f-]{36}$`));
  // Put the rule back to the default for the rest of the suite.
  await db.from('company_settings').update({ min_stay_rule: 'pickup' }).eq('id', DEMO_COMPANY_ID);
});

test('the test link: banner, TEST request without e-mails, one-click delete', async ({ page }) => {
  const { data: s } = await db.from('company_settings').select('widget_test_token').eq('id', DEMO_COMPANY_ID).single();
  const token = s!.widget_test_token as string;
  expect((await anon.rpc('check_widget_test', { p_company_id: DEMO_COMPANY_ID, p_token: token })).data).toBe(true);
  expect((await anon.rpc('check_widget_test', { p_company_id: DEMO_COMPANY_ID, p_token: crypto.randomUUID() })).data).toBe(false);

  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?test=${token}`);
  await expect(page.getByTestId('widget-test-banner')).toBeVisible({ timeout: 60_000 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?test=${crypto.randomUUID()}`);
  await expect(page.getByTestId('widget-test-banner')).toHaveCount(0);

  const base = Date.UTC(2099, 2, 1) + (Math.floor(Date.now() / 1024) % 200) * DAY;
  const res = await page.request.post('/api/widget/request', {
    data: {
      companyId: DEMO_COMPANY_ID, vehicleId: vehicleIds[0], pickupDate: new Date(base).toISOString().slice(0, 10), returnDate: new Date(base + 7 * DAY).toISOString().slice(0, 10),
      name: GUEST, email: `delivered+wspec-${RUN}@resend.dev`, phone: '+421900123456', message: '', locale: LOCALE,
      extras: {}, packageId: null, adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000,
      termsDocumentId: await demoTermsId(db), rebookCode: null, attribution: null, testToken: token,
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  const body = (await res.json()) as { requestId: string; test?: boolean };
  expect(body.test).toBe(true);
  const { data: req } = await db.from('booking_requests').select('is_test').eq('id', body.requestId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(req!.is_test).toBe(true);
  // A test request is not a lead: Reports → Requests leaves it out.
  const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
  const stats = await loadRequestStats(db, DEMO_COMPANY_ID, day(-1), day(2));
  expect(stats.rows.map((r) => r.id)).not.toContain(body.requestId);

  await page.goto(`/${LOCALE}/staff/requests`);
  const badge = page.getByTestId(`request-test-${body.requestId}`);
  await expect(badge).toBeVisible({ timeout: 60_000 });
  await page.getByTestId(`request-test-delete-${body.requestId}`).click();
  await expect(page.getByTestId(`request-card-${body.requestId}`)).toHaveCount(0, { timeout: 30_000 });
  const gone = await db.from('booking_requests').select('id').eq('id', body.requestId);
  expect(gone.data ?? []).toEqual([]);
});

test('calendar pages month by month within the booking window', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); // the month calendar is the phone view (one van on desktop = timeline)
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleIds[0]}`);
  const months = page.getByTestId('widget-months');
  await expect(months).toBeVisible({ timeout: 60_000 });
  const next = page.getByTestId('widget-month-next');
  await expect(next).toBeVisible(); // 6 months: 3 shown, so paging is on
  const before = await months.getAttribute('data-from');
  if (await next.isEnabled()) {
    await next.click();
    await expect(months).not.toHaveAttribute('data-from', before ?? '');
    await page.getByTestId('widget-month-prev').click();
    await expect(months).toHaveAttribute('data-from', before ?? '');
  }
  // Days after the window are unavailable. When the window ends on a month's last day
  // (e.g. 30 Dec + 6 months = 30 Jun), the last page has no days after it: then it ends exactly there.
  while (await next.isEnabled()) await next.click();
  const days = await page.getByTestId('widget-day').evaluateAll((els) => els.map((e) => [e.getAttribute('data-date') ?? '', e.getAttribute('data-state') ?? ''] as const));
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Bratislava' });
  const last = lastBookableDate(today, 6);
  const after = days.filter(([d]) => d > last);
  if (after.length) expect(after.map(([, s]) => s).every((s) => s === 'unavailable' || s === 'closed')).toBe(true);
  else expect(days.map(([d]) => d).sort().at(-1)).toBe(last);
});

test('search embed lists the vans for the dates and opens the form for one', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?mode=search`);
  await expect(page.getByTestId('widget-search')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('widget-search-go').click();
  await expect(page.getByTestId('widget-search-error')).toBeVisible();
  const ymd = (ms: number) => new Date(ms).toLocaleDateString('en-CA');
  await page.getByTestId('widget-search-from').fill(ymd(Date.now() + 120 * DAY));
  await page.getByTestId('widget-search-to').fill(ymd(Date.now() + 134 * DAY));
  await page.getByTestId('widget-search-go').click();
  const results = page.getByTestId('widget-search-results');
  await expect(results).toBeVisible();
  await expect(results.locator('li')).toHaveCount(vehicleIds.length);
  const free = results.locator('li[data-free="true"]').first();
  if (await free.count()) {
    await free.locator('button').click();
    await expect(page.locator('#wf-pickup')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('#wf-pickup')).toHaveValue(ymd(Date.now() + 120 * DAY));
  }
});

test('phones show one van at a time in a month calendar', async ({ page }) => {
  test.skip(vehicleIds.length < 2, 'one van only: always the month calendar');
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  const narrow = (page.viewportSize()?.width ?? 1000) <= 640;
  if (narrow) {
    await expect(page.getByTestId('widget-phone-van')).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId('widget-timeline')).toHaveCount(0);
    await page.getByTestId('widget-phone-van').selectOption(vehicleIds[1]);
    await expect(page.getByTestId('widget-months')).toBeVisible();
  } else {
    await expect(page.getByTestId('widget-timeline')).toBeVisible({ timeout: 60_000 });
  }
});
