import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID, requireEnv } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Demo screenshots polish (Cowork, 2026-12-19):
//  - Timeline: a booking bar that starts left of the visible area keeps its name readable
//    (the name moves into the visible part; was cut to "atteo Rossi").
//  - Guest trip photos follow the company's clock (migration 197): in the frozen demo, a trip
//    around the demo "today" can share photos; a trip long before it can't.
// Demo companies only; throwaway E2E bookings are deleted afterwards, settings put back.

const LOCALE = 'en';
const DAY = 86_400_000;

let db: SupabaseClient;
let anon: SupabaseClient;
let companyNow = 0;
const made: TestBooking[] = [];
let tripPhotosWas: boolean | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  companyNow = new Date(data as string).getTime();
  const { data: s } = await db.from('company_settings').select('guest_trip_photos_enabled').eq('id', DEMO_COMPANY_ID).single();
  tripPhotosWas = s!.guest_trip_photos_enabled as boolean;
});

test.afterAll(async () => {
  for (const tb of made) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (tripPhotosWas !== null) await db.from('company_settings').update({ guest_trip_photos_enabled: tripPhotosWas }).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('timeline: a bar that starts off-screen keeps its name in the visible part', async ({ page }) => {
  // A 12-day booking a week after the company's "today": a long bar to scroll into.
  const tb = await createTestBooking(db, { pickupAt: new Date(companyNow + 7 * DAY), returnAt: new Date(companyNow + 19 * DAY) });
  made.push(tb);
  await page.setViewportSize({ width: 1052, height: 900 });
  await page.goto(`/${LOCALE}/staff/bookings`);
  const scroller = page.getByTestId('timeline-scroll');
  const bar = scroller.locator(`a[href$="/staff/bookings/${tb.bookingId}"]`);
  await expect(bar).toHaveCount(1, { timeout: 60_000 });
  // Scroll so the bar's first 80 px are hidden behind the left edge.
  const barLeft = await bar.evaluate((el) => (el as HTMLElement).offsetLeft);
  await scroller.evaluate((el, x) => { el.scrollLeft = x; el.dispatchEvent(new Event('scroll')); }, barLeft + 80);
  const label = bar.getByTestId('ops-tl-booking-label');
  await expect.poll(() => label.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft)), { timeout: 10_000 }).toBeGreaterThan(70);
  // The name starts inside the visible area.
  const textLeft = await label.evaluate((el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
  const viewLeft = await scroller.evaluate((el) => el.getBoundingClientRect().left);
  expect(textLeft).toBeGreaterThanOrEqual(viewLeft - 1);
  // Back to the start: the name sits at the bar's own start again.
  await scroller.evaluate((el, x) => { el.scrollLeft = x; el.dispatchEvent(new Event('scroll')); }, Math.max(0, barLeft - 200));
  await expect.poll(() => label.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))).toBe(4);
});

async function tripBooking(pickupDays: number, returnDays: number) {
  const tb = await createTestBooking(db, { pickupAt: new Date(companyNow + pickupDays * DAY), returnAt: new Date(companyNow + returnDays * DAY) }, 'on_rent');
  made.push(tb);
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  return { code: tb.bookingNumber, token: data!.guest_access_token as string };
}

test('guest trip photos open on the company\'s clock (the demo date in the demo)', async () => {
  expect((await db.from('company_settings').update({ guest_trip_photos_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  // On rent around the company's "today": open. In the frozen demo this trip is long past in real time.
  const now = await tripBooking(-3, 1);
  const open = await anon.rpc('get_guest_trip_photos', { p_code: now.code, p_token: now.token });
  expect(open.error, open.error?.message).toBeNull();
  expect(open.data).toMatchObject({ open: true });
  // Returned 90 days before the company's "today": closed (the window is 60 days).
  const old = await tripBooking(-95, -90);
  const closed = await anon.rpc('get_guest_trip_photos', { p_code: old.code, p_token: old.token });
  expect(closed.error, closed.error?.message).toBeNull();
  expect(closed.data).toMatchObject({ open: false });
});
