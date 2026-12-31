import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Onboarding call checklist (support access PR 2, migration 233): one page with everything a
// company needs; one-tap answers save straight to the setting; "Asked, waiting for the customer"
// and a note per line are kept in company_settings.onboarding_call. Everything changed here is put
// back after. Demo company only (demo-guard).

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
let db: SupabaseClient;
let manager = false;
let saved: { pickup_time: string | null; onboarding_call: unknown } | null = null;

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in a demo company
  db = staff.client;
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', staff.userId).eq('company_id', DEMO_COMPANY_ID).single();
  manager = me?.role === 'admin' || me?.can_manage === true;
  const { data } = await db.from('company_settings').select('pickup_time, onboarding_call').eq('id', DEMO_COMPANY_ID).single();
  saved = data as typeof saved;
});

test.afterAll(async () => {
  if (saved && manager) {
    await db.from('company_settings').update({ pickup_time: saved.pickup_time, onboarding_call: saved.onboarding_call ?? {} }).eq('id', DEMO_COMPANY_ID);
  }
});

test.beforeEach(async ({ page }) => {
  test.skip(!manager, 'managers and admins only');
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('checklist: every line with Done / Missing, linked from the setup guide', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/setup`);
  await page.getByTestId('guide-call-link').click();
  await expect(page.getByTestId('call-checklist')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('call-line')).toHaveCount(19);
  const done = await page.locator('[data-testid="call-line"][data-state="done"]').count();
  await expect(page.getByTestId('call-progress')).toHaveText(`${done} of 19 done`);
  // Nothing runs off a phone screen.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('one-tap answer: pickup time saves straight to the company setting', async ({ page }) => {
  const current = (saved?.pickup_time ?? '').slice(0, 5);
  const pick = current === '14:00' ? '16:00' : '14:00';
  await page.goto(`/${LOCALE}/staff/setup/call`);
  const row = page.locator('[data-testid="call-line"][data-key="pickupTime"]');
  await row.locator(`[data-testid="call-answer-pickupTime"][data-value="${pick}"]`).click();
  await expect(row.locator(`[data-testid="call-answer-pickupTime"][data-value="${pick}"]`)).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
  await expect(row).toHaveAttribute('data-state', 'done');
  const { data } = await db.from('company_settings').select('pickup_time').eq('id', DEMO_COMPANY_ID).single();
  expect(String(data?.pickup_time ?? '').slice(0, 5)).toBe(pick);
});

test('asked + note: kept on the line after a reload', async ({ page }) => {
  // A line that's never done in a fresh company is enough: clear the pickup time so it's missing.
  await db.from('company_settings').update({ pickup_time: null }).eq('id', DEMO_COMPANY_ID);
  await page.goto(`/${LOCALE}/staff/setup/call`);
  const row = page.locator('[data-testid="call-line"][data-key="pickupTime"]');
  await expect(row).toHaveAttribute('data-state', 'missing', { timeout: 60_000 });
  await row.getByTestId('call-asked').check();
  await expect(row).toHaveAttribute('data-state', 'asked', { timeout: 30_000 });
  await row.getByTestId('call-note').fill('E2E asks the owner on Friday');
  await row.getByTestId('call-note').blur();
  await expect.poll(async () => {
    const { data } = await db.from('company_settings').select('onboarding_call').eq('id', DEMO_COMPANY_ID).single();
    return (data?.onboarding_call as Record<string, { note?: string }> | null)?.pickupTime?.note ?? '';
  }, { timeout: 30_000 }).toBe('E2E asks the owner on Friday');

  await page.reload();
  const again = page.locator('[data-testid="call-line"][data-key="pickupTime"]');
  await expect(again).toHaveAttribute('data-state', 'asked', { timeout: 60_000 });
  await expect(again.getByTestId('call-note')).toHaveValue('E2E asks the owner on Friday');
});

test('bank account: a wrong IBAN is refused and nothing is saved', async ({ page }) => {
  const { data: before } = await db.from('company_settings').select('payment_iban').eq('id', DEMO_COMPANY_ID).single();
  await page.goto(`/${LOCALE}/staff/setup/call`);
  await expect(page.getByTestId('call-checklist')).toBeVisible({ timeout: 60_000 });
  // Typed before the page is ready, the text is dropped and Save stays off: type again until it's on.
  // Key by key (WebKit's fill can set the value without React seeing a change).
  await expect(async () => {
    const box = page.getByTestId('call-iban');
    await box.fill('');
    await box.pressSequentially('SK00 1234');
    await expect(page.getByTestId('call-iban-save')).toBeEnabled({ timeout: 3_000 });
  }).toPass({ timeout: 90_000 });
  await page.getByTestId('call-iban-save').click();
  await expect(page.getByRole('alert').filter({ hasText: 'IBAN' })).toBeVisible(); // not Next's empty route announcer
  const { data: after } = await db.from('company_settings').select('payment_iban').eq('id', DEMO_COMPANY_ID).single();
  expect(after?.payment_iban ?? null).toBe(before?.payment_iban ?? null);
});
