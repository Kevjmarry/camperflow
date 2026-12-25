import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Error alerts check (Kevin 2026-12-25): company admins can send one test error from Company
// settings → Advanced. Previews and CI have no error-alert key, so the button says alerts are off
// here and nothing is sent. Signed-out visitors are refused. Nothing is saved.

const LOCALE = 'en';
let db: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
});

test('admins see "Send a test error"; on a preview it says alerts are off; signed-out is refused', async ({ page, playwright, baseURL }) => {
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role').eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  await page.goto(`/${LOCALE}/staff/company#data-export`);
  await expect(page.getByTestId('company-tab-company')).toBeVisible({ timeout: 60_000 });
  if (me?.role === 'admin') {
    await expect(page.getByTestId('company-tab-advanced')).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
    await page.getByTestId('error-test-send').click();
    await expect(page.getByTestId('error-test-msg')).toHaveText(/alerts are off here|Test error sent/, { timeout: 30_000 });
  } else {
    await expect(page.getByTestId('error-test')).toHaveCount(0);
    expect((await page.request.post('/api/staff/error-test')).status()).toBe(403);
  }

  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const anon = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {} });
  expect((await anon.post('/api/staff/error-test')).status()).toBe(401);
  await anon.dispose();
});
