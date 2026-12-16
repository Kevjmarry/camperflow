import { test, expect, type Page } from '@playwright/test';
import { clampTextSize, TEXT_SIZE_ZOOM } from '../../../lib/ui/textSize';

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
