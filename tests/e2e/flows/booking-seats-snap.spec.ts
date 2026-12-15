import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Booking edit page: the guest limit is the vehicle's seats (not guessed from its name; no limit
// when seats is empty), and a pickup moved onto the day another booking returns is saved at that
// return time. Throwaway E2E- bookings in the demo company, deleted after.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const DAY = 86_400_000;

let db: SupabaseClient;
const made: TestBooking[] = [];

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test.afterAll(async () => {
  for (const b of made) await db.from('bookings').delete().eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

async function row(id: string) {
  const { data, error } = await db.from('bookings').select('vehicle_id, pickup_at, return_at, staff_metadata')
    .eq('id', id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  return data as { vehicle_id: string | null; pickup_at: string; return_at: string; staff_metadata: Record<string, unknown> | null };
}

async function openEdit(page: Page, id: string) {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/bookings/${id}`);
  await expect(page.getByTestId('booking-actions')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('booking-action-edit').click();
  await expect(page.locator('#pickup_at')).toBeVisible();
}

test('the guest limit is the vehicle seats, not a guess from its name', async ({ page }) => {
  const tb = await createTestBooking(db);
  made.push(tb);
  const { vehicle_id } = await row(tb.bookingId);
  test.skip(!vehicle_id, 'no free demo vehicle');
  const { data: veh } = await db.from('vehicles').select('seats').eq('id', vehicle_id!).eq('company_id', DEMO_COMPANY_ID).single();
  const seats = (veh?.seats ?? null) as number | null;

  await openEdit(page, tb.bookingId);
  const guests = page.getByTestId('booking-guest-count');
  const save = page.getByRole('button', { name: 'Save changes' });

  if (seats == null) {
    await expect(page.getByTestId('booking-guest-max')).toHaveCount(0);
    await guests.fill('6');
    await expect(page.getByTestId('booking-guest-over')).toHaveCount(0);
    await save.click();
    await expect.poll(async () => (await row(tb.bookingId)).staff_metadata?.guest_count, { timeout: 20_000 }).toBe(6);
  } else {
    await expect(page.getByTestId('booking-guest-max')).toContainText(`Maximum ${seats}`);
    await guests.fill(String(seats + 1));
    await expect(page.getByTestId('booking-guest-over')).toContainText(`max ${seats}`);
    await expect(save).toBeDisabled();
    await guests.fill(String(seats));
    await expect(page.getByTestId('booking-guest-over')).toHaveCount(0);
    await save.click();
    await expect.poll(async () => (await row(tb.bookingId)).staff_metadata?.guest_count, { timeout: 20_000 }).toBe(seats);
  }
});

test('a pickup moved onto the day the van comes back is saved at the return time', async ({ page }) => {
  const a = await createTestBooking(db);
  made.push(a);
  const aRow = await row(a.bookingId);
  test.skip(!aRow.vehicle_id, 'no free demo vehicle');

  // The booking before: same van, back at 12:00 UTC two days before A's pickup.
  const p = new Date(aRow.pickup_at).getTime();
  const backDay = new Date(p - 2 * DAY);
  const bReturn = new Date(Date.UTC(backDay.getUTCFullYear(), backDay.getUTCMonth(), backDay.getUTCDate(), 12));
  const b = await createTestBooking(db, { pickupAt: new Date(bReturn.getTime() - 2 * DAY), returnAt: bReturn });
  made.push(b);
  const { error: moveErr } = await db.from('bookings').update({ vehicle_id: aRow.vehicle_id })
    .eq('id', b.bookingId).eq('company_id', DEMO_COMPANY_ID);
  test.skip(!!moveErr, `the van is not free before the booking: ${moveErr?.message ?? ''}`);

  await openEdit(page, a.bookingId);
  // Local (browser) date of B's return, and its time as the datetime field shows it.
  const { day, local } = await page.evaluate((iso) => {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, '0');
    const dayStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return { day: dayStr, local: `${dayStr}T${pad(d.getHours())}:${pad(d.getMinutes())}` };
  }, bReturn.toISOString());

  await page.locator('#pickup_at').fill(`${day}T08:00`);
  await expect(page.locator('#pickup_at')).toHaveValue(local, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => new Date((await row(a.bookingId)).pickup_at).getTime(), { timeout: 20_000 })
    .toBe(bReturn.getTime());
});
