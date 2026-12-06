import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Guest portal PR 4 (migration 122): guests choose their pickup and return time from the company's
// slots. Main guest link only; a full slot, a time that isn't a slot and changes after the deadline
// are refused; the date never changes. Staff see the slots in Company settings and "chosen by the
// guest" on the booking. Demo companies only: throwaway bookings and slots, removed afterwards.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const WRONG_TOKEN = '11111111-1111-4111-8111-111111111111';

let db: SupabaseClient;
let anon: SupabaseClient;
let a: TestBooking;
let b: TestBooking;
let tokenA: string;
let tokenB: string;
let savedHours: number | null = null;
const slotIds: string[] = [];

type Day = { date: string; time: string; locked: boolean; chosen_at: string | null; slots: { time: string; free: number }[] };
const slotsOf = async (bk: TestBooking, tk: string) =>
  (await anon.rpc('get_guest_slots', { p_code: bk.bookingNumber, p_token: tk })).data as ({ enabled: boolean; pickup: Day; return: Day } | null);
const choose = async (bk: TestBooking, tk: string, kind: 'pickup' | 'return', time: string) =>
  (await anon.rpc('guest_choose_slot', { p_code: bk.bookingNumber, p_token: tk, p_kind: kind, p_time: time })).data as { ok: boolean; error?: string };
const tokenOf = async (id: string) => {
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', id).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  return data.guest_access_token as string;
};
const isoDow = (date: string) => ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s } = await db.from('company_settings').select('slot_change_hours').eq('id', DEMO_COMPANY_ID).single();
  savedHours = (s as { slot_change_hours: number }).slot_change_hours;
  await db.from('company_settings').update({ slot_change_hours: 24 }).eq('id', DEMO_COMPANY_ID);

  a = await createTestBooking(db);
  const { data: row } = await db.from('bookings').select('pickup_at, return_at').eq('id', a.bookingId).single();
  b = await createTestBooking(db, { pickupAt: new Date(row!.pickup_at), returnAt: new Date(row!.return_at) }); // same days as A
  // No vehicle on either: slot places count per company, and the "vehicle is free" check then
  // can't trip over A and B (or other tests' bookings) sharing the demo vehicle.
  for (const bk of [a, b]) {
    expect((await db.from('bookings').update({ vehicle_id: null }).eq('id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  }
  tokenA = await tokenOf(a.bookingId);
  tokenB = await tokenOf(b.bookingId);

  // Slots on A's pickup and return weekdays (company time zone, as the database sees it). A
  // throwaway slot first makes get_guest_slots return the dates.
  const seed = await db.from('booking_slots').upsert({ company_id: DEMO_COMPANY_ID, kind: 'pickup', weekday: 1, start_time: '05:55', capacity: 1, active: true }, { onConflict: 'company_id,kind,weekday,start_time' }).select('id').single();
  expect(seed.error).toBeNull();
  slotIds.push(seed.data!.id);
  const s0 = await slotsOf(a, tokenA);
  expect(s0?.enabled).toBe(true);
  const pDow = isoDow(s0!.pickup.date), rDow = isoDow(s0!.return.date);
  for (const [kind, weekday, start_time] of [['pickup', pDow, '06:15'], ['pickup', pDow, '06:45'], ['return', rDow, '09:15']] as const) {
    const ins = await db.from('booking_slots').upsert({ company_id: DEMO_COMPANY_ID, kind, weekday, start_time, capacity: 1, active: true }, { onConflict: 'company_id,kind,weekday,start_time' }).select('id').single();
    expect(ins.error).toBeNull();
    slotIds.push(ins.data!.id);
  }
});

test.afterAll(async () => {
  if (!db) return;
  for (const bk of [a, b]) if (bk) await db.from('bookings').delete().eq('id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (slotIds.length) await db.from('booking_slots').delete().eq('company_id', DEMO_COMPANY_ID).in('id', slotIds);
  if (savedHours != null) await db.from('company_settings').update({ slot_change_hours: savedHours }).eq('id', DEMO_COMPANY_ID);
});

test('slots need the main guest link; guests can\'t read or change the slot table', async () => {
  expect(await slotsOf(a, WRONG_TOKEN)).toBeNull();
  expect((await choose(a, WRONG_TOKEN, 'pickup', '06:15')).error).toBe('not_found');
  expect((await anon.from('booking_slots').select('id').eq('company_id', DEMO_COMPANY_ID)).data ?? []).toHaveLength(0);
  expect((await anon.from('booking_slots').insert({ company_id: DEMO_COMPANY_ID, kind: 'pickup', weekday: 2, start_time: '04:00', capacity: 9 })).error).not.toBeNull();
  expect((await anon.from('company_settings').select('slot_change_hours').eq('id', DEMO_COMPANY_ID)).error).not.toBeNull();
});

test('the guest chooses a pickup time on the slots page; the booking time moves, the date stays', async ({ page }) => {
  const before = await slotsOf(a, tokenA);
  await page.context().clearCookies({ name: /^sb-/ }); // as the guest, keeping Vercel's preview pass
  await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(a.bookingNumber)}&token=${tokenA}`);
  await page.getByTestId('guest-card-slots').click({ timeout: 20_000 });
  const pickup = page.getByTestId('slots-pickup');
  await expect(pickup).toBeVisible({ timeout: 20_000 });
  await pickup.locator('[data-testid="slot"][data-time="06:45"]').click();
  await expect(page.getByTestId('slots-pickup-msg')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('slots-pickup-current')).toHaveText('06:45');

  const after = await slotsOf(a, tokenA);
  expect(after!.pickup).toMatchObject({ date: before!.pickup.date, time: '06:45' });
  expect(after!.pickup.chosen_at).not.toBeNull();
  // The slot is now full for everyone else on that day.
  expect(after!.pickup.slots.find((s) => s.time === '06:45')).toBeTruthy();
  const forB = await slotsOf(b, tokenB);
  expect(forB!.pickup.slots.find((s) => s.time === '06:45')!.free).toBe(0);
});

test('full slots, times that aren\'t slots and late changes are refused', async () => {
  expect((await choose(b, tokenB, 'pickup', '06:45')).error).toBe('full');
  expect((await choose(b, tokenB, 'pickup', '07:00')).error).toBe('no_slot');
  expect((await choose(b, tokenB, 'pickup', '25:00')).error).toBe('invalid_input');
  expect((await choose(b, tokenB, 'sideways' as 'pickup', '06:15')).error).toBe('invalid_input');

  // Return time: fine, and the return date stays.
  const before = await slotsOf(a, tokenA);
  expect(await choose(a, tokenA, 'return', '09:15')).toMatchObject({ ok: true });
  expect((await slotsOf(a, tokenA))!.return).toMatchObject({ date: before!.return.date, time: '09:15' });

  // Pickup within the deadline (24 h): locked.
  await db.from('bookings').update({ pickup_at: new Date(Date.now() + 2 * 3_600_000).toISOString() }).eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect((await choose(b, tokenB, 'pickup', '06:15')).error).toBe('locked');
  expect((await slotsOf(b, tokenB))!.pickup.locked).toBe(true);
});

test('a locked time shows "call us" on the guest page; a wrong token shows nothing', async ({ page }) => {
  await page.context().clearCookies({ name: /^sb-/ });
  await page.goto(`/${LOCALE}/guest/slots?code=${encodeURIComponent(b.bookingNumber)}&token=${tokenB}`);
  await expect(page.getByTestId('slots-pickup')).toHaveAttribute('data-locked', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('slots-pickup-locked')).toBeVisible();
  await expect(page.getByTestId('slots-pickup').getByTestId('slot')).toHaveCount(0);

  await page.goto(`/${LOCALE}/guest/slots?code=${encodeURIComponent(a.bookingNumber)}&token=${WRONG_TOKEN}`);
  await expect(page.getByTestId('guest-not-found')).toBeVisible();
});

test('staff see the slots in Company settings and "chosen by the guest" on the booking', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#guest-slots`); // opens the Rental rules tab
  const settings = page.getByTestId('slots-settings');
  await expect(settings).toHaveAttribute('data-loaded', 'true', { timeout: 20_000 });
  await expect(page.getByTestId('slots-list-pickup')).toContainText('06:45');
  await expect(page.getByTestId('slots-list-return')).toContainText('09:15');

  await page.goto(`/${LOCALE}/staff/bookings/${a.bookingId}`);
  await expect(page.getByTestId('booking-slot-note-pickup')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('booking-slot-note-return')).toBeVisible();
});
