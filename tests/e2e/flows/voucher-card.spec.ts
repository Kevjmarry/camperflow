import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Gift vouchers, pay by card (migration 184): the company's "Also offer card payment for gift
// vouchers" box under Company → Payments → Card payments; the anon checkout lookup answers only
// when card is fully set up (the demo companies have no active Stripe account, so: never); the
// webhook-only functions are closed to guests and staff; the card link's result pages.
// A real Stripe payment can't run in CI. Demo companies only: the test voucher
// (buyer "E2E-VCard-<run>") is cancelled and deleted, and the settings are put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const BUYER = `E2E-VCard-${RUN}`;
const SETTINGS = 'vouchers_enabled, voucher_min_amount, payments_enabled, payment_iban, payment_card_enabled, voucher_card_enabled';

let db: SupabaseClient;
let anon: SupabaseClient;
let original: Record<string, unknown> | null = null;
let voucherId = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  expect((await db.from('company_settings').update({
    vouchers_enabled: true, voucher_min_amount: 100, payments_enabled: true,
    payment_iban: original.payment_iban || 'SK3112000000198742637541', payment_card_enabled: false, voucher_card_enabled: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const created = await db.rpc('create_voucher', { p_amount: 120, p_buyer_name: BUYER, p_buyer_email: `delivered+vc${RUN}@resend.dev` });
  expect(created.error).toBeNull();
  voucherId = created.data.id;
});

test.afterAll(async () => {
  const { data: mine } = await db.from('vouchers').select('id').eq('company_id', DEMO_COMPANY_ID).eq('buyer_name', BUYER);
  for (const v of mine ?? []) {
    await db.rpc('update_voucher', { p_voucher_id: v.id, p_action: 'cancel' });
    await db.rpc('update_voucher', { p_voucher_id: v.id, p_action: 'delete' });
  }
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('webhook-only functions are closed; no card checkout without an active Stripe account', async () => {
  const paid = { p_voucher_id: voucherId, p_company_id: DEMO_COMPANY_ID, p_amount: 120, p_currency: 'EUR', p_ref: 'pi_test' };
  expect((await anon.rpc('voucher_system_card_paid', paid)).error).not.toBeNull();
  expect((await db.rpc('voucher_system_card_paid', paid)).error).not.toBeNull();
  expect((await db.rpc('voucher_system_emailed', { p_voucher_id: voucherId, p_company_id: DEMO_COMPANY_ID })).error).not.toBeNull();
  expect((await anon.rpc('voucher_card_open', { p_company_id: DEMO_COMPANY_ID })).error).not.toBeNull();

  // Card off: nothing.
  const off = await anon.rpc('get_voucher_card_checkout', { p_voucher_id: voucherId });
  expect(off.error).toBeNull();
  expect(off.data).toBeNull();

  // Both boxes ticked, but no active Stripe account on the demo company: still nothing.
  const { data: co } = await db.from('companies').select('stripe_connect_status').eq('id', DEMO_COMPANY_ID).single();
  expect(co!.stripe_connect_status).not.toBe('active');
  expect((await db.from('company_settings').update({ payment_card_enabled: true, voucher_card_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const on = await anon.rpc('get_voucher_card_checkout', { p_voucher_id: voucherId });
  expect(on.error).toBeNull();
  expect(on.data).toBeNull();
  expect((await db.from('company_settings').update({ payment_card_enabled: false, voucher_card_enabled: false }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  // The voucher stays waiting for payment.
  const v = await db.from('vouchers').select('status, paid_method, stripe_payment_ref').eq('id', voucherId).single();
  expect(v.data).toMatchObject({ status: 'pending_payment', paid_method: null, stripe_payment_ref: null });
});

test('the card link: unavailable for this voucher, and the result pages in the buyer\'s language', async ({ request }) => {
  const res = await request.get(`/api/voucher/card?v=${voucherId}`, { maxRedirects: 0 });
  expect(res.status()).toBe(404);
  expect(await res.text()).toContain('data-result="unavailable"');

  const bad = await request.get('/api/voucher/card?v=not-a-voucher', { maxRedirects: 0 });
  expect(bad.status()).toBe(404);

  const paid = await request.get('/api/voucher/card?result=paid&l=de');
  expect(paid.status()).toBe(200);
  const html = await paid.text();
  expect(html).toContain('data-result="paid"');
  expect(html).toContain('Danke, Zahlung erhalten');
  const cancelled = await request.get('/api/voucher/card?result=cancelled&l=sk');
  expect(await cancelled.text()).toContain('Platba kartou zrušená');
});

test('Company → Payments: the voucher card box shows with card payment and saves', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/company#payments`);
  const s = page.getByTestId('payment-settings');
  await expect(s).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });

  await expect(s.getByTestId('pay-card-vouchers')).toHaveCount(0); // card off: hidden
  await s.getByTestId('pay-card-enabled').check();
  const box = s.getByTestId('pay-card-vouchers');
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked(); // off by default
  await box.check();
  await s.getByTestId('pay-first-due').press('Enter');
  await expect(s.getByTestId('pay-msg')).toHaveText(/Saved/, { timeout: 15_000 });
  const saved = await db.from('company_settings').select('payment_card_enabled, voucher_card_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(saved.data).toMatchObject({ payment_card_enabled: true, voucher_card_enabled: true });

  // No active Stripe account: the payment e-mail and widget still offer no card link.
  const lookup = await anon.rpc('get_voucher_card_checkout', { p_voucher_id: voucherId });
  expect(lookup.data).toBeNull();

  await s.getByTestId('pay-card-enabled').uncheck();
  await expect(s.getByTestId('pay-card-vouchers')).toHaveCount(0);
  await s.getByTestId('pay-first-due').press('Enter');
  await expect(s.getByTestId('pay-msg')).toHaveText(/Saved/, { timeout: 15_000 });
  const off = await db.from('company_settings').select('payment_card_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(off.data!.payment_card_enabled).toBe(false);
});
