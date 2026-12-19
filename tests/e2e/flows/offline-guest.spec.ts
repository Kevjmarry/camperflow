import { test, expect, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, companyNowMs, type TestBooking } from '../fixtures/checklist-data';

// Guest portal offline (lib/offline/guestOutbox.ts, public/sw.js): a report sent with no signal
// is kept on the phone and sent later; portal pages opened once with signal open again without
// it, per booking link only. Throwaway booking (on rent, return 1 h ago) in the demo company.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const GUEST_CACHE = 'camperflow-guest-v1';
const OTHER_TOKEN = '11111111-1111-4111-8111-111111111111';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

let db: SupabaseClient;
let anon: SupabaseClient;
let out: TestBooking;
let token: string;

const q = (tk: string) => `code=${encodeURIComponent(out.bookingNumber)}&token=${tk}`;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const now = await companyNowMs(db);
  out = await createTestBooking(db, { pickupAt: new Date(now - 3 * 86_400_000), returnAt: new Date(now - 3_600_000) }, 'on_rent');
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', out.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  token = data.guest_access_token as string;
});

test.afterAll(async () => {
  if (db && out) await db.from('bookings').delete().eq('id', out.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

const problemReports = async () => {
  const { data } = await anon.rpc('get_guest_reports', { p_code: out.bookingNumber, p_token: token });
  return ((data as { reports?: { kind: string; photo_count: number }[] } | null)?.reports ?? []).filter((r) => r.kind === 'problem');
};

async function serviceWorkerControls(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return false;
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((r) => setTimeout(() => r(null), 20_000))]);
    if (!reg) return false;
    for (let i = 0; i < 40 && !navigator.serviceWorker.controller; i++) await new Promise((r) => setTimeout(r, 250));
    return !!navigator.serviceWorker.controller;
  });
}

test('a problem reported with no signal is kept on the phone and sent when there is signal', async ({ page, context }) => {
  await context.clearCookies({ name: /^sb-/ }); // as the guest, keeping Vercel's preview pass
  await page.goto(`/${LOCALE}/guest/report?${q(token)}`);
  const form = page.getByTestId('report-problem');
  await expect(form).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

  await context.setOffline(true);
  await form.getByTestId('report-problem-urgency-can_drive').check();
  await form.getByTestId('report-problem-description').fill('E2E offline: the step does not fold in.');
  await form.getByTestId('report-problem-photos').setInputFiles({ name: 'step.png', mimeType: 'image/png', buffer: PNG });
  await form.getByTestId('report-problem-submit').click();
  await expect(form.getByTestId('report-problem-msg')).toHaveAttribute('data-ok', 'true', { timeout: 60_000 });
  await expect(form.getByTestId('report-problem-msg')).toContainText('Saved on your phone');
  await expect(page.getByTestId('guest-offline-bar')).toBeVisible();
  expect(await problemReports()).toHaveLength(0);

  await context.setOffline(false);
  await expect(page.getByTestId('guest-offline-bar')).toBeHidden({ timeout: 90_000 });
  await expect.poll(async () => (await problemReports()).map((r) => r.photo_count), { timeout: 20_000 }).toEqual([1]);
});

test('portal pages opened once open again with no signal, for that booking link only', async ({ page, context }) => {
  await page.goto(`/${LOCALE}/guest?${q(token)}`);
  test.skip(!(await serviceWorkerControls(page)), 'no service worker in this browser');
  await page.reload(); // now through the service worker, which saves it and the pages it links to

  await expect
    .poll(async () => page.evaluate(async (name) => {
      const cache = await caches.open(name);
      return (await cache.keys()).map((r) => new URL(r.url).pathname);
    }, GUEST_CACHE), { timeout: 90_000 })
    .toEqual(expect.arrayContaining([`/${LOCALE}/guest`, `/${LOCALE}/guest/emergency`]));

  await context.setOffline(true);
  const emergency = await page.goto(`/${LOCALE}/guest/emergency?${q(token)}`);
  expect(emergency?.status(), 'emergency page from the phone').toBe(200);

  // A page never opened: the offline page lists this booking's saved pages.
  const missing = await page.goto(`/${LOCALE}/guest/slots?${q(token)}&x=1`);
  expect(missing?.status()).toBe(503);
  const links = page.getByTestId('offline-saved-link');
  await expect(links.first()).toBeVisible();
  for (const href of await links.evaluateAll((els) => els.map((a) => a.getAttribute('href') ?? ''))) {
    expect(href).toContain(`token=${token}`);
  }

  // Another booking's link: nothing of this booking is shown.
  await page.goto(`/${LOCALE}/guest/emergency?${q(OTHER_TOKEN)}`);
  await expect(page.getByTestId('offline-saved-link')).toHaveCount(0);
  await context.setOffline(false);
});
