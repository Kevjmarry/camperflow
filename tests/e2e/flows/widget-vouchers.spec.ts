import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { voucherAmount } from '../../../lib/vouchers/redeemRequest';

// Gift vouchers V2 (migration 182): the company switch (off by default), ordering a voucher in
// the widget, the voucher code field, a request sent with a code, and the voucher used when a
// manager approves. Demo companies only: requests, bookings and vouchers made here (buyer and
// guest "E2E-WV-<run>") are removed afterwards and the settings put back.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const WHO = `E2E-WV-${RUN}`;
const IBAN = 'SK3112000000198742637541';
const DAY = 86_400_000;
const BASE = Date.UTC(2096, 0, 1) + (Math.floor(Date.now() / 1024) % 300) * DAY;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };
const SETTINGS = 'widget_public_enabled, booking_requests_enabled, widget_request_email, widget_show_prices, vouchers_enabled, voucher_widget_enabled, voucher_min_amount, voucher_validity_months, voucher_vat_mode, voucher_terms, voucher_terms_i18n, payment_iban, payments_enabled';

let db: SupabaseClient;
let anon: SupabaseClient;
let original: Record<string, unknown> | null = null;
let vehicleId = '';
let seededRateId = '';
let code = '';
let voucherId = '';
const bookings: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings').select(`${SETTINGS}, widget_vehicle_ids`).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  const { widget_vehicle_ids, ...rest } = s as Record<string, unknown> & { widget_vehicle_ids: string[] | null };
  original = rest;
  expect((await db.from('company_settings').update({
    widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: 'delivered@resend.dev', widget_show_prices: true,
    vouchers_enabled: true, voucher_widget_enabled: false, voucher_min_amount: 100, voucher_validity_months: 12,
    voucher_vat_mode: 'multi', voucher_terms: 'E2E voucher terms.', voucher_terms_i18n: null, payment_iban: rest.payment_iban || IBAN, payments_enabled: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  // A widget van with a base price.
  const { data: rates } = await db.from('vehicle_rates').select('vehicle_id').eq('company_id', DEMO_COMPANY_ID).is('season_id', null);
  const priced = new Set((rates ?? []).map((r) => r.vehicle_id as string));
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name');
  if (widget_vehicle_ids?.length) vq = vq.in('id', widget_vehicle_ids);
  const { data: vans } = await vq;
  vehicleId = ((vans ?? []).find((v) => priced.has(v.id as string))?.id as string) ?? '';
  if (!vehicleId && vans?.length) {
    vehicleId = vans[0].id as string;
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: null, price: 100 }).select('id').single();
    expect(r.error).toBeNull();
    seededRateId = r.data!.id as string;
  }
  expect(vehicleId).toBeTruthy();

  // A paid €150 voucher to use.
  const c = await db.rpc('create_voucher', { p_amount: 150, p_buyer_name: WHO, p_buyer_email: `delivered+wv${RUN}@resend.dev` });
  expect(c.error).toBeNull();
  voucherId = (c.data as { id: string }).id;
  code = (c.data as { code: string }).code;
  expect((await db.rpc('update_voucher', { p_voucher_id: voucherId, p_action: 'paid', p_method: 'cash' })).error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  for (const id of bookings) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID); // payments cascade
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', `${WHO}%`);
  const { data: mine } = await db.from('vouchers').select('id').eq('company_id', DEMO_COMPANY_ID).like('buyer_name', `${WHO}%`);
  for (const v of mine ?? []) {
    await db.rpc('update_voucher', { p_voucher_id: v.id, p_action: 'cancel' });
    await db.rpc('update_voucher', { p_voucher_id: v.id, p_action: 'delete' });
  }
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  if (seededRateId) await db.from('vehicle_rates').delete().eq('id', seededRateId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

test('the voucher used on approval: the lowest of balance, rental and what is still open', () => {
  expect(voucherAmount(150, 400, 900)).toBe(150);
  expect(voucherAmount(500, 400, 900)).toBe(400);
  expect(voucherAmount(500, null, 120)).toBe(120);
  expect(voucherAmount(500, 400, null)).toBe(400);
  expect(voucherAmount(0, 400, 900)).toBe(0);
  expect(voucherAmount(50, 400, -10)).toBe(0);
});

test('switched off (the default): nothing in the widget, codes not checked', async ({ page }) => {
  expect((await db.from('company_settings').update({ vouchers_enabled: false }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await anon.rpc('get_widget_voucher_options', { p_company_id: DEMO_COMPANY_ID })).data).toBeNull();
  expect((await anon.rpc('check_voucher_code', { p_company_id: DEMO_COMPANY_ID, p_code: code })).data).toEqual({ ok: false });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await expect(page.getByTestId('widget-header').or(page.getByRole('button', { name: 'Request booking' }).first())).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('widget-voucher-link')).toHaveCount(0);
  // Guests can't read the vouchers table, failures table or order without the switch.
  expect((await anon.from('vouchers').select('id').limit(1)).data ?? []).toEqual([]);
  const order = await anon.rpc('submit_voucher_order', { p_company_id: DEMO_COMPANY_ID, p_amount: 150, p_buyer_name: WHO, p_buyer_email: 'delivered@resend.dev' });
  expect(order.data).toMatchObject({ ok: false, error: 'disabled' });
});

test('Pricing → Vouchers: a manager switches vouchers on; the widget sells them (222: no separate widget switch)', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#vouchers`);
  const settings = page.getByTestId('vouchers-settings');
  await expect(settings).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(settings.getByTestId('vouchers-in-widget')).toHaveCount(0);
  await expect(settings.getByTestId('vouchers-enabled')).not.toBeChecked();
  await settings.getByTestId('vouchers-enabled').check();
  await settings.getByTestId('vouchers-save').click();
  await expect(settings.getByTestId('vouchers-settings-msg')).toHaveAttribute('data-ok', 'true', { timeout: 15_000 });
  const s = await db.from('company_settings').select('vouchers_enabled, voucher_widget_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(s.data!.vouchers_enabled).toBe(true);
  expect(s.data!.voucher_widget_enabled).toBe(false); // not needed any more
  const opts = await anon.rpc('get_widget_voucher_options', { p_company_id: DEMO_COMPANY_ID });
  expect(opts.data).toMatchObject({ months: 12, terms: 'E2E voucher terms.' });
  expect(Number((opts.data as { min: number }).min)).toBe(100);
});

test('widget: a guest orders a voucher; it waits for payment', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  // Kevin 2026-12-26: computer/tablet = in the timeline's top bar on the right; phone = above the calendar.
  const wide = (page.viewportSize()?.width ?? 0) > 640;
  const link = page.getByTestId('widget-voucher-link');
  await expect(link).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByTestId('timeline-nav').getByTestId('widget-voucher-link')).toHaveCount(wide ? 1 : 0, { timeout: 30_000 });
  if (wide) {
    const [l, nav] = [await link.boundingBox(), await page.getByTestId('timeline-nav').boundingBox()];
    expect(l!.x + l!.width).toBeGreaterThan(nav!.x + nav!.width * 0.6); // right-hand side
  }
  await link.click({ timeout: 60_000 });
  const form = page.getByTestId('voucher-order-form');
  await expect(form).toBeVisible({ timeout: 60_000 });
  await expect(form).toHaveAttribute('data-ready', 'true', { timeout: 30_000 }); // typing before hydration is lost
  await expect(form.getByTestId('voucher-order-terms')).toContainText('E2E voucher terms.');
  // Opened from the widget's own link: the way back to the booking calendar is offered (EpicVans 2026-12-27).
  await expect(page.getByTestId('voucher-back')).toBeVisible();
  expect(new URL(await page.getByTestId('voucher-back').getAttribute('href') ?? '', 'http://x').searchParams.get('view')).toBeNull();
  await form.getByTestId('voucher-order-amount').fill('50');
  await form.getByTestId('voucher-order-name').fill(`${WHO}-buyer`);
  await form.getByTestId('voucher-order-email').fill(`delivered+wvb${RUN}@resend.dev`);
  await form.getByTestId('voucher-order-recipient').fill('Jana');
  await form.getByTestId('voucher-order-accept').check();
  await form.getByTestId('voucher-order-submit').click();
  await expect(form.getByTestId('voucher-order-error')).toContainText('at least');
  await form.getByTestId('voucher-order-amount').fill('200');
  await page.waitForTimeout(3_100); // the bot check wants at least 3 seconds on the form
  await form.getByTestId('voucher-order-submit').click();
  await expect(page.getByTestId('voucher-order-done')).toBeVisible({ timeout: 30_000 });

  const { data: v } = await db.from('vouchers').select('status, source, amount, recipient_name, locale')
    .eq('company_id', DEMO_COMPANY_ID).eq('buyer_name', `${WHO}-buyer`).single();
  expect(v).toMatchObject({ status: 'pending_payment', source: 'widget', recipient_name: 'Jana', locale: 'en' });
  expect(Number(v!.amount)).toBe(200);
  // An unpaid voucher's code is not valid yet.
  const { data: full } = await db.from('vouchers').select('code').eq('company_id', DEMO_COMPANY_ID).eq('buyer_name', `${WHO}-buyer`).single();
  expect((await anon.rpc('check_voucher_code', { p_company_id: DEMO_COMPANY_ID, p_code: full!.code })).data).toEqual({ ok: false });
});

test('widget: the voucher code field accepts a paid voucher', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click({ timeout: 60_000 });
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const box = page.getByTestId('wf-voucher');
  await expect(box).toBeVisible({ timeout: 30_000 });
  await page.getByTestId('wf-voucher-input').fill('0000-0000');
  await page.getByTestId('wf-voucher-apply').click();
  await expect(box).toHaveAttribute('data-state', 'invalid', { timeout: 30_000 });
  await page.getByTestId('wf-voucher-input').fill(code.replace('-', '').toLowerCase()); // without the dash, lower case
  await page.getByTestId('wf-voucher-apply').click();
  await expect(box).toHaveAttribute('data-state', 'applied', { timeout: 30_000 });
  await expect(page.getByTestId('wf-voucher-msg')).toContainText('150');
});

test('a request with the code keeps the voucher; approving it uses the voucher on the booking', async ({ page }) => {
  const termsDocumentId = await demoTermsId(db);
  const res = await page.request.post('/api/widget/request', {
    data: {
      companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: iso(BASE), returnDate: iso(BASE + 5 * DAY),
      name: `${WHO}-guest`, email: `delivered+wvg${RUN}@resend.dev`, phone: '+421900123456', message: '', locale: LOCALE,
      extras: {}, packageId: null, adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000,
      termsDocumentId, rebookCode: null, discountCode: null, voucherCode: code, attribution: null,
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  const { requestId } = (await res.json()) as { requestId: string };
  const { data: req } = await db.from('booking_requests').select('voucher_id, voucher_max').eq('id', requestId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(req!.voucher_id).toBe(voucherId);
  expect(Number(req!.voucher_max)).toBeGreaterThan(0);

  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.locator('[data-testid^="request-card-"]', { has: page.getByText(`${WHO}-guest`) }).first();
  await expect(card.getByTestId('request-voucher')).toBeVisible({ timeout: 60_000 });

  const confirm = await page.request.post(`/api/staff/requests/${requestId}/confirm`, { data: { price: null, note: '' } });
  expect(confirm.status(), await confirm.text()).toBe(200);
  const out = (await confirm.json()) as { bookingId: string; voucher: { status: string; amount?: number } };
  bookings.push(out.bookingId);
  expect(out.voucher.status).toBe('used');
  const expected = Math.min(150, Number(req!.voucher_max));
  expect(out.voucher.amount).toBe(expected);
  const { data: pay } = await db.from('booking_payments').select('kind, status, amount, voucher_id')
    .eq('booking_id', out.bookingId).eq('company_id', DEMO_COMPANY_ID).eq('kind', 'voucher').single();
  expect(pay).toMatchObject({ status: 'paid', voucher_id: voucherId });
  expect(Number(pay!.amount)).toBe(expected);
});

test('no minimum (223) + quick amounts (228, Kevin 2026-12-27): the tick saves 0; the widget says "Any amount", offers the company\'s amounts, none picked', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#vouchers`);
  const settings = page.getByTestId('vouchers-settings');
  await expect(settings).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await settings.getByTestId('vouchers-no-min').check();
  await expect(settings.getByTestId('vouchers-min')).toBeDisabled();
  // Up to 4 amounts; more is refused.
  await settings.getByTestId('vouchers-presets').fill('75, 150, 300, 600, 900');
  await settings.getByTestId('vouchers-save').click();
  await expect(settings.getByTestId('vouchers-settings-msg')).toHaveAttribute('data-ok', 'false', { timeout: 15_000 });
  await settings.getByTestId('vouchers-presets').fill('75, 150, 300, 600');
  await settings.getByTestId('vouchers-save').click();
  await expect(settings.getByTestId('vouchers-settings-msg')).toHaveAttribute('data-ok', 'true', { timeout: 15_000 });
  try {
    const s = await db.from('company_settings').select('voucher_min_amount').eq('id', DEMO_COMPANY_ID).single();
    expect(Number(s.data!.voucher_min_amount)).toBe(0);
    const presets = (await db.from('company_settings').select('voucher_presets').eq('id', DEMO_COMPANY_ID).single()).data!.voucher_presets as number[];
    expect(presets.map(Number)).toEqual([75, 150, 300, 600]);
    expect(Number(((await anon.rpc('get_widget_voucher_options', { p_company_id: DEMO_COMPANY_ID })).data as { min: number }).min)).toBe(0);
    await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?view=voucher`);
    const form = page.getByTestId('voucher-order-form');
    await expect(form).toHaveAttribute('data-ready', 'true', { timeout: 60_000 });
    await expect(page.getByText(/^Any amount, valid for 12 months/)).toBeVisible();
    // Opened straight on view=voucher (a website's own voucher page): no "Back to booking" (EpicVans 2026-12-27).
    await expect(page.getByTestId('voucher-back')).toHaveCount(0);
    for (const p of [75, 150, 300, 600]) await expect(form.getByTestId(`voucher-preset-${p}`)).toBeVisible();
    await expect(form.getByTestId('voucher-preset-50')).toHaveCount(0);
    await expect(form.getByTestId('voucher-order-amount')).toHaveValue(''); // nothing picked at the start
    await form.getByTestId('voucher-preset-300').click();
    await expect(form.getByTestId('voucher-order-amount')).toHaveValue('300');
    // Zero is still refused in the form.
    await form.getByTestId('voucher-order-amount').fill('0');
    await form.getByTestId('voucher-order-name').fill(`${WHO}-nomin`);
    await form.getByTestId('voucher-order-email').fill('delivered@resend.dev');
    await form.getByTestId('voucher-order-submit').click();
    await expect(form.getByTestId('voucher-order-error')).toContainText('Enter an amount');
  } finally {
    await db.from('company_settings').update({ voucher_min_amount: 100, voucher_presets: null }).eq('id', DEMO_COMPANY_ID);
  }
});

test('quick amounts default (228): no own amounts = 100 / 250 / 500 at or above the minimum', async () => {
  const { voucherPresets } = await import('../../../lib/vouchers/presets');
  expect(voucherPresets({ min: 0, presets: null })).toEqual([100, 250, 500]);
  expect(voucherPresets({ min: 200, presets: null })).toEqual([250, 500]);
  expect(voucherPresets({ min: 1000, presets: null })).toEqual([1000, 2000, 5000]);
  expect(voucherPresets({ min: 50, presets: [20, 100, 250] })).toEqual([100, 250]);
});

test('translated terms (224, Kevin 2026-12-26): written in Slovak, saved, the English widget shows them in English', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#vouchers`);
  const settings = page.getByTestId('vouchers-settings');
  await expect(settings).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  const sk = `E2E podmienky ${WHO}.`;
  await settings.getByTestId('vouchers-terms').fill(sk);
  await settings.getByTestId('vouchers-terms-lang').selectOption('sk');
  await expect(settings.getByTestId('vouchers-terms-help')).toBeVisible();
  await settings.getByTestId('vouchers-save').click();
  await expect(settings.getByTestId('vouchers-settings-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });
  try {
    const s = await db.from('company_settings').select('voucher_terms, voucher_terms_i18n').eq('id', DEMO_COMPANY_ID).single();
    const i18n = s.data!.voucher_terms_i18n as Record<string, string>;
    expect(s.data!.voucher_terms).toBe(sk);
    expect(i18n.sk).toBe(sk);
    for (const l of ['en', 'de', 'pl', 'cs']) expect(i18n[l], l).toBeTruthy(); // previews translate as "[en] …" (dry run)
    expect(i18n.en).not.toBe(sk);
    await page.goto(`/en/widget/${DEMO_COMPANY_ID}?view=voucher`);
    await expect(page.getByTestId('voucher-order-terms')).toContainText(i18n.en, { timeout: 60_000 });
    await page.goto(`/sk/widget/${DEMO_COMPANY_ID}?view=voucher`);
    await expect(page.getByTestId('voucher-order-terms')).toContainText(sk, { timeout: 60_000 });
    // Back in the staff screen the language is remembered.
    await page.goto(`/${LOCALE}/staff/pricing#vouchers`);
    await expect(settings).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await expect(settings.getByTestId('vouchers-terms-lang')).toHaveValue('sk');
  } finally {
    await db.from('company_settings').update({ voucher_terms: 'E2E voucher terms.', voucher_terms_i18n: null }).eq('id', DEMO_COMPANY_ID);
  }
});
