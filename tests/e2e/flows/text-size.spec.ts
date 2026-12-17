import { test, expect, type Page } from '@playwright/test';
import { clampTextSize, TEXT_SIZE_ZOOM, DESKTOP_BASE_ZOOM, DESKTOP_BASE_MIN_WIDTH } from '../../../lib/ui/textSize';

// Staff text size (A− / A+): three steps in the company menu (desktop) or the More sheet (phones),
// saved on this device, scaling the whole staff app. Guest pages are never scaled.

const LOCALE = 'en';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) < 768;
const zoom = (page: Page) => page.evaluate(() => Number(getComputedStyle(document.body).zoom || 1));

async function openControl(page: Page) {
  if (isPhone(page)) {
    await page.locator('nav.mobile-bottom-nav').getByTestId('nav-more').dispatchEvent('click');
  } else {
    await page.getByTestId('nav-account').click();
  }
  const control = page.getByTestId('text-size');
  await expect(control).toBeVisible();
  return control;
}

test('the saved value is read safely: only 1 and 2 enlarge, anything else is normal', () => {
  expect([clampTextSize('1'), clampTextSize('2'), clampTextSize(null), clampTextSize('9'), clampTextSize('x')]).toEqual([1, 2, 0, 0, 0]);
  expect(TEXT_SIZE_ZOOM[0]).toBe(1);
  expect(TEXT_SIZE_ZOOM[2]).toBeGreaterThan(TEXT_SIZE_ZOOM[1]);
});

test('A+ enlarges the staff app, is remembered after reload, A− goes back; guest pages stay normal', async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  expect(await zoom(page)).toBe(1);

  let control = await openControl(page);
  await expect(control.getByTestId('text-size-down')).toBeDisabled();
  await control.getByTestId('text-size-up').click();
  await expect(control).toHaveAttribute('data-level', '1');
  await control.getByTestId('text-size-up').click();
  await expect(control).toHaveAttribute('data-level', '2');
  await expect(control.getByTestId('text-size-label')).toHaveText('Extra large');
  await expect(control.getByTestId('text-size-up')).toBeDisabled();
  await expect.poll(() => zoom(page)).toBeCloseTo(TEXT_SIZE_ZOOM[2], 2);

  // Kept on this device after a reload, already on first paint.
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-cf-text', '2');
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  expect(await zoom(page)).toBeCloseTo(TEXT_SIZE_ZOOM[2], 2);

  // Phones: even at the largest size the page fits the screen width.
  if (isPhone(page)) {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { timeout: 15_000 })
      .toBeLessThanOrEqual(1);
  }

  // Guest side: not scaled, even with the setting saved.
  await page.goto(`/${LOCALE}/guest`);
  await expect(page.locator('body')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-cf-text', /.*/);
  expect(await zoom(page)).toBe(1);

  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  control = await openControl(page);
  await control.getByTestId('text-size-down').click();
  await control.getByTestId('text-size-down').click();
  await expect(control).toHaveAttribute('data-level', '0');
  await expect(page.locator('html')).not.toHaveAttribute('data-cf-text', /.*/);
  expect(await zoom(page)).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('cf-text-size'))).toBeNull();
});

test('wide screens with nothing chosen show the staff app a little larger; a chosen size still wins; guest pages stay normal', async ({ page }) => {
  test.skip(isPhone(page), 'a desktop-width check');
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('html')).toHaveAttribute('data-cf-staff', '1');
  expect(await zoom(page)).toBeCloseTo(DESKTOP_BASE_ZOOM, 2);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

  // Below the width it is the plain size (the small laptop of the visual review, 1366 wide).
  await page.setViewportSize({ width: DESKTOP_BASE_MIN_WIDTH - 74, height: 768 });
  await expect.poll(() => zoom(page)).toBe(1);

  // A chosen size replaces the wide-screen default.
  await page.setViewportSize({ width: 1600, height: 900 });
  const control = await openControl(page);
  await control.getByTestId('text-size-up').click();
  await expect.poll(() => zoom(page)).toBeCloseTo(TEXT_SIZE_ZOOM[1], 2);
  await control.getByTestId('text-size-down').click();
  await expect.poll(() => zoom(page)).toBeCloseTo(DESKTOP_BASE_ZOOM, 2);

  await page.goto(`/${LOCALE}/guest`);
  await expect(page.locator('body')).toBeVisible();
  await expect(page.locator('html')).not.toHaveAttribute('data-cf-staff', /.*/);
  expect(await zoom(page)).toBe(1);
});

test('Extra large text: a click on an empty Bookings timeline day opens its menu right where it was clicked', async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.addInitScript(() => { try { localStorage.setItem('cf-text-size', '2'); } catch { /* storage blocked */ } });
  await page.goto(`/${LOCALE}/staff/bookings`);
  const rows = page.getByTestId('timeline-row');
  await expect(rows.first()).toBeVisible({ timeout: 60_000 });
  expect(await zoom(page)).toBeCloseTo(TEXT_SIZE_ZOOM[2], 2);
  const menu = page.getByTestId('timeline-cell-menu');
  // Try a few spots on the rows until one is an empty day (a booking bar there opens the booking instead).
  let clicked: { x: number; y: number } | null = null;
  const count = Math.min(await rows.count(), 4);
  outer: for (let i = 0; i < count; i++) {
    const row = rows.nth(i);
    await row.scrollIntoViewIfNeeded();
    const box = (await row.boundingBox())!;
    for (const f of [0.03, 0.97, 0.5, 0.2, 0.8]) {
      const p = { x: box.x + box.width * f, y: box.y + box.height / 2 };
      if (p.x > (page.viewportSize()!.width - 4)) continue;
      const empty = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-testid') === 'timeline-row', p);
      if (!empty) continue;
      await page.mouse.click(p.x, p.y);
      if (await menu.isVisible()) { clicked = p; break outer; }
    }
  }
  test.skip(!clicked, 'no empty day on the first timeline rows');
  const m = (await menu.boundingBox())!;
  // The menu opens 8 px below and right of the click (or is pulled back inside the window).
  expect(Math.abs(m.y - clicked!.y)).toBeLessThan(60);
  expect(m.x).toBeLessThan(clicked!.x + 60);
  expect(m.x + m.width).toBeGreaterThan(clicked!.x - 4);
  expect(m.x + m.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
});

test('Extra large text on phones: Bookings, a booking and a client fit the screen width (nothing sideways)', async ({ page }) => {
  test.skip(!isPhone(page), 'a phone-width check');
  test.setTimeout(4 * 60_000);
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.addInitScript(() => { try { localStorage.setItem('cf-text-size', '2'); } catch { /* storage blocked */ } });
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const firstLink = async (list: string, re: RegExp) => {
    await page.goto(list);
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    const hrefs = await page.$$eval('a[href]', (as) => as.map((a) => new URL((a as HTMLAnchorElement).href).pathname));
    return hrefs.find((h) => re.test(h)) ?? null;
  };
  const pages = [`/${LOCALE}/staff/bookings`];
  const booking = await firstLink(`/${LOCALE}/staff/bookings`, /\/staff\/bookings\/[0-9a-f-]{36}$/);
  const client = await firstLink(`/${LOCALE}/staff/customers`, /\/staff\/customers\/[0-9a-f-]{36}$/);
  if (booking) pages.push(booking);
  if (client) pages.push(client);
  for (const url of pages) {
    await page.goto(url);
    await expect(page.locator('h1, h2').first()).toBeVisible({ timeout: 60_000 });
    expect(await zoom(page)).toBeCloseTo(TEXT_SIZE_ZOOM[2], 2);
    await expect.poll(sideways, { timeout: 15_000, message: url }).toBeLessThanOrEqual(1);
  }
});

test('Operations and Bookings: no text under 12 px (the timeline track and phone tabs have 11 px at least), nothing sideways', async ({ page }) => {
  test.setTimeout(3 * 60_000);
  await page.addInitScript(NO_INSTALL_BANNER);
  for (const path of ['operations', 'bookings']) {
    await page.goto(`/${LOCALE}/staff/${path}`);
    await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
    const small = await page.evaluate(() => {
      const out: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = (n.textContent ?? '').trim();
        const el = n.parentElement;
        if (!text || !el) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.display === 'none') continue;
        const px = parseFloat(cs.fontSize);
        const tight = !!el.closest('[data-testid="timeline-track"], nav.mobile-bottom-nav');
        if (px < (tight ? 11 : 12)) out.push(`${px}px: ${text.slice(0, 40)}`);
      }
      return [...new Set(out)].slice(0, 15);
    });
    expect(small, `${path}: ${small.join(' | ')}`).toEqual([]);
    if (isPhone(page)) {
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { message: path }).toBeLessThanOrEqual(1);
    }
  }
});
