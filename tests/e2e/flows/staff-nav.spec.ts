import { test, expect } from '@playwright/test';

// Staff top bar (desktop): everyday pages in the bar, set-up pages under "Setup", company and
// account pages (plus Sign out) under the company name. Phones keep the bottom bar; there the
// page's own Sign out button stays. Every page must stay reachable.

const LOCALE = 'en';
const BAR = ['operations', 'bookings', 'requests', 'vehicles', 'customers'];
const SETUP: Record<string, string> = {
  checklists: '/staff/checklists',
  guestContent: '/staff/guest-content',
  pricing: '/staff/pricing',
  terms: '/staff/settings/terms',
};
const ACCOUNT: Record<string, string> = {
  company: '/staff/company',
  team: '/staff/team',
  notifications: '/staff/settings/notifications',
  addons: '/staff/addons',
  billing: '/staff/settings/billing',
};

test('desktop: five pages in the bar, the rest in the Setup and company menus', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) < 768, 'The top bar is desktop only');
  await page.goto(`/${LOCALE}/staff/operations`);
  const nav = page.locator('nav.staff-top-nav');
  await expect(nav).toBeVisible({ timeout: 60_000 });

  for (const key of BAR) await expect(nav.getByTestId(`nav-link-${key}`)).toBeVisible();
  for (const key of [...Object.keys(SETUP), ...Object.keys(ACCOUNT)]) await expect(nav.getByTestId(`nav-link-${key}`)).toHaveCount(0);
  await expect(nav.getByTestId('nav-link-operations')).toHaveAttribute('data-active', 'true');
  // The page's own Sign out button is hidden on desktop (it lives in the company menu).
  await expect(page.locator('.page-signout')).toBeHidden();

  // Setup menu: opens, lists its pages, closes with Escape.
  await nav.getByTestId('nav-setup').click();
  const setup = nav.getByTestId('nav-setup-menu');
  for (const [key, path] of Object.entries(SETUP)) {
    await expect(setup.getByTestId(`nav-link-${key}`)).toHaveAttribute('href', `/${LOCALE}${path}`);
  }
  await page.keyboard.press('Escape');
  await expect(setup).toHaveCount(0);

  // Company menu: lists its pages and Sign out; a click outside closes it.
  await nav.getByTestId('nav-account').click();
  const account = nav.getByTestId('nav-account-menu');
  for (const [key, path] of Object.entries(ACCOUNT)) {
    await expect(account.getByTestId(`nav-link-${key}`)).toHaveAttribute('href', `/${LOCALE}${path}`);
  }
  await expect(account.getByTestId('nav-signout')).toBeVisible();
  await page.locator('h1').first().click();
  await expect(account).toHaveCount(0);

  // Going to a page from a menu marks the menu as active.
  await nav.getByTestId('nav-setup').click();
  await nav.getByTestId('nav-setup-menu').getByTestId('nav-link-pricing').click();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/pricing`), { timeout: 60_000 });
  await expect(nav.getByTestId('nav-setup')).toHaveAttribute('data-active', 'true');
  await expect(nav.getByTestId('nav-setup-menu')).toHaveCount(0);
});

test('phones: no top bar, and the page keeps its own Sign out button', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, 'Phone layout only');
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('nav.staff-top-nav')).toBeHidden();
  await expect(page.locator('.page-signout').first()).toBeVisible();
});
