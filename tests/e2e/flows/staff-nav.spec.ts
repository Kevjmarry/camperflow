import { test, expect, type Browser } from '@playwright/test';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { ALPINE_DEMO_ID, DEMO_COMPANY_ID, requireEnv } from '../fixtures/demo-guard';

// Staff top bar (desktop): everyday pages in the bar, set-up pages under "Setup", company and
// account pages (plus Sign out) under the company name. Phones keep the bottom bar; Sign out sits at the
// bottom of its More sheet (quick tidy 2026-12-31: no Sign out row on the pages). Every page must stay reachable.

const LOCALE = 'en';
const BAR = ['operations', 'bookings', 'requests', 'vehicles', 'customers', 'availability'];
const SETUP: Record<string, string> = {
  checklists: '/staff/checklists',
  guestContent: '/staff/guest-content',
  guestMessages: '/staff/settings/messages',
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

test('phones: no top bar, no Sign out row on the page; Sign out is in the More sheet', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, 'Phone layout only');
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('nav.staff-top-nav')).toBeHidden();
  await expect(page.locator('.page-signout')).toHaveCount(0);
  await page.locator('nav.mobile-bottom-nav').getByTestId('nav-more').dispatchEvent('click');
  await expect(page.getByTestId('more-signout')).toBeVisible();
});

// Manager-only pages (set-up and company pages) are left out of the menus for other staff.
const MANAGER_ONLY_DESKTOP = ['guestContent', 'guestMessages', 'pricing', 'terms', 'company', 'team', 'addons', 'billing', 'vouchers'];
const MANAGER_ONLY_PHONE = ['team', 'pricing', 'guestContent', 'guestMessages', 'terms', 'billing', 'addons', 'company', 'vouchers'];
// The "install the app" banner sits over the bottom bar on phones; dismiss it as a user would have.
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

test('phones: the More sheet lists the manager pages for a manager', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, 'Phone layout only');
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.goto(`/${LOCALE}/staff/operations`);
  const nav = page.locator('nav.mobile-bottom-nav');
  await expect(nav).toHaveAttribute('data-manager', 'true', { timeout: 60_000 }); // the e2e user is a manager
  await nav.getByTestId('nav-more').dispatchEvent('click'); // page content can overflow the phone width and catch a coordinate tap
  for (const key of ['requests', 'customers', 'notifications', ...MANAGER_ONLY_PHONE.filter((k) => k !== 'addons')]) {
    await expect(page.getByTestId(`more-link-${key}`)).toBeVisible();
  }
});

// Signs in the non-manager demo login (Alpine Demo B only) from Node, like auth.setup does, and
// hands the browser only the session cookies.
async function nonManagerPage(browser: Browser, baseURL: string, viewport: { width: number; height: number } | null) {
  const jar = new Map<string, string>();
  const supabase = createServerClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => { for (const { name, value } of cookies) { if (value) jar.set(name, value); else jar.delete(name); } },
    },
  });
  const { data, error } = await supabase.auth.signInWithPassword({ email: process.env.E2E_NONMANAGER_EMAIL!, password: process.env.E2E_NONMANAGER_PASSWORD! });
  expect(error).toBeNull();
  const { data: p } = await supabase.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', data.user!.id).single();
  expect([ALPINE_DEMO_ID, DEMO_COMPANY_ID], 'the non-manager login must be in a demo company').toContain(p!.company_id);
  expect(p!.role === 'admin' || p!.can_manage, 'the login must not be a manager').toBe(false);

  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await browser.newContext({ baseURL, viewport, storageState: { cookies: [], origins: [] } });
  if (bypass) {
    await ctx.request.get('/', { headers: { 'x-vercel-protection-bypass': bypass, 'x-vercel-set-bypass-cookie': 'true' }, maxRedirects: 0 });
  }
  const origin = new URL(baseURL);
  await ctx.addCookies([...jar].map(([name, value]) => ({
    name, value, domain: origin.hostname, path: '/', sameSite: 'Lax' as const,
    secure: origin.protocol === 'https:', httpOnly: false, expires: Math.floor(Date.now() / 1000) + 3600,
  })));
  await ctx.addInitScript(NO_INSTALL_BANNER);
  return { ctx, page: await ctx.newPage() };
}

test('staff who are not managers only see their everyday pages in the menus', async ({ browser, baseURL, page: own }) => {
  test.skip(!process.env.E2E_NONMANAGER_EMAIL || !process.env.E2E_NONMANAGER_PASSWORD, 'no non-manager e2e login configured');
  const viewport = own.viewportSize();
  const { ctx, page } = await nonManagerPage(browser, baseURL!, viewport);
  try {
    await page.goto(`/${LOCALE}/staff/operations`);
    if ((viewport?.width ?? 0) >= 768) {
      const nav = page.locator('nav.staff-top-nav');
      await expect(nav).toHaveAttribute('data-manager', 'false', { timeout: 60_000 });
      // Requests and Clients are for managers only (Kevin 2027-01-01). Cowork staff plan (2027-01-01):
      // other staff get Today, My jobs, Problems, Vehicles, Time off and My pay; no Bookings.
      for (const key of ['operations', 'availability', 'problems', 'vehicles', 'timeOff', 'pay']) await expect(nav.getByTestId(`nav-link-${key}`)).toBeVisible();
      await expect(nav.getByTestId('nav-link-operations')).toHaveText('Today');
      await expect(nav.getByTestId('nav-link-timeOff')).toHaveAttribute('href', `/${LOCALE}/staff/time-off`);
      await expect(nav.getByTestId('nav-link-pay')).toHaveAttribute('href', `/${LOCALE}/staff/pay`);
      for (const key of ['requests', 'customers', 'bookings']) await expect(nav.getByTestId(`nav-link-${key}`)).toHaveCount(0);
      await nav.getByTestId('nav-setup').click();
      await expect(nav.getByTestId('nav-setup-menu').getByTestId('nav-link-checklists')).toBeVisible();
      await page.keyboard.press('Escape');
      await nav.getByTestId('nav-account').click();
      const account = nav.getByTestId('nav-account-menu');
      await expect(account.getByTestId('nav-link-notifications')).toBeVisible();
      await expect(account.getByTestId('nav-signout')).toBeVisible();
      for (const key of MANAGER_ONLY_DESKTOP) await expect(nav.getByTestId(`nav-link-${key}`)).toHaveCount(0);
    } else {
      const nav = page.locator('nav.mobile-bottom-nav');
      await expect(nav).toHaveAttribute('data-manager', 'false', { timeout: 60_000 });
      // Cowork staff plan (2027-01-01): Today · My jobs · (Problems for mechanics) · Vehicles · More; no Bookings.
      await expect(nav.getByTestId('tab-link-operations')).toHaveText('Today', { timeout: 60_000 });
      await expect(nav.getByTestId('tab-link-availability')).toHaveAttribute('href', `/${LOCALE}/staff/availability`);
      await expect(nav.getByTestId('tab-link-vehicles')).toBeVisible();
      await expect(nav.getByTestId('tab-link-bookings')).toHaveCount(0);
      await nav.getByTestId('nav-more').dispatchEvent('click'); // page content can overflow the phone width and catch a coordinate tap
      await expect(page.getByTestId('more-link-notifications')).toBeVisible();
      for (const key of ['timeOff', 'pay', 'checklists']) await expect(page.getByTestId(`more-link-${key}`)).toBeVisible();
      for (const key of ['requests', 'customers']) await expect(page.getByTestId(`more-link-${key}`)).toHaveCount(0);
      for (const key of MANAGER_ONLY_PHONE) await expect(page.getByTestId(`more-link-${key}`)).toHaveCount(0);
    }
  } finally {
    await ctx.close();
  }
});

test('phones: the Operations page fits the screen width (no sideways scrolling)', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) >= 768, 'Phone layout only');
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('h1').first()).toBeVisible({ timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { timeout: 15_000 })
    .toBeLessThanOrEqual(1);
});

test('Sign out ends only this device: another session of the same login stays signed in', async ({ browser, baseURL, page: own }) => {
  test.skip(!process.env.E2E_NONMANAGER_EMAIL || !process.env.E2E_NONMANAGER_PASSWORD, 'no non-manager e2e login configured');
  // A second, separate session of the same login (like the person's other phone).
  const other = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  expect((await other.auth.signInWithPassword({ email: process.env.E2E_NONMANAGER_EMAIL!, password: process.env.E2E_NONMANAGER_PASSWORD! })).error).toBeNull();

  const viewport = own.viewportSize();
  const { ctx, page } = await nonManagerPage(browser, baseURL!, viewport);
  try {
    await page.goto(`/${LOCALE}/staff/operations`);
    if ((viewport?.width ?? 0) >= 768) {
      const nav = page.locator('nav.staff-top-nav');
      await expect(nav).toBeVisible({ timeout: 60_000 });
      await nav.getByTestId('nav-account').click();
      await nav.getByTestId('nav-account-menu').getByTestId('nav-signout').click();
    } else {
      const nav = page.locator('nav.mobile-bottom-nav');
      await expect(nav.getByTestId('nav-more')).toBeVisible({ timeout: 60_000 });
      await nav.getByTestId('nav-more').dispatchEvent('click');
      await page.getByTestId('more-signout').dispatchEvent('click');
    }
    await expect(page).not.toHaveURL(/\/staff\/operations/, { timeout: 30_000 });
    // The other session can still refresh its tokens: it was not signed out.
    const { error } = await other.auth.refreshSession();
    expect(error).toBeNull();
  } finally {
    await other.auth.signOut({ scope: 'local' });
    await ctx.close();
  }
});
