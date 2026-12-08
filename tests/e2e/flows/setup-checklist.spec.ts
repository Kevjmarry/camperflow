import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// "Getting started" card on Operations. Read-only: the expected ticks are worked out from the
// demo company's own data, nothing is changed. Alpine demo companies only.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let expected: Record<string, boolean> = {};

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company

  const [company, vehicles, rates, terms, staff, booking, contracts, settings] = await Promise.all([
    db.from('companies').select('name, address, email, emergency_accident_phone_primary, emergency_breakdown_phone_primary').eq('id', DEMO_COMPANY_ID).single(),
    db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID),
    db.from('vehicle_rates').select('vehicle_id').eq('company_id', DEMO_COMPANY_ID).is('season_id', null),
    db.from('legal_documents').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID).eq('kind', 'terms').is('retired_at', null),
    db.from('staff_profiles').select('profile_id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID),
    db.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: 'online_booking' }),
    db.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: 'digital_contracts' }),
    db.from('company_settings').select('contact_phone, contact_whatsapp, pickup_info, guest_content_i18n').eq('id', DEMO_COMPANY_ID).single(),
  ]);
  const c = company.data as { name: string | null; address: string | null; email: string | null;
    emergency_accident_phone_primary: string | null; emergency_breakdown_phone_primary: string | null };
  const s = settings.data as { contact_phone: string | null; contact_whatsapp: string | null; pickup_info: string | null;
    guest_content_i18n: Record<string, { pickup_info?: string | null }> | null };
  const filled = (v: unknown) => typeof v === 'string' && v.trim().length > 0;
  const guest = (filled(s.contact_phone) || filled(s.contact_whatsapp))
    && (filled(c.emergency_accident_phone_primary) || filled(c.emergency_breakdown_phone_primary))
    && (Object.values(s.guest_content_i18n ?? {}).some((v) => filled(v?.pickup_info)) || filled(s.pickup_info));
  const ids = (vehicles.data ?? []).map((v) => v.id as string);
  const priced = new Set((rates.data ?? []).map((r) => r.vehicle_id as string));

  expected = {
    company: !!(c.name?.trim() && c.address?.trim() && c.email?.trim()),
    vehicles: ids.length > 0,
    ...(booking.data === true ? { prices: ids.length > 0 && ids.every((id) => priced.has(id)) } : {}),
    ...(contracts.data === true ? { terms: (terms.count ?? 0) > 0 } : {}),
    guest,
    team: (staff.count ?? 0) > 1,
  };
});

const allDone = () => Object.values(expected).every(Boolean);

test('managers see the getting-started card with ticks that match the company data', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  const card = page.getByTestId('setup-checklist');

  if (allDone()) {
    // Everything set up: the card stays out of the way.
    await expect(card).toHaveCount(0);
    return;
  }

  await expect(card).toBeVisible({ timeout: 30_000 });
  const keys = Object.keys(expected);
  await expect(card).toHaveAttribute('data-total', String(keys.length));
  await expect(card).toHaveAttribute('data-done', String(Object.values(expected).filter(Boolean).length));
  await expect(card.locator('[data-testid^="setup-step-"]')).toHaveCount(keys.length);

  const links: Record<string, RegExp> = {
    company: /\/staff\/company#company-info$/, vehicles: /\/staff\/vehicles$/, prices: /\/staff\/pricing#vehicle-prices$/,
    terms: /\/staff\/settings\/terms$/, guest: /\/staff\/guest-content#contacts$/, team: /\/staff\/team$/,
  };
  for (const k of keys) {
    const step = card.getByTestId(`setup-step-${k}`);
    await expect(step, k).toHaveAttribute('data-done', expected[k] ? 'true' : 'false');
    if (expected[k]) await expect(card.getByTestId(`setup-go-${k}`)).toHaveCount(0);
    else await expect(card.getByTestId(`setup-go-${k}`)).toHaveAttribute('href', links[k]);
  }

  // Optional settings: listed with their current value and a link to change them.
  await card.getByTestId('setup-optional').locator('summary').click();
  await expect(card.getByTestId('setup-default-driver')).toBeVisible();
  await expect(card.getByTestId('setup-default-driver').getByRole('link')).toHaveAttribute('href', /\/staff\/company#driver-requirements$/);
});

test('"Hide" removes the card and it stays hidden after a reload', async ({ page }) => {
  test.skip(allDone(), 'the demo company has finished setup, so the card is not shown');
  await page.goto(`/${LOCALE}/staff/operations`);
  const card = page.getByTestId('setup-checklist');
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.getByTestId('setup-hide').click();
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await expect(page.getByTestId('setup-checklist')).toHaveCount(0);
});

test('pricing page says which setting is required', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#prices`);
  await expect(page.getByTestId('pricing-required-hint')).toContainText('Only the base price per vehicle is required', { timeout: 60_000 });
  await expect(page.locator('#vehicle-prices')).toBeVisible();
});
