import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { fillGuestText, defaultGuestText } from '../../../lib/guest/guestTexts';

// PR 3 (migration 169): preloaded guest texts with live placeholders, deposit returned within
// N (working) days, the company's own FAQ link, child berths. Throwaway demo booking; the
// company's settings and the vehicle are put back afterwards. Demo companies only.

const LOCALE = 'en';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

test.describe.configure({ mode: 'serial' });

type Saved = Record<string, unknown>;
const COLS = 'guest_content_i18n, pickup_time, map_link, deposit_return_days, deposit_return_working_days, faq_url, payments_enabled';

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let token: string;
let saved: Saved | null = null;
let vehicle: { id: string; child_berths: number | null } | null = null;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
let freeExtraId: string | null = null;
let freeChargeId: string | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.from('company_settings').select(COLS).eq('id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  saved = data as Saved;
  tb = await createTestBooking(db);
  const b = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  if (b.error) throw b.error;
  token = b.data.guest_access_token as string;
});

test.afterAll(async () => {
  if (!db) return;
  if (saved) await db.from('company_settings').update(saved).eq('id', DEMO_COMPANY_ID);
  if (vehicle) await db.from('vehicles').update({ child_berths: vehicle.child_berths }).eq('id', vehicle.id).eq('company_id', DEMO_COMPANY_ID);
  if (freeChargeId) await db.from('booking_charges').delete().eq('id', freeChargeId).eq('company_id', DEMO_COMPANY_ID);
  if (freeExtraId) await db.from('extras').delete().eq('id', freeExtraId).eq('company_id', DEMO_COMPANY_ID);
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

test('placeholders: filled from settings; a line with a missing value is dropped', () => {
  const out = fillGuestText('Pickup from {pickup_time}.\nMap: {map_link}\nKeep {curly} text', { pickup_time: '15:00' });
  expect(out).toBe('Pickup from 15:00.\nKeep {curly} text');
  for (const lang of ['EN', 'DE', 'SK', 'PL', 'CS']) expect(defaultGuestText('pickup_info', lang).length).toBeGreaterThan(20);
});

test('anon may read only the guest-needed settings columns', async () => {
  const ok = await anon.from('company_settings')
    .select('pickup_time, dropoff_time, map_link, driver_min_licence_years, deposit_amount, booking_currency, deposit_return_days, deposit_return_working_days, faq_url')
    .eq('id', DEMO_COMPANY_ID).maybeSingle();
  expect(ok.error).toBeNull();
  // 231: the company address is no longer public (guest pages read it with the booking token).
  const addr = await anon.from('companies').select('address').eq('id', DEMO_COMPANY_ID).maybeSingle();
  expect(addr.error).not.toBeNull();
  const denied = await anon.from('company_settings').select('mileage_extra_km_price').eq('id', DEMO_COMPANY_ID).maybeSingle();
  expect(denied.error).not.toBeNull();
});

test('empty texts start with the suggestion; deposit days and FAQ link save', async ({ page }) => {
  const i18n = { ...((saved?.guest_content_i18n as Record<string, Record<string, unknown>>) ?? {}) };
  i18n.EN = { ...(i18n.EN ?? {}), pickup_info: '' };
  const up = await db.from('company_settings').update({ guest_content_i18n: i18n, deposit_return_days: null, faq_url: null, payments_enabled: false }).eq('id', DEMO_COMPANY_ID);
  expect(up.error).toBeNull();

  await page.goto(`/${LOCALE}/staff/guest-content#trip`);
  const pickup = page.locator('#pickup_info');
  await page.locator('details', { has: pickup }).locator('summary').click();
  await expect(pickup).toHaveValue(defaultGuestText('pickup_info', 'EN'), { timeout: 60_000 });
  await expect(page.getByTestId('placeholder-legend')).toBeVisible();
  await expect(page.getByTestId('suggested-note')).toBeVisible();

  // The deposit return days are shown read-only here; they are set in Company → Payments (settings audit fix 5).
  const days = page.getByTestId('deposit-return-in-payments');
  await page.locator('details', { has: days }).locator('summary').click();
  await expect(days).toContainText('not set');
  await expect(page.getByTestId('deposit-return-days')).toHaveCount(0);
  // The help text shows the placeholder literally (it used to show the message key instead).
  await expect(page.getByText('Used in the return text ({deposit_return})')).toBeVisible();
  await page.getByTestId('guest-content-tab-guide').click();
  const faq = page.getByTestId('faq-url-input');
  await page.locator('details', { has: faq }).locator('summary').click();
  await faq.fill('https://example.com/faq');
  await page.locator('button[type="submit"]').first().click();
  await expect(page.getByTestId('suggested-note')).toHaveCount(0, { timeout: 30_000 });

  const { data } = await db.from('company_settings').select('deposit_return_days, deposit_return_working_days, faq_url, guest_content_i18n').eq('id', DEMO_COMPANY_ID).single();
  expect(data?.deposit_return_days).toBeNull();
  expect(data?.faq_url).toBe('https://example.com/faq');
  expect(String((data?.guest_content_i18n as Record<string, Record<string, unknown>>)?.EN?.pickup_info ?? '')).toContain('{');
});

test("What's included starts from the free extras; missing ones can be added", async ({ page }) => {
  const name = `E2E-Free-${RUN}`;
  const x = await db.from('extras').insert({ company_id: DEMO_COMPANY_ID, name_i18n: { en: name } }).select('id').single();
  expect(x.error).toBeNull();
  freeExtraId = x.data!.id as string;
  const c = await db.from('booking_charges').insert({ company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: freeExtraId, name_i18n: { en: name }, calc: 'free', amount: 0, active: true }).select('id').single();
  expect(c.error).toBeNull();
  freeChargeId = c.data!.id as string;

  const i18n = { ...((saved?.guest_content_i18n as Record<string, Record<string, unknown>>) ?? {}) };
  i18n.EN = { ...(i18n.EN ?? {}), included_items: '' };
  expect((await db.from('company_settings').update({ guest_content_i18n: i18n }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/guest-content#trip`);
  const box = page.locator('#included_items');
  await page.locator('details', { has: box }).locator('summary').click();
  await expect(box).toHaveValue(new RegExp(name), { timeout: 60_000 });
  await expect(page.getByTestId('included-free-extras')).toBeVisible();
  await expect(page.getByTestId('included-add-free')).toHaveCount(0);

  await box.fill('Bedding');
  await page.getByTestId('included-add-free').click();
  await expect(box).toHaveValue(new RegExp(name));
  expect((await box.inputValue()).startsWith('Bedding')).toBe(true);
});

test('a bad FAQ link is refused by the database', async () => {
  const bad = await db.from('company_settings').update({ faq_url: 'javascript:alert(1)' }).eq('id', DEMO_COMPANY_ID);
  expect(bad.error).not.toBeNull();
});

test('guest pickup page shows filled placeholders; FAQ page links the company FAQ', async ({ page }) => {
  const i18n = { ...((saved?.guest_content_i18n as Record<string, Record<string, unknown>>) ?? {}) };
  i18n.EN = { ...(i18n.EN ?? {}), pickup_info: 'Pickup from {pickup_time} sharp.\nMap here: {map_link}' };
  const up = await db.from('company_settings').update({ guest_content_i18n: i18n, pickup_time: '15:00', map_link: null, faq_url: 'https://example.com/faq' }).eq('id', DEMO_COMPANY_ID);
  expect(up.error).toBeNull();

  const q = `code=${encodeURIComponent(tb.bookingNumber)}&token=${token}`;
  await page.goto(`/${LOCALE}/guest/pickup?${q}`);
  await expect(page.getByText(/Pickup from 15:00 sharp/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('{pickup_time}')).toHaveCount(0);
  await expect(page.getByText(/Map here/)).toHaveCount(0);

  await page.goto(`/${LOCALE}/guest/faq?${q}`);
  await expect(page.getByTestId('guest-faq-more').locator('a')).toHaveAttribute('href', 'https://example.com/faq', { timeout: 60_000 });
});

test('vehicle: child berths save and show on the edit page', async ({ page }) => {
  const { data, error } = await db.from('vehicles').select('id, child_berths').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1).single();
  if (error) throw error;
  vehicle = data as { id: string; child_berths: number | null };
  const bad = await db.from('vehicles').update({ child_berths: 11 }).eq('id', vehicle.id).eq('company_id', DEMO_COMPANY_ID);
  expect(bad.error).not.toBeNull();

  await page.goto(`/${LOCALE}/staff/vehicles/${vehicle.id}/edit`);
  const field = page.getByTestId('vehicle-child-berths');
  await expect(field).toBeVisible({ timeout: 60_000 });
  await field.fill('1');
  await page.locator('button[type="submit"]').last().click();
  await expect.poll(async () => (await db.from('vehicles').select('child_berths').eq('id', vehicle!.id).eq('company_id', DEMO_COMPANY_ID).single()).data?.child_berths, { timeout: 30_000 }).toBe(1);
});
