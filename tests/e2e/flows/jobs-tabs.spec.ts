import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { hasNonManager, nonManagerPage } from '../fixtures/non-manager';

// Jobs page for every role (Kevin 2027-01-01): managers get two tabs. "Mine" is what a cleaner or
// mechanic sees (my jobs and problems with Today / Week / Month / All; my pay and time off have their own pages); "Team" is the
// manager's part (everyone's jobs and van problems with an "only with nobody on
// them" and a type filter). How jobs are given out, who works when and time off to approve are on
// the Team page (Cowork staff plan, 2027-01-01). ?tab=team opens Team. Staff without
// manager rights see no tabs and no team part. Also: the Team list shows the profile's first and last
// name, and To do counts the same office jobs as Today.

const LOCALE = 'en';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* private mode */ } };

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let me: { profile_id: string; manager: boolean; can_clean: boolean; first: string | null; last: string | null };

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: p, error } = await db.from('staff_profiles').select('profile_id, role, can_manage, can_clean, first_name, last_name')
    .eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(error, JSON.stringify(error)).toBeNull();
  me = { profile_id: p!.profile_id, manager: p!.role === 'admin' || p!.can_manage === true, can_clean: !!p!.can_clean, first: p!.first_name, last: p!.last_name };
});

test('manager: Team tab has the filters, Mine my own work; the Team page has the setting and who works when', async ({ page }) => {
  test.skip(!me.manager, 'managers only (the demo login is a manager)');
  await page.addInitScript(NO_INSTALL_BANNER);
  await page.goto(`/${LOCALE}/staff/availability?tab=team`);
  const tabs = page.getByTestId('jobs-tabs');
  await expect(tabs).toHaveAttribute('data-tab', 'team', { timeout: 60_000 });
  await expect(page.getByTestId('jobs-tab-team')).toHaveAttribute('aria-selected', 'true');
  const board = page.getByTestId('jobs-board');
  await expect(board).toHaveAttribute('data-view', 'team', { timeout: 60_000 });
  await expect(board).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  // Cowork staff plan (2027-01-01): the setting, the week and time off to approve are on the Team page.
  await expect(page.getByTestId('jobs-mode')).toHaveCount(0);
  await expect(page.getByTestId('jobs-week')).toHaveCount(0);
  await expect(page.getByTestId('avail-team-section')).toHaveCount(0);
  await expect(page.getByTestId('jobs-link-team')).toHaveAttribute('href', `/${LOCALE}/staff/team`);
  await expect(page.getByTestId('jobs-mine')).toHaveCount(0);
  await expect(page.getByTestId('my-earnings')).toHaveCount(0);

  // Type filter: only that type is left.
  const types = () => page.getByTestId('jobs-open-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-job-type')));
  await page.getByTestId('jobs-filter-type').selectOption('mechanical');
  expect((await types()).every((t) => t === 'mechanical')).toBe(true);
  await expect(page.getByTestId('jobs-team-problem')).toHaveCount(0);
  await page.getByTestId('jobs-filter-type').selectOption('cleaning');
  expect((await types()).every((t) => t === 'cleaning')).toBe(true);
  await page.getByTestId('jobs-filter-type').selectOption('all');

  // "Only with nobody on them".
  await page.getByTestId('jobs-filter-unassigned').click();
  await expect(page.getByTestId('jobs-filter-unassigned')).toHaveAttribute('aria-pressed', 'true');
  const open = await page.getByTestId('jobs-open-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-unassigned')));
  expect(open.every((u) => u === 'true')).toBe(true);

  // One line per job: the assign form stays closed until the manager taps "Assign", one job at a time.
  await expect(page.getByTestId('jobs-assign-box')).toHaveCount(0);
  const rows = page.getByTestId('jobs-open-row');
  if (await rows.count()) {
    const first = rows.first();
    await first.getByTestId('jobs-assign-open').click();
    await expect(first.getByTestId('jobs-assign-open')).toHaveAttribute('aria-expanded', 'true');
    await expect(first.getByTestId('jobs-assign-box')).toBeVisible();
    await expect(first.getByTestId('jobs-assign-person')).toBeVisible();
    await expect(page.getByTestId('jobs-assign-box')).toHaveCount(1);
    await first.getByTestId('jobs-assign-open').click();
    await expect(page.getByTestId('jobs-assign-box')).toHaveCount(0);
  }

  // Mine: my own work only.
  await page.getByTestId('jobs-tab-mine').click();
  await expect(board).toHaveAttribute('data-view', 'mine', { timeout: 30_000 });
  await expect(page.getByTestId('jobs-mode')).toHaveCount(0);
  await expect(page.getByTestId('avail-team-section')).toHaveCount(0);
  await expect(page.getByTestId('jobs-assign-box')).toHaveCount(0);
  await expect(page.getByTestId('my-earnings')).toHaveCount(0); // own pay has its own page
  await expect(page.getByTestId('jobs-link-pay')).toHaveAttribute('href', `/${LOCALE}/staff/pay`);
  if (await page.getByTestId('jobs-mine').count()) {
    await page.getByTestId('jobs-range-week').click();
    await expect(page.getByTestId('jobs-mine')).toHaveAttribute('data-range', 'week');
    await expect(page.getByTestId('jobs-booked-month')).toBeVisible();
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);

  // Team page: how jobs are given out, who works when (a week, moving a week at a time), time off to approve.
  await page.goto(`/${LOCALE}/staff/team`);
  await expect(page.getByTestId('team-settings').getByTestId('jobs-mode')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('team-settings').getByTestId('team-time-off-approval')).toBeVisible();
  await expect(page.getByTestId('avail-team-section')).toBeVisible({ timeout: 60_000 });
  const week = page.getByTestId('team-week-section').getByTestId('jobs-week');
  await expect(week).toBeVisible({ timeout: 60_000 });
  const start = await week.getAttribute('data-start');
  await page.getByTestId('jobs-week-next').click();
  await expect(week).not.toHaveAttribute('data-start', start ?? '');
  await page.getByTestId('jobs-week-prev').click();
  await expect(week).toHaveAttribute('data-start', start ?? '');
  const overflowTeam = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflowTeam).toBeLessThanOrEqual(1);
});

test('staff who are not managers: no tabs, no team part', async ({ browser, baseURL, page: own }) => {
  test.skip(!hasNonManager(), 'no non-manager e2e login configured (Alpine Demo B run only)');
  const { ctx, page } = await nonManagerPage(browser, baseURL!, own.viewportSize());
  try {
    await page.goto(`/${LOCALE}/staff/availability?tab=team`);
    await expect(page.getByTestId('avail-page')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    await expect(page.getByTestId('jobs-tabs')).toHaveCount(0);
    await expect(page.getByTestId('jobs-mode')).toHaveCount(0);
    await expect(page.getByTestId('jobs-week')).toHaveCount(0);
    await expect(page.getByTestId('jobs-assign-box')).toHaveCount(0);
    await expect(page.getByTestId('avail-team-section')).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test('Team list shows the same name as the profile (first and last name)', async ({ page }) => {
  test.skip(!me.manager, 'managers only');
  test.skip(!me.first || !me.last, 'the demo login has no first and last name');
  await page.goto(`/${LOCALE}/staff/team`);
  await expect(page.getByRole('link', { name: `${me.first} ${me.last}` }).first()).toBeVisible({ timeout: 60_000 });
});

test('To do counts the same office jobs as the Today line', async ({ page }) => {
  test.skip(!me.manager, 'managers only');
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByTestId('ops-today')).toBeVisible({ timeout: 60_000 });
  const office = page.getByTestId('ops-today-office');
  const title = page.locator('#ops-todo-title');
  await expect(title).toBeVisible({ timeout: 30_000 });
  const inTitle = Number(((await title.textContent()) ?? '').match(/\((\d+)\)/)?.[1] ?? '0');
  const onLine = (await office.count()) ? Number(((await office.textContent()) ?? '').match(/\d+/)?.[0] ?? '0') : 0;
  expect(inTitle).toBe(onLine);
});
