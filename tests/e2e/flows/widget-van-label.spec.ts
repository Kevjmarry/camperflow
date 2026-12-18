import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Epic staging check (2026-12-18): the widget's van drop-down showed "Fiat Ducato 250 –" because
// the option was "name – registration" and Epic's vans have no registration. Guests now see the
// van's name only, in both the request form and the enquiry form. Demo company only: one van's
// registration is blanked for the test and the widget settings are put back afterwards.

const LOCALE = 'en';
let db: SupabaseClient;
let original: Record<string, unknown> | null = null;
let blanked: { id: string; registration: string | null } | null = null;
let names = new Map<string, string>();

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data, error } = await db.from('company_settings').select('widget_public_enabled, booking_requests_enabled, widget_request_email')
    .eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = data as Record<string, unknown>;
  const { data: vans, error: vErr } = await db.from('vehicles').select('id, name, registration').eq('company_id', DEMO_COMPANY_ID);
  expect(vErr).toBeNull();
  names = new Map((vans ?? []).map((v) => [v.id as string, v.name as string]));
});

test.afterAll(async () => {
  if (blanked) await db.from('vehicles').update({ registration: blanked.registration }).eq('id', blanked.id).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

// Every option of the van drop-down is exactly the van's name: no plate, no dangling dash.
async function expectNameOnlyOptions(page: import('@playwright/test').Page) {
  const select = page.locator('#wf-vehicle');
  test.skip((await select.count()) === 0, 'the demo widget shows one van, so there is no drop-down');
  const options = await select.locator('option').evaluateAll((els) =>
    els.map((o) => ({ value: (o as HTMLOptionElement).value, text: (o.textContent ?? '').trim() })));
  const vans = options.filter((o) => o.value);
  expect(vans.length).toBeGreaterThan(1);
  for (const o of vans) {
    expect(o.text).not.toMatch(/[–-]\s*$/);
    expect(o.text).toBe(names.get(o.value));
  }
  return vans;
}

test('request form: vans are listed by name only, also without a registration', async ({ page }) => {
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: 'delivered@resend.dev' })
    .eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const vans = await expectNameOnlyOptions(page);

  // A van without a registration (Epic's case) still shows its plain name.
  const first = vans[0];
  const { data: v } = await db.from('vehicles').select('registration').eq('id', first.value).eq('company_id', DEMO_COMPANY_ID).single();
  blanked = { id: first.value, registration: (v as { registration: string | null }).registration };
  expect((await db.from('vehicles').update({ registration: '' }).eq('id', first.value).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.reload();
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  await expectNameOnlyOptions(page);
  await expect(page.locator('#wf-vehicle option', { hasText: '–' })).toHaveCount(0);
});

test('enquiry form: vans are listed by name only', async ({ page }) => {
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: false })
    .eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request availability / Enquire' }).first().click();
  await expect(page.locator('#wf-vehicle')).toBeVisible({ timeout: 60_000 });
  await expectNameOnlyOptions(page);
  await expect(page.locator('#wf-vehicle option', { hasText: '–' })).toHaveCount(0);
});
