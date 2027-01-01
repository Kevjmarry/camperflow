import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import path from 'path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { cleanPhone } from '../../../lib/customers/whatsapp';
import { splitName, joinName, nameNeedsCheck, greetingName } from '../../../lib/customers/names';
import { renderParts } from '../../../lib/guestMessages/templates';

// Widget phone + WhatsApp (Kevin 2026-12-23, migration 216). The phone is required with its country
// code and stored clean; the guest ticks "I use WhatsApp on this number". The answer shows on the
// Requests card (WhatsApp button, or "No WhatsApp") and becomes the booking's WhatsApp setting on
// confirm, which drives the existing "Send on WhatsApp" / "Copy message" buttons (153).
// The end-of-form send button shows only when the widget sits inside a website frame.
// Demo companies only; requests are named "E2E-WA216-…" and removed with their bookings and clients.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-WA216-${RUN}`;
const DAY = 86_400_000;
// Far ahead and spread by run, so parallel runs and leftovers don't collide.
const BASE = Date.UTC(2097, 0, 1) + (Math.floor(Date.now() / 1024) % 300) * 3 * DAY;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const inbox = (tag: string) => `delivered+wa216-${tag}-${RUN}@resend.dev`;

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId = '';
let termsId: string | null = null;
let original: Record<string, unknown> | null = null;
const bookingIds: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled, widget_request_email: s!.widget_request_email };
  expect((await db.from('company_settings').update({
    widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: 'delivered@resend.dev',
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  vehicleId = (await q).data?.[0]?.id as string;
  expect(vehicleId, 'demo widget needs a van').toBeTruthy();
  termsId = await demoTermsId(db);
});

test.afterAll(async () => {
  for (const id of bookingIds) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-WA216-%');
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+wa216-%-${RUN}@resend.dev`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

const send = (page: Page, tag: string, offset: number, extra: Record<string, unknown>) => page.request.post('/api/widget/request', {
  data: {
    companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: iso(BASE + offset * DAY), returnDate: iso(BASE + (offset + 7) * DAY),
    name: `${GUEST}-${tag}`, email: inbox(tag), message: '', locale: LOCALE, extras: {}, packageId: null,
    adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000, termsDocumentId: termsId, rebookCode: null,
    ...extra,
  },
});

test('phone numbers: only full international numbers are accepted, stored clean', () => {
  expect(cleanPhone('+421 900 123 456')).toBe('+421900123456');
  expect(cleanPhone('00421 (900) 123-456')).toBe('+421900123456');
  expect(cleanPhone('0900 123 456')).toBeNull(); // no country code: never guessed
  expect(cleanPhone('+42 1')).toBeNull();
  expect(cleanPhone('')).toBeNull();
});

test('the API refuses a request without a usable phone number', async ({ page }) => {
  for (const phone of ['', '0900 123 456']) {
    const res = await send(page, 'nophone', 0, { phone });
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_phone' });
  }
  const { count } = await db.from('booking_requests').select('id', { count: 'exact', head: true })
    .eq('company_id', DEMO_COMPANY_ID).eq('guest_name', `${GUEST}-nophone`);
  expect(count).toBe(0);
});

test('the WhatsApp answer is saved only with the request token, and goes to the booking on confirm', async ({ page }) => {
  const res = await send(page, 'yes', 10, { phone: '+421 900 123 456', whatsapp: true });
  expect(res.status(), await res.text()).toBe(200);
  const requestId = ((await res.json()) as { requestId: string }).requestId;
  const { data: req } = await db.from('booking_requests').select('guest_phone, guest_whatsapp').eq('id', requestId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(req).toEqual({ guest_phone: '+421900123456', guest_whatsapp: true });

  // A wrong token changes nothing.
  const forged = await anon.rpc('set_booking_request_details', { p_request_id: requestId, p_token: '00000000-0000-4000-8000-000000000000', p_whatsapp: false, p_first_name: null, p_last_name: null });
  expect(forged.error).toBeNull();
  expect(forged.data).toBe(false);
  expect((await db.from('booking_requests').select('guest_whatsapp').eq('id', requestId).single()).data!.guest_whatsapp).toBe(true);

  // Requests card: the WhatsApp chat button with the clean number.
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${requestId}`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card.getByTestId('request-whatsapp')).toHaveAttribute('href', 'https://wa.me/421900123456');

  // Confirm: the booking's WhatsApp setting follows the guest's answer.
  const confirmed = await db.rpc('confirm_booking_request', { p_request_id: requestId, p_price: 500, p_note: null });
  expect(confirmed.error).toBeNull();
  const bookingId = (await db.from('booking_requests').select('booking_id').eq('id', requestId).single()).data!.booking_id as string;
  expect(bookingId).toBeTruthy();
  bookingIds.push(bookingId);
  const { data: b } = await db.from('bookings').select('staff_metadata').eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect((b!.staff_metadata as Record<string, unknown>).whatsapp_optin).toBe(true);
});

test('no WhatsApp: the card says so and the booking keeps "no"', async ({ page }) => {
  const res = await send(page, 'no', 30, { phone: '+421900123457', whatsapp: false });
  expect(res.status(), await res.text()).toBe(200);
  const requestId = ((await res.json()) as { requestId: string }).requestId;
  expect((await db.from('booking_requests').select('guest_whatsapp').eq('id', requestId).single()).data!.guest_whatsapp).toBe(false);

  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${requestId}`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card.getByTestId('request-no-whatsapp')).toBeVisible();
  await expect(card.getByTestId('request-whatsapp')).toHaveCount(0);

  const confirmed = await db.rpc('confirm_booking_request', { p_request_id: requestId, p_price: 500, p_note: null });
  expect(confirmed.error).toBeNull();
  const bookingId = (await db.from('booking_requests').select('booking_id').eq('id', requestId).single()).data!.booking_id as string;
  bookingIds.push(bookingId);
  const { data: b } = await db.from('bookings').select('staff_metadata').eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect((b!.staff_metadata as Record<string, unknown>).whatsapp_optin).toBe(false);
});

test('the form asks for the phone with its country code and offers the WhatsApp tick', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const phone = page.getByTestId('wf-phone');
  await expect(phone).toBeVisible();
  await expect(page.getByTestId('wf-whatsapp')).not.toBeChecked();
  // Retyped until it sticks: a late re-render of the form (prices loading) can drop the first typing.
  await expect(async () => {
    await phone.fill('0900 123 456');
    await expect(phone).toHaveAttribute('aria-invalid', 'true', { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('wf-phone-help')).toContainText('country code');
  await phone.fill('+421 900 123 456');
  await expect(phone).toHaveAttribute('aria-invalid', 'false');
  await page.getByTestId('wf-whatsapp').check();
  await expect(page.getByTestId('wf-whatsapp')).toBeChecked();
});

test('one send button under the price summary, on the direct-link page and inside a website frame (Kevin 2026-12-24)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const url = `/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`;
  await page.goto(url);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('request-submit')).toBeVisible();
  await expect(page.getByTestId('request-submit-end')).toHaveCount(0);

  // Same page inside a (same-origin) frame, like a website embed.
  await page.evaluate((src) => {
    document.body.innerHTML = '';
    const f = document.createElement('iframe');
    f.src = src; f.style.width = '1200px'; f.style.height = '3000px'; f.id = 'embed';
    document.body.appendChild(f);
  }, url);
  const frame = page.frameLocator('#embed');
  // The framed page may still be starting up: click again until the form opens.
  await expect(async () => {
    await frame.getByRole('button', { name: 'Request booking' }).first().click({ timeout: 10_000 });
    await expect(frame.getByTestId('request-form')).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 90_000 });
  await expect(frame.getByTestId('request-submit-end')).toHaveCount(0);
  await expect(frame.getByTestId('wf-summary').getByTestId('request-submit')).toBeVisible();
});

// ---- First name + surname (Kevin 2026-12-23, also migration 216) ----

test('names: split rule, greeting per language, and the rendered e-mail greeting', () => {
  expect(splitName('Ján Novák')).toEqual({ first: 'Ján', last: 'Novák' });
  expect(splitName('  Anna  Maria   Schmidt ')).toEqual({ first: 'Anna Maria', last: 'Schmidt' });
  expect(splitName('[?] Peter')).toEqual({ first: 'Peter', last: '' });
  expect(joinName(' Ján ', ' Novák ')).toBe('Ján Novák');
  expect(nameNeedsCheck('Peter')).toBe(true);
  expect(nameNeedsCheck('Ján Novák')).toBe(false);
  expect(greetingName('sk', 'Ján Novák')).toBe('p. Novák');
  expect(greetingName('cs', 'Jana Dvořáková')).toBe('p. Dvořáková');
  expect(greetingName('sk', 'Peter')).toBe('');
  expect(greetingName('en', 'Ján Novák')).toBe('Ján Novák');
  expect(greetingName('de', 'x', { first: 'Anna', last: 'Schmidt' })).toBe('Anna Schmidt');

  const parts = (locale: string, name: string) => renderParts({
    key: 'request_approved', subject: 'Booking {booking_code} for {customer_name}',
    body: 'Dobrý deň, {customer_name},\n\nRezervácia pre {customer_name}.', values: { customer_name: name, booking_code: 'B1' }, blocks: {}, locale,
  });
  const sk = parts('sk', 'Ján Novák');
  expect(sk.text.split('\n')[0]).toBe('Dobrý deň, p. Novák,');
  expect(sk.text).toContain('Rezervácia pre Ján Novák.'); // only the greeting changes
  expect(sk.subject).toBe('Booking B1 for Ján Novák');
  expect(parts('sk', 'Peter').text.split('\n')[0]).toBe('Dobrý deň,'); // no surname: no stray comma
  expect(parts('en', 'Ján Novák').text.split('\n')[0]).toBe('Dobrý deň, Ján Novák,');
});

test('the database splits names the same way and keeps both forms in step', async () => {
  const split = await db.rpc('split_person_name', { p_full: 'Anna Maria Schmidt' });
  expect(split.error).toBeNull();
  const row = Array.isArray(split.data) ? split.data[0] : split.data;
  expect(row).toEqual({ first_name: 'Anna Maria', last_name: 'Schmidt' });

  const email = inbox('dbname');
  const { data: c, error } = await db.from('customers').insert({ company_id: DEMO_COMPANY_ID, full_name: 'E2E Name Split', email })
    .select('id, first_name, last_name').single();
  expect(error).toBeNull();
  expect(c).toMatchObject({ first_name: 'E2E Name', last_name: 'Split' });
  const { data: c2 } = await db.from('customers').update({ first_name: 'E2E', last_name: 'Van Dijk' })
    .eq('id', c!.id).eq('company_id', DEMO_COMPANY_ID).select('full_name').single();
  expect(c2!.full_name).toBe('E2E Van Dijk');
});

test('widget names: first name + surname are saved on the request and the client on confirm', async ({ page }) => {
  const res = await send(page, 'names', 50, { phone: '+421900123458', whatsapp: true, name: undefined, firstName: `${GUEST}-names Ján`, lastName: 'Novák' });
  expect(res.status(), await res.text()).toBe(200);
  const requestId = ((await res.json()) as { requestId: string }).requestId;
  const { data: req } = await db.from('booking_requests').select('guest_name, guest_first_name, guest_last_name')
    .eq('id', requestId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(req).toEqual({ guest_name: `${GUEST}-names Ján Novák`, guest_first_name: `${GUEST}-names Ján`, guest_last_name: 'Novák' });

  const confirmed = await db.rpc('confirm_booking_request', { p_request_id: requestId, p_price: 500, p_note: null });
  expect(confirmed.error).toBeNull();
  const bookingId = (await db.from('booking_requests').select('booking_id').eq('id', requestId).single()).data!.booking_id as string;
  bookingIds.push(bookingId);
  const { data: b } = await db.from('bookings').select('customer_id').eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const { data: client } = await db.from('customers').select('first_name, last_name').eq('id', b!.customer_id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(client).toEqual({ first_name: `${GUEST}-names Ján`, last_name: 'Novák' });

  // Client page shows the two fields.
  await page.goto(`/${LOCALE}/staff/customers/${b!.customer_id}`);
  await expect(page.getByTestId('customer-first-name')).toHaveValue(`${GUEST}-names Ján`, { timeout: 60_000 });
  await expect(page.getByTestId('customer-last-name')).toHaveValue('Novák');
});

test('the widget form has first name and surname fields', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('#wf-name')).toBeVisible();
  await expect(page.locator('#wf-last-name')).toBeVisible();
  await expect(page.locator('label[for="wf-last-name"]')).toContainText('Surname');
});

test('SK guest e-mail wording (Kevin 2026-12-23): "v {company}", "pri prevzatí vozidla"', async () => {
  const sk = readFileSync(path.join(__dirname, '../../../messages/sk.json'), 'utf8');
  expect(sk).not.toContain(' u {company}');
  expect(sk).toContain('Ďakujeme za vašu rezerváciu {booking} v {company}. Na jej potvrdenie, prosím, uhraďte prvú platbu nižšie.');
  expect(sk).toContain('Ušetrite čas pri prevzatí vozidla: vyplňte');
  expect(sk).not.toContain('Ušetrite čas pri odovzdaní');
});
