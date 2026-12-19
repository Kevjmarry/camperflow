import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, companyNowMs, type TestBooking } from '../fixtures/checklist-data';

// Guest portal PR 6a: the trip pack (one printable page of the company's guest content) and trip
// photos with marketing consent (migration 124): off by default, main guest link only, nothing
// uploads without consent, and consent can be withdrawn. Demo companies only: a throwaway booking
// (its photos go with it); the guest content and the switch are put back afterwards.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const WRONG_TOKEN = '11111111-1111-4111-8111-111111111111';
const BUCKET = 'guest-report-photos';
const RULES = 'E2E pack: no smoking in the camper.';
const CONSENT = 'E2E consent: photos may be used on the website and social media.';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let db: SupabaseClient;
let anon: SupabaseClient;
let out: TestBooking; // camper is out (on_rent): photos can be shared
let token: string;
let group: string;
let saved: { guest_content_i18n: Record<string, Record<string, unknown>> | null; guest_trip_photos_enabled: boolean } | null = null;

const photosOf = async (tk: string) =>
  (await anon.rpc('get_guest_trip_photos', { p_code: out.bookingNumber, p_token: tk })).data as
    { enabled: boolean; open: boolean; photos: { withdrawn_at: string | null }[] } | null;
const ticket = async (tk: string, count: number) =>
  (await anon.rpc('guest_photo_ticket', { p_code: out.bookingNumber, p_token: tk, p_kind: 'trip_photo', p_count: count })).data as { ok: boolean; error?: string; paths?: string[] };
const add = async (tk: string, paths: string[], consent = CONSENT) =>
  (await anon.rpc('guest_add_trip_photos', { p_code: out.bookingNumber, p_token: tk, p_paths: paths, p_consent_text: consent, p_locale: 'en' })).data as { ok: boolean; error?: string };
const setEnabled = async (v: boolean) =>
  expect((await db.from('company_settings').update({ guest_trip_photos_enabled: v }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s } = await db.from('company_settings').select('guest_content_i18n, guest_trip_photos_enabled').eq('id', DEMO_COMPANY_ID).single();
  saved = s as typeof saved;
  const i18n = { ...(saved?.guest_content_i18n ?? {}) };
  i18n.EN = { ...(i18n.EN ?? {}), rules_and_tips: RULES, bring_items: 'E2E sunscreen' };
  expect((await db.from('company_settings').update({ guest_content_i18n: i18n, guest_trip_photos_enabled: false }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  const now = await companyNowMs(db);
  out = await createTestBooking(db, { pickupAt: new Date(now - 2 * 86_400_000), returnAt: new Date(now + 2 * 86_400_000) }, 'on_rent');
  group = crypto.randomUUID();
  await db.from('bookings').update({ guest_group_token: group }).eq('id', out.bookingId).eq('company_id', DEMO_COMPANY_ID);
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', out.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  token = data.guest_access_token as string;
});

test.afterAll(async () => {
  if (!db) return;
  if (out) await db.from('bookings').delete().eq('id', out.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (saved) await db.from('company_settings').update(saved).eq('id', DEMO_COMPANY_ID);
});

test('the trip pack shows the company content, ready to print; a wrong token shows nothing', async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ }); // as the guest, keeping Vercel's preview pass
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(out.bookingNumber)}&token=${token}`);
  await page.getByTestId('guest-card-pack').click({ timeout: 20_000 });
  const pack = page.getByTestId('guest-pack');
  await expect(pack).toBeVisible({ timeout: 20_000 });
  await expect(pack.getByTestId('pack-rules_and_tips')).toContainText(RULES);
  await expect(pack.getByTestId('pack-packing')).toContainText('E2E sunscreen');
  await expect(page.getByTestId('pack-print')).toBeVisible();
  // Photos are off: no card.
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(out.bookingNumber)}&token=${token}`);
  await expect(page.getByTestId('guest-card-pack')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('guest-card-photos')).toHaveCount(0);

  await page.goto(`/${LOCALE}/guest/pack?code=${encodeURIComponent(out.bookingNumber)}&token=${WRONG_TOKEN}`);
  await expect(page.getByTestId('guest-not-found')).toBeVisible();
});

test('trip photos: off by default, main link only, tables closed to guests and staff writes', async () => {
  expect(await photosOf(token)).toMatchObject({ enabled: false, open: false, photos: [] });
  expect((await ticket(token, 1)).error).toBe('disabled');
  expect((await add(token, [`${DEMO_COMPANY_ID}/${out.bookingId}/trip_photo/${crypto.randomUUID()}.jpg`])).error).toBe('disabled');
  expect(await photosOf(WRONG_TOKEN)).toBeNull();
  expect(await photosOf(group)).toBeNull();
  expect((await anon.from('guest_trip_photos').select('id').limit(1)).data ?? []).toHaveLength(0);
  const direct = await db.from('guest_trip_photos').insert({ company_id: DEMO_COMPANY_ID, booking_id: out.bookingId, path: 'x', consent_text: CONSENT, consent_locale: 'en' });
  expect(direct.error).not.toBeNull();

  await setEnabled(true);
  expect(await photosOf(token)).toMatchObject({ enabled: true, open: true });
  expect((await ticket(group, 1)).error).toBe('not_found');
  // Consent wording is required, and only ticketed, uploaded files count.
  const tk = await ticket(token, 1);
  expect(tk.ok).toBe(true);
  expect((await add(token, tk.paths!, 'ok')).error).toBe('invalid_input');
  expect((await add(token, tk.paths!)).error).toBe('photos'); // not uploaded yet
  expect((await anon.storage.from(BUCKET).upload(tk.paths![0], PNG, { contentType: 'image/png', upsert: false })).error).toBeNull();
  expect(await add(token, tk.paths!)).toMatchObject({ ok: true });
  expect((await add(token, tk.paths!)).error).toBe('photos'); // a ticket is used once
});

test('the guest shares a photo with consent on the photos page, then withdraws consent', async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ });
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(out.bookingNumber)}&token=${token}`);
  await page.getByTestId('guest-card-photos').click({ timeout: 20_000 });
  const section = page.getByTestId('guest-photos');
  await expect(section).toHaveAttribute('data-shared', '1', { timeout: 20_000 });

  await page.getByTestId('photos-input').setInputFiles({ name: 'lake.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByTestId('photos-selected')).toHaveAttribute('data-count', '1');
  await page.getByTestId('photos-share').click();
  await expect(page.getByTestId('photos-msg')).toHaveAttribute('data-ok', 'false'); // no consent yet
  await page.getByTestId('photos-consent').check();
  await page.getByTestId('photos-share').click();
  await expect(page.getByTestId('photos-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });
  await expect(section).toHaveAttribute('data-shared', '2', { timeout: 20_000 });

  const { data: rows } = await db.from('guest_trip_photos').select('consent_text, consent_locale, withdrawn_at').eq('booking_id', out.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(rows).toHaveLength(2);
  expect(rows!.find((r) => r.consent_text !== CONSENT)!.consent_text).toContain('website and social media');

  await page.getByTestId('photos-withdraw').click();
  await page.getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
  await expect(page.getByTestId('photos-msg')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });
  await expect(section).toHaveAttribute('data-active', '0', { timeout: 20_000 });
  expect((await photosOf(token))!.photos.every((p) => p.withdrawn_at)).toBe(true);
});

test('staff see the photos on the booking as "don\'t use" after withdrawal, and the switch on Guest content', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${out.bookingId}`);
  const gallery = page.getByTestId('guest-trip-photos');
  await expect(gallery).toHaveAttribute('data-count', '2', { timeout: 30_000 });
  await expect(gallery.locator('[data-testid="guest-trip-photo"][data-withdrawn="true"]')).toHaveCount(2);
  await expect(gallery.getByTestId('guest-trip-photo-download')).toHaveCount(0);

  await page.goto(`/${LOCALE}/staff/guest-content#features`); // opens that tab
  await page.getByTestId('guest-content-trip-photos').click({ timeout: 30_000 });
  await expect(page.getByTestId('trip-photos-settings')).toHaveAttribute('data-loaded', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('trip-photos-enabled')).toBeChecked();
});
