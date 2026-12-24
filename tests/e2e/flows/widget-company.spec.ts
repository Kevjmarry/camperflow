import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Booking for a company from the widget (migration 188): the guest ticks "I'm booking for a
// company" and types the company name and numbers; they are kept on the request
// (set_request_company, request token only, once), shown on the Requests page, and on approval
// become the booking's renter details (company, not checked in). Demo company only; requests are
// "E2E-" with Resend test inboxes, dated in 2097; settings are put back and everything deleted.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Company-${RUN} Tester`; // first name + surname (216)
const TEST_INBOX = 'delivered@resend.dev';
const BASE = Date.UTC(2097, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
const inbox = (tag: string) => `delivered+${RUN}-${tag}@resend.dev`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let termsId: string;
const bookingIds: string[] = [];
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean; widget_request_email: string | null } | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled, widget_request_email: s!.widget_request_email };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vq = vq.in('id', listed);
  const { data: vans } = await vq;
  expect(vans?.length).toBe(1);
  vehicleId = vans![0].id;
  termsId = await demoTermsId(db);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Company-%');
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: TEST_INBOX }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Company-%');
  for (const id of bookingIds) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+${RUN}-%`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

async function submit(pickup: string, ret: string, tag: string) {
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: pickup, p_return_date: ret,
    p_guest_name: GUEST, p_guest_email: inbox(tag), p_locale: 'en', p_estimated_total: 200, p_terms_document_id: termsId,
  });
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: true });
  return data as { id: string; token: string };
}

let rpcRequest: { id: string; token: string };

test('the company is kept only with the request token, once, cleaned', async () => {
  rpcRequest = await submit(d(0), d(3), 'rpc');
  const wrong = await anon.rpc('set_request_company', { p_request_id: rpcRequest.id, p_token: '00000000-0000-4000-8000-000000000000', p_company: { name: 'X' } });
  expect(wrong.data).toBe(false);
  const noName = await anon.rpc('set_request_company', { p_request_id: rpcRequest.id, p_token: rpcRequest.token, p_company: { ico: '123' } });
  expect(noName.data).toBe(false);
  const ok = await anon.rpc('set_request_company', {
    p_request_id: rpcRequest.id, p_token: rpcRequest.token,
    p_company: { name: '  Alpine Test s.r.o. ', ico: '12345678', dic: '<b>bad</b>', ic_dph: 'SK2020123456', extra: 'dropped' },
  });
  expect(ok.error).toBeNull();
  expect(ok.data).toBe(true);
  const again = await anon.rpc('set_request_company', { p_request_id: rpcRequest.id, p_token: rpcRequest.token, p_company: { name: 'Other' } });
  expect(again.data).toBe(false);
  const { data } = await db.from('booking_requests').select('guest_company').eq('id', rpcRequest.id).single();
  expect(data!.guest_company).toEqual({ name: 'Alpine Test s.r.o.', ico: '12345678', ic_dph: 'SK2020123456' });
  // Guests cannot read requests back.
  const peek = await anon.from('booking_requests').select('guest_company').eq('id', rpcRequest.id);
  expect(peek.data ?? []).toHaveLength(0);
});

test('the widget asks for the company name when "booking for a company" is ticked', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(d(10));
  await page.locator('#wf-return').fill(d(24)); // 14 nights: longer than any season's minimum stay
  await page.getByTestId('request-adults').fill('2');
  await page.locator('#wf-name').fill(GUEST.split(' ')[0]);
  await page.locator('#wf-last-name').fill('Tester');
  await page.locator('#wf-email').fill(inbox('ui'));
  await page.locator('#wf-phone').fill('+421 900 123 456');
  // 218: the address is required (typed in; the search list is tested in guest-address.spec.ts).
  await page.getByTestId('wf-address-street').fill('Hlavná 1');
  await page.getByTestId('wf-address-city').fill('Bratislava');
  await expect(page.getByTestId('wf-company')).toHaveCount(0);
  await page.getByTestId('wf-for-company').check();
  await expect(page.getByTestId('wf-company')).toBeVisible();
  await page.getByTestId('terms-accept').check();
  await page.waitForTimeout(3500); // the API ignores forms sent within 3 seconds (bot check)
  await page.getByTestId('request-submit').click();
  await expect(page.getByTestId('request-error')).toContainText('company name');

  await page.getByTestId('wf-company-name').fill('Widget Firma GmbH');
  await page.getByTestId('wf-company-ic_dph').fill('DE123456789');
  // The fields fit a phone screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.getByTestId('request-submit').click();
  await expect(page.getByTestId('request-success')).toBeVisible({ timeout: 15_000 });
  const { data } = await db.from('booking_requests').select('guest_company').eq('company_id', DEMO_COMPANY_ID).eq('guest_email', inbox('ui')).single();
  expect(data!.guest_company).toEqual({ name: 'Widget Firma GmbH', ic_dph: 'DE123456789' });
});

test('staff see the company on the request; approving makes it the renter', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${rpcRequest.id}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId('request-company')).toContainText('Alpine Test s.r.o.');
  await expect(card.getByTestId('request-company')).toContainText('SK2020123456');

  const res = await page.request.post(`/api/staff/requests/${rpcRequest.id}/confirm`, { data: { price: 300 } });
  expect(res.ok()).toBe(true);
  const body = await res.json() as { bookingId: string; companyRenter: boolean };
  bookingIds.push(body.bookingId);
  await db.from('bookings').update({ booking_number: `${E2E_BOOKING_PREFIX}CO-${RUN}` }).eq('id', body.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(body.companyRenter).toBe(true);

  const { data: renter } = await db.from('booking_renters')
    .select('renter_type, company_name, company_ico, company_dic, company_ic_dph, represented_by, email, submitted_at, verified_at')
    .eq('booking_id', body.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(renter).toEqual({
    renter_type: 'company', company_name: 'Alpine Test s.r.o.', company_ico: '12345678', company_dic: null, company_ic_dph: 'SK2020123456',
    represented_by: GUEST, email: inbox('rpc'), submitted_at: null, verified_at: null,
  });

  // The booking page shows the company in the renter details, not as checked in.
  await page.goto(`/${LOCALE}/staff/bookings/${body.bookingId}`);
  const details = page.getByTestId('renter-details');
  await expect(details).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('renter-status')).toHaveAttribute('data-status', 'empty');
  await expect(page.getByTestId('renter-type-company')).toBeChecked();
  await expect(page.getByTestId('renter-company_name')).toHaveValue('Alpine Test s.r.o.');
  await expect(details.getByTestId('renter-send-link')).toBeVisible();
});
