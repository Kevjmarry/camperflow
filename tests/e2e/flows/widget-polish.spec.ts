import { test, expect, type Page } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { widgetEmbedSnippet } from '../../../lib/widget/embedSnippet';
import { ensureBaseRates, removeRates } from '../fixtures/widget-rates';

// Widget polish (Kevin 2026-12-26, Cowork EpicVans device check):
// 1. Readable colours: text on the brand colour turns dark or white, whichever reads (Epic gold
//    with white was 2.17:1); brand-coloured links use a darker shade.
// 2. The running total shows under the trip (and extras), with "See details" jumping to the estimate.
// 3. Opened by its own link: a total bar stays on screen until the estimate is in view, and a
//    back-to-top button shows once scrolled far. "Back to dates" sits under Send.
// 4. Inside a website's frame the website scrolls: "See details" asks it to (camperflow-widget-scroll).
// 5. Small text links get a 44 px tap area on phones.
// Demo companies only; nothing is created. Widget settings are put back afterwards.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const BASE = Date.UTC(2097, 5, 1) + (Math.floor(Date.now() / 4096) % 300) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let vehicleId = '';
let seededRates: string[] = [];
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data: s } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  if (listed.length) vq = vq.in('id', listed);
  vehicleId = (await vq).data![0].id as string;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  seededRates = await ensureBaseRates(db); // Demo B has no prices: no estimate without them
});

test.afterAll(async () => {
  if (db) await removeRates(db, seededRates);
  if (db && original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

async function fillTrip(page: Page) {
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(d(30));
  await page.locator('#wf-return').fill(d(37));
  await page.getByTestId('request-adults').fill('2');
}

const inView = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => {
  const r = el.getBoundingClientRect();
  return r.top < window.innerHeight && r.bottom > 0;
});

// WCAG contrast of two "rgb(r, g, b)" strings.
function ratio(a: string, b: string): number {
  const lum = (s: string) => {
    const [r, g, bl] = (s.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number).map((c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test('light brand colour (EpicVans gold): button text and links are readable (4.5:1)', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?color=CEAB6A`);
  await fillTrip(page);
  const btn = page.getByTestId('request-submit');
  await expect(btn).toBeEnabled({ timeout: 30_000 });
  const [fg, bg] = await btn.evaluate((el) => { const s = getComputedStyle(el); return [s.color, s.backgroundColor]; });
  expect(ratio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  const link = page.getByTestId('wf-add-contact');
  const linkColor = await link.evaluate((el) => getComputedStyle(el).color);
  expect(ratio(linkColor, 'rgb(255, 255, 255)'), linkColor).toBeGreaterThanOrEqual(4.5);
});

test('running total under the trip matches the estimate; "See details" jumps to it', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await fillTrip(page);
  const inline = page.getByTestId('wf-inline-total-trip');
  await expect(inline).toContainText('Estimated total:', { timeout: 30_000 });
  const total = (await page.getByTestId('quote-total').textContent())!.trim();
  await expect(inline).toContainText(total);
  await inline.scrollIntoViewIfNeeded();
  await page.getByTestId('wf-inline-total-trip-details').click();
  await expect.poll(() => inView(page, 'widget-quote'), { timeout: 10_000 }).toBe(true);
});

test('direct link: total bar stays on screen until the estimate shows; back-to-top and "Back to dates" work', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await fillTrip(page);
  await page.getByTestId('wf-section-trip').scrollIntoViewIfNeeded();
  const bar = page.getByTestId('wf-float-total');
  if (!(await inView(page, 'widget-quote'))) {
    await expect(bar).toBeVisible({ timeout: 10_000 });
    await expect(bar).toContainText((await page.getByTestId('quote-total').textContent())!.trim());
    await bar.click();
    await expect.poll(() => inView(page, 'widget-quote'), { timeout: 10_000 }).toBe(true);
    await expect(bar).toHaveCount(0);
  }
  // Far down: back-to-top shows and goes back up.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const up = page.getByTestId('wf-back-to-top');
  await expect(up).toBeVisible({ timeout: 10_000 });
  const box = (await up.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  await up.click();
  await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 10_000 }).toBeLessThan(100);
  // "Back to dates" under Send does the same.
  await page.getByTestId('wf-back-to-dates').scrollIntoViewIfNeeded();
  await page.getByTestId('wf-back-to-dates').click();
  await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 10_000 }).toBeLessThan(100);
});

test("inside a website's frame (real embed code): no floating bar; See details scrolls the website to the estimate", async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  // Stand-in website on the preview origin (see widget-autoheight.spec.ts: preview protection).
  const hostUrl = `${origin}/__e2e-widget-polish-host`;
  await page.route(hostUrl, (route) => route.fulfill({
    contentType: 'text/html',
    // A real website's phone viewport tag (without it the phone shows the page zoomed out, and the
    // on-screen check below measures in unzoomed pixels); a footer so the page can scroll that far.
    body: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"><div style="height:400px">Website header</div>${widgetEmbedSnippet(origin, LOCALE, DEMO_COMPANY_ID)}<div style="height:1200px">Website footer</div>
      <script>window.__msgs = []; addEventListener('message', (e) => { if (e.data && e.data.type === 'camperflow-widget-scroll') window.__msgs.push(e.data); });</script></body></html>`,
  }));
  await page.goto(hostUrl);
  const frame = page.frameLocator('iframe[data-camperflow-widget]');
  type W = { __msgs: { top: number }[] };
  const sentCount = () => page.evaluate(() => (window as unknown as W).__msgs.length);
  await frame.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(frame.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  // EpicVans 2026-12-27: "Request booking" also asks the website to scroll (so a sticky menu is allowed for).
  await expect.poll(sentCount, { timeout: 10_000 }).toBeGreaterThan(0);
  const afterOpen = await sentCount();
  const select = frame.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await frame.locator('#wf-pickup').fill(d(30));
  await frame.locator('#wf-return').fill(d(37));
  await frame.getByTestId('request-adults').fill('2');
  await expect(frame.getByTestId('wf-inline-total-trip')).toBeVisible({ timeout: 30_000 });
  await expect(frame.getByTestId('wf-float-total')).toHaveCount(0);
  await expect(frame.getByTestId('wf-back-to-top')).toHaveCount(0);
  await frame.getByTestId('wf-inline-total-trip-details').click();
  await expect.poll(sentCount, { timeout: 10_000 }).toBeGreaterThan(afterOpen);
  expect(await page.evaluate((i) => (window as unknown as W).__msgs[i].top, afterOpen)).toBeGreaterThan(0);
  // The embed script scrolls the website so the estimate is on screen.
  const quoteOnScreen = async () => {
    const box = await frame.getByTestId('widget-quote').boundingBox();
    const vh = page.viewportSize()!.height;
    return !!box && box.y < vh && box.y + box.height > 0;
  };
  await expect.poll(quoteOnScreen, { timeout: 10_000 }).toBe(true);
});

test('phones: small text links have a 44 px tap area', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await fillTrip(page);
  for (const id of ['wf-add-contact', 'wf-back-to-dates', 'wf-inline-total-trip-details']) {
    const h = (await page.getByTestId(id).boundingBox())!.height;
    expect(h, id).toBeGreaterThanOrEqual(44);
  }
});

test('phone: a van picked in the form moves the van picker above the calendar (Cowork 2026-12-26)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  const picker = page.getByTestId('widget-phone-van');
  await expect(picker).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  const formVan = page.locator('#wf-vehicle');
  await expect(formVan).toBeVisible({ timeout: 30_000 });
  const ids = (await formVan.locator('option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).filter(Boolean);
  test.skip(ids.length < 2, 'needs two vans in the widget');
  const current = await picker.inputValue();
  const other = ids.find((id) => id !== current) ?? ids[1];
  await formVan.selectOption(other);
  await expect(picker).toHaveValue(other);
  // And back the other way: the picker still moves the form.
  await picker.selectOption(ids[0] === other ? ids[1] : ids[0]);
  await expect(formVan).toHaveValue(ids[0] === other ? ids[1] : ids[0]);
});
