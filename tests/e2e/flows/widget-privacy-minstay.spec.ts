import { test, expect, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { quote, type PricingData } from '../../../lib/booking/pricing';

// Epic audit 2026-12-20:
//  (1) a stay shorter than the minimum: the widget's "Send request" is grey and disabled (as for
//      closed dates), and enabled again for a long-enough stay;
//  (2) the privacy-policy link (migration 198): managers set it per language on Terms & conditions,
//      the widget shows it next to the T&C checkbox in the guest's language.
// Nothing is sent. Demo companies only; settings and the van's minimum stay are put back.

const LOCALE = 'en';
const PRIVACY_EN = 'https://example.com/e2e-privacy-en';
const PRIVACY_SK = 'https://example.com/e2e-privacy-sk';
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId = '';
let original: Record<string, unknown> | null = null;
let baseRate: { id: string; min_nights: number | null; seeded: boolean } | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_show_prices, privacy_policy_urls, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled,
    widget_show_prices: s!.widget_show_prices, privacy_policy_urls: s!.privacy_policy_urls ?? {} };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  const { data: v } = await q;
  vehicleId = v?.[0]?.id as string;
  expect(vehicleId, 'demo widget needs a vehicle').toBeTruthy();

  // The van's base price gets a 5-night minimum for the run (a test price if it has none).
  const { data: rate } = await db.from('vehicle_rates').select('id, min_nights').eq('company_id', DEMO_COMPANY_ID)
    .eq('vehicle_id', vehicleId).is('season_id', null).limit(1).maybeSingle();
  if (rate) {
    baseRate = { id: rate.id as string, min_nights: (rate.min_nights as number | null) ?? null, seeded: false };
    const u = await db.from('vehicle_rates').update({ min_nights: 5 }).eq('id', baseRate.id).eq('company_id', DEMO_COMPANY_ID);
    expect(u.error).toBeNull();
  } else {
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: null, price: 100, min_nights: 5 }).select('id').single();
    expect(r.error).toBeNull();
    baseRate = { id: r.data!.id as string, min_nights: null, seeded: true };
  }
  const on = await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true, widget_show_prices: true })
    .eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  if (baseRate?.seeded) await db.from('vehicle_rates').delete().eq('id', baseRate.id).eq('company_id', DEMO_COMPANY_ID);
  else if (baseRate) await db.from('vehicle_rates').update({ min_nights: baseRate.min_nights }).eq('id', baseRate.id).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

async function openForm(page: Page) {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
}

test('a stay shorter than the minimum: "Send request" is grey and disabled', async ({ page }) => {
  // Dates where the widget's own prices refuse 1 night (minimum) but allow 6 (seasons may differ).
  const { data: raw } = await anon.rpc('get_widget_pricing', { p_company_id: DEMO_COMPANY_ID });
  expect(raw, 'widget prices are on').toBeTruthy();
  const pricing = raw as PricingData;
  let from = '';
  for (let day = 150; day < 330 && !from; day += 3) {
    const short = quote(pricing, { vehicleId, pickupDate: ahead(day), returnDate: ahead(day + 1) });
    const long = quote(pricing, { vehicleId, pickupDate: ahead(day), returnDate: ahead(day + 6) });
    if (!short.ok && short.reason === 'min_stay' && long.ok) from = ahead(day);
  }
  expect(from, 'a date with a minimum stay above 1 night').toBeTruthy();
  const plus = (n: number) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

  await openForm(page);
  await page.locator('#wf-pickup').fill(from);
  await page.locator('#wf-return').fill(plus(6));
  await expect(page.getByTestId('request-submit')).toBeEnabled({ timeout: 30_000 });
  await page.locator('#wf-return').fill(plus(1));
  await expect(page.getByTestId('request-submit')).toBeDisabled({ timeout: 30_000 });
  expect(await page.getByTestId('request-submit').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(209, 213, 219)');
  await page.locator('#wf-return').fill(plus(6));
  await expect(page.getByTestId('request-submit')).toBeEnabled({ timeout: 30_000 });
});

test('the privacy-policy link: set on Terms & conditions, shown in the widget in the guest language', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  const box = page.getByTestId('privacy-links');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  // A link that isn't https is refused.
  await box.getByTestId('privacy-url-en').fill('http://example.com/x');
  await box.getByTestId('privacy-save').click();
  await expect(box.getByTestId('privacy-msg')).toHaveAttribute('data-ok', 'false');

  const update = await db.from('company_settings').update({ privacy_policy_urls: { sk: PRIVACY_SK } }).eq('id', DEMO_COMPANY_ID);
  expect(update.error).toBeNull();
  await page.reload();
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await box.getByTestId('privacy-url-en').fill(PRIVACY_EN);
  await box.getByTestId('privacy-save').click();
  await expect(box.getByTestId('privacy-msg')).toHaveAttribute('data-ok', 'true');
  const { data: saved } = await db.from('company_settings').select('privacy_policy_urls').eq('id', DEMO_COMPANY_ID).single();
  expect(saved!.privacy_policy_urls).toEqual({ en: PRIVACY_EN, sk: PRIVACY_SK });

  // The widget (anon) gets one link: the guest's language, else the default language or another.
  const link = async (l: string) => (await anon.rpc('get_widget_privacy_url', { p_company_id: DEMO_COMPANY_ID, p_locale: l })).data;
  expect(await link('sk')).toBe(PRIVACY_SK);
  expect(await link('en')).toBe(PRIVACY_EN);
  expect([PRIVACY_EN, PRIVACY_SK]).toContain(await link('de'));
  // The column itself stays hidden from anon (091).
  const direct = await anon.from('company_settings').select('privacy_policy_urls').eq('id', DEMO_COMPANY_ID);
  expect(direct.error).not.toBeNull();

  await openForm(page);
  await expect(page.getByTestId('privacy-link')).toHaveAttribute('href', PRIVACY_EN);
  await expect(page.getByTestId('privacy-link')).toHaveAttribute('target', '_blank');
});
