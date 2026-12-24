import { test, expect, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { demoTermsId } from '../fixtures/terms';

// Guest portal PR 6b (migration 125): the returning-guest discount. Off by default; each company
// sets the % and validity. A finished trip shows "book again" on the trip page; the widget link
// carries a code (not the trip link), the request is sent with the discount, and each finished
// trip gives one discount. Demo companies only: throwaway bookings and "E2E-" requests are removed
// and the settings put back. Guest emails go to Resend's test inbox.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Rebook-${RUN} Tester`; // first name + surname (216)
const TEST_INBOX = 'delivered@resend.dev';
const WRONG_TOKEN = '11111111-1111-4111-8111-111111111111';
const ALPINE = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';
const ALPINE_B = 'e2eb0000-0000-4000-8000-00000000000b';
const OTHER_DEMO = DEMO_COMPANY_ID === ALPINE ? ALPINE_B : ALPINE;
// Per-run dates in 2097, so leftovers of a crashed run never collide with this one.
const BASE = Date.UTC(2097, 0, 1) + (Math.floor(Date.now() / 1024) % 300) * 86_400_000;
const day = (n: number) => new Date(BASE + n * 86_400_000).toISOString().slice(0, 10);

type Settings = {
  widget_public_enabled: boolean; booking_requests_enabled: boolean; widget_request_email: string | null;
  rebook_discount_enabled: boolean; rebook_discount_percent: number | null; rebook_discount_months: number;
};

let db: SupabaseClient;
let anon: SupabaseClient;
let done: TestBooking;    // finished trip
let future: TestBooking;  // not finished yet
let token: string;
let tokenFuture: string;
let code: string;         // rebook code of the finished trip
let vehicleId: string;
let termsId: string;
let original: Settings | null = null;

const rebookOf = async (bk: TestBooking, tk: string) =>
  (await anon.rpc('get_guest_rebook', { p_code: bk.bookingNumber, p_token: tk })).data as
    { available: boolean; percent?: number; used?: boolean; rebook_code?: string; company_id?: string } | null;
const offer = async (c: string, company = DEMO_COMPANY_ID) =>
  (await anon.rpc('get_rebook_offer', { p_company_id: company, p_rebook_code: c })).data as { percent: number } | null;
const tokenOf = async (id: string) => {
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', id).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  return data.guest_access_token as string;
};
async function submitRequest(email: string, from: number) {
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: day(from), p_return_date: day(from + 3),
    p_guest_name: GUEST, p_guest_email: email, p_locale: 'en', p_terms_document_id: termsId,
  });
  expect(error).toBeNull();
  const r = data as { ok: boolean; id?: string; token?: string; error?: string };
  expect(r.ok, r.error).toBe(true);
  return r as { id: string; token: string };
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, rebook_discount_enabled, rebook_discount_percent, rebook_discount_months, widget_vehicle_ids')
    .eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  const { widget_vehicle_ids, ...rest } = s as Settings & { widget_vehicle_ids: string[] | null };
  original = rest;
  let vQuery = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (widget_vehicle_ids?.length) vQuery = vQuery.in('id', widget_vehicle_ids);
  const { data: vehicles } = await vQuery;
  vehicleId = vehicles![0].id;
  termsId = await demoTermsId(db);

  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Rebook-%');
  expect((await db.from('company_settings').update({
    widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: TEST_INBOX,
    rebook_discount_enabled: false, rebook_discount_percent: 15, rebook_discount_months: 12,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  const now = Date.now();
  done = await createTestBooking(db, { pickupAt: new Date(now - 10 * 86_400_000), returnAt: new Date(now - 5 * 86_400_000) });
  expect((await db.from('bookings').update({ status: 'completed' }).eq('id', done.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  future = await createTestBooking(db);
  token = await tokenOf(done.bookingId);
  tokenFuture = await tokenOf(future.bookingId);
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Rebook-%');
  for (const bk of [done, future]) if (bk) await db.from('bookings').delete().eq('id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

async function openRequestForm(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible();
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(day(0));
  await page.locator('#wf-return').fill(day(4));
}

test('off by default: no offer, and guests can\'t read the settings', async () => {
  expect(await rebookOf(done, token)).toMatchObject({ available: false });
  expect(await rebookOf(done, WRONG_TOKEN)).toBeNull();
  expect(await offer(crypto.randomUUID())).toBeNull();
  expect((await anon.from('company_settings').select('rebook_discount_percent').eq('id', DEMO_COMPANY_ID)).error).not.toBeNull();
  expect((await anon.rpc('rebook_settings', { p_company: DEMO_COMPANY_ID })).error).not.toBeNull();
});

test('switched on: a finished trip gets the offer on the trip page; an unfinished one doesn\'t', async ({ page }) => {
  expect((await db.from('company_settings').update({ rebook_discount_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const r = await rebookOf(done, token);
  expect(r).toMatchObject({ available: true, percent: 15, used: false, company_id: DEMO_COMPANY_ID });
  code = r!.rebook_code!;
  expect(code).not.toBe(token); // the widget code is not the trip link
  expect((await rebookOf(done, token))!.rebook_code).toBe(code); // stable
  expect(await rebookOf(future, tokenFuture)).toMatchObject({ available: false });
  expect(await offer(code)).toMatchObject({ percent: 15 });
  expect(await offer(code, OTHER_DEMO)).toBeNull(); // the code only works for its own company

  await page.context().clearCookies({ name: /^sb-/ }); // as the guest, keeping Vercel's preview pass
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(done.bookingNumber)}&token=${token}`);
  const card = page.getByTestId('guest-rebook');
  await expect(card).toHaveAttribute('data-used', 'false', { timeout: 20_000 });
  await expect(page.getByTestId('guest-rebook-link')).toHaveAttribute('href', new RegExp(`rebook=${code}`));
});

test('the widget shows the offer and the request is sent with the discount', async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?rebook=${crypto.randomUUID()}`);
  await expect(page.getByTestId('widget-rebook')).toHaveCount(0);

  await openRequestForm(page, `/${LOCALE}/widget/${DEMO_COMPANY_ID}?rebook=${code}`);
  await expect(page.getByTestId('widget-rebook')).toHaveAttribute('data-percent', '15');
  await page.locator('#wf-name').fill(GUEST.split(' ')[0]);
  await page.locator('#wf-last-name').fill('Tester');
  await page.locator('#wf-email').fill(TEST_INBOX);
  await page.locator('#wf-phone').fill('+421 900 123 456');
  // 218: the address is required (typed in; the search list is tested in guest-address.spec.ts).
  await page.getByTestId('wf-address-street').fill('Hlavná 1');
  await page.getByTestId('wf-address-city').fill('Bratislava');
  await page.getByTestId('request-adults').fill('2'); // required since migration 112
  await page.getByTestId('terms-accept').check();
  await page.waitForTimeout(3500); // the API ignores forms sent within 3 seconds (bot check)
  await page.getByTestId('request-submit').click();
  await expect(page.getByTestId('request-success')).toBeVisible({ timeout: 30_000 });

  const { data: rows } = await db.from('booking_requests').select('id, discount_percent, rebook_booking_id')
    .eq('company_id', DEMO_COMPANY_ID).eq('guest_name', GUEST);
  expect(rows).toHaveLength(1);
  expect(rows![0]).toMatchObject({ rebook_booking_id: done.bookingId });
  expect(Number(rows![0].discount_percent)).toBe(15);
});

test('one discount per finished trip: used while a request has it, free again once it is gone', async () => {
  expect(await offer(code)).toBeNull();
  expect((await rebookOf(done, token))!.used).toBe(true);
  const second = await submitRequest('delivered+rebook2@resend.dev', 10);
  const used = (await anon.rpc('apply_rebook_discount', { p_request_id: second.id, p_token: second.token, p_rebook_code: code, p_amount: 10 })).data as { error?: string };
  expect(used.error).toBe('used');
  // Wrong token or a made-up code: nothing.
  expect(((await anon.rpc('apply_rebook_discount', { p_request_id: second.id, p_token: WRONG_TOKEN, p_rebook_code: code, p_amount: 10 })).data as { error?: string }).error).toBe('not_found');
  expect(((await anon.rpc('apply_rebook_discount', { p_request_id: second.id, p_token: second.token, p_rebook_code: crypto.randomUUID(), p_amount: 10 })).data as { error?: string }).error).toBe('not_valid');

  // The first request goes away: the discount can be used again.
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).eq('guest_name', GUEST).neq('id', second.id);
  expect(await offer(code)).toMatchObject({ percent: 15 });
  const ok = (await anon.rpc('apply_rebook_discount', { p_request_id: second.id, p_token: second.token, p_rebook_code: code, p_amount: 10 })).data as { ok?: boolean };
  expect(ok.ok).toBe(true);

  // Past the validity period: no offer.
  await db.from('company_settings').update({ rebook_discount_months: 1 }).eq('id', DEMO_COMPANY_ID);
  // No vehicle: moved dates could clash with other bookings of that vehicle (migration 134).
  await db.from('bookings').update({ return_at: new Date(Date.now() - 60 * 86_400_000).toISOString(), pickup_at: new Date(Date.now() - 65 * 86_400_000).toISOString(), vehicle_id: null })
    .eq('id', done.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(await rebookOf(done, token)).toMatchObject({ available: false });
  await db.from('company_settings').update({ rebook_discount_months: 12 }).eq('id', DEMO_COMPANY_ID);
});

test('staff see the discount on the request card and set it on the Pricing page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.locator('[data-testid^="request-card-"]', { has: page.getByText(GUEST) }).first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId('request-rebook')).toHaveAttribute('data-percent', '15');

  await page.goto(`/${LOCALE}/staff/pricing#discounts`);
  const s = page.getByTestId('rebook-settings');
  await expect(s).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('rebook-enabled')).toBeChecked();
  await expect(page.getByTestId('rebook-percent')).toHaveValue('15');
});
