import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, companyNowMs, type TestBooking } from '../fixtures/checklist-data';

// Contracts D3 (migration 130): guests add their own vehicle photos at pickup and at return, from
// the trip page, when the company switched it on. 2 to 8 photos, once per stage, only on that day;
// stored as 'handled' (a record), shown to staff on the booking. Demo companies only: throwaway
// bookings (their reports go with them) and the company switch is put back.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const BUCKET = 'guest-report-photos';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let db: SupabaseClient;
let anon: SupabaseClient;
let pickupDay: TestBooking; // confirmed, pickup 1 h ago (pickup window open)
let out: TestBooking;       // on rent, return 1 h ago (return window open)
let future: TestBooking;    // confirmed, far ahead (nothing open)
const tokens: Record<string, string> = {};
let saved: boolean | null = null;

type Open = { pickup_photos_open: boolean; return_photos_open: boolean; reports: { kind: string; status: string; photo_count: number }[] } | null;
const reportsOf = async (bk: TestBooking) =>
  (await anon.rpc('get_guest_reports', { p_code: bk.bookingNumber, p_token: tokens[bk.bookingId] })).data as Open;
const ticket = async (bk: TestBooking, kind: string, count: number) =>
  (await anon.rpc('guest_photo_ticket', { p_code: bk.bookingNumber, p_token: tokens[bk.bookingId], p_kind: kind, p_count: count })).data as { ok: boolean; error?: string; paths?: string[] };
const submit = async (bk: TestBooking, kind: string, details: object, photos: string[]) =>
  (await anon.rpc('guest_submit_report', { p_code: bk.bookingNumber, p_token: tokens[bk.bookingId], p_kind: kind, p_details: details, p_photos: photos })).data as { ok: boolean; error?: string };
const uploadAll = async (paths: string[]) => {
  for (const p of paths) expect((await anon.storage.from(BUCKET).upload(p, PNG, { contentType: 'image/png', upsert: false })).error).toBeNull();
};
const setEnabled = async (on: boolean) =>
  expect((await db.from('company_settings').update({ guest_vehicle_photos_enabled: on }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s } = await db.from('company_settings').select('guest_vehicle_photos_enabled').eq('id', DEMO_COMPANY_ID).single();
  saved = (s?.guest_vehicle_photos_enabled as boolean) ?? false;
  await setEnabled(false);

  const now = await companyNowMs(db);
  pickupDay = await createTestBooking(db, { pickupAt: new Date(now - 3_600_000), returnAt: new Date(now + 5 * 86_400_000) }, 'confirmed');
  out = await createTestBooking(db, { pickupAt: new Date(now - 3 * 86_400_000), returnAt: new Date(now - 3_600_000) }, 'on_rent');
  future = await createTestBooking(db);
  for (const bk of [pickupDay, out, future]) {
    const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
    if (error) throw error;
    tokens[bk.bookingId] = data.guest_access_token as string;
  }
});

test.afterAll(async () => {
  if (!db) return;
  for (const bk of [pickupDay, out, future]) if (bk) await db.from('bookings').delete().eq('id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (saved !== null) await db.from('company_settings').update({ guest_vehicle_photos_enabled: saved }).eq('id', DEMO_COMPANY_ID);
});

test('off by default: nothing offered, no tickets', async () => {
  expect(await reportsOf(pickupDay)).toMatchObject({ pickup_photos_open: false, return_photos_open: false });
  expect((await ticket(pickupDay, 'pickup_photos', 2)).error).toBe('disabled');
  expect((await submit(pickupDay, 'pickup_photos', {}, [])).error).toBe('closed');
  // Anonymous visitors can't read the switch.
  const leak = await anon.from('company_settings').select('guest_vehicle_photos_enabled').eq('id', DEMO_COMPANY_ID);
  expect(leak.error ?? (leak.data ?? []).length === 0).toBeTruthy();
});

test('managers switch it on from the Guest content page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/guest-content#features`); // opens that tab
  await page.getByTestId('guest-content-vehicle-photos').click({ timeout: 60_000 });
  const box = page.getByTestId('vehicle-photos-settings');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await box.getByTestId('vehicle-photos-enabled').check();
  await box.getByTestId('vehicle-photos-save').click();
  await expect(box.getByTestId('vehicle-photos-msg')).toHaveAttribute('data-ok', 'true');
  await expect.poll(async () => (await db.from('company_settings').select('guest_vehicle_photos_enabled').eq('id', DEMO_COMPANY_ID).single()).data?.guest_vehicle_photos_enabled)
    .toBe(true);
});

test('each stage only on its day, 2 to 8 photos, once', async () => {
  await setEnabled(true);
  expect(await reportsOf(future)).toMatchObject({ pickup_photos_open: false, return_photos_open: false });
  expect(await reportsOf(pickupDay)).toMatchObject({ pickup_photos_open: true, return_photos_open: false });
  expect(await reportsOf(out)).toMatchObject({ pickup_photos_open: false, return_photos_open: true });
  expect((await ticket(out, 'pickup_photos', 2)).error).toBe('closed');
  expect((await ticket(pickupDay, 'pickup_photos', 9)).error).toBe('invalid_input');

  const t1 = await ticket(pickupDay, 'pickup_photos', 2);
  expect(t1.ok).toBe(true);
  await uploadAll(t1.paths!);
  expect((await submit(pickupDay, 'pickup_photos', { note: 'x' }, t1.paths!.slice(0, 1))).error).toBe('invalid_input');
  expect((await submit(pickupDay, 'pickup_photos', { note: 'x'.repeat(501) }, t1.paths!)).error).toBe('invalid_input');
  expect((await submit(pickupDay, 'pickup_photos', { note: 'Scratch on the rear bumper' }, t1.paths!)).ok).toBe(true);

  expect((await submit(pickupDay, 'pickup_photos', {}, t1.paths!)).error).toBe('already_sent');
  expect((await ticket(pickupDay, 'pickup_photos', 2)).error).toBe('already_sent');
  const after = await reportsOf(pickupDay);
  expect(after?.pickup_photos_open).toBe(false);
  expect(after?.reports).toEqual([expect.objectContaining({ kind: 'pickup_photos', status: 'handled', photo_count: 2 })]);
});

test('guests send return photos from the trip page; staff see them on the booking', async ({ page }) => {
  await setEnabled(true);
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(out.bookingNumber)}&token=${tokens[out.bookingId]}`);
  await page.getByTestId('guest-card-vehiclePhotos').click({ timeout: 60_000 });
  const section = page.getByTestId('report-return_photos');
  await expect(section).toBeVisible({ timeout: 30_000 });
  await section.getByTestId('report-return_photos-note').fill('Left at bay 3');
  await section.getByTestId('report-return_photos-photos').setInputFiles([
    { name: 'front.png', mimeType: 'image/png', buffer: PNG },
    { name: 'back.png', mimeType: 'image/png', buffer: PNG },
  ]);
  await expect(section.getByTestId('report-return_photos-photo-list')).toHaveAttribute('data-count', '2');
  await section.getByTestId('report-return_photos-submit').click();
  // The page refreshes right after sending (the form closes), so check the saved report, not the note.
  await expect.poll(async () => (await reportsOf(out))?.return_photos_open, { timeout: 30_000 }).toBe(false);

  // The page refreshes itself after sending; let that finish so it doesn't cancel the next navigation.
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  // WebKit can still cancel the navigation when that refresh lands late: try again until it loads.
  await expect(async () => { await page.goto(`/${LOCALE}/staff/bookings/${out.bookingId}`); }).toPass({ timeout: 30_000 });
  const report = page.locator('[data-testid="guest-report"][data-kind="return_photos"]');
  await expect(report).toBeVisible({ timeout: 60_000 });
  await expect(report).toHaveAttribute('data-status', 'handled');
  await expect(report.getByTestId('guest-report-note')).toHaveText('Left at bay 3');
  await expect(report.getByTestId('guest-report-photos')).toHaveAttribute('data-count', '2');
});
