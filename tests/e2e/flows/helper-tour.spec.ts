import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { tourFor, shouldAutoStart, TOURS } from '../../../lib/helper/tours';

// Page helper (migration 186, Kevin 2026-12-14): a red arrow + tip per page part; starts by itself
// on a page this person hasn't seen (helper on), "?" → "Show tips for this page" replays it even
// when off; Skip / Done mark the page seen; "Turn the helper off" is remembered (all devices).
// Uses the e2e login's own helper row, put back afterwards. Demo companies only.

const LOCALE = 'en';
let db: SupabaseClient;
let profileId = '';
let original: { enabled: boolean; seen: string[] } | null = null;

test.describe.configure({ mode: 'serial' });

const state = async () => (await db.from('staff_helper_state').select('enabled, seen').eq('profile_id', profileId).eq('company_id', DEMO_COMPANY_ID).single()).data as { enabled: boolean; seen: string[] };

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('profile_id').eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  profileId = me!.profile_id as string;
  const { data: row } = await db.from('staff_helper_state').select('enabled, seen').eq('profile_id', profileId).maybeSingle();
  original = row ? { enabled: row.enabled as boolean, seen: (row.seen as string[]) ?? [] } : null;
  const up = await db.from('staff_helper_state').upsert({ profile_id: profileId, company_id: DEMO_COMPANY_ID, enabled: true, seen: [] }, { onConflict: 'profile_id' });
  expect(up.error).toBeNull();
});

test.afterAll(async () => {
  if (!db || !profileId) return;
  // Put the row back; a person without a row before gets the helper off (like everyone already using CamperFlow).
  await db.from('staff_helper_state').update(original ?? { enabled: false, seen: [] }).eq('profile_id', profileId).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('camperflow:install-dismissed', '1'); localStorage.setItem('cf:helper-e2e', '1'); } catch { /* storage blocked */ }
  });
});

const helperButton = (page: Page) => page.locator('[data-testid="helper-button"]:visible');

test('rules: one tour per page (locale ignored); starts by itself only when on and not seen', () => {
  expect(tourFor('/en/staff/company')?.id).toBe('company');
  expect(tourFor('/sk/staff/settings/terms')?.id).toBe('terms');
  expect(tourFor('/en/staff/operations')).toBeNull();
  const company = tourFor('/de/staff/company');
  expect(shouldAutoStart({ loaded: true, enabled: true, seen: [] }, company)).toBe(true);
  expect(shouldAutoStart({ loaded: true, enabled: true, seen: ['company'] }, company)).toBe(false);
  expect(shouldAutoStart({ loaded: true, enabled: false, seen: [] }, company)).toBe(false);
  expect(shouldAutoStart({ loaded: false, enabled: true, seen: [] }, company)).toBe(false);
  expect(new Set(TOURS.map((t) => t.id)).size).toBe(TOURS.length);
});

test('starts by itself on an unseen page: arrow, ring, tip, Explain more, Next; Skip marks the page seen', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company`);
  const helper = page.getByTestId('helper');
  await expect(helper).toHaveAttribute('data-tour', 'company', { timeout: 60_000 });
  await expect(helper).toHaveAttribute('data-step', '0');
  await expect(page.getByTestId('helper-arrow')).toBeVisible();
  await expect(page.getByTestId('helper-ring')).toBeAttached();
  await expect(page.getByTestId('helper-tip')).toHaveText(/tabs/i);
  await page.getByTestId('helper-more').click();
  await expect(page.getByTestId('helper-more-text')).toBeVisible();
  await page.getByTestId('helper-next').click();
  await expect(helper).toHaveAttribute('data-step', '1');
  // The tip stays inside the screen on phones and desktop.
  const b = (await page.getByTestId('helper-bubble').boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  await page.getByTestId('helper-skip').click();
  await expect(helper).toHaveCount(0);
  await expect.poll(async () => (await state()).seen, { timeout: 15_000 }).toContain('company');

  // Seen: it doesn't start again.
  await page.reload();
  await expect(page.getByTestId('company-tabs')).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(3_000);
  await expect(page.getByTestId('helper')).toHaveCount(0);
});

test('"Turn the helper off" is remembered; ? → "Show tips for this page" still works; Esc closes; the switch turns it back on', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing`);
  await expect(page.getByTestId('helper')).toHaveAttribute('data-tour', 'pricing', { timeout: 60_000 });
  await page.getByTestId('helper-off').click();
  await expect(page.getByTestId('helper')).toHaveCount(0);
  await expect.poll(async () => (await state()).enabled, { timeout: 15_000 }).toBe(false);

  // Off: a new page doesn't start by itself.
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  await expect(page.getByTestId('terms-versions')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await page.waitForTimeout(3_000);
  await expect(page.getByTestId('helper')).toHaveCount(0);

  // ? → Show tips for this page.
  await helperButton(page).click();
  await expect(page.locator('[data-testid="helper-menu"]:visible')).toBeVisible();
  await expect(page.locator('[data-testid="helper-toggle"]:visible')).not.toBeChecked();
  await page.locator('[data-testid="helper-replay"]:visible').click();
  await expect(page.getByTestId('helper')).toHaveAttribute('data-tour', 'terms', { timeout: 15_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('helper')).toHaveCount(0);
  await expect.poll(async () => (await state()).seen, { timeout: 15_000 }).toContain('terms');

  // The switch turns it back on.
  await helperButton(page).click();
  await page.locator('[data-testid="helper-toggle"]:visible').check();
  await expect.poll(async () => (await state()).enabled, { timeout: 15_000 }).toBe(true);
});

test('a page without a tour says so in the ? menu', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(helperButton(page)).toBeVisible({ timeout: 60_000 });
  await helperButton(page).click();
  await expect(page.locator('[data-testid="helper-replay"]:visible')).toBeDisabled();
});
