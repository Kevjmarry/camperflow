import { test, expect, request as pwRequest } from '@playwright/test';
import { requireEnv } from '../fixtures/demo-guard';

// Log noise fix (2026-12-08): a browser with a stale login (refresh token no longer valid) that
// opens a staff page is redirected AND gets its Supabase session cookie cleared, so the failed
// refresh is not repeated (and logged) on every visit.

const ref = new URL(requireEnv('NEXT_PUBLIC_SUPABASE_URL')).hostname.split('.')[0];
const COOKIE = `sb-${ref}-auth-token`;

test('a stale login is cleared when the staff page redirects', async ({ baseURL }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await pwRequest.newContext({
    baseURL,
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  const stale = JSON.stringify({
    access_token: 'stale', refresh_token: `e2e-stale-${Date.now()}`, token_type: 'bearer',
    expires_in: 3600, expires_at: 1, user: { id: '00000000-0000-4000-8000-000000000000' },
  });
  const res = await ctx.get('/en/staff/operations', {
    headers: { cookie: `${COOKIE}=${encodeURIComponent(stale)}` },
    maxRedirects: 0,
  });
  expect([302, 303, 307, 308]).toContain(res.status());
  expect(res.headers()['location']).toMatch(/\/en\/?$/);
  const setCookies = res.headersArray().filter((h) => h.name.toLowerCase() === 'set-cookie').map((h) => h.value);
  const cleared = setCookies.find((v) => v.startsWith(`${COOKIE}=`));
  expect(cleared, `set-cookie headers: ${setCookies.join(' | ')}`).toBeTruthy();
  expect(cleared!).toMatch(new RegExp(`^${COOKIE}=;|Max-Age=0|Expires=Thu, 01 Jan 1970`, 'i'));
  await ctx.dispose();
});

// Overnight sweep 2026-12-16: a brief failure of the browser's login check on a staff page used to
// switch the page to the placeholder company (00000000-…-0001): empty inbox, locked add-ons until
// a reload. The check is now tried once more; no request may go out for the placeholder company.
test('a brief login-check failure on a staff page does not switch to the placeholder company', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  let failed = 0;
  await page.route('**/auth/v1/user', async (route) => {
    if (failed < 1) { failed++; return route.fulfill({ status: 503, contentType: 'application/json', body: '{"message":"e2e: temporary failure"}' }); }
    return route.continue();
  });
  const placeholder: string[] = [];
  page.on('request', (r) => { if (r.url().includes('00000000-0000-0000-0000-000000000001')) placeholder.push(r.url()); });
  // Bookings list: its company comes only from this check (the page has no login check of its own).
  await page.goto('/en/staff/bookings');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(/\/en\/staff\/bookings/);
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(2_000);
  expect(failed, 'the first login check was made to fail').toBe(1);
  expect(placeholder, placeholder.join('\n')).toEqual([]);
});
