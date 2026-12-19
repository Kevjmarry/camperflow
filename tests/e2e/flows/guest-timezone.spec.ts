import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, companyNowMs, type TestBooking } from '../fixtures/checklist-data';

// Guest pages are rendered on the server, which runs in UTC: the "What you sent" times on the
// Report page are shown in the company's time zone, as staff see them (Alpine: Europe/Bratislava),
// not in UTC (found by Cowork 2026-12-19: guest 10:43 PM vs staff 11:43 PM).

let db: SupabaseClient;
let anon: SupabaseClient;
let bk: TestBooking;
let token: string;

const norm = (s: string) => s.replace(/[\s\u00a0\u202f]+/g, ' ').trim();

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const now = await companyNowMs(db);
  bk = await createTestBooking(db, { pickupAt: new Date(now - 2 * 86_400_000), returnAt: new Date(now + 2 * 86_400_000) }, 'on_rent');
  const { data, error } = await db.from('bookings').select('guest_access_token').eq('id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  if (error) throw error;
  token = data.guest_access_token as string;
});

test.afterAll(async () => {
  if (db && bk) await db.from('bookings').delete().eq('id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('the Report page shows sent times in the company time zone', async ({ page }) => {
  const sent = await anon.rpc('guest_submit_report', {
    p_code: bk.bookingNumber, p_token: token, p_kind: 'problem',
    p_details: { urgency: 'can_drive', description: 'E2E: time zone check' }, p_photos: [],
  });
  expect((sent.data as { ok: boolean; error?: string }).ok, JSON.stringify(sent.data ?? sent.error)).toBe(true);

  const { data: report } = await db.from('guest_reports').select('created_at').eq('booking_id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const { data: s } = await db.from('company_settings').select('company_timezone').eq('id', DEMO_COMPANY_ID).single();
  const timeZone = (s?.company_timezone as string | null) || 'UTC';
  const fmt = (tz: string) => norm(new Date(report!.created_at as string).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: tz }));

  await page.goto(`/en/guest/report?code=${encodeURIComponent(bk.bookingNumber)}&token=${token}`);
  const body = page.locator('body');
  await expect.poll(async () => norm((await body.textContent()) ?? ''), { timeout: 30_000 }).toContain(fmt(timeZone));
  if (fmt(timeZone) !== fmt('UTC')) expect(norm((await body.textContent()) ?? '')).not.toContain(fmt('UTC'));
});
