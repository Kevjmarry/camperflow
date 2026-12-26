import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { checkUrl } from '../../../lib/onboarding/fetchPage';
import { appOrigin } from '../../../lib/server/appOrigin';

// Launch security pass (2026-12-26, migration 226). Demo companies only; nothing is written to the
// database: the only calls that could write (sign-up, enquiry) are sent incomplete or for a
// made-up company, so they are refused before anything is created or e-mailed.
// 1. Staff helpers (226 adds "active" to them): an active member still gets their own company,
//    profile and permissions. (That a switched-off member gets nothing needs a second, inactive
//    login, which the demo companies don't have; the rule itself is in 226.) Passes before and
//    after 226 is applied.
// 2. Team page: no "Deactivate" on your own profile (it would end your own access at once).
// 3. iCal feed fetch (calendar sync): local, private and cloud-metadata addresses and odd ports
//    are refused before anything is fetched.
// 4. Sign-up and widget enquiry are rate limited per visitor (429 "rate_limited"). The limit is per
//    server instance, so the loops go well past it in case requests land on more than one.
// 5. Links the server builds use this app's own address, never a forged Host.

const LOCALE = 'en';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };

let db: SupabaseClient;
let userId = '';
let me: { profile_id: string; role: string; can_manage: boolean | null; can_override_prices: boolean | null } | null = null;

test.beforeAll(async () => {
  ({ client: db, userId } = await demoStaffClient()); // aborts unless the user is in the demo company
  const { data, error } = await db.from('staff_profiles')
    .select('profile_id, role, can_manage, can_override_prices').eq('auth_user_id', userId).single();
  expect(error, error?.message).toBeNull();
  me = data as typeof me;
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

const isManager = () => me!.role === 'admin' || me!.can_manage === true;

test('staff helpers still answer for an active member (226)', async () => {
  const company = await db.rpc('current_staff_company_id');
  expect(company.error, company.error?.message).toBeNull();
  expect(company.data).toBe(DEMO_COMPANY_ID);

  const profile = await db.rpc('current_staff_profile_id');
  expect(profile.error, profile.error?.message).toBeNull();
  expect(profile.data).toBe(me!.profile_id);

  const manage = await db.rpc('current_staff_can_manage');
  expect(manage.error, manage.error?.message).toBeNull();
  expect(manage.data).toBe(isManager());

  const prices = await db.rpc('current_staff_can_override_prices');
  expect(prices.error, prices.error?.message).toBeNull();
  expect(prices.data).toBe(isManager() || me!.can_override_prices === true);

  // RLS through the helpers: own company's vans are still listed.
  const vans = await db.from('vehicles').select('id, company_id').limit(5);
  expect(vans.error, vans.error?.message).toBeNull();
  expect((vans.data ?? []).every((v) => v.company_id === DEMO_COMPANY_ID)).toBe(true);
});

test('team page: no Deactivate button on your own profile', async ({ page }) => {
  test.skip(!isManager(), 'only admins and managers see the buttons');
  await page.goto(`/${LOCALE}/staff/team/${me!.profile_id}`);
  await expect(page.getByRole('button', { name: 'Edit', exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('team-member-deactivate')).toHaveCount(0);

  // Another active member with a login still has it (looked at, never clicked).
  const { data: other } = await db.from('staff_profiles').select('profile_id')
    .eq('company_id', DEMO_COMPANY_ID).eq('active', true).neq('profile_id', me!.profile_id).limit(1).maybeSingle();
  if (other?.profile_id) {
    await page.goto(`/${LOCALE}/staff/team/${other.profile_id}`);
    await expect(page.getByTestId('team-member-deactivate')).toBeVisible({ timeout: 30_000 });
  }
});

test('iCal feed: local, private and metadata addresses are refused before any fetch', async ({ page }) => {
  // Same check the route runs first (unit).
  for (const bad of ['http://localhost/feed.ics', 'http://127.0.0.1/feed.ics', 'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.5/x.ics', 'http://[::1]/x.ics', 'https://example.com:8443/x.ics', 'ftp://example.com/x.ics', 'http://user:pw@example.com/x.ics']) {
    expect(checkUrl(bad), bad).toBeNull();
  }
  expect(checkUrl('https://calendar.google.com/calendar/ical/x/basic.ics')).not.toBeNull();

  // The route itself, with the staff login.
  for (const url of ['http://169.254.169.254/latest/meta-data/', 'http://localhost:3000/api/health', 'http://127.0.0.1/']) {
    const res = await page.request.post('/api/staff/bookings/ical', { data: { url, vehicleReference: 'E2E' } });
    if (!isManager()) { expect(res.status()).toBe(403); continue; }
    expect(res.status(), url).toBe(400);
    expect((await res.json()).error).toBe('url must be a public http or https URL');
  }
});

test('sign-up is rate limited per visitor', async ({ request }) => {
  // Incomplete sign-ups: refused (400) without creating anything, but counted.
  const statuses: number[] = [];
  for (let i = 0; i < 40; i++) {
    const res = await request.post('/api/signup', { data: {} });
    statuses.push(res.status());
    if (res.status() === 429) {
      expect((await res.json()).error).toBe('rate_limited');
      break;
    }
  }
  expect(statuses.every((s) => s === 400 || s === 429), statuses.join(',')).toBe(true);
  expect(statuses).toContain(429);
});

test('widget enquiry is rate limited per visitor (made-up company: nothing is e-mailed)', async ({ request }) => {
  const base = {
    companyId: crypto.randomUUID(), pickupDate: '2031-06-01', returnDate: '2031-06-08',
    name: 'E2E Rate limit', email: 'e2e@example.com', message: 'test',
  };
  const statuses: number[] = [];
  for (let i = 0; i < 30; i++) {
    const res = await request.post('/api/widget/enquiry', { data: { ...base, startedAt: Date.now() - 60_000 } });
    statuses.push(res.status());
    if (res.status() === 429) {
      expect((await res.json()).error).toBe('rate_limited');
      break;
    }
  }
  // 403 = no such company's widget (nothing sent); then 429.
  expect(statuses.every((s) => s === 403 || s === 429), statuses.join(',')).toBe(true);
  expect(statuses).toContain(429);
});

test('server-built links use this app\'s own address, never a forged Host', () => {
  const saved = { app: process.env.NEXT_PUBLIC_APP_URL, site: process.env.NEXT_PUBLIC_SITE_URL, vercel: process.env.VERCEL_URL };
  try {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.camperflow.io';
    delete process.env.NEXT_PUBLIC_SITE_URL;
    process.env.VERCEL_URL = 'camperflow-git-x-kevjmarry.vercel.app';
    expect(appOrigin('https://evil.example/api/guest/payments/card')).toBe('https://app.camperflow.io');
    expect(appOrigin('http://app.camperflow.io/x')).toBe('https://app.camperflow.io'); // not https
    expect(appOrigin('https://app.camperflow.io/x')).toBe('https://app.camperflow.io');
    expect(appOrigin('https://camperflow-git-x-kevjmarry.vercel.app/x')).toBe('https://camperflow-git-x-kevjmarry.vercel.app');
    expect(appOrigin('not a url')).toBe('https://app.camperflow.io');
  } finally {
    const put = (k: string, v: string | undefined) => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };
    put('NEXT_PUBLIC_APP_URL', saved.app);
    put('NEXT_PUBLIC_SITE_URL', saved.site);
    put('VERCEL_URL', saved.vercel);
  }
});
