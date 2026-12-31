import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { openBookingActions } from '../fixtures/booking-page';

// Booking page layout (density audit): quick actions at the top, checklists first, and the guest
// link, the edit fields, the reminders and an empty renter form folded until opened. Editing still
// saves. Demo companies only; the throwaway booking is deleted afterwards.

const LOCALE = 'en';

let db: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}`);
  await expect(page.getByTestId('booking-actions')).toBeVisible({ timeout: 60_000 });
});

test('checklists come first; guest link, edit fields and reminders are folded', async ({ page }) => {
  // Kevin 2026-12-29: the sections follow the stage. Checklists lead only at the return; before
  // that the contract comes first (handover: renter, contract, checklists; money: contract, checklists).
  const steps = page.getByTestId('booking-steps');
  await expect(steps).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  const stage = await steps.getAttribute('data-stage');
  // The sections take their stage order a moment after the steps bar loads: wait for it.
  await expect.poll(async () => {
    const checklists = await page.locator('#booking-checklists').boundingBox();
    const contract = await page.locator('#booking-contract').boundingBox();
    if (!checklists || !contract) return false;
    return stage === 'return' ? checklists.y < contract.y : contract.y < checklists.y;
  }, { message: stage === 'return' ? 'return: checklists above the contract' : `${stage}: contract above the checklists`, timeout: 10_000 }).toBe(true);

  await expect(page.getByRole('button', { name: 'Copy link' })).toHaveCount(0);
  await expect(page.locator('#customer_name')).toHaveCount(0);
  await expect(page.getByText(/Remind me to send the pre-arrival WhatsApp/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);

  // Usability PR 4: Share lives in the More menu.
  await openBookingActions(page);
  await page.getByTestId('booking-action-share').click();
  await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible();

  await page.getByTestId('booking-more-toggle').click();
  await expect(page.locator('#reminders')).toBeVisible();
});

test('an empty renter form is a short summary until "Fill in"', async ({ page }) => {
  const box = page.getByTestId('renter-details');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('renter-id_document_number')).toHaveCount(0);
  await page.getByTestId('renter-open').click();
  await expect(page.getByTestId('renter-id_document_number')).toBeVisible();
});

test('"Edit booking" opens the fields and saving still works', async ({ page }) => {
  await page.getByTestId('booking-action-edit').click();
  await expect(page.locator('#customer_name')).toBeVisible();
  const notes = `E2E layout note ${Date.now()}`;
  await page.locator('#notes').fill(notes);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(async () => (await db.from('bookings').select('notes').eq('id', tb!.bookingId).single()).data?.notes, { timeout: 20_000 })
    .toBe(notes);
});

test('a link from an Operations reminder (#reminders) opens the reminders', async ({ page }) => {
  await page.goto('about:blank'); // a hash-only change would not reload the page
  await page.goto(`/${LOCALE}/staff/bookings/${tb!.bookingId}#reminders`);
  await expect(page.locator('#reminders')).toBeVisible({ timeout: 60_000 });
});

// Kevin #3: clear quick actions. ↓ jumps to a section, ▾ opens a panel that stays pressed.
// Usability PR 4: the jumps and Share sit in the More menu; Edit stays on the summary.
test('jump buttons scroll to their section; Share opens right under the buttons and stays pressed', async ({ page }) => {
  // The steps bar puts the sections in stage order once it has loaded; jump after that.
  await expect(page.getByTestId('booking-steps')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await openBookingActions(page);
  await page.getByTestId('booking-action-contract').click();
  await expect(page.locator('#booking-contract')).toBeInViewport({ timeout: 10_000 });

  await openBookingActions(page);
  const share = page.getByTestId('booking-action-share');
  await expect(share).toHaveAttribute('aria-pressed', 'false');
  await share.click();
  await expect(share).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#booking-share')).toBeInViewport({ timeout: 10_000 });
  const shareBox = await page.locator('#booking-share').boundingBox();
  const checklistsBox = await page.locator('#booking-checklists').boundingBox();
  expect(shareBox && checklistsBox && shareBox.y < checklistsBox.y, 'guest link panel above the checklists').toBe(true);
  await share.click();
  await expect(share).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#booking-share')).toHaveCount(0);

  const edit = page.getByTestId('booking-action-edit');
  await edit.click();
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#customer_name')).toBeVisible();
  await edit.click();
  await expect(page.locator('#customer_name')).toHaveCount(0);
});

// Kevin #4: renter & drivers sit with the customer; "Extra driver" shows the drivers on the form.
test('renter & drivers explain themselves and the extra-driver field links to them', async ({ page }) => {
  await expect(page.getByTestId('renter-helper')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('booking-steps')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  // Sections follow the stage (Kevin 2026-12-29): the check-in (renter) comes before the contract at
  // every stage: money (renter, contract, checklists), handover (renter first: check the ID), return.
  await expect.poll(async () => {
    const renter = await page.locator('#booking-renter').boundingBox();
    const contract = await page.locator('#booking-contract').boundingBox();
    return !!renter && !!contract && renter.y < contract.y;
  }, { message: 'renter section above the contract', timeout: 10_000 }).toBe(true);

  await page.getByTestId('booking-action-edit').click();
  const hint = page.getByTestId('trip-drivers-hint');
  await expect(hint).toBeVisible({ timeout: 30_000 });
  await expect(hint).toHaveAttribute('data-count', '0');
  await page.getByTestId('trip-drivers-edit').click();
  await expect(page.getByTestId('renter-details')).toBeInViewport({ timeout: 10_000 });
});
