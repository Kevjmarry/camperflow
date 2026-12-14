import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { idPhotosDueAt, isIdPhotosDue, isBookingFolder, companyNow } from '../../../lib/privacy/idPhotoRetention';

// Migration 129: ID document photos are deleted automatically N days after the trip.
// Alpine demo companies only. The company's retention setting and a booking's
// id_photos_deleted_at are changed for the test and put back afterwards. The nightly job itself
// needs CRON_SECRET, so here we check it refuses callers without it.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let originalDays = 30;
let bookingId = '';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data } = await db.from('company_settings').select('id_photo_retention_days').eq('id', DEMO_COMPANY_ID).single();
  originalDays = (data?.id_photo_retention_days as number) ?? 30;
  const { data: b } = await db.from('bookings').select('id').eq('company_id', DEMO_COMPANY_ID).is('id_photos_deleted_at', null).limit(1);
  bookingId = b?.[0]?.id ?? '';
});

test.afterAll(async () => {
  await db.from('company_settings').update({ id_photo_retention_days: originalDays }).eq('id', DEMO_COMPANY_ID);
  if (bookingId) await db.from('bookings').update({ id_photos_deleted_at: null }).eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('rules: due N days after the return, only for finished trips, only once', () => {
  const done = { status: 'completed', pickup_at: '2026-06-01T10:00:00Z', return_at: '2026-06-10T10:00:00Z', id_photos_deleted_at: null };
  expect(idPhotosDueAt(done, 30)?.toISOString()).toBe('2026-07-10T10:00:00.000Z');
  expect(isIdPhotosDue(done, 30, new Date('2026-07-10T09:59:00Z'))).toBe(false);
  expect(isIdPhotosDue(done, 30, new Date('2026-07-10T10:00:00Z'))).toBe(true);
  expect(isIdPhotosDue({ ...done, status: 'on_rent' }, 30, new Date('2027-01-01'))).toBe(false);
  expect(isIdPhotosDue({ ...done, status: 'confirmed' }, 30, new Date('2027-01-01'))).toBe(false);
  expect(isIdPhotosDue({ ...done, id_photos_deleted_at: '2026-07-11T00:00:00Z' }, 30, new Date('2027-01-01'))).toBe(false);
  expect(isIdPhotosDue({ ...done, status: 'cancelled', return_at: null }, 1, new Date('2026-06-03T00:00:00Z'))).toBe(true);

  // A demo company runs on its frozen date: a trip that ended just before it is not due yet.
  const real = new Date('2027-01-01T00:00:00Z');
  expect(companyNow('2026-07-01T12:00:00Z', real).toISOString()).toBe('2026-07-01T12:00:00.000Z');
  expect(companyNow(null, real)).toBe(real);
  expect(companyNow('not a date', real)).toBe(real);
  expect(isIdPhotosDue(done, 30, companyNow('2026-07-01T12:00:00Z', real))).toBe(false);
  expect(isIdPhotosDue(done, 30, companyNow(null, real))).toBe(true);
  // Out-of-range settings fall back to 30 days.
  expect(idPhotosDueAt(done, 0)?.toISOString()).toBe('2026-07-10T10:00:00.000Z');
  // Only this booking's folder ("{booking_id}_{surname}") is ever touched.
  const id = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';
  expect(isBookingFolder(`${id}_Novak`, id)).toBe(true);
  expect(isBookingFolder(`${id}x_Novak`, id)).toBe(false);
  expect(isBookingFolder('other_Novak', id)).toBe(false);
  expect(isBookingFolder('x_Novak', 'x')).toBe(false);
});

test('the nightly job refuses callers without the cron secret', async ({ playwright, baseURL }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.get('/api/cron/purge-id-photos')).status()).toBe(401);
  expect((await ctx.get('/api/cron/purge-id-photos', { headers: { authorization: 'Bearer wrong' } })).status()).toBe(401);
  await ctx.dispose();
});

test('retention setting: 1 to 365 days, not readable by anonymous visitors', async () => {
  for (const bad of [0, 366]) {
    const res = await db.from('company_settings').update({ id_photo_retention_days: bad }).eq('id', DEMO_COMPANY_ID).select('id');
    expect(res.error?.code, String(bad)).toBe('23514');
  }
  const ok = await db.from('company_settings').update({ id_photo_retention_days: 45 }).eq('id', DEMO_COMPANY_ID).select('id_photo_retention_days').single();
  expect(ok.error).toBeNull();
  expect(ok.data?.id_photo_retention_days).toBe(45);

  const leak = await anon.from('company_settings').select('id_photo_retention_days').eq('id', DEMO_COMPANY_ID);
  expect(leak.error ?? (leak.data ?? []).length === 0, 'anon must not read the setting').toBeTruthy();
});

test('Company page: managers change the retention period', async ({ page }) => {
  // Start from a known value, so 60 below is a change (only changes are saved).
  await db.from('company_settings').update({ id_photo_retention_days: 30 }).eq('id', DEMO_COMPANY_ID);
  await page.goto(`/${LOCALE}/staff/company#id-photos`); // opens the Rental rules tab
  const section = page.getByTestId('id-photo-retention');
  await expect(section).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await section.getByTestId('id-photo-retention-days').fill('400');
  await page.getByTestId('company-save-bar').locator('button[type="submit"]').click(); // the page's one Save
  await expect(section.getByTestId('id-photo-retention-msg')).toContainText('1 to 365');

  await section.getByTestId('id-photo-retention-days').fill('60');
  await page.getByTestId('company-save-bar').locator('button[type="submit"]').click(); // the page's one Save
  await expect(section.getByTestId('id-photo-retention-msg')).toHaveText('Saved');
  await expect.poll(async () => (await db.from('company_settings').select('id_photo_retention_days').eq('id', DEMO_COMPANY_ID).single()).data?.id_photo_retention_days)
    .toBe(60);
});

test('the booking shows when its ID photos were deleted', async ({ page }) => {
  test.skip(!bookingId, 'the demo company has no booking');
  const upd = await db.from('bookings').update({ id_photos_deleted_at: '2026-11-20T03:00:00Z' }).eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(upd.error).toBeNull();
  await page.goto(`/${LOCALE}/staff/bookings/${bookingId}`);
  await expect(page.getByTestId('id-photos-deleted')).toContainText('ID photos were deleted automatically', { timeout: 60_000 });
});
