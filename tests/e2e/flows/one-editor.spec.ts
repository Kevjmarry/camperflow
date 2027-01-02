import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Settings audit fix 9 (2026-12-23): one place per setting. "Staff time off needs approval" is set on
// the Team page (My availability shows it read-only with a link), and Pricing's old "Rules" tab is
// called "Currency & cancellation", so Company settings has the only "Rules" tab.
// Demo companies only: the setting is put back afterwards.

const LOCALE = 'en';

let db: SupabaseClient;
let manager = false;
let original: boolean | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const s = await demoStaffClient(); // aborts unless the user is in a demo company
  db = s.client;
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).single();
  manager = me?.role === 'admin' || me?.can_manage === true;
  const { data } = await db.from('company_settings').select('staff_time_off_approval').eq('id', DEMO_COMPANY_ID).single();
  original = (data?.staff_time_off_approval as boolean | null) ?? null;
});

test.afterAll(async () => {
  if (db && original !== null) await db.from('company_settings').update({ staff_time_off_approval: original }).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('time-off approval: switched on the Team page, shown read-only on My availability', async ({ page }) => {
  test.skip(!manager, 'the e2e login is not a manager');
  await page.goto(`/${LOCALE}/staff/team#time-off-approval`);
  const box = page.getByTestId('team-time-off-approval');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  const sw = box.getByTestId('team-time-off-approval-on');
  const wasOn = await sw.isChecked();
  await sw.click();
  await expect(box.getByTestId('team-time-off-approval-msg')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await db.from('company_settings').select('staff_time_off_approval').eq('id', DEMO_COMPANY_ID).single()).data?.staff_time_off_approval)
    .toBe(!wasOn);

  // Cowork staff plan (2027-01-01): the team calendar sits under the switch on the Team page, with no
  // second copy of the rule; after a reload the switch keeps the new value.
  await page.reload();
  await expect(page.getByTestId('avail-team-section')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('avail-approval-state')).toHaveCount(0);
  await expect(page.getByTestId('avail-approval')).toHaveCount(0);
  await expect(page.getByTestId('team-time-off-approval')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('team-time-off-approval-on')).toBeChecked({ checked: !wasOn });
});

test('only Company settings has a "Rules" tab; Pricing\'s is "Currency & cancellation"', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#cancellation`);
  const tab = page.getByTestId('pricing-tab-rules');
  await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  await expect(tab).toHaveText(/Currency & cancellation/);
  await page.goto(`/${LOCALE}/staff/company#tab-rules`);
  await expect(page.getByTestId('company-tab-rules')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  await expect(page.getByText('Open Pricing → Currency & cancellation')).toBeAttached();
});
