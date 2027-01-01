import { test, expect, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { quote, type PricingData } from '../../../lib/booking/pricing';

// Personal short-stay links (migration 213): a manager makes a one-use link on Requests for one van
// and dates below the minimum stay, at the normal price or a higher one. The guest's widget shows
// that van and those dates fixed, a "Personal offer" line, and "Send request" is not blocked by the
// minimum. The first request through the link closes it; cancelled or used links show nothing.
// anon can't read the table; a van of another company is refused.
// Demo companies only. Links and requests are named "E2E-STAY-…" and deleted; settings put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-STAY-${RUN}`;
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const plus = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId = '';
let from = '';
let original: Record<string, unknown> | null = null;
let baseRate: { id: string; min_nights: number | null; seeded: boolean } | null = null;
let linkPath = '';
let token = '';

async function cleanup() {
  await db.from('stay_offers').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-STAY-%');
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-STAY-%');
}

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_show_prices, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled, widget_show_prices: s!.widget_show_prices };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  vehicleId = (await q).data?.[0]?.id as string;
  expect(vehicleId, 'demo widget needs a vehicle').toBeTruthy();
  // The van's base price gets a 5-night minimum for the run (a test price if it has none).
  const { data: rate } = await db.from('vehicle_rates').select('id, min_nights').eq('company_id', DEMO_COMPANY_ID)
    .eq('vehicle_id', vehicleId).is('season_id', null).limit(1).maybeSingle();
  if (rate) {
    baseRate = { id: rate.id as string, min_nights: (rate.min_nights as number | null) ?? null, seeded: false };
    expect((await db.from('vehicle_rates').update({ min_nights: 5 }).eq('id', baseRate.id).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  } else {
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: null, price: 100, min_nights: 5 }).select('id').single();
    expect(r.error).toBeNull();
    baseRate = { id: r.data!.id as string, min_nights: null, seeded: true };
  }
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true, widget_show_prices: true })
    .eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await cleanup();

  // Dates where 2 nights are normally refused (minimum stay) but priced, and the van is free.
  const { data: raw } = await anon.rpc('get_widget_pricing', { p_company_id: DEMO_COMPANY_ID });
  expect(raw, 'widget prices are on').toBeTruthy();
  const pricing = raw as PricingData;
  const offset = 200 + (Math.floor(Date.now() / 60_000) % 90);
  for (let day = offset; day < offset + 150 && !from; day += 3) {
    const short = quote(pricing, { vehicleId, pickupDate: ahead(day), returnDate: ahead(day + 2) });
    const long = quote(pricing, { vehicleId, pickupDate: ahead(day), returnDate: ahead(day + 6) });
    if (!short.ok && short.reason === 'min_stay' && long.ok) from = ahead(day);
  }
  expect(from, 'a date with a minimum stay above 2 nights').toBeTruthy();
});

test.afterAll(async () => {
  if (!db) return;
  await cleanup();
  if (baseRate?.seeded) await db.from('vehicle_rates').delete().eq('id', baseRate.id).eq('company_id', DEMO_COMPANY_ID);
  else if (baseRate) await db.from('vehicle_rates').update({ min_nights: baseRate.min_nights }).eq('id', baseRate.id).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('database: anon cannot read links; a van of another company is refused; unknown links show nothing', async () => {
  const direct = await anon.from('stay_offers').select('id').limit(1);
  expect(direct.error !== null || (direct.data ?? []).length === 0).toBe(true);
  const foreign = await db.from('stay_offers').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: '00000000-0000-4000-8000-000000000213', pickup_date: from, return_date: plus(from, 2), guest_name: `${GUEST}-x`,
  });
  expect(foreign.error).not.toBeNull();
  const backwards = await db.from('stay_offers').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, pickup_date: from, return_date: from, guest_name: `${GUEST}-x`,
  });
  expect(backwards.error).not.toBeNull();
  const none = await anon.rpc('get_stay_offer', { p_company_id: DEMO_COMPANY_ID, p_token: '00000000-0000-4000-8000-000000000000' });
  expect(none.error).toBeNull();
  expect(none.data).toBeNull();
});

test('a manager makes a personal link on Requests with a higher price', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/requests`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const box = page.getByTestId('stay-links');
  await box.getByTestId('stay-new').click({ timeout: 60_000 });
  await box.getByTestId('stay-vehicle').selectOption(vehicleId);
  await box.getByTestId('stay-pickup').fill(from);
  await box.getByTestId('stay-return').fill(plus(from, 2));
  // The normal price per night is shown and prefilled, with the usual minimum stay.
  await expect(box.getByTestId('stay-normal')).toContainText('Normal price for these dates');
  await expect(box.getByTestId('stay-normal')).toContainText(/minimum stay: \d+ nights/);
  await expect(box.getByTestId('stay-price')).not.toHaveValue('');
  await box.getByTestId('stay-price').fill('999');
  await box.getByTestId('stay-guest').fill(GUEST);
  await box.getByTestId('stay-create').click();
  const url = await box.getByTestId('stay-made-url').inputValue({ timeout: 20_000 });
  expect(url).toMatch(new RegExp(`/en/widget/${DEMO_COMPANY_ID}\\?stay=[0-9a-f-]{36}$`));
  await expect(box.getByTestId('stay-whatsapp')).toHaveAttribute('href', /wa\.me/);
  const u = new URL(url);
  linkPath = `${u.pathname}${u.search}`;
  token = u.searchParams.get('stay')!;
  const { data: row } = await db.from('stay_offers').select('unit_price, vehicle_id, pickup_date, return_date, expires_at, used_at')
    .eq('company_id', DEMO_COMPANY_ID).eq('token', token).single();
  expect(Number(row!.unit_price)).toBe(999);
  expect(row!.used_at).toBeNull();
  const days = (Date.parse(row!.expires_at as string) - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(6.9);
  expect(days).toBeLessThan(7.1);
  await box.getByTestId('stay-done').click();
  await expect(box.locator('[data-status="open"]').filter({ hasText: GUEST })).toHaveCount(1);
});

test('the guest opens the link: van and dates fixed, "Personal offer", not blocked by the minimum', async ({ page }) => {
  const offer = await anon.rpc('get_stay_offer', { p_company_id: DEMO_COMPANY_ID, p_token: token });
  expect((offer.data as { vehicle_id: string }).vehicle_id).toBe(vehicleId);
  await page.goto(linkPath);
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('stay-offer')).toContainText('Personal offer:');
  await expect(page.getByTestId('stay-offer')).toContainText('2 nights at');
  await expect(page.locator('#wf-pickup')).toHaveValue(from);
  await expect(page.locator('#wf-return')).toHaveValue(plus(from, 2));
  await expect(page.locator('#wf-pickup')).toHaveAttribute('readonly', '');
  await page.getByTestId('request-adults').fill('2');
  await expect(page.getByTestId('request-submit')).toBeEnabled({ timeout: 30_000 });
});

async function send(page: Page, stayToken: string | null, tag: string) {
  const termsDocumentId = await demoTermsId(db);
  return page.request.post('/api/widget/request', {
    data: {
      companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: from, returnDate: plus(from, 2),
      name: `${GUEST}-${tag}`, email: `delivered+stay-${tag}-${RUN}@resend.dev`, phone: '+421900123456', message: '', locale: LOCALE,
      extras: {}, packageId: null, adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000,
      termsDocumentId, rebookCode: null, discountCode: null, attribution: null, stayToken,
    },
  });
}

test('the request through the link uses its price and closes the link', async ({ page }) => {
  const res = await send(page, token, 'a');
  expect(res.status(), await res.text()).toBe(200);
  const { requestId } = (await res.json()) as { requestId: string };
  const { data: req } = await db.from('booking_requests').select('estimated_total').eq('id', requestId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(Number(req!.estimated_total)).toBeGreaterThanOrEqual(1998); // 2 × 999, plus any fees
  const { data: row } = await db.from('stay_offers').select('used_at, request_id').eq('company_id', DEMO_COMPANY_ID).eq('token', token).single();
  expect(row!.used_at).not.toBeNull();
  expect(row!.request_id).toBe(requestId);
  expect((await anon.rpc('get_stay_offer', { p_company_id: DEMO_COMPANY_ID, p_token: token })).data).toBeNull();

  // Requests shows it came through a personal link, and suggests the link's price (not blocked by the minimum).
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${requestId}`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card.getByTestId('request-stay')).toContainText('Personal link');
  await expect(card.getByTestId('request-stay')).toContainText('(set on the link)');
  await card.getByTestId('request-change').click(); // Usability PR 4: the price opens under "Change"
  await expect(card.getByTestId('confirm-price')).toHaveValue(Number(req!.estimated_total).toFixed(2));

  // The used link opens the normal widget: no offer line.
  await page.goto(linkPath);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('stay-offer')).toHaveCount(0);
});

test('a cancelled link shows nothing', async ({ page }) => {
  const ins = await db.from('stay_offers').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, pickup_date: plus(from, 10), return_date: plus(from, 12), guest_name: `${GUEST}-c`,
  }).select('id, token').single();
  expect(ins.error).toBeNull();
  await page.goto(`/${LOCALE}/staff/requests`);
  const row = page.getByTestId(`stay-row-${ins.data!.id}`);
  await expect(row).toHaveAttribute('data-status', 'open', { timeout: 60_000 });
  await row.getByTestId('stay-row-cancel').click();
  await expect(row).toHaveAttribute('data-status', 'cancelled', { timeout: 20_000 });
  expect((await anon.rpc('get_stay_offer', { p_company_id: DEMO_COMPANY_ID, p_token: ins.data!.token })).data).toBeNull();
});
