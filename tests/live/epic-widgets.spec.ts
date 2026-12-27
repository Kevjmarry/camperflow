import { test, expect, type Page, type FrameLocator } from '@playwright/test';

// Live check of the EpicVans booking widgets (Kevin, 2026-12-21): the real site epicvans.sk with the
// live CamperFlow widget in its iframes, on Pixel 7, iPhone 13 and desktop. READ-ONLY: no request,
// enquiry or voucher is ever sent (those calls are blocked below) and no code is typed, so Epic's
// data is not touched. Checks: every page shows its widget, the calendar picks, unselects and clears
// dates, the form opens with prices, the iframe grows with it, VIP + "Starlink bez limitu" follows the
// seasons (offered in March, not in July), the discount-code box is there.

const SITE = 'https://epicvans.sk';
const APP = 'https://app.camperflow.io';
const EPIC = '4063a887-f41f-4200-bf93-9eceeb7123d6';
const DUCATO = '2498efab-6181-4849-9735-a94f98d20c9a';
const VIP = '171cd02f-83d5-4fc7-9076-c315a2a262e8';
const STARLINK = '5375d453-0888-447a-87f1-cdbe96339688';
const STARLINK_UNLIMITED = 'e5ca192a-8886-44db-b4d2-cd23b2eb7c06';

const PAGES: { path: string; vehicle?: string; lang: 'sk' | 'en' }[] = [
  { path: '/rezervacia', lang: 'sk' },
  { path: '/prenajom-karavanu/fiat-ducato-250', vehicle: DUCATO, lang: 'sk' },
  { path: '/prenajom-karavanu/laika-kosmo-h-1319', vehicle: 'b40c7c27-1aac-40b3-80fb-5c52a43538d8', lang: 'sk' },
  { path: '/prenajom-karavanu/rimor-kilig-73-plus', vehicle: '9abe71c0-b97a-4c2f-be43-67ec8b294b40', lang: 'sk' },
  { path: '/prenajom-karavanu/rimor-kilig-78-plus', vehicle: '9298fb4e-9d71-4bcd-aee1-2bd04f7210bf', lang: 'sk' },
  { path: '/en/booking', lang: 'en' },
  { path: '/en/motorhome-rental/fiat-ducato-250', vehicle: DUCATO, lang: 'en' },
  { path: '/en/motorhome-rental/laika-kosmo-h-1319', vehicle: 'b40c7c27-1aac-40b3-80fb-5c52a43538d8', lang: 'en' },
  { path: '/en/motorhome-rental/rimor-kilig-73-plus', vehicle: '9abe71c0-b97a-4c2f-be43-67ec8b294b40', lang: 'en' },
  { path: '/en/motorhome-rental/rimor-kilig-78-plus', vehicle: '9298fb4e-9d71-4bcd-aee1-2bd04f7210bf', lang: 'en' },
];

/** Never send anything to Epic: block every widget send, and fail loudly if one is tried. */
async function guard(page: Page) {
  const sent: string[] = [];
  await page.route(/app\.camperflow\.io\/api\/widget\//, (route) => {
    if (route.request().method() !== 'GET') { sent.push(route.request().url()); return route.abort(); }
    return route.continue();
  });
  await page.route(/\/rest\/v1\/rpc\/(check_discount_code|check_voucher_code)/, (route) => route.abort());
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { sent, errors };
}

const widgetFrame = (page: Page) => page.frameLocator(`iframe[src*="${APP.replace('https://', '')}/"][src*="/widget/${EPIC}"]`);

async function openSite(page: Page, path: string) {
  const res = await page.goto(`${SITE}${path}`, { waitUntil: 'domcontentloaded' });
  expect(res?.status(), `${path} loads`).toBeLessThan(400);
  // epicvans.sk shows its cookie banner a moment after load, over the widget: refuse all (a real
  // guest closes it too). isVisible() doesn't wait, so wait for the button itself.
  const refuse = page.getByRole('button', { name: /Odmietnuť všetko|Reject all|Odmietnuť|Iba nevyhnutné|Only necessary/i }).first();
  if (await refuse.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true, () => false)) {
    await refuse.click();
    await expect(page.locator('#evc-consent')).toBeHidden({ timeout: 5_000 }).catch(() => {});
  }
  const iframe = page.locator(`iframe[src*="/widget/${EPIC}"]`).first();
  await iframe.scrollIntoViewIfNeeded();
  await expect(iframe).toBeVisible({ timeout: 60_000 });
  return { iframe, w: widgetFrame(page) };
}

/** A free 7-night trip in the month calendar: every day from pickup to return free (Epic's minimum
 *  stay is several days, so two neighbouring days are refused, rightly). Pages forward if needed. */
async function freeDays(w: FrameLocator, after = ''): Promise<[string, string]> {
  const NIGHTS = 7;
  const shown = () => w.getByTestId('widget-day').evaluateAll((els, [after, nights]) => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const min = after && after > tomorrow ? after : tomorrow;
    const free = new Set(els.filter((e) => (e as HTMLElement).style.cursor === 'pointer' && (e.getAttribute('data-date') ?? '') > min)
      .map((e) => e.getAttribute('data-date')!));
    const plus = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    for (const d of [...free].sort()) {
      let ok = true;
      for (let i = 1; i <= Number(nights) && ok; i++) ok = free.has(plus(d, i));
      if (ok) return [d, plus(d, Number(nights))];
    }
    return [];
  }, [after, String(NIGHTS)] as const);
  let trip = await shown();
  const next = w.getByTestId('widget-month-next');
  for (let i = 0; i < 14 && trip.length < 2 && (await next.count()) && (await next.isEnabled()); i++) {
    await next.click();
    trip = await shown();
  }
  expect(trip.length, `a free ${NIGHTS}-night trip in the booking window`).toBe(2);
  return [trip[0], trip[1]];
}

for (const p of PAGES) {
  test(`${p.path}: the widget shows, framed and sized by the site, no errors`, async ({ page }) => {
    const { sent, errors } = await guard(page);
    const { iframe, w } = await openSite(page, p.path);
    const src = (await iframe.getAttribute('src')) ?? '';
    expect(src).toContain(`${APP}/${p.lang}/widget/${EPIC}`);
    if (p.vehicle) expect(src).toContain(`vehicles=${p.vehicle}`);
    await expect(w.getByTestId('widget-root')).toBeVisible({ timeout: 60_000 });
    // Calendar (one van, or a phone) or the all-vans timeline.
    await expect(w.getByTestId('widget-calendar').or(w.getByTestId('widget-timeline')).first()).toBeVisible({ timeout: 60_000 });
    await expect(w.getByTestId('widget-pick-start')).toBeVisible();
    // The site gives the iframe the widget's height (no inner scroll box of a few px).
    const box = await iframe.boundingBox();
    expect(box!.height, 'iframe height follows the widget').toBeGreaterThan(300);
    expect(sent).toEqual([]);
    expect(errors, `page errors: ${errors.join(' | ')}`).toEqual([]);
  });
}

test('van page: tap pickup, tap it again to unselect, choose both days, clear dates, choose again; the form opens with a price', async ({ page }) => {
  const { sent, errors } = await guard(page);
  const { iframe, w } = await openSite(page, '/prenajom-karavanu/fiat-ducato-250');
  await expect(w.getByTestId('widget-calendar').or(w.getByTestId('widget-timeline')).first()).toBeVisible({ timeout: 60_000 });
  test.skip(await w.getByTestId('widget-timeline').isVisible(), 'desktop: one van shows the timeline (#212); the all-vans test covers it');
  await expect(w.getByTestId('widget-day').first()).toBeVisible({ timeout: 60_000 });
  const [from, to] = await freeDays(w);
  const day = (d: string) => w.locator(`[data-testid="widget-day"][data-date="${d}"]`);

  // One tap picks the minimum stay (#212, Kevin 2026-12-23), or only the pickup day when those days aren't free.
  await day(from).click();
  await expect(w.getByTestId('widget-clear-dates')).toBeVisible();
  await expect(w.getByTestId('widget-chosen').or(w.getByTestId('widget-pick-return')).first()).toBeVisible();
  await day(from).click(); // second tap on the pickup day: unselected
  await expect(w.getByTestId('widget-pick-start')).toBeVisible();
  await expect(w.getByTestId('widget-chosen')).toHaveCount(0);
  await expect(w.getByTestId('widget-pick-return')).toHaveCount(0);

  await day(from).click();
  await expect(w.locator('#wf-pickup')).toHaveValue(from, { timeout: 30_000 });
  await expect(w.getByTestId('widget-chosen').or(w.getByTestId('widget-pick-return')).first()).toBeVisible();
  if (await w.getByTestId('widget-chosen').isVisible()) await expect(w.locator('#wf-return')).not.toHaveValue('', { timeout: 30_000 });
  const minReturn = await w.locator('#wf-return').inputValue();
  await day(to).click(); // a later day extends the stay; a day inside the minimum keeps the minimum
  await expect(w.getByTestId('widget-chosen')).toBeVisible();
  await expect(w.getByTestId('widget-start-again')).toBeVisible();
  await expect(w.locator('#wf-pickup')).toHaveValue(from);
  await expect(w.locator('#wf-return')).toHaveValue(minReturn && to < minReturn ? minReturn : to, { timeout: 30_000 });
  // The site's sticky "Overiť dostupnosť" bar can cover the chip at the screen's edge: bring it to the middle first.
  // (The iframe has no scroll of its own, so scroll the site's page.)
  const chip = await w.getByTestId('widget-clear-dates').boundingBox();
  if (chip) await page.evaluate((y) => window.scrollBy(0, y - window.innerHeight / 2), chip.y);
  await w.getByTestId('widget-clear-dates').click();
  await expect(w.getByTestId('widget-chosen')).toHaveCount(0);
  await expect(w.locator('#wf-pickup')).toHaveValue('');

  // Choose again: the form is open, has a price and the send button (not pressed).
  const heightBefore = (await iframe.boundingBox())!.height;
  await day(from).click();
  await day(to).click();
  await expect(w.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
  await expect(w.getByTestId('quote-total').first()).toBeVisible({ timeout: 30_000 });
  await expect(w.getByTestId('quote-total').first()).toContainText('€');
  await expect(w.getByTestId('request-submit')).toBeVisible();
  await expect(w.getByTestId('wf-code')).toBeVisible(); // discount-code box (Epic has codes)
  // The iframe is as tall as the widget with the form open, so nothing is cut off or scrolls inside.
  const contentHeight = () => w.locator('html').evaluate((el) => el.scrollHeight);
  await expect.poll(async () => (await iframe.boundingBox())!.height - (await contentHeight()), { timeout: 15_000 }).toBeGreaterThanOrEqual(-10);
  expect((await iframe.boundingBox())!.height).toBeGreaterThanOrEqual(heightBefore);
  expect(sent).toEqual([]);
  expect(errors, `page errors: ${errors.join(' | ')}`).toEqual([]);
});

/** Pickup on a free week in the given month (2027), typed in the form; false when none is free. */
async function datesIn(w: FrameLocator, month: number): Promise<boolean> {
  for (const startDay of [8, 15, 1, 22]) {
    const from = `2027-${String(month).padStart(2, '0')}-${String(startDay).padStart(2, '0')}`;
    const to = `2027-${String(month).padStart(2, '0')}-${String(startDay + 6).padStart(2, '0')}`;
    await w.locator('#wf-pickup').fill(from);
    await w.locator('#wf-return').fill(to);
    await w.locator('#wf-return').blur();
    await w.getByTestId('quote-total').first().waitFor({ timeout: 10_000 }).catch(() => {});
    if (!(await w.getByTestId('wf-dates-taken').isVisible().catch(() => false))) return true;
  }
  return false;
}

test('VIP and "Starlink bez limitu": offered with VIP + Starlink in March, not offered in July', async ({ page }) => {
  const { sent, errors } = await guard(page);
  const { w } = await openSite(page, '/prenajom-karavanu/fiat-ducato-250');
  await expect(w.getByTestId('widget-root')).toBeVisible({ timeout: 60_000 });
  await w.getByRole('button', { name: /Overiť dostupnosť|Rezerv|Dopyt|Request/i }).first().click();
  await expect(w.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });

  // March 2027 (Nízka sezóna).
  test.skip(!(await datesIn(w, 3)), 'no free week in March 2027 on the Ducato');
  const unlimited = w.getByTestId(`extra-row-${STARLINK_UNLIMITED}`);
  // Kevin 2026-12-26 (#225): it needs Starlink, which only VIP has, so it is not listed until VIP is chosen.
  await expect(w.getByTestId(`package-${VIP}`)).toBeVisible({ timeout: 30_000 });
  await expect(unlimited, 'hidden without VIP').toHaveCount(0);
  const totalNoVip = await w.getByTestId('quote-total').first().textContent();

  await w.getByTestId(`package-${VIP}`).check();
  const take = w.getByTestId(`package-take-${STARLINK}`);
  if (await take.count()) await take.check();
  await expect(unlimited, 'offered in March with VIP + Starlink').toBeVisible({ timeout: 30_000 });
  await expect(unlimited).toHaveAttribute('data-blocked', 'false', { timeout: 15_000 });
  await expect(w.getByTestId('quote-total').first()).not.toHaveText(totalNoVip ?? '', { timeout: 15_000 }); // VIP priced
  const withVip = await w.getByTestId('quote-total').first().textContent();
  await w.getByTestId(`extra-qty-${STARLINK_UNLIMITED}`).check();
  await expect(w.getByTestId('quote-total').first()).not.toHaveText(withVip ?? '', { timeout: 15_000 }); // +€50
  await w.getByTestId(`extra-qty-${STARLINK_UNLIMITED}`).uncheck();

  // July 2027 (Vysoká sezóna): the option is not offered.
  test.skip(!(await datesIn(w, 7)), 'no free week in July 2027 on the Ducato');
  await expect(unlimited, 'not offered in July').toHaveCount(0, { timeout: 15_000 });
  expect(sent).toEqual([]);
  expect(errors, `page errors: ${errors.join(' | ')}`).toEqual([]);
});

test('all vans (Rezervácia): the van chosen in the form is highlighted with its dates; send buttons there, not pressed', async ({ page }) => {
  const { sent, errors } = await guard(page);
  const { w } = await openSite(page, '/rezervacia');
  await expect(w.getByTestId('widget-root')).toBeVisible({ timeout: 60_000 });
  const phone = !!(page.viewportSize() && page.viewportSize()!.width <= 640);
  if (phone) {
    // Phones: a van picker over a month calendar.
    await expect(w.getByTestId('widget-phone-van')).toBeVisible({ timeout: 60_000 });
    await w.getByTestId('widget-phone-van').selectOption(DUCATO);
    const [from, to] = await freeDays(w);
    await w.locator(`[data-testid="widget-day"][data-date="${from}"]`).click();
    await w.locator(`[data-testid="widget-day"][data-date="${to}"]`).click();
    await expect(w.getByTestId('widget-chosen')).toBeVisible();
    await expect(w.getByTestId('request-submit')).toBeVisible({ timeout: 30_000 });
  } else {
    await expect(w.getByTestId('widget-timeline')).toBeVisible({ timeout: 60_000 });
    await expect(w.getByTestId('timeline-month')).toBeVisible();
    await w.getByRole('button', { name: /Overiť dostupnosť|Rezerv|Dopyt|Request/i }).first().click();
    await expect(w.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
    const vehicle = w.locator('#wf-vehicle');
    if (await vehicle.count()) await vehicle.selectOption(DUCATO);
    const free = await datesIn(w, 4);
    test.skip(!free, 'no free week in April 2027 on the Ducato');
    await expect(w.locator(`[data-testid="timeline-selection"][data-vehicle="${DUCATO}"]`)).toBeVisible({ timeout: 15_000 });
    await expect(w.getByTestId('widget-chosen')).toBeVisible();
    // Kevin 2026-12-24: the price summary and the one send button sit after the form.
    await expect(w.getByTestId('wf-summary').getByTestId('request-submit')).toBeVisible();
  }
  expect(sent).toEqual([]);
  expect(errors, `page errors: ${errors.join(' | ')}`).toEqual([]);
});

test('the widget itself (app.camperflow.io) can be framed by any site and answers fast', async ({ request }) => {
  for (const lang of ['sk', 'en']) {
    const t0 = Date.now();
    const res = await request.get(`${APP}/${lang}/widget/${EPIC}?color=ceab6a`);
    expect(res.status()).toBe(200);
    expect(Date.now() - t0, 'widget page answers within 8 s').toBeLessThan(8_000);
    const h = res.headers();
    expect(h['x-frame-options'], 'no X-Frame-Options').toBeUndefined();
    expect(h['content-security-policy'] ?? '', 'no frame-ancestors limit').not.toContain('frame-ancestors');
  }
  const loader = await request.get(`${APP}/widget.js`);
  expect(loader.status()).toBe(200);
});
