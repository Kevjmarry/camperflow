import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Booking steps (Kevin 2026-12-28): the numbered bar at the top of the booking page, the page
// order by stage (money before checklists until ready for handover), what the guest entered in
// the online check-in, and the "Check-in sent" badge on Operations. Throwaway Alpine demo
// booking; its renter and driver rows go with it.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;
let paymentsOn = false;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data: s } = await db.from('company_settings').select('payments_enabled').eq('id', DEMO_COMPANY_ID).single();
  paymentsOn = (s as { payments_enabled?: boolean } | null)?.payments_enabled === true;
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (!db || !tb) return;
  await db.from('booking_drivers').delete().eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('booking_renters').delete().eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

async function openBooking(page: import('@playwright/test').Page) {
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const steps = page.getByTestId('booking-steps');
  await expect(steps).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  return steps;
}

test('steps bar: confirmed is ticked, the next open step is shown, every step has its text in 5 languages', async ({ page }) => {
  const steps = await openBooking(page);
  await expect(steps.getByTestId('step-confirmed')).toHaveAttribute('data-state', 'done');
  // A fresh far-future booking: nothing requested yet (payments on) or the handover is next (payments off).
  await expect(steps).toHaveAttribute('data-current', paymentsOn ? 'first' : 'handover');
  await expect(steps.getByTestId('step-detail')).toHaveAttribute('data-step', paymentsOn ? 'first' : 'handover');
  await expect(steps.getByTestId('step-next')).toBeVisible();
  for (const key of ['confirmed', 'first', 'balance', 'deposit', 'handover', 'return']) {
    await expect(steps.getByTestId(`step-${key}`)).toBeVisible();
  }
  // Clicking another step shows its detail.
  await steps.getByTestId('step-return').click();
  await expect(steps.getByTestId('step-detail')).toHaveAttribute('data-step', 'return');
  await expect(steps.getByTestId('step-text')).toHaveText('Not returned yet.');

  const fs = await import('node:fs');
  for (const l of ['en', 'sk', 'cs', 'de', 'pl']) {
    const m = JSON.parse(fs.readFileSync(`messages/${l}.json`, 'utf8'));
    for (const k of ['confirmed', 'first', 'checkin', 'balance', 'deposit', 'handover', 'return']) {
      expect(typeof m.bookingSteps[k].name, `${l}: bookingSteps.${k}.name`).toBe('string');
    }
    expect(typeof m.staff.operations.extras.checkinSent, `${l}: checkinSent`).toBe('string');
  }
});

test('page order by stage: before handover is ready, money comes before the checklists', async ({ page }) => {
  const steps = await openBooking(page);
  const ready = await steps.getAttribute('data-ready');
  expect(ready).toBe(paymentsOn ? 'false' : 'true');
  // The page re-orders right after the steps load: poll the positions.
  await expect.poll(async () => {
    const money = await page.getByTestId('booking-group-money').boundingBox();
    const lists = await page.getByTestId('booking-checklists-block').boundingBox();
    return !!money && !!lists && (paymentsOn ? money.y < lists.y : lists.y < money.y);
  }, { timeout: 10_000 }).toBe(true);
  // "Go to payments" / "Open checklists" jumps to its box.
  await steps.getByTestId('step-action').click();
  await expect(page.locator(paymentsOn ? '#booking-money' : '#booking-checklists')).toBeInViewport({ timeout: 5_000 });
});

test('online check-in: the step shows what the guest entered and jumps to the renter details', async ({ page }) => {
  const up = await db.from('booking_renters').upsert({
    booking_id: tb.bookingId, company_id: DEMO_COMPANY_ID, renter_type: 'individual', full_name: 'E2E Steps Guest',
    street: 'Hlavná 1', postal_code: '81101', city: 'Bratislava', country: 'SK', date_of_birth: '1990-04-02',
    id_document_number: 'EA123456', phone: '+421900000000', email: 'e2e-steps@example.com', submitted_at: new Date().toISOString(),
  }, { onConflict: 'booking_id' });
  expect(up.error).toBeNull();
  const dr = await db.from('booking_drivers').upsert({
    booking_id: tb.bookingId, company_id: DEMO_COMPANY_ID, position: 1, full_name: 'E2E Steps Guest', licence_number: 'SK-998877',
  }, { onConflict: 'booking_id,position' });
  expect(dr.error).toBeNull();

  const steps = await openBooking(page);
  const step = steps.getByTestId('step-checkin');
  test.skip(await step.count() === 0, 'Online check-in needs the digital_contracts add-on');
  await expect(step).toHaveAttribute('data-state', 'done');
  await step.click();
  await expect(steps.getByTestId('step-text')).toContainText('sent their check-in');
  const summary = steps.getByTestId('checkin-summary');
  await expect(summary).toContainText('E2E Steps Guest');
  await expect(summary).toContainText('Bratislava');
  await expect(summary).toContainText('EA123456');
  await expect(steps.getByTestId('checkin-summary-drivers')).toContainText('SK-998877');
  await steps.getByTestId('step-action').click();
  await expect(page.getByTestId('renter-details')).toBeInViewport({ timeout: 5_000 });
  await expect(page.getByTestId('renter-status')).toHaveAttribute('data-status', 'submitted');
});

test('Extras & packages is closed while payments are still being taken, and opens on a tap', async ({ page }) => {
  const steps = await openBooking(page);
  const card = page.getByTestId('booking-extras');
  await expect(card).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  const ready = await steps.getAttribute('data-ready');
  await expect(card).toHaveAttribute('data-open', ready === 'true' ? 'true' : 'false');
  if (ready !== 'true') {
    await expect(card.getByTestId('bx-count')).toBeVisible();
    await expect(card.getByTestId('bx-total')).toBeVisible();
    await expect(card.getByTestId('bx-edit')).toHaveCount(0);
  }
  await card.getByTestId('bx-toggle').click();
  await expect(card).toHaveAttribute('data-open', ready === 'true' ? 'false' : 'true');
  await card.getByTestId('bx-toggle').click();
  await expect(card).toHaveAttribute('data-open', ready === 'true' ? 'true' : 'false');
});

test('Operations: an upcoming pickup with a sent, unverified check-in shows "Check-in sent"', async ({ page }) => {
  // Operations shows only the next 3 pickups; the test booking is years ahead, so check the data
  // Operations is built from, and the badge on the page when the booking is one of those shown.
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect.poll(async () => {
    const res = await page.request.get('/api/staff/ops-snapshot');
    if (!res.ok()) return `status ${res.status()}`;
    const body = await res.json() as { upcomingPickups?: { id: string; checkinSent?: boolean }[] };
    return (body.upcomingPickups ?? []).find((p) => p.id === tb.bookingId)?.checkinSent ?? 'not listed';
  }, { timeout: 30_000 }).toBe(true);
  const card = page.locator('#ops-section-next-up').getByText(tb.bookingNumber);
  if (await card.count()) await expect(page.locator('#ops-section-next-up').getByTestId('ops-checkin-sent').first()).toBeVisible();
});

test('sections follow the stage: payments first while money is open, renter/contract/checklists at handover', async ({ page }) => {
  const steps = await openBooking(page);
  await expect(steps).toHaveAttribute('data-stage', /money|handover|return/);
  const stage = await steps.getAttribute('data-stage');
  const y = async (sel: string) => (await page.locator(sel).first().boundingBox())?.y ?? -1;
  const inOrder = async (sels: string[]) => {
    const ys = await Promise.all(sels.map(y));
    return ys.every((v) => v >= 0) && ys.every((v, i) => i === 0 || ys[i - 1] <= v);
  };
  if (stage === 'money') {
    await expect.poll(() => inOrder(['#booking-money', '#booking-renter', '#booking-contract', '#booking-checklists']), { timeout: 10_000 }).toBe(true);
    // Payments come first inside Money, above extras and the price.
    await expect.poll(() => inOrder(['[data-testid="booking-payments-slot"]', '[data-testid="booking-extras"]']), { timeout: 10_000 }).toBe(true);
  } else if (stage === 'handover') {
    await expect.poll(() => inOrder(['#booking-renter', '#booking-contract', '#booking-checklists', '#booking-money']), { timeout: 10_000 }).toBe(true);
  } else {
    await expect.poll(() => inOrder(['#booking-checklists', '#booking-money', '#booking-renter']), { timeout: 10_000 }).toBe(true);
  }
});
