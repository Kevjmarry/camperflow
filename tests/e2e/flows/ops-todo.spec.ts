import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Operations "To do" (Kevin 2026-12-29): one list of what is waiting on staff across all bookings.
// A throwaway Alpine demo booking gets a sent, unchecked online check-in: it shows on the list,
// and the line opens the booking at the renter details. Its renter row goes with it.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (!db || !tb) return;
  await db.from('booking_renters').delete().eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('To do texts exist in 5 languages', async () => {
  const fs = await import('node:fs');
  for (const l of ['en', 'sk', 'cs', 'de', 'pl']) {
    const m = JSON.parse(fs.readFileSync(`messages/${l}.json`, 'utf8'));
    const todo = m.staff.operations.todo;
    for (const k of ['title', 'empty', 'pickupToday', 'pickupTomorrow', 'pickupIn', 'daysLate']) {
      expect(typeof todo[k], `${l}: todo.${k}`).toBe('string');
    }
    for (const k of ['late', 'contract', 'requests', 'balance_held', 'first', 'balance', 'deposit', 'checkin', 'invoice', 'refund']) {
      expect(typeof todo.kind[k], `${l}: todo.kind.${k}`).toBe('string');
    }
    expect(typeof m.staff.operations.arrange.tiles.todo, `${l}: arrange.tiles.todo`).toBe('string');
  }
});

test('a sent, unchecked check-in is on the To do list and opens the renter details', async ({ page }) => {
  const up = await db.from('booking_renters').upsert({
    booking_id: tb.bookingId, company_id: DEMO_COMPANY_ID, renter_type: 'individual', full_name: 'E2E Todo Guest',
    street: 'Hlavná 1', postal_code: '81101', city: 'Bratislava', country: 'SK', date_of_birth: '1990-04-02',
    id_document_number: 'EA123456', phone: '+421900000000', email: 'e2e-todo@example.com', submitted_at: new Date().toISOString(),
  }, { onConflict: 'booking_id' });
  expect(up.error).toBeNull();

  await page.goto(`/${LOCALE}/staff/operations`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const todo = page.getByTestId('ops-todo');
  await expect(todo).toBeVisible({ timeout: 30_000 });
  await expect(todo.getByRole('heading', { name: /^To do/ })).toBeVisible();
  const line = todo.locator(`[data-testid="ops-todo-checkin"][data-booking="${tb.bookingId}"]`);
  await expect(line).toBeVisible();
  await expect(line).toContainText('Check the online check-in');
  await expect(line).toContainText(tb.bookingNumber);
  await expect(line).toHaveAttribute('href', `/${LOCALE}/staff/bookings/${tb.bookingId}#booking-renter`);

  // Urgent lines (late payments, unsigned contracts) come before the rest.
  const kinds = await todo.locator('[data-testid^="ops-todo-"]').evaluateAll((els) =>
    els.map((e) => e.getAttribute('data-testid')!.replace('ops-todo-', '')).filter((k) => k !== 'empty'));
  const order = ['late', 'contract', 'requests', 'balance_held', 'first', 'balance', 'deposit', 'checkin', 'invoice', 'deposit_back', 'refund', 'guest_reports', 'problems', 'time_off'];
  // Staff step plans (2027-01-01): the count lines open their own page.
  for (const [kind, path] of [['guest_reports', 'requests'], ['problems', 'problems'], ['time_off', 'team']] as const) {
    for (const l of await todo.getByTestId(`ops-todo-${kind}`).all()) await expect(l).toHaveAttribute('href', `/${LOCALE}/staff/${path}`);
  }
  const ranks = kinds.map((k) => order.indexOf(k));
  expect(ranks.every((r) => r >= 0)).toBe(true);
  expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);

  await line.click();
  await expect(page).toHaveURL(new RegExp(`/staff/bookings/${tb.bookingId}#booking-renter$`), { timeout: 30_000 });
  await expect(page.locator('#booking-renter')).toBeInViewport({ timeout: 15_000 });
});

test('Arrange tiles lists To do', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  await expect(page.getByTestId('ops-todo')).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    const btn = page.getByTestId('ops-arrange');
    if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
    await expect(page.getByTestId('ops-arrange-row-ops-section-todo')).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByTestId('ops-arrange-row-ops-section-todo')).toContainText('To do');
});
