import { test, expect, type Page } from '@playwright/test';

// Live smoke test of app.camperflow.io (Kevin 2026-12-22): runs after every production release and
// every morning (.github/workflows/live-widget-check.yml), on Pixel 7, iPhone 13 and desktop.
// READ-ONLY and the Alpine demo company only: every POST to the app's API is blocked, nothing is
// typed into a form that sends. Checks: the public pages open with no page errors and no failed
// app or photo requests; the Alpine widget opens its request form; every photo on the extras step
// (cover photos, "See photos" galleries) really loads.

const APP = 'https://app.camperflow.io';
const ALPINE = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';

async function watch(page: Page) {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('response', (r) => {
    const u = r.url();
    const ours = u.startsWith(APP) || /supabase\.co\/storage\//.test(u);
    if (ours && r.status() >= 400 && !/\/_vercel\/|favicon/.test(u)) problems.push(`${r.status()} ${u}`);
  });
  // Never send anything from the live app.
  await page.route(/app\.camperflow\.io\/api\//, (route) =>
    route.request().method() === 'GET' ? route.continue() : route.abort());
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  return problems;
}

async function allImagesLoaded(page: Page) {
  return page.evaluate(async () => {
    const imgs = Array.from(document.images).filter((i) => i.src && !i.src.startsWith('data:'));
    await Promise.all(imgs.map((i) => (i.complete ? null : new Promise((ok) => { i.onload = ok; i.onerror = ok; }))));
    return imgs.filter((i) => i.naturalWidth === 0).map((i) => i.src);
  });
}

for (const path of ['/en/staff/login', '/sk/staff/login', '/en/guest']) {
  test(`opens without errors: ${path}`, async ({ page }) => {
    const problems = await watch(page);
    const res = await page.goto(`${APP}${path}`);
    expect(res?.status(), path).toBeLessThan(400);
    await page.waitForLoadState('networkidle').catch(() => { /* fine */ });
    expect(await allImagesLoaded(page), `broken images on ${path}`).toEqual([]);
    expect(problems, path).toEqual([]);
  });
}

test('the Alpine demo widget opens the request form and every extras photo loads', async ({ page }) => {
  const problems = await watch(page);
  await page.goto(`${APP}/en/widget/${ALPINE}`);
  const request = page.getByRole('button', { name: 'Request booking' }).first();
  test.skip(!(await request.isVisible({ timeout: 30_000 }).catch(() => false)), 'Alpine widget switched off right now (an e2e run may be using it)');
  await request.click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  // Dates far ahead so the extras step shows its prices and photos.
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const pickup = page.locator('#wf-pickup');
  if (!(await pickup.getAttribute('readonly'))) {
    const van = page.locator('#wf-vehicle');
    if (await van.count()) await van.selectOption({ index: 1 });
    await pickup.fill(day(200));
    await page.locator('#wf-return').fill(day(210));
  }
  await page.getByTestId('request-adults').fill('2');
  await page.waitForTimeout(1500);
  // Open every "See photos" row so its pictures load too.
  for (const t of await page.locator('[data-testid$="-toggle"][data-testid*="gallery"]').all()) await t.click();
  await page.waitForLoadState('networkidle').catch(() => { /* fine */ });
  expect(await allImagesLoaded(page), 'broken photos in the widget').toEqual([]);
  expect(problems).toEqual([]);
});
