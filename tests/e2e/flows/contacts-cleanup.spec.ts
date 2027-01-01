import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking } from '../fixtures/checklist-data';
import { demoTermsId } from '../fixtures/terms';

// Contacts cleanup (migration 179, Kevin 2026-12-14): edit in the Contacts list, filters, merge and
// delete, blocked clients' requests can't be confirmed, friends & family bookings are free stays.
// Alpine demo companies only: E2E clients "E2E-Contacts-<run>", Resend test inboxes, requests in
// 2094; everything is deleted afterwards and the widget settings are put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const NAME = (tag: string) => `E2E-Contacts-${RUN}-${tag}`;
const inbox = (tag: string) => `delivered+cc${RUN}-${tag}@resend.dev`;
const BASE = Date.UTC(2094, 0, 1) + (Math.floor(Date.now() / 1024) % 300) * 86_400_000;
const day = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
// A phone only this run uses (last 9 digits unique to the run).
const PHONE = `+4219${String(Date.now()).slice(-8)}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let manager = false;
let vehicleId = '';
let termsId = '';
const bookingIds: string[] = [];
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;

async function addClient(tag: string, fields: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await db.from('customers')
    .insert({ company_id: DEMO_COMPANY_ID, full_name: NAME(tag), ...fields }).select('id').single();
  expect(error).toBeNull();
  return data!.id as string;
}

async function submitRequest(tag: string, offset: number): Promise<string> {
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: day(offset), p_return_date: day(offset + 3),
    p_guest_name: NAME(tag), p_guest_email: inbox(tag), p_locale: 'en', p_estimated_total: 300,
    p_terms_document_id: termsId,
  });
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: true });
  return (data as { id: string }).id;
}

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).single();
  manager = me!.role === 'admin' || me!.can_manage === true;

  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  const { data: v } = await q;
  vehicleId = v![0].id as string;
  termsId = await demoTermsId(db);
  const on = await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', `E2E-Contacts-${RUN}-%`);
  for (const id of bookingIds) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('bookings').delete().eq('company_id', DEMO_COMPANY_ID).like('customer_name', `E2E-Contacts-${RUN}-%`);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('full_name', `E2E-Contacts-${RUN}-%`);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+cc${RUN}-%`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

test('merge moves bookings and fills details; delete only without bookings; managers and own company only', async () => {
  test.skip(!manager, 'the e2e login is not a manager');
  const dup = await addClient('dup', { email: inbox('dup'), staff_notes: 'note from duplicate' });
  const keep = await addClient('keep', { phone: PHONE, staff_notes: 'note on kept' });
  const tb = await createTestBooking(db);
  bookingIds.push(tb.bookingId);
  expect((await db.from('bookings').update({ customer_id: dup }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  expect((await db.rpc('merge_customers', { p_from: dup, p_into: dup })).data).toEqual({ error: 'invalid_input' });
  expect((await db.rpc('merge_customers', { p_from: dup, p_into: '00000000-0000-4000-8000-000000000001' })).data).toEqual({ error: 'not_found' });
  expect((await anon.rpc('merge_customers', { p_from: dup, p_into: keep })).error).not.toBeNull();
  expect((await anon.rpc('delete_customer', { p_id: keep })).error).not.toBeNull();

  expect((await db.rpc('merge_customers', { p_from: dup, p_into: keep })).data).toEqual({ ok: true, moved_bookings: 1 });
  expect((await db.from('customers').select('id').eq('id', dup)).data ?? []).toHaveLength(0);
  const { data: kept } = await db.from('customers').select('email, phone, staff_notes').eq('id', keep).single();
  expect(kept).toMatchObject({ email: inbox('dup'), phone: PHONE });
  expect(kept!.staff_notes).toContain('note on kept');
  expect(kept!.staff_notes).toContain('note from duplicate');
  expect((await db.from('bookings').select('customer_id').eq('id', tb.bookingId).single()).data?.customer_id).toBe(keep);

  expect((await db.rpc('delete_customer', { p_id: keep })).data).toEqual({ error: 'has_bookings' });
  expect((await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await db.rpc('delete_customer', { p_id: keep })).data).toEqual({ ok: true });
  expect((await db.rpc('delete_customer', { p_id: keep })).data).toEqual({ error: 'not_found' });
});

test('friends & family: their booking is a special arrangement: starts at 0, a manager can set a reduced price and add a payment by hand (185)', async () => {
  test.skip(!manager, 'the e2e login is not a manager');
  const fam = await addClient('fam', { email: inbox('fam'), friends_family_at: new Date().toISOString() });
  const tb = await createTestBooking(db);
  bookingIds.push(tb.bookingId);
  expect((await db.from('bookings').update({ customer_id: fam, balance_invoice_reminder_enabled: true }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const { data: b } = await db.from('bookings').select('free_stay, agreed_price, balance_invoice_reminder_enabled').eq('id', tb.bookingId).single();
  expect(b).toMatchObject({ free_stay: true, balance_invoice_reminder_enabled: false });
  expect(Number(b!.agreed_price)).toBe(0);

  // 185: a manager may set a reduced price; a later save still can't turn the reminder back on.
  expect((await db.from('bookings').update({ balance_invoice_reminder_enabled: true, agreed_price: 150 }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const { data: b2 } = await db.from('bookings').select('agreed_price, balance_invoice_reminder_enabled').eq('id', tb.bookingId).single();
  expect(Number(b2!.agreed_price)).toBe(150);
  expect(b2!.balance_invoice_reminder_enabled).toBe(false);

  // 185: a manager may add a payment by hand (e.g. cash).
  const pay = await db.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: 'custom', p_amount: 150, p_due_date: null, p_method: 'cash', p_note: null });
  expect(pay.error).toBeNull();
  expect((await db.from('booking_payments').select('id').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).data ?? []).toHaveLength(1);

  // Switching it off keeps the typed price and turns the reminder back on.
  expect((await db.from('bookings').update({ free_stay: false }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const { data: b3 } = await db.from('bookings').select('free_stay, agreed_price, balance_invoice_reminder_enabled').eq('id', tb.bookingId).single();
  expect(b3).toMatchObject({ free_stay: false, balance_invoice_reminder_enabled: true });
  expect(Number(b3!.agreed_price)).toBe(150);

  // Switching it back on starts at 0 again.
  expect((await db.from('bookings').update({ free_stay: true }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect(Number((await db.from('bookings').select('agreed_price').eq('id', tb.bookingId).single()).data?.agreed_price)).toBe(0);
});

test('a blocked client\'s request can only be declined; a friends & family request confirms as a free stay', async ({ page }) => {
  test.skip(!manager, 'the e2e login is not a manager');
  await addClient('blocked', { email: inbox('blocked'), do_not_contact_at: new Date().toISOString(), do_not_contact_reason: 'E2E reason' });
  await addClient('family', { email: inbox('family'), friends_family_at: new Date().toISOString() });
  const blockedReq = await submitRequest('blocked', 0);
  const familyReq = await submitRequest('family', 10);
  const familyDepositReq = await submitRequest('family', 20); // same client, approved with the deposit

  // The database refuses it even when the app is bypassed.
  const direct = await db.rpc('confirm_booking_request', { p_request_id: blockedReq, p_price: 300, p_note: null });
  expect(direct.error?.message ?? '').toContain('blocked_client');
  expect((await db.from('booking_requests').select('status').eq('id', blockedReq).single()).data?.status).toBe('pending');

  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${blockedReq}`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId(`request-blocked-${blockedReq}`)).toBeVisible();
  await expect(card.getByTestId('confirm-request')).toBeDisabled();
  await card.getByTestId('request-decline-open').click(); // Usability PR 4: Decline opens its reason first
  await expect(card.getByTestId('decline-request')).toBeEnabled();

  const famCard = page.getByTestId(`request-card-${familyReq}`);
  await expect(page.getByTestId(`request-family-${familyReq}`)).toBeVisible();
  await famCard.getByTestId('request-change').click(); // Usability PR 4: the price opens under "Change"
  await expect(famCard.getByTestId('confirm-price')).toHaveValue('0');
  await expect(famCard.getByTestId('confirm-deposit')).not.toBeChecked(); // the manager chooses; off by default
  await expect(card.getByTestId('confirm-deposit')).toHaveCount(0);

  // The confirm API answers with a clear code for the blocked one.
  const res = await page.request.post(`/api/staff/requests/${blockedReq}/confirm`, { data: { price: 300 } });
  expect(res.status()).toBe(409);
  expect((await res.json()).error).toBe('blocked_client');

  const ok = await page.request.post(`/api/staff/requests/${familyReq}/confirm`, { data: { price: 0 } });
  expect(ok.status()).toBe(200);
  const body = await ok.json() as { bookingId: string; paymentRequested: boolean };
  bookingIds.push(body.bookingId);
  expect(body.paymentRequested).toBe(false);
  const { data: fb } = await db.from('bookings').select('free_stay, agreed_price').eq('id', body.bookingId).single();
  expect(fb!.free_stay).toBe(true);
  expect(Number(fb!.agreed_price)).toBe(0);
  expect((await db.from('booking_payments').select('id').eq('booking_id', body.bookingId)).data ?? []).toHaveLength(0);

  // Approved with "Ask for the deposit": still a free stay, the deposit is asked for (deposit requests only).
  const withDep = await page.request.post(`/api/staff/requests/${familyDepositReq}/confirm`, { data: { price: 0, deposit: true } });
  expect(withDep.status()).toBe(200);
  const depBody = await withDep.json() as { bookingId: string };
  bookingIds.push(depBody.bookingId);
  const { data: db2 } = await db.from('bookings').select('free_stay, free_stay_deposit').eq('id', depBody.bookingId).single();
  expect(db2).toEqual({ free_stay: true, free_stay_deposit: true });
  const { data: depPays } = await db.from('booking_payments').select('kind').eq('booking_id', depBody.bookingId);
  for (const p of depPays ?? []) expect(p.kind).toBe('deposit');

  // New booking: typing a friends & family client's e-mail shows the free stay note and the deposit switch.
  await page.goto(`/${LOCALE}/staff/bookings/new`);
  await page.locator('#customer_email').fill(inbox('family'));
  await expect(page.getByTestId('new-booking-family')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('new-booking-deposit')).not.toBeChecked();

  // Booking page: the free stay card; a manager switches it off.
  await page.goto(`/${LOCALE}/staff/bookings/${body.bookingId}`);
  const fs = page.getByTestId('free-stay');
  await expect(fs).toHaveAttribute('data-free', 'true', { timeout: 60_000 });
  await page.getByTestId('free-stay-toggle').uncheck();
  await expect(fs).toHaveAttribute('data-free', 'false');
  await expect(page.getByTestId('free-stay-msg')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await db.from('bookings').select('free_stay').eq('id', body.bookingId).single()).data?.free_stay).toBe(false);
});

test('Contacts list: filters find clients to fix, and name / e-mail / phone are edited in the list', async ({ page }) => {
  const noMail = await addClient('nomail', { phone: PHONE });
  const twin = await addClient('twin', { phone: PHONE.replace('+421', '0'), email: inbox('twin') }); // same number, other format

  await page.goto(`/${LOCALE}/staff/customers`);
  await expect(page.getByTestId('customers-filters')).toBeVisible({ timeout: 60_000 });
  // Vercel's preview feedback button sits over the row's edit button on a phone.
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  await page.locator('input[type="text"]').first().fill(RUN); // only this run's clients

  // Quick tidy (2026-12-31): the clean-up filters show after "Tidy list".
  await page.getByTestId('customers-tidy').click();
  await page.getByTestId('customers-filter-sharedPhone').click();
  await expect(page.getByTestId('customers-filter-help')).toBeVisible();
  for (const id of [noMail, twin]) await expect(page.locator(`[data-testid="customer-edit-${id}"]:visible`)).toBeVisible();

  await page.getByTestId('customers-filter-noEmail').click();
  await expect(page.locator(`[data-testid="customer-edit-${noMail}"]:visible`)).toBeVisible();
  await expect(page.locator(`[data-testid="customer-edit-${twin}"]:visible`)).toHaveCount(0);

  // Edit right in the list: a bad e-mail is refused, a good one saves and the client leaves "No e-mail".
  await page.locator(`[data-testid="customer-edit-${noMail}"]:visible`).click();
  const email = page.locator(`[data-testid="customer-edit-email-${noMail}"]:visible`);
  await email.fill('not-an-email');
  await page.locator(`[data-testid="customer-edit-save-${noMail}"]:visible`).click();
  await expect(page.locator(`[data-testid="customer-edit-error-${noMail}"]:visible`)).toBeVisible();
  await email.fill(inbox('nomail'));
  await page.locator(`[data-testid="customer-edit-name-${noMail}"]:visible`).fill(NAME('renamed'));
  await page.locator(`[data-testid="customer-edit-last-${noMail}"]:visible`).fill('Tester'); // surname (216)
  await page.locator(`[data-testid="customer-edit-save-${noMail}"]:visible`).click();
  await expect(page.locator(`[data-testid="customer-editor-${noMail}"]:visible`)).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator(`[data-testid="customer-edit-${noMail}"]:visible`)).toHaveCount(0); // no longer "No e-mail"
  const { data: saved } = await db.from('customers').select('full_name, first_name, last_name, email').eq('id', noMail).single();
  expect(saved).toEqual({ full_name: `${NAME('renamed')} Tester`, first_name: NAME('renamed'), last_name: 'Tester', email: inbox('nomail') });

  await page.getByTestId('customers-filter-all').click();
  await expect(page.locator(`[data-testid="customer-edit-${noMail}"]:visible`)).toBeVisible();
});

test('profile: merge a duplicate from the page; a client with bookings can\'t be deleted', async ({ page }) => {
  test.skip(!manager, 'the e2e login is not a manager');
  const dup = await addClient('pagedup', { email: inbox('pagedup') });
  const keep = await addClient('pagekeep');
  const tb = await createTestBooking(db);
  bookingIds.push(tb.bookingId);
  expect((await db.from('bookings').update({ customer_id: dup }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  await page.goto(`/${LOCALE}/staff/customers/${dup}`);
  await expect(page.getByTestId('customer-profile')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('customer-merge-toggle').click();
  await expect(page.getByTestId('customer-delete-blocked')).toBeVisible();
  await expect(page.getByTestId('customer-delete')).toHaveCount(0);
  await page.getByTestId('customer-merge-search').fill(`${RUN}-pagekeep`);
  await page.getByTestId(`customer-merge-pick-${keep}`).click();
  await expect(page.getByTestId('customer-merge-into')).toHaveAttribute('data-id', keep);
  await page.getByTestId('customer-merge-go').click();
  await page.getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
  await expect(page).toHaveURL(new RegExp(`/staff/customers/${keep}\\?merged=1`), { timeout: 30_000 });
  await expect(page.getByTestId('customer-merged')).toBeVisible();
  await expect(page.getByTestId('customer-bookings')).toContainText(tb.bookingNumber);
  expect((await db.from('customers').select('email').eq('id', keep).single()).data?.email).toBe(inbox('pagedup'));
});
