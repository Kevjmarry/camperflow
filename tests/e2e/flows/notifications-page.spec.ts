import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { NOTIFICATION_GROUPS, NOTIFICATION_TYPES } from '../../../lib/notifications/types';

// Notifications page (settings audit, 2026-12-23): the types sit in folded topic groups with an
// "x of y on" count, the company part is one table per group, one Save bar saves everything that
// changed, and the guest pickup e-mail moved to Guest messages. Settings are restored afterwards.

const LOCALE = 'en';
const TYPE = 'payment_received';
const COMPANY_TYPE = 'staff_time_off';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let profileId: string;
let originalPrefs: Record<string, unknown> | null = null;
let originalCompany: Record<string, unknown> | null = null;

test.beforeAll(async () => {
  let userId: string;
  ({ client: db, userId } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data: profile, error } = await db
    .from('staff_profiles').select('profile_id').eq('auth_user_id', userId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  profileId = profile.profile_id;
  originalPrefs = (await db.from('staff_notification_prefs').select('*').eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId).maybeSingle()).data;
  originalCompany = (await db.from('company_notification_settings').select('*').eq('company_id', DEMO_COMPANY_ID).eq('notification_type', COMPANY_TYPE).maybeSingle()).data;
  // Start from "everything on" for my settings.
  await db.from('staff_notification_prefs').upsert({ profile_id: profileId, company_id: DEMO_COMPANY_ID, muted_types: [], quiet_start: null, quiet_end: null }, { onConflict: 'profile_id' });
});

test.afterAll(async () => {
  if (!db) return;
  if (originalPrefs) await db.from('staff_notification_prefs').upsert(originalPrefs, { onConflict: 'profile_id' });
  else await db.from('staff_notification_prefs').delete().eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId);
  if (originalCompany) await db.from('company_notification_settings').upsert(originalCompany, { onConflict: 'company_id,notification_type' });
  else await db.from('company_notification_settings').delete().eq('company_id', DEMO_COMPANY_ID).eq('notification_type', COMPANY_TYPE);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
});

test('every notification type is in exactly one topic group', () => {
  const grouped = Object.values(NOTIFICATION_GROUPS).flat();
  expect([...grouped].sort()).toEqual([...NOTIFICATION_TYPES].sort());
  expect(new Set(grouped).size).toBe(grouped.length);
});

test('groups start folded with a count; one Save saves my and company settings together', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  await expect(page.getByTestId('push-prefs')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('push-company')).toBeVisible();

  // Folded: the switches are hidden until the group opens.
  await expect(page.getByTestId(`pref-type-${TYPE}`)).toBeHidden();
  await expect(page.getByTestId('notif-count-my-payments')).toHaveText('5 of 5 on');
  await page.getByTestId('notif-group-my-payments').locator('summary').click();
  await expect(page.getByTestId(`pref-type-${TYPE}`)).toBeVisible();

  // Nothing changed yet: Save is off.
  await expect(page.getByTestId('notif-save')).toBeDisabled();
  await page.getByTestId(`pref-type-${TYPE}`).uncheck();
  await expect(page.getByTestId('notif-count-my-payments')).toHaveText('4 of 5 on');
  await expect(page.getByTestId('notif-unsaved')).toBeVisible();

  // A company change in another group, saved by the same button.
  await page.getByTestId('notif-group-company-team').locator('summary').click();
  await expect(page.getByTestId(`company-audience-${COMPANY_TYPE}-cleaning`)).toBeVisible();
  await page.getByTestId(`company-audience-${COMPANY_TYPE}-cleaning`).check();
  await page.getByTestId('notif-save').click();
  await expect(page.getByTestId('notif-saved')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('notif-save')).toBeDisabled();

  const { data: prefs } = await db.from('staff_notification_prefs').select('muted_types').eq('company_id', DEMO_COMPANY_ID).eq('profile_id', profileId).single();
  expect(prefs!.muted_types).toEqual([TYPE]);
  const { data: company } = await db.from('company_notification_settings').select('audience').eq('company_id', DEMO_COMPANY_ID).eq('notification_type', COMPANY_TYPE).single();
  expect(company!.audience).toContain('cleaning');

  // Open all / close all.
  await page.getByTestId('notif-expand-all').click();
  for (const type of NOTIFICATION_TYPES) await expect(page.getByTestId(`company-type-${type}`)).toBeVisible();
  await page.getByTestId('notif-expand-all').click();
  await expect(page.getByTestId(`company-type-${COMPANY_TYPE}`)).toBeHidden();
});

test('the company table fits a phone screen without sideways scrolling', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  await expect(page.getByTestId('push-company')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await page.getByTestId('notif-expand-all').click();
  await expect(page.getByTestId('company-audience-new_booking_request-everyone')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  const box = await page.getByTestId('company-audience-new_booking_request-everyone').boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});

test('the guest pickup e-mail moved to Guest messages; Notifications links there', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/notifications`);
  await expect(page.getByTestId('push-guest')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('pickup-email')).toHaveCount(0);
  await page.getByTestId('notif-guest-messages-link').getByRole('link').click();
  await expect(page).toHaveURL(/\/staff\/settings\/messages#pickup-email$/, { timeout: 30_000 });
  await expect(page.getByTestId('pickup-email')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
});
