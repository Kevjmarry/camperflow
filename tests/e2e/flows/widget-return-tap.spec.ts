import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { freeRun } from '../fixtures/widget-days';
import { widgetEmbedSnippet } from '../../../lib/widget/embedSnippet';

// Widget calendar taps (Epic 2026-12-13, Kevin 2026-12-23): a tap never scrolls straight away from
// the calendar (only once the dates have settled for 1.5 s, Kevin 2026-12-27; tests at the end). A pickup tap chooses the minimum stay at once and opens the form in place; later taps
// extend the trip; a mouse previews it. Nothing is sent. Alpine demo companies only; the widget
// settings it switches on are put back afterwards.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let vehicleId: string;
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
let seededRateId = '';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  const { data: v } = await q;
  expect(v?.length, 'demo widget needs a vehicle').toBe(1);
  vehicleId = v![0].id;
  // Days without a price are not bookable; Demo B's van may have none, so give it a test base price (removed after).
  const { data: base } = await db.from('vehicle_rates').select('id').eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vehicleId).is('season_id', null).limit(1);
  if (!base?.length) {
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: null, price: 100 }).select('id').single();
    expect(r.error).toBeNull();
    seededRateId = r.data!.id as string;
  }
  const on = await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
  if (seededRateId) await db.from('vehicle_rates').delete().eq('id', seededRateId).eq('company_id', DEMO_COMPANY_ID);
});

test('a pickup tap chooses the minimum stay and opens the form in place; later taps extend, never below the minimum', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 }); // month calendar (phone view)
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  const run = await freeRun(page);
  const from = run[0];

  const day = (d: string) => page.locator(`[data-testid="widget-day"][data-date="${d}"]`);
  await day(from).scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  await day(from).click();
  // Both days chosen at once: the shortest stay the price list allows; the form opens with the price.
  await expect(page.locator('#wf-pickup')).toBeVisible();
  await expect(page.locator('#wf-pickup')).toHaveValue(from);
  const minReturn = await page.locator('#wf-return').inputValue();
  expect(minReturn > from, `return ${minReturn} after pickup ${from}`).toBe(true);
  await expect(day(minReturn)).toHaveAttribute('data-selected', 'return');
  await expect(page.getByTestId('widget-start-again')).toHaveText('→ Shortest stay chosen. Tap a later day for a longer trip.');
  await expect(page.getByTestId('widget-pick-return')).toHaveCount(0);
  await page.waitForTimeout(400); // a smooth scroll would have started by now
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThan(5);

  // Kevin 2026-12-25: a green arrow on the day after says the trip can be longer; chosen days are green.
  const next = new Date(Date.parse(`${minReturn}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  if (run.includes(next)) await expect(day(next).getByTestId('widget-extend-arrow')).toBeVisible();
  await expect(page.getByTestId('widget-extend-arrow')).toHaveCount(run.includes(next) ? 1 : 0);
  await test.info().attach('shortest stay with the arrow (phone)', { body: await page.screenshot(), contentType: 'image/png' });

  // A later day extends the trip.
  const later = run.find((d) => d > minReturn)!;
  await day(later).click();
  await expect(page.locator('#wf-return')).toHaveValue(later);
  await expect(page.getByTestId('widget-extend-arrow')).toHaveCount(0);
  await expect(page.getByTestId('widget-start-again')).toHaveText('Tap another later day to change the return day, or the pickup day to clear.');

  // A day inside the minimum gives the minimum back, not a shorter stay.
  if (run[1] < minReturn) {
    await day(run[1]).click();
    await expect(page.locator('#wf-return')).toHaveValue(minReturn);
  }
});

test('mouse: hovering a later day previews the longer trip; the clear chip sits above the calendar', async ({ page, isMobile }) => {
  test.skip(isMobile, 'hover is for mouse screens');
  await page.setViewportSize({ width: 600, height: 900 }); // month calendar with a mouse (one van wider = timeline)
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('widget-clear-dates')).toHaveCount(0);
  const run = await freeRun(page);
  const day = (d: string) => page.locator(`[data-testid="widget-day"][data-date="${d}"]`);
  await day(run[0]).click();
  const minReturn = await page.locator('#wf-return').inputValue();
  const later = run.find((d) => d > minReturn)!;
  await day(later).hover();
  await expect(day(later)).toHaveAttribute('data-selected', 'preview');
  await page.mouse.move(0, 0);
  await expect(day(later)).not.toHaveAttribute('data-selected', 'preview');

  const chip = page.getByTestId('widget-clear-dates');
  await expect(chip).toContainText('Clear dates');
  const chipBox = (await chip.boundingBox())!;
  const monthsBox = (await page.getByTestId('widget-months').boundingBox())!;
  expect(chipBox.y + chipBox.height).toBeLessThanOrEqual(monthsBox.y + 1); // in the bar above the months
  await chip.click();
  await expect(page.getByTestId('widget-clear-dates')).toHaveCount(0);
  await expect(page.locator('#wf-return')).toHaveValue('');
});

test('the timeline is one white surface, so its top-left corner never stands out on a tinted page', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  const tl = page.getByTestId('widget-timeline');
  await expect(tl.or(page.getByTestId('widget-day').first())).toBeVisible({ timeout: 60_000 });
  test.skip((await tl.count()) === 0, 'only one van in the demo widget (month calendar)');
  await expect(tl).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

test('guests (Kevin 2026-12-25): adults + children together stop at the van\'s seats, said straight away and the request can\'t be sent', async ({ page }) => {
  const { data: v } = await db.from('vehicles').select('seats').eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID).single();
  const before = (v?.seats ?? null) as number | null;
  expect((await db.from('vehicles').update({ seats: 4 }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
    await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
    const run = await freeRun(page);
    await page.locator(`[data-testid="widget-day"][data-date="${run[0]}"]`).click();
    const adults = page.getByTestId('request-adults'), children = page.getByTestId('request-children');
    await adults.fill('3');
    await expect(children).toHaveAttribute('max', '1'); // the box stops at the seats left
    await children.fill('2');
    await expect(page.getByTestId('request-seats-over')).toBeVisible();
    await expect(page.getByTestId('request-submit')).toBeDisabled();
    await children.fill('1');
    await expect(page.getByTestId('request-seats-over')).toHaveCount(0);
    await expect(page.getByTestId('request-seats-note')).toBeVisible();
    await expect(adults).toHaveAttribute('max', '3');
  } finally {
    await db.from('vehicles').update({ seats: before }).eq('id', vehicleId).eq('company_id', DEMO_COMPANY_ID);
  }
});

// Kevin 2026-12-27 (EpicVans): once both days are chosen and stay unchanged for 1.5 s, the form's
// heading comes into view; inside a website the widget asks the website to scroll (same message
// as "Request booking"). A quick second tap restarts the wait, so it scrolls once per choice.
test('own page: after the dates settle, the form heading scrolls into view (not straight away)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}`);
  await expect(page.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  const run = await freeRun(page);
  const day = (d: string) => page.locator(`[data-testid="widget-day"][data-date="${d}"]`);
  await day(run[0]).scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  await day(run[0]).click();
  await expect(page.locator('#wf-pickup')).toHaveValue(run[0]);
  await page.waitForTimeout(700); // still choosing: nothing moves yet
  expect(Math.abs((await page.evaluate(() => window.scrollY)) - before)).toBeLessThan(5);
  // The form's heading (the h2 just above the trip fields).
  const formTop = () => page.locator('#wf-pickup').evaluate((el) => {
    let n: Element | null = el
    while (n && !n.querySelector(':scope > h2')) n = n.parentElement
    return (n?.querySelector(':scope > h2') ?? el).getBoundingClientRect().top
  });
  await expect.poll(formTop, { timeout: 8_000 }).toBeLessThan(120);
  expect(await formTop()).toBeGreaterThan(-40);
});

test("inside a website's frame: one scroll message per settled choice, none after a pickup tap alone", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 390, height: 844 }); // month calendar inside the frame
  const origin = new URL(baseURL!).origin;
  const hostUrl = `${origin}/__e2e-widget-dates-scroll-host`;
  const snippet = widgetEmbedSnippet(origin, LOCALE, DEMO_COMPANY_ID).replace(`/widget/${DEMO_COMPANY_ID}"`, `/widget/${DEMO_COMPANY_ID}?vehicles=${vehicleId}"`);
  await page.route(hostUrl, (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"><div style="height:200px">Website header</div>${snippet}<div style="height:1200px">Website footer</div>
      <script>window.__msgs = []; addEventListener('message', (e) => { if (e.data && e.data.type === 'camperflow-widget-scroll') window.__msgs.push(e.data); });</script></body></html>`,
  }));
  await page.goto(hostUrl);
  const frame = page.frameLocator('iframe[data-camperflow-widget]');
  await expect(frame.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  type W = { __msgs: { top: number }[] };
  const sent = () => page.evaluate(() => (window as unknown as W).__msgs.length);
  const run = await freeRun(frame as unknown as Parameters<typeof freeRun>[0]);
  const day = (d: string) => frame.locator(`[data-testid="widget-day"][data-date="${d}"]`);
  await day(run[0]).click();
  await expect(frame.locator('#wf-pickup')).toHaveValue(run[0]);
  const minReturn = await frame.locator('#wf-return').inputValue();
  // A quick second tap (still choosing) restarts the wait: no message in between.
  await page.waitForTimeout(600);
  const later = run.find((d) => d > minReturn)!;
  await day(later).click();
  await expect(frame.locator('#wf-return')).toHaveValue(later);
  await page.waitForTimeout(900);
  expect(await sent()).toBe(0);
  // Settled: exactly one message, pointing at the form inside the frame.
  await expect.poll(sent, { timeout: 8_000 }).toBe(1);
  expect(await page.evaluate(() => (window as unknown as W).__msgs[0].top)).toBeGreaterThan(0);
  await page.waitForTimeout(2_000);
  expect(await sent()).toBe(1);
  // Tapping the pickup day clears the dates: nothing more is sent.
  await day(run[0]).click();
  await expect(frame.locator('#wf-return')).toHaveValue('');
  await page.waitForTimeout(2_500);
  expect(await sent()).toBe(1);
});
