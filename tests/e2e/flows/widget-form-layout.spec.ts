import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Widget request form layout (Kevin 2026-12-13): three numbered steps (trip, extras, details) on
// one page; on wide screens two columns with the price summary and send button kept in view;
// phone and message folded away. Demo company only; widget settings put back afterwards.

const LOCALE = 'en';
const DAY = 86_400_000;
let db: SupabaseClient;
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data, error } = await db.from('company_settings').select('widget_public_enabled, booking_requests_enabled, widget_request_email')
    .eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data as Record<string, unknown>;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: 'delivered@resend.dev' })
    .eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('numbered steps, folded contact fields and the summary column', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  const form = page.getByTestId('request-form');
  await expect(form).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('wf-steps')).toBeVisible();
  await expect(page.getByTestId('wf-step-trip')).toHaveAttribute('data-done', 'false');
  await expect(page.getByTestId('wf-step-details')).toBeVisible();

  // Phone is always shown (216, required); the message is folded away until asked for.
  await expect(page.locator('#wf-phone')).toBeVisible();
  await expect(page.locator('#wf-message')).toHaveCount(0);
  await page.getByTestId('wf-add-contact').click();
  await expect(page.locator('#wf-message')).toBeVisible();

  // Filling the trip ticks step 1.
  const ymd = (ms: number) => new Date(ms).toLocaleDateString('en-CA');
  const vehicle = page.locator('#wf-vehicle');
  if (await vehicle.count()) await vehicle.selectOption({ index: 1 });
  await page.locator('#wf-pickup').fill(ymd(Date.now() + 200 * DAY));
  await page.locator('#wf-return').fill(ymd(Date.now() + 204 * DAY));
  await page.getByTestId('request-adults').fill('2');
  await expect(page.getByTestId('wf-step-trip')).toHaveAttribute('data-done', 'true');

  // Kevin 2026-12-24: one column on every screen; the summary and the send button come after the
  // steps, and on wide screens the form uses the width. Kevin 2026-12-26: the whole width, like the calendar.
  const main = await page.getByTestId('wf-section-trip').boundingBox();
  const summary = await page.getByTestId('wf-summary').boundingBox();
  expect(main && summary).toBeTruthy();
  expect(summary!.y).toBeGreaterThan(main!.y + main!.height - 1);
  const formBox = await page.getByTestId('request-form').boundingBox();
  const vw = page.viewportSize()?.width ?? 0;
  if (vw >= 1000) expect(formBox!.width).toBeGreaterThan(700);
  const parentBox = await page.getByTestId('request-form').locator('xpath=..').boundingBox();
  expect(formBox!.width).toBeGreaterThanOrEqual(parentBox!.width - 1);
  await expect(page.getByTestId('wf-summary').getByTestId('request-submit')).toBeVisible();
  await expect(page.getByTestId('request-submit-end')).toHaveCount(0);
});
