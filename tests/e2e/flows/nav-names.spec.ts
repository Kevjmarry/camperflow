import { test, expect, type Page } from '@playwright/test';
import { demoStaffClient } from '../fixtures/demo-guard';

// Settings audit fix 8 (2026-12-23): the menu and the page say the same name, and the checklist
// walkthrough's "back" link lands on its step in the Setup guide. Read-only. Demo companies only.

const LOCALE = 'en';
const PAGES: { key: string; path: string; name: string; menu: 'bar' | 'setup' | 'account' }[] = [
  { key: 'team', path: '/staff/team', name: 'Team', menu: 'account' },
  { key: 'availability', path: '/staff/availability', name: 'My availability', menu: 'bar' },
  { key: 'checklists', path: '/staff/checklists', name: 'Vehicle condition', menu: 'setup' },
  { key: 'billing', path: '/staff/settings/billing', name: 'Billing', menu: 'account' },
  { key: 'requests', path: '/staff/requests', name: 'Booking requests', menu: 'bar' },
  { key: 'addons', path: '/staff/addons', name: 'Add-on settings', menu: 'account' },
];

test.beforeAll(async () => {
  await demoStaffClient(); // aborts unless the user is in a demo company
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

async function menuLink(page: Page, p: (typeof PAGES)[number]) {
  const desktop = (page.viewportSize()?.width ?? 0) >= 768;
  if (!desktop) {
    // The phone's 5-tab bar keeps the short word for this one (menus and the page say "Vehicle condition").
    if (p.key === 'checklists') return page.getByTestId('tab-link-checklists');
    await page.getByTestId('nav-more').click();
    return page.getByTestId(`more-link-${p.key}`);
  }
  const nav = page.locator('nav.staff-top-nav');
  if (p.menu === 'setup') await nav.getByTestId('nav-setup').click();
  if (p.menu === 'account') await nav.getByTestId('nav-account').click();
  return nav.getByTestId(`nav-link-${p.key}`);
}

for (const p of PAGES) {
  test(`menu and page both say "${p.name}"`, async ({ page }) => {
    await page.goto(`/${LOCALE}${p.path}`);
    await expect(page.getByRole('heading', { level: 1 }).first()).toHaveText(p.name, { timeout: 60_000 });
    const link = await menuLink(page, p);
    await expect(link).toBeVisible({ timeout: 15_000 });
    const phoneTab = p.key === 'checklists' && (page.viewportSize()?.width ?? 0) < 768;
    await expect(link).toContainText(phoneTab ? 'Condition' : p.name);
  });
}

test('the checklist walkthrough\'s back link lands on its step in the Setup guide', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/checklists/templates?setup=checklists&step=5&of=9`);
  const back = page.getByTestId('checklists-walkthrough-back');
  await expect(back).toHaveAttribute('href', `/${LOCALE}/staff/setup#step-checklists`, { timeout: 60_000 });
  await back.click();
  await expect(page).toHaveURL(/\/staff\/setup#step-checklists$/);
  // The step is on the to-do list unless it was already ticked; then the anchor is simply not there.
  const step = page.locator('#step-checklists');
  if (await step.count()) await expect(step).toBeVisible({ timeout: 30_000 });
});
