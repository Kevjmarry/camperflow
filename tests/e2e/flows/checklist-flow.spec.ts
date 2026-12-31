import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, prepareReturnForCompletion, type TestBooking } from '../fixtures/checklist-data';

// Handover and return flow (usability plan PR 3, Kevin 2026-12-31): the sticky "N left · Finish"
// bar that jumps to the next missing item, "Problem?" in place of note + flag, Express handover in
// "More options", a finished section folding to one green line, the deposit ticked from a paid
// deposit payment (and staff can untick it), the three deposit buttons on the return, "Contract
// closed" set by itself, and the done screen with "Start cleaning". Makes its own booking in the
// demo company and deletes it afterwards. Runs on phone and desktop.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

async function openChecklist(page: Page, id: string) {
  // The install banner sits over the bottom finish bar until it is dismissed (once per device).
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } });
  await page.goto(`/${LOCALE}/staff/checklists/${id}`);
  await expect(page.getByTestId('checklist-finish-bar')).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
}

async function instance(id: string) {
  const { data, error } = await db.from('checklist_instances')
    .select('status, office_deposit_collected, return_contract_closed, return_deposit_status')
    .eq('id', id).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  return data as { status: string; office_deposit_collected: boolean | null; return_contract_closed: boolean | null; return_deposit_status: string | null };
}

test('handover: the sticky bar counts what is left and jumps to the next missing item', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const bar = page.getByTestId('checklist-finish-bar');
  const left = Number(await bar.getAttribute('data-left'));
  expect(left).toBeGreaterThan(0);
  await expect(page.getByTestId('checklist-left-jump')).toContainText(`${left} left`);
  await expect(page.getByTestId('handover-complete-button')).toHaveText('Finish handover');

  // The bar sits at the bottom of the screen and the page keeps room below the content for it.
  const box = await bar.boundingBox();
  const vh = page.viewportSize()!.height;
  expect(box && box.y + box.height <= vh + 1 && box.y > vh / 2, `bar box ${JSON.stringify(box)}`).toBe(true);

  await page.getByTestId('checklist-left-jump').click();
  const marked = page.locator('[data-cf-missing="true"]');
  await expect(marked).toHaveCount(1);
  await expect(marked).toBeInViewport();
});

test('handover: Express handover sits in "More options"', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const menu = page.getByTestId('handover-more-menu');
  await expect(page.getByTestId('handover-more-toggle')).toBeVisible();
  await expect(menu).not.toHaveAttribute('open', '');
  await expect(page.getByTestId('express-handover')).toBeHidden();
  await page.getByTestId('handover-more-toggle').click();
  await expect(page.getByTestId('express-handover')).toBeVisible();
});

test('handover: note and flag open from one "Problem?" button', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  // Pin the row by its own id: once "Problem?" is tapped it no longer matches a "has Problem?" filter.
  const first = page.locator('[data-testid^="checklist-item-"]').filter({ has: page.getByTestId('item-problem-toggle') }).first();
  await expect(first).toBeVisible();
  const row = page.getByTestId((await first.getAttribute('data-testid'))!);
  await expect(row.getByTestId('item-notes-toggle')).toHaveCount(0);
  await expect(row.getByTestId('item-flag-open')).toHaveCount(0);
  await row.getByTestId('item-problem-toggle').click();
  await expect(row.getByTestId('item-notes-toggle')).toBeVisible();
  await expect(row.getByTestId('item-flag-open')).toBeVisible();
});

test('handover: "Complete section" folds the section to one green line; a tap opens it again', async ({ page }) => {
  await openChecklist(page, tb.handoverId);
  const section = page.locator('[data-testid="checklist-section"]').filter({ has: page.getByTestId('section-complete') }).first();
  const name = (await section.getAttribute('data-section'))!;
  const target = page.locator(`[data-testid="checklist-section"][data-section="${name}"]`);
  await target.getByTestId('section-complete').click();
  await page.getByTestId('confirm-ok').click();
  await expect(target).toHaveAttribute('data-collapsed', 'true', { timeout: 15_000 });
  await expect(target.getByTestId('checklist-section-name')).toHaveText(`✓ ${name}`);
  await expect(target.locator('[data-testid^="checklist-item-"]')).toHaveCount(0);
  await target.getByTestId('section-toggle').click();
  await expect(target).toHaveAttribute('data-collapsed', 'false');
  await expect(target.locator('[data-testid^="checklist-item-"]').first()).toBeVisible();
});

test('handover: a paid deposit ticks "Deposit collected" with a note; staff can untick it', async ({ page }) => {
  // A deposit request, marked received in full (the same calls staff use on the booking page).
  const req = await db.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: 'deposit', p_amount: 100, p_due_date: null });
  expect(req.error).toBeNull();
  const paid = await db.rpc('update_payment', { p_payment_id: (req.data as { id: string }).id, p_action: 'received', p_amount: 100 });
  expect(paid.error).toBeNull();

  await openChecklist(page, tb.handoverId);
  const field = page.getByTestId('office-field-office_deposit_collected');
  await expect(field).toHaveAttribute('data-checked', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('office-auto-office_deposit_collected')).toHaveText('Ticked from payments');
  await expect.poll(async () => (await instance(tb.handoverId)).office_deposit_collected, { timeout: 20_000 }).toBe(true);

  // Unticking sticks: the page does not tick it again on the next visit.
  await field.click();
  await expect(field).toHaveAttribute('data-checked', 'false');
  await expect.poll(async () => (await instance(tb.handoverId)).office_deposit_collected, { timeout: 20_000 }).toBe(false);
  await page.reload();
  await expect(page.getByTestId('checklist-finish-bar')).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(3_000);
  await expect(page.getByTestId('office-field-office_deposit_collected')).toHaveAttribute('data-checked', 'false');
  expect((await instance(tb.handoverId)).office_deposit_collected).toBe(false);
});

test('return: three deposit buttons, "Finish return", Contract closed set by itself, then the done screen', async ({ page }) => {
  await prepareReturnForCompletion(db, tb);
  // Leave the deposit choice and "contract closed" open: the first is staff's to make, the second is automatic.
  const r = await db.from('checklist_instances').update({ return_contract_closed: false, return_deposit_status: null })
    .eq('id', tb.returnId).eq('company_id', DEMO_COMPANY_ID);
  expect(r.error).toBeNull();

  await openChecklist(page, tb.returnId);
  await expect(page.getByTestId('return-complete-button')).toHaveText('Finish return');
  await expect(page.getByTestId('checklist-finish-bar')).toHaveAttribute('data-left', '1');

  await expect(page.getByTestId('return-deposit-returned')).toHaveText(/Give back now/);
  await expect(page.getByTestId('return-deposit-pending_admin_return')).toHaveText(/Office will send it/);
  await page.getByTestId('return-deposit-held_damage').click();
  await expect(page.getByTestId('return-deposit-held_damage')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('return-deposit-keep-note')).toBeVisible();
  await expect(page.getByTestId('return-deposit-keep-link')).toHaveAttribute('href', new RegExp(`/staff/bookings/${tb.bookingId}#booking-payments`));
  await page.getByTestId('return-deposit-returned').click();
  await expect(page.getByTestId('return-deposit-returned')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('checklist-finish-bar')).toHaveAttribute('data-left', '0');

  await page.getByTestId('return-complete-button').click();
  await expect(page.getByTestId('return-done')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('return-done')).toContainText('Return finished');
  await expect(page.getByTestId('return-done-cleaning')).toHaveAttribute('href', /\/staff\/(checklists|vehicles)\//);
  await expect(page.getByTestId('return-done-booking')).toHaveAttribute('href', new RegExp(`/staff/bookings/${tb.bookingId}$`));

  await expect.poll(async () => (await instance(tb.returnId)).status, { timeout: 30_000 }).toBe('completed');
  const done = await instance(tb.returnId);
  expect(done.return_contract_closed).toBe(true);
  expect(done.return_deposit_status).toBe('returned');
});

test('Condition page: "To do now" first, the vans fold under "All vans"', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/checklists`);
  await expect(page.getByTestId('condition-todo-now')).toBeVisible({ timeout: 60_000 });
  const all = page.getByTestId('condition-all-vans');
  await expect(all).toBeAttached();
  const nothingNow = await page.getByTestId('condition-todo-now-empty').count();
  if (!nothingNow) {
    await expect(all).not.toHaveAttribute('open', '');
    await page.getByTestId('condition-all-vans-toggle').click();
  }
  await expect(all).toHaveAttribute('open', '');
  await expect(all.locator('[data-testid^="condition-vehicle-"]').first()).toBeVisible();
});

test('Vehicles: a van waiting for cleaning links straight to its cleaning checklist', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/vehicles`);
  await expect(page.locator('[data-testid^="vehicle-row-"]').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  const links = page.locator('[data-testid^="vehicle-needs-cleaning-"]');
  test.skip((await links.count()) === 0, 'no van in this demo company is waiting for cleaning right now');
  await expect(links.first()).toHaveText('Needs cleaning · Start');
  await expect(links.first()).toHaveAttribute('href', /\/staff\/checklists\/[0-9a-f-]{36}$/);
});
