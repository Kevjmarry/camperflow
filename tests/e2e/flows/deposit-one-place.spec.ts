import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Settings audit fix 5 (2026-12-23): the deposit is set in one place, Company → Payments, also with
// guest payments switched off (bank transfer only once payments are on). Guest content and Pricing
// show it read-only with links. A van can have its own deposit (vehicles.deposit_amount, migration 161)
// on its edit page, and guest texts with {deposit} show the booked van's own amount.
// Throwaway demo booking; company settings and the van are put back. Demo companies only.

const LOCALE = 'en';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };
const COLS = 'payments_enabled, deposit_method, deposit_amount, guest_content_i18n';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let saved: Record<string, unknown> | null = null;
let tb: TestBooking | null = null;
let token = '';
let van: { id: string; deposit_amount: number | null } | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const s = await db.from('company_settings').select(COLS).eq('id', DEMO_COMPANY_ID).single();
  if (s.error) throw s.error;
  saved = s.data as Record<string, unknown>;
  tb = await createTestBooking(db);
  const b = await db.from('bookings').select('guest_access_token, vehicle_id').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  if (b.error) throw b.error;
  token = b.data.guest_access_token as string;
  const v = await db.from('vehicles').select('id, deposit_amount').eq('id', b.data.vehicle_id as string).eq('company_id', DEMO_COMPANY_ID).single();
  if (v.error) throw v.error;
  van = { id: v.data.id as string, deposit_amount: v.data.deposit_amount == null ? null : Number(v.data.deposit_amount) };
  expect((await db.from('vehicles').update({ deposit_amount: null }).eq('id', van.id).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await db.from('company_settings').update({ payments_enabled: false, deposit_method: 'none', deposit_amount: null }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  if (saved) await db.from('company_settings').update(saved).eq('id', DEMO_COMPANY_ID);
  if (van) await db.from('vehicles').update({ deposit_amount: van.deposit_amount }).eq('id', van.id).eq('company_id', DEMO_COMPANY_ID);
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

test('Company → Payments: the deposit is set there even with guest payments off', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#deposit-settings`);
  await expect(page.getByTestId('company-tab-payments')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  const box = page.getByTestId('pay-deposit');
  await expect(box).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('pay-enabled')).not.toBeChecked();
  const method = box.getByTestId('pay-deposit-method');
  test.skip(await method.isDisabled(), 'the e2e login cannot edit company settings');
  // Bank transfer needs the bank details from guest payments.
  await expect(method.locator('option')).toHaveCount(2);
  await expect(method.locator('option[value="transfer"]')).toHaveCount(0);
  await expect(box.getByTestId('pay-deposit-vans-link')).toHaveAttribute('href', `/${LOCALE}/staff/vehicles`);

  await method.selectOption('handover');
  await box.getByTestId('pay-deposit-amount').fill('650');
  await expect(page.getByTestId('company-tab-dirty-payments')).toBeVisible();
  await page.getByTestId('company-save-bar').locator('button[type="submit"]').click();
  await expect.poll(async () => {
    const { data } = await db.from('company_settings').select('payments_enabled, deposit_method, deposit_amount').eq('id', DEMO_COMPANY_ID).single();
    return data ? `${data.payments_enabled}|${data.deposit_method}|${Number(data.deposit_amount)}` : '';
  }, { timeout: 30_000 }).toBe('false|handover|650');
});

test('Guest content shows the deposit return time read-only, with a link to Payments', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/guest-content#trip`);
  const ro = page.getByTestId('deposit-return-in-payments');
  await expect(ro).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByTestId('deposit-return-days')).toHaveCount(0);
  await expect(page.getByTestId('deposit-return-working')).toHaveCount(0);
  await expect(page.getByTestId('deposit-return-payments-link')).toHaveAttribute('href', `/${LOCALE}/staff/company#deposit-settings`);
});

test('a van can have its own deposit; a wrong amount is refused', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/vehicles/${van!.id}/edit`);
  const field = page.getByTestId('vehicle-deposit-amount');
  await expect(field).toBeVisible({ timeout: 60_000 });
  await expect(field).toHaveAttribute('placeholder', '650');
  await expect(page.getByTestId('vehicle-deposit-help')).toContainText('650');
  await expect(page.getByTestId('vehicle-deposit-company-link')).toHaveAttribute('href', `/${LOCALE}/staff/company#deposit-settings`);

  await field.fill('abc');
  await page.locator('button[type="submit"]').last().click();
  await expect(page.getByText('Deposit: enter an amount from 0 to 100,000, or leave it empty.')).toBeVisible({ timeout: 15_000 });
  const still = await db.from('vehicles').select('deposit_amount').eq('id', van!.id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(still.data?.deposit_amount ?? null).toBeNull();

  await field.fill('777');
  await page.locator('button[type="submit"]').last().click();
  await expect.poll(async () => {
    const { data } = await db.from('vehicles').select('deposit_amount').eq('id', van!.id).eq('company_id', DEMO_COMPANY_ID).single();
    return data?.deposit_amount == null ? null : Number(data.deposit_amount);
  }, { timeout: 30_000 }).toBe(777);
});

test('Pricing → Deposit and kilometres counts vans with their own deposit and links to Vehicles', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  const vans = page.getByTestId('deposit-km-vans');
  await expect(vans).toBeVisible({ timeout: 60_000 });
  await expect(vans).toContainText(/own deposit/);
  await expect(vans).not.toContainText('No van');
  await expect(page.getByTestId('deposit-km-vans-link')).toHaveAttribute('href', `/${LOCALE}/staff/vehicles`);
  await expect(page.getByTestId('deposit-km-change')).toHaveAttribute('href', `/${LOCALE}/staff/company#deposit-settings`);
});

test("guest texts with {deposit} show the booked van's own amount", async ({ page }) => {
  const i18n = { ...((saved?.guest_content_i18n as Record<string, Record<string, unknown>> | null) ?? {}) };
  i18n.EN = { ...(i18n.EN ?? {}), important_before_pickup: 'E2E deposit line: {deposit}' };
  expect((await db.from('company_settings').update({ guest_content_i18n: i18n }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/guest/pickup?code=${encodeURIComponent(tb!.bookingNumber)}&token=${token}`);
  const line = page.getByText(/E2E deposit line:/);
  await expect(line).toBeVisible({ timeout: 60_000 });
  await expect(line).toContainText('777');
  await expect(line).not.toContainText('650');
});

test('with guest payments off, a deposit "by bank transfer" is saved as "at handover"', async ({ page }) => {
  // Review follow-up (2026-12-23): no IBAN or payment request reaches the guest while payments are off.
  expect((await db.from('company_settings').update({ payments_enabled: false, deposit_method: 'transfer', deposit_amount: 650 }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/company#deposit-settings`);
  const box = page.getByTestId('pay-deposit');
  await expect(box).toBeVisible({ timeout: 60_000 });
  const method = box.getByTestId('pay-deposit-method');
  test.skip(await method.isDisabled(), 'the e2e login cannot edit company settings');
  await expect(method).toHaveValue('transfer');
  await box.getByTestId('pay-deposit-amount').fill('651');
  await page.getByTestId('company-save-bar').locator('button[type="submit"]').click();
  await expect.poll(async () => {
    const { data } = await db.from('company_settings').select('deposit_method, deposit_amount').eq('id', DEMO_COMPANY_ID).single();
    return data ? `${data.deposit_method}|${Number(data.deposit_amount)}` : '';
  }, { timeout: 30_000 }).toBe('handover|651');
  await expect(method).toHaveValue('handover');
});

test('guest pickup page: a deposit amount with the method left at "none" still says it is paid at pickup', async ({ page }) => {
  const i18n = { ...((saved?.guest_content_i18n as Record<string, Record<string, unknown>> | null) ?? {}) };
  i18n.EN = { ...(i18n.EN ?? {}), before_arrival_info: '' }; // the default "Before you arrive" list
  expect((await db.from('company_settings').update({ payments_enabled: false, deposit_method: 'none', deposit_amount: 500, guest_content_i18n: i18n }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/guest/pickup?code=${encodeURIComponent(tb!.bookingNumber)}&token=${token}`);
  await expect(page.getByText('Before you arrive', { exact: false }).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('The deposit is paid at pickup.')).toBeVisible();

  // No deposit at all: no deposit line.
  expect((await db.from('company_settings').update({ deposit_amount: null }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.reload();
  await expect(page.getByText('Before you arrive', { exact: false }).first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('The deposit is paid at pickup.')).toHaveCount(0);
});
