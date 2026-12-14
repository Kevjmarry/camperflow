import { test, expect, type Page, type FrameLocator } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { widgetDirectLink, widgetLoaderSnippet, type WidgetEmbedOptions } from '../../../lib/widget/embedSnippet';

// Widget embed options: per-embed vehicles / colour / header on the widget page, the loader
// script (inline, popup button, side tab, floating button), and the staff embed builder.
// Demo companies only. The widget switch and vehicle list are read, switched on for the run and
// put back exactly as they were.

const LOCALE = 'en';

/** A van is listed: on a phone in the van picker (widget-phone-van), on wider screens as visible text. */
async function vanShown(scope: Page | FrameLocator, name: string) {
  await expect(async () => {
    if (await scope.getByTestId('widget-phone-van').locator('option', { hasText: name }).count()) return;
    await expect(scope.getByText(name).first()).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 30_000 });
}
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

let db: SupabaseClient;
let original: { widget_public_enabled: boolean; widget_show_header: boolean | null } | null = null;
let vehicles: { id: string; name: string }[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data } = await db.from('company_settings').select('widget_public_enabled, widget_show_header, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  original = { widget_public_enabled: data!.widget_public_enabled, widget_show_header: data!.widget_show_header };
  const listed = (data!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id, name').eq('company_id', DEMO_COMPANY_ID).order('name');
  if (listed.length) q = q.in('id', listed);
  vehicles = ((await q).data ?? []) as { id: string; name: string }[];
  expect(vehicles.length, 'the demo widget needs at least one vehicle').toBeGreaterThan(0);
  expect((await db.from('company_settings').update({ widget_public_enabled: true, widget_show_header: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

// ── Pure helpers ─────────────────────────────────────────────────────────────

test('the code and link carry only valid settings', () => {
  const o: WidgetEmbedOptions = {
    companyId: DEMO_COMPANY_ID, locale: 'de', mode: 'tab', vehicleIds: [UNKNOWN_ID],
    color: '#AbCdEf', hideHeader: true, label: 'Book "now" <b>', position: 'left',
  };
  const code = widgetLoaderSnippet('https://x.example/', o);
  expect(code).toBe(`<script src="https://x.example/widget.js" data-company="${DEMO_COMPANY_ID}" data-mode="tab" data-lang="de" data-vehicles="${UNKNOWN_ID}" data-color="#abcdef" data-header="0" data-label="Book &quot;now&quot; &lt;b&gt;" data-position="left" async></script>`);
  expect(widgetLoaderSnippet('https://x.example', { companyId: DEMO_COMPANY_ID, locale: 'en', mode: 'inline', color: 'red', label: 'x' }))
    .toBe(`<script src="https://x.example/widget.js" data-company="${DEMO_COMPANY_ID}" data-lang="en" async></script>`);
  expect(widgetDirectLink('https://x.example', { companyId: DEMO_COMPANY_ID, locale: 'sk', vehicleIds: [UNKNOWN_ID], color: '#00ff00', hideHeader: true }))
    .toBe(`https://x.example/sk/widget/${DEMO_COMPANY_ID}?vehicles=${UNKNOWN_ID}&color=00ff00&header=0`);
});

// ── Widget page settings ─────────────────────────────────────────────────────

test('?vehicles narrows the widget to those vehicles; unknown ids are ignored', async ({ page }) => {
  const one = vehicles[0];
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${one.id}`);
  // One vehicle: the widget shows that vehicle's calendar (no vehicle names, no vehicle picker).
  await expect(page.getByTestId('widget-header')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#wf-vehicle')).toHaveCount(0);
  for (const other of vehicles.slice(1)) await expect(page.getByText(other.name, { exact: true })).toHaveCount(0);

  // Only unknown ids (e.g. another company's vehicle): the company's normal list is shown.
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${UNKNOWN_ID}`);
  // On a phone the vans are in a picker (widget-phone-van); on wider screens their names show.
  if (vehicles.length > 1) for (const v of vehicles.slice(0, 3)) await vanShown(page, v.name);
});

test('?color sets the accent colour only for a valid hex; ?header=0 hides the header', async ({ page }) => {
  const theme = async (q: string) => {
    await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}${q}`);
    await vanShown(page, vehicles[0].name);
    return page.evaluate(() => [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').find((c) => c.includes('--wt-brand:')) ?? '');
  };
  expect(await theme('?color=ff0000')).toContain('--wt-brand: 255 0 0;');
  const bad = await theme('?color=' + encodeURIComponent('red;}body{display:none'));
  expect(bad).toContain('--wt-brand:');
  expect(bad).not.toContain('display:none');
  expect(bad).not.toContain('--wt-brand: 255 0 0;');

  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?header=0`);
  await vanShown(page, vehicles[0].name);
  await expect(page.getByTestId('widget-header')).toHaveCount(0);
});

// ── The loader script on a stand-in website ──────────────────────────────────

async function host(page: Page, origin: string, body: string) {
  // Served on the preview origin, like widget-autoheight.spec: Vercel preview protection only
  // lets the widget iframe in with the CI login cookie.
  const url = `${origin}/__e2e-widget-embed-host`;
  await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body style="margin:0;min-height:1200px"><p>Website</p>${body}</body></html>` }));
  await page.goto(url);
}

test('inline: the loader puts the widget in the page and sizes it', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await host(page, origin, widgetLoaderSnippet(origin, { companyId: DEMO_COMPANY_ID, locale: LOCALE, mode: 'inline', vehicleIds: [vehicles[0].id] }));
  const iframe = page.locator('iframe[data-camperflow-widget="inline"]');
  await expect(iframe).toHaveCount(1);
  expect(await iframe.getAttribute('src')).toBe(`${origin}/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicles[0].id}`);
  await expect.poll(() => iframe.evaluate((f: HTMLIFrameElement) => parseInt(f.style.height || '0', 10)), { timeout: 30_000 }).toBeGreaterThan(100);
});

for (const mode of ['popup', 'tab', 'floating'] as const) {
  test(`${mode}: the button opens the widget in a window that closes with Esc and ✕`, async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    await host(page, origin, widgetLoaderSnippet(origin, { companyId: DEMO_COMPANY_ID, locale: LOCALE, mode, label: `Book ${mode}`, color: '#123456' }));
    const trigger = page.locator(`button[data-camperflow-trigger="${mode}"]`);
    await expect(trigger).toHaveText(`Book ${mode}`);
    if (mode !== 'popup') expect(await trigger.evaluate((b) => getComputedStyle(b).position)).toBe('fixed');
    await expect(page.locator('iframe[data-camperflow-widget]')).toHaveCount(0); // nothing loads until opened

    await trigger.click();
    const overlay = page.locator('[data-camperflow-overlay]');
    await expect(overlay).toBeVisible();
    await expect(overlay).toHaveAttribute('role', 'dialog');
    const widget = page.frameLocator('iframe[data-camperflow-widget="popup"]');
    await vanShown(widget, vehicles[0].name);

    await page.keyboard.press('Escape');
    await expect(overlay).toBeHidden();
    await trigger.click();
    await expect(overlay).toBeVisible();
    await overlay.locator('[data-camperflow-close]').click();
    await expect(overlay).toBeHidden();
  });
}

test('a missing or invalid company id adds nothing to the page', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await host(page, origin, `<script src="${origin}/widget.js" data-company="nope" data-mode="floating" async></script>`);
  await page.waitForLoadState('networkidle');
  await expect(page.locator('[data-camperflow-trigger], iframe[data-camperflow-widget]')).toHaveCount(0);
});

// ── Staff embed builder ──────────────────────────────────────────────────────

test('staff build the code and direct link on the Add-ons page', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await page.goto(`/${LOCALE}/staff/addons`);
  const builder = page.getByTestId('widget-embed-builder');
  await expect(builder).toBeVisible({ timeout: 60_000 });
  await expect(builder.getByTestId('embed-code')).toHaveText(`<script src="${origin}/widget.js" data-company="${DEMO_COMPANY_ID}" data-lang="${LOCALE}" async></script>`);

  await builder.getByTestId('embed-mode-popup').check();
  await builder.getByTestId('embed-label').fill('Reserve');
  await builder.getByTestId('embed-lang').selectOption('de');
  await builder.getByTestId('embed-hide-header').check();
  const code = builder.getByTestId('embed-code');
  await expect(code).toContainText('data-mode="popup"');
  await expect(code).toContainText('data-lang="de"');
  await expect(code).toContainText('data-label="Reserve"');
  await expect(code).toContainText('data-header="0"');
  await expect(builder.getByTestId('embed-link')).toHaveValue(`${origin}/de/widget/${DEMO_COMPANY_ID}?header=0`);

  if (vehicles.length > 1) {
    await builder.getByTestId(`embed-vehicle-${vehicles[0].id}`).check();
    await expect(code).toContainText(`data-vehicles="${vehicles[0].id}"`);
    await expect(builder.getByTestId('embed-link')).toHaveValue(`${origin}/de/widget/${DEMO_COMPANY_ID}?vehicles=${vehicles[0].id}&header=0`);
  }

  // The email draft carries the exact code; nothing is sent by CamperFlow.
  const href = await builder.getByTestId('embed-email').getAttribute('href');
  expect(href!.startsWith('mailto:?subject=')).toBe(true);
  expect(decodeURIComponent(href!.split('&body=')[1])).toContain(await code.innerText());
});

test('direct link with preselected dates; developer section with the Google Analytics code', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await page.goto(`/${LOCALE}/staff/addons`);
  const builder = page.getByTestId('widget-embed-builder');
  await expect(builder).toBeVisible({ timeout: 60_000 });
  const link = builder.getByTestId('embed-link');
  const base = `${origin}/${LOCALE}/widget/${DEMO_COMPANY_ID}`;
  const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const from = iso(60);
  const to = iso(67);

  // Valid dates go into the link; the website code (loader and iframe) never carries dates.
  await builder.getByTestId('embed-from').fill(from);
  await builder.getByTestId('embed-to').fill(to);
  await expect(link).toHaveValue(`${base}?from=${from}&to=${to}`);
  await expect(builder.getByTestId('embed-code')).not.toContainText('from=');
  await expect(builder.getByTestId('embed-dates-invalid')).toHaveCount(0);

  // A return before the pickup: left out of the link, with a note.
  await builder.getByTestId('embed-to').fill(iso(50));
  await expect(link).toHaveValue(base);
  await expect(builder.getByTestId('embed-dates-invalid')).toBeVisible();
  await builder.getByTestId('embed-from').fill('');
  await builder.getByTestId('embed-to').fill('');
  await expect(link).toHaveValue(base);

  // Developer section: a dates example and the GA code bound to the CamperFlow origin.
  const dev = builder.getByTestId('embed-developer');
  await dev.locator('summary').click();
  await expect(dev.getByTestId('embed-dev-dates-example')).toContainText('from=2027-07-01&to=2027-07-08');
  const ga = dev.getByTestId('embed-analytics-code');
  await expect(ga).toContainText(`e.origin !== "${origin}"`);
  await expect(ga).toContainText('camperflow-widget-event');
  await expect(ga).toContainText('gtag("event", "camperflow_" + e.data.event');

  // The email draft for the developer includes the GA code too.
  const href = await builder.getByTestId('embed-email').getAttribute('href');
  expect(decodeURIComponent(href!.split('&body=')[1])).toContain('camperflow-widget-event');
});
