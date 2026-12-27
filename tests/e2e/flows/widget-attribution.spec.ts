import { test, expect, type Page, type Frame } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { attributionFromSearch, cleanAttribution, sourceLabel } from '../../../lib/widget/attribution';

// Widget analytics step 2 (migration 158): where a request comes from. The company's site passes
// ad-click ids and utm values to the widget only after marketing consent (CamperFlow.consent);
// the request stores them only when the company's switch is on; staff see the source.
// Requests go to Resend's test inbox; every "E2E-Attr-" request is deleted and the settings are
// put back exactly as they were. Demo companies only.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Attr-${RUN}`;
const DAY = 86_400_000;
// Per-run dates in 2097 (widget-request.spec uses 2098), so runs never collide.
const BASE = Date.UTC(2097, 0, 1) + (Math.floor(Date.now() / 1024) % 300) * DAY;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const SENT = { gclid: 'TeSt-Gclid_123', utm_source: 'google', utm_campaign: 'summer', evil: 'x', utm_medium: '<b>' };

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId = '';
let termsId = '';
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, attribution_enabled, widget_vehicle_ids')
    .eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled,
    widget_request_email: s!.widget_request_email, attribution_enabled: s!.attribution_enabled };
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  const ids = (s!.widget_vehicle_ids ?? []) as string[];
  if (ids.length) q = q.in('id', ids);
  vehicleId = ((await q).data?.[0]?.id as string) ?? '';
  expect(vehicleId).not.toBe('');
  termsId = await demoTermsId(db);
  expect((await db.from('company_settings').update({
    widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: 'delivered@resend.dev', attribution_enabled: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Attr-%');
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

async function sendRequest(page: Page, n: number) {
  const res = await page.request.post('/api/widget/request', {
    data: {
      companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: iso(BASE + n * 10 * DAY), returnDate: iso(BASE + (n * 10 + 3) * DAY),
      name: `${GUEST}-${n}`, email: `delivered+attr${n}-${RUN}@resend.dev`, phone: '+421900123456', message: '', locale: LOCALE,
      extras: {}, packageId: null, adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000,
      termsDocumentId: termsId, rebookCode: null, attribution: SENT,
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  const body = await res.json() as { requestId: string };
  const { data } = await db.from('booking_requests').select('attribution').eq('id', body.requestId).eq('company_id', DEMO_COMPANY_ID).single();
  return data!.attribution as Record<string, string> | null;
}

test('only known keys with safe values; the widget reads cf_ parameters only', () => {
  expect(cleanAttribution(SENT)).toEqual({ gclid: 'TeSt-Gclid_123', utm_source: 'google', utm_campaign: 'summer' });
  expect(attributionFromSearch('?gclid=plain&cf_fbclid=Ab1&cf_utm_source=newsletter')).toEqual({ fbclid: 'Ab1', utm_source: 'newsletter' });
  expect(sourceLabel({ gclid: 'x', utm_campaign: 'summer' })).toEqual({ channel: 'Google Ads', campaign: 'summer', medium: null });
  expect(sourceLabel({ fbclid: 'y' })?.channel).toContain('Meta');
  expect(sourceLabel({})).toBeNull();
});

test('switch off (default): the request keeps no source', async ({ page }) => {
  expect(await sendRequest(page, 1)).toBeNull();
});

test('switch on: the request keeps the cleaned source, and staff see it', async ({ page }) => {
  expect((await db.from('company_settings').update({ attribution_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  expect(await sendRequest(page, 2)).toEqual({ gclid: 'TeSt-Gclid_123', utm_source: 'google', utm_campaign: 'summer' });

  await page.goto(`/${LOCALE}/staff/requests`);
  // The request's own card (the demo story's requests carry sources too, 2026-12-27).
  const card = page.locator('[data-testid^="request-card-"]', { hasText: `${GUEST}-2` });
  await expect(card.getByTestId('request-source')).toHaveText('Google Ads · summer', { timeout: 60_000 });
});

test('the source can only be set with the request secret, once', async () => {
  const { data: r } = await db.from('booking_requests').select('id').eq('company_id', DEMO_COMPANY_ID).eq('guest_name', `${GUEST}-2`).single();
  const wrong = await anon.rpc('set_request_attribution', { p_request_id: r!.id, p_token: '00000000-0000-4000-8000-000000000000', p_attribution: { gclid: 'other' } });
  expect(wrong.error).toBeNull();
  expect(wrong.data).toBe(false);
  // The clean-up job is not callable by visitors or staff.
  expect((await anon.rpc('purge_attribution_click_ids')).error).not.toBeNull();
  expect((await db.rpc('purge_attribution_click_ids')).error).not.toBeNull();
});

// ── widget.js on a stand-in website ──────────────────────────────────────────

async function openHost(page: Page, origin: string, preConsent: boolean) {
  const url = `${origin}/__e2e-widget-attr-host?gclid=Host-Click_1&utm_source=google&utm_campaign=winter`;
  await page.route(/__e2e-widget-attr-host/, (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><head><script>window.__msgs = [];
window.addEventListener('message', function (e) { if (e.data && e.data.type === 'camperflow-widget-event') window.__msgs.push(e.data.event); });
${preConsent ? 'window.camperflowConsent = true;' : ''}</script></head><body>
<script src="${origin}/widget.js" data-company="${DEMO_COMPANY_ID}" data-lang="${LOCALE}" data-vehicles="${vehicleId}" async></script></body></html>`,
  }));
  await page.goto(url);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __msgs: string[] }).__msgs), { timeout: 60_000 }).toContain('widget_opened');
  const f = page.frames().find((x) => x.url().startsWith(`${origin}/${LOCALE}/widget/`));
  expect(f).toBeTruthy();
  return f as Frame;
}

const stored = (page: Page) => page.evaluate(() => window.sessionStorage.getItem('camperflow_attribution'));

test('widget.js reads nothing before consent, passes the source after CamperFlow.consent(true), forgets it on false', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const frame = await openHost(page, origin, false);
  expect(await stored(page)).toBeNull();
  await frame.evaluate(() => {
    (window as unknown as { __attr: unknown[] }).__attr = [];
    window.addEventListener('message', (e) => { if (e.data?.type === 'camperflow-attribution') (window as unknown as { __attr: unknown[] }).__attr.push(e.data.attribution); });
  });
  await page.evaluate(() => (window as unknown as { CamperFlow: { consent: (g: boolean) => void } }).CamperFlow.consent(true));
  await expect.poll(() => frame.evaluate(() => (window as unknown as { __attr: unknown[] }).__attr), { timeout: 10_000 })
    .toEqual([{ gclid: 'Host-Click_1', utm_source: 'google', utm_campaign: 'winter' }]);
  expect(JSON.parse((await stored(page))!)).toEqual({ gclid: 'Host-Click_1', utm_source: 'google', utm_campaign: 'winter' });
  await page.evaluate(() => (window as unknown as { CamperFlow: { consent: (g: boolean) => void } }).CamperFlow.consent(false));
  expect(await stored(page)).toBeNull();
});

test('consent given before widget.js loads: the values are kept for the visit', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await openHost(page, origin, true);
  expect(JSON.parse((await stored(page))!)).toEqual({ gclid: 'Host-Click_1', utm_source: 'google', utm_campaign: 'winter' });
});

test('managers switch source tracking on in the embed builder; the help page explains consent', async ({ page }) => {
  expect((await db.from('company_settings').update({ attribution_enabled: false }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/addons`);
  const box = page.getByTestId('embed-attribution');
  await expect(box).toBeVisible({ timeout: 60_000 });
  await expect(box).toHaveAttribute('data-on', '0');
  await box.getByTestId('embed-attribution-toggle').check();
  await expect(box).toHaveAttribute('data-on', '1');
  await expect(box.getByTestId('embed-attribution-consent')).toContainText('CamperFlow.consent(true)');
  // The switch flips at once (optimistic); the save lands a moment later.
  await expect.poll(async () => (await db.from('company_settings').select('attribution_enabled').eq('id', DEMO_COMPANY_ID).single()).data?.attribution_enabled, { timeout: 15_000 }).toBe(true);

  await page.goto(`/${LOCALE}/staff/help/analytics`);
  await expect(page.getByTestId('analytics-help-consent-code')).toContainText('CamperFlow.consent(true)', { timeout: 30_000 });
  await expect(page.getByTestId('analytics-help-source-iframe')).toContainText('cf_gclid=');
});
