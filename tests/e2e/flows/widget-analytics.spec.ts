import { test, expect, type Page, type Frame } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { widgetLoaderSnippet, ADS_CONVERSION_RE, type WidgetEmbedOptions } from '../../../lib/widget/embedSnippet';

// Widget analytics step 1: widget.js forwards the widget's booking steps to the host page's
// Tag Manager (data-analytics="datalayer") or gtag (data-analytics="gtag"), plus an optional
// Google Ads conversion on request_sent (data-ads-conversion). Off unless the embed opts in.
// A stand-in website on the preview origin loads widget.js; a gtag stub records calls. Nothing is
// stored: request_sent is posted from inside the real widget frame (real origin and source).
// The widget switch is put back afterwards.

const LOCALE = 'en';
const ADS = 'AW-123456789/AbC-dEf_1';

let db: SupabaseClient;
let original: { widget_public_enabled: boolean } | null = null;
let vehicleId = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data } = await db.from('company_settings').select('widget_public_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  original = { widget_public_enabled: data!.widget_public_enabled };
  expect((await db.from('company_settings').update({ widget_public_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  const ids = (data as { widget_vehicle_ids: string[] | null }).widget_vehicle_ids;
  if (ids?.length) q = q.in('id', ids);
  vehicleId = ((await q).data?.[0]?.id as string) ?? '';
  expect(vehicleId).not.toBe('');
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

type Rec = Record<string, unknown>;

// Host page: optional gtag stub (records every call), a dataLayer, and the loader code.
async function openHost(page: Page, origin: string, opts: Partial<WidgetEmbedOptions>, withGtag: boolean, rawScript?: string) {
  const url = `${origin}/__e2e-widget-analytics-host`;
  const loader = rawScript ?? widgetLoaderSnippet(origin, { companyId: DEMO_COMPANY_ID, locale: LOCALE, mode: 'inline', vehicleIds: [vehicleId], ...opts });
  const stub = withGtag ? 'window.__gtag = []; window.gtag = function () { window.__gtag.push(Array.prototype.slice.call(arguments)); };' : '';
  await page.route(url, (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><head><script>window.dataLayer = []; window.__msgs = [];
window.addEventListener('message', function (e) { if (e.data && e.data.type === 'camperflow-widget-event') window.__msgs.push(e.data.event); });
${stub}</script></head><body style="margin:0"><p>Website</p>${loader}</body></html>`,
  }));
  await page.goto(url);
  // Wait for the widget to report it opened (the message reached the page).
  await expect.poll(() => page.evaluate(() => (window as unknown as { __msgs: string[] }).__msgs), { timeout: 60_000 }).toContain('widget_opened');
}

function widgetFrame(page: Page, origin: string): Frame {
  const f = page.frames().find((x) => x.url().startsWith(`${origin}/${LOCALE}/widget/`));
  expect(f, 'widget frame').toBeTruthy();
  return f!;
}

const sendFromWidget = (frame: Frame, msg: Rec) => frame.evaluate((m) => window.parent.postMessage(m, '*'), msg);
const dataLayer = (page: Page) => page.evaluate(() => ((window as unknown as { dataLayer: Rec[] }).dataLayer).filter((d) => typeof d.event === 'string' && (d.event as string).startsWith('camperflow_')));
const gtagCalls = (page: Page) => page.evaluate(() => (window as unknown as { __gtag: unknown[][] }).__gtag ?? []);

const requestSent = (vehicle: string) => ({
  type: 'camperflow-widget-event', event: 'request_sent', vehicleId: vehicle,
  from: '2027-07-01', to: '2027-07-08', nights: 7, value: 1260.5, currency: 'EUR',
});

test('the builder code carries only valid analytics settings', () => {
  const base: WidgetEmbedOptions = { companyId: DEMO_COMPANY_ID, locale: 'en', mode: 'inline' };
  expect(widgetLoaderSnippet('https://x.example', { ...base, analytics: 'datalayer', adsConversion: ADS }))
    .toBe(`<script src="https://x.example/widget.js" data-company="${DEMO_COMPANY_ID}" data-lang="en" data-analytics="datalayer" data-ads-conversion="${ADS}" async></script>`);
  expect(widgetLoaderSnippet('https://x.example', { ...base, analytics: 'none', adsConversion: 'G-123/x' }))
    .toBe(`<script src="https://x.example/widget.js" data-company="${DEMO_COMPANY_ID}" data-lang="en" async></script>`);
  expect(ADS_CONVERSION_RE.test('AW-1234/"><script>')).toBe(false);
});

test('Tag Manager: each step lands in dataLayer with every key; request_sent carries value and currency', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await openHost(page, origin, { analytics: 'datalayer' }, false);
  await expect.poll(async () => (await dataLayer(page)).map((d) => d.event), { timeout: 15_000 }).toContain('camperflow_widget_opened');
  // Every key is present on every push (so Tag Manager never keeps a value from an earlier step).
  const openedKeys = await page.evaluate(() => Object.keys((window as unknown as { dataLayer: Rec[] }).dataLayer.find((d) => d.event === 'camperflow_widget_opened')!));
  expect(openedKeys.sort()).toEqual(['camperflow_currency', 'camperflow_from', 'camperflow_nights', 'camperflow_to', 'camperflow_value', 'camperflow_vehicle', 'event']);
  expect((await dataLayer(page)).find((d) => d.event === 'camperflow_widget_opened')!.camperflow_value ?? null).toBeNull();

  // A message from the page itself (not the widget frame) is ignored.
  await page.evaluate((m) => window.postMessage(m, '*'), requestSent(vehicleId));
  await sendFromWidget(widgetFrame(page, origin), requestSent(vehicleId));
  await expect.poll(async () => (await dataLayer(page)).filter((d) => d.event === 'camperflow_request_sent').length, { timeout: 10_000 }).toBe(1);
  expect((await dataLayer(page)).find((d) => d.event === 'camperflow_request_sent')).toEqual({
    event: 'camperflow_request_sent', camperflow_vehicle: vehicleId, camperflow_from: '2027-07-01', camperflow_to: '2027-07-08',
    camperflow_nights: 7, camperflow_value: 1260.5, camperflow_currency: 'EUR',
  });
});

test('gtag: events go to gtag, and the Google Ads conversion fires on request_sent', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await openHost(page, origin, { analytics: 'gtag', adsConversion: ADS }, true);
  await expect.poll(async () => (await gtagCalls(page)).map((c) => c[1]), { timeout: 15_000 }).toContain('camperflow_widget_opened');
  expect((await gtagCalls(page)).find((c) => c[1] === 'camperflow_widget_opened')![0]).toBe('event');
  expect((await gtagCalls(page)).some((c) => c[1] === 'conversion')).toBe(false); // only on request_sent

  // Unknown event names and bad values are dropped.
  const frame = widgetFrame(page, origin);
  await sendFromWidget(frame, { type: 'camperflow-widget-event', event: 'evil' });
  await sendFromWidget(frame, requestSent(vehicleId));
  await expect.poll(async () => (await gtagCalls(page)).some((c) => c[1] === 'conversion'), { timeout: 10_000 }).toBe(true);
  const calls = await gtagCalls(page);
  expect(calls.some((c) => c[1] === 'camperflow_evil')).toBe(false);
  expect(calls.find((c) => c[1] === 'camperflow_request_sent')).toEqual(['event', 'camperflow_request_sent',
    { vehicle_id: vehicleId, from_date: '2027-07-01', to_date: '2027-07-08', nights: 7, value: 1260.5, currency: 'EUR' }]);
  expect(calls.find((c) => c[1] === 'conversion')).toEqual(['event', 'conversion', { send_to: ADS, value: 1260.5, currency: 'EUR' }]);
  expect(await dataLayer(page)).toHaveLength(0); // gtag mode does not push to dataLayer itself
});

test('without the analytics settings nothing is forwarded (existing embeds unchanged)', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await openHost(page, origin, {}, true);
  await sendFromWidget(widgetFrame(page, origin), requestSent(vehicleId));
  await expect.poll(() => page.evaluate(() => (window as unknown as { __msgs: string[] }).__msgs)).toContain('request_sent');
  await page.waitForTimeout(500);
  expect(await gtagCalls(page)).toHaveLength(0);
  expect(await dataLayer(page)).toHaveLength(0);
  // An invalid Ads conversion attribute is ignored too.
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await openHost(page, origin, {}, true,
    `<script src="${origin}/widget.js" data-company="${DEMO_COMPANY_ID}" data-lang="${LOCALE}" data-vehicles="${vehicleId}" data-analytics="gtag" data-ads-conversion="AW-x/y z" async></script>`);
  await sendFromWidget(widgetFrame(page, origin), requestSent(vehicleId));
  await expect.poll(async () => (await gtagCalls(page)).map((c) => c[1]), { timeout: 10_000 }).toContain('camperflow_request_sent');
  expect((await gtagCalls(page)).some((c) => c[1] === 'conversion')).toBe(false);
});

test('staff add analytics in the embed builder; the help page lists the events', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await page.goto(`/${LOCALE}/staff/addons`);
  const builder = page.getByTestId('widget-embed-builder');
  await expect(builder).toBeVisible({ timeout: 60_000 });
  const code = builder.getByTestId('embed-code');
  await expect(code).not.toContainText('data-analytics');

  await builder.getByTestId('embed-analytics-mode').selectOption('datalayer');
  await expect(code).toContainText('data-analytics="datalayer"');
  await builder.getByTestId('embed-ads-conversion').fill('not-a-conversion');
  await expect(builder.getByTestId('embed-ads-invalid')).toBeVisible();
  await expect(code).not.toContainText('data-ads-conversion');
  await builder.getByTestId('embed-ads-conversion').fill(ADS);
  await expect(builder.getByTestId('embed-ads-invalid')).toHaveCount(0);
  await expect(code).toContainText(`data-ads-conversion="${ADS}"`);
  await builder.getByTestId('embed-analytics-mode').selectOption('none');
  await expect(code).not.toContainText('data-analytics');

  await builder.getByTestId('embed-analytics-help').click();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/help/analytics$`), { timeout: 30_000 });
  const help = page.getByTestId('analytics-help');
  await expect(help).toBeVisible({ timeout: 30_000 });
  for (const e of ['widget_opened', 'dates_selected', 'request_sent', 'enquiry_sent']) {
    await expect(help.getByTestId('analytics-help-events')).toContainText(`camperflow_${e}`);
  }
  await expect(help.getByTestId('analytics-help-datalayer')).toContainText('camperflow_value');
  await expect(help.getByTestId('analytics-help-own-code')).toContainText(`e.origin !== "${origin}"`);
});
