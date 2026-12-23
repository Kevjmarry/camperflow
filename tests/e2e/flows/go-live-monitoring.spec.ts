import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { ErrorEvent } from '@sentry/nextjs';
import { requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { scrubEvent, scrubBreadcrumb, cleanUrl, sentryOptions } from '../../../lib/sentry/options';

// Go-live monitoring.
// 1. Nightly job check (migration 214): cron_health() lists the 5 scheduled jobs with last run,
//    last run ok and overdue, and nothing else; anon can't read cron_runs itself; a call to a cron
//    route without the secret is refused and not recorded as a run.
// 2. Error alerts (Sentry): off without NEXT_PUBLIC_SENTRY_DSN (previews/CI), so pages load with no
//    Sentry traffic; the scrubber drops user, cookies, headers, query strings, ids and e-mails.
// Read-only: no demo data is changed.

const JOBS = ['account-cleanup', 'payments', 'pickup-reminders', 'purge-id-photos', 'sync-calendars'];

let anon: SupabaseClient;

test.beforeAll(() => {
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

test('cron_health lists the 5 jobs with run state only', async () => {
  const { data, error } = await anon.rpc('cron_health');
  expect(error).toBeNull();
  const rows = data as Array<Record<string, unknown>>;
  expect(rows.map((r) => r.job)).toEqual(JOBS);
  for (const r of rows) {
    expect(Object.keys(r).sort()).toEqual(['job', 'last_ok', 'last_run_at', 'overdue']);
    expect(typeof r.last_ok).toBe('boolean');
    expect(typeof r.overdue).toBe('boolean');
    // A job that never ran is overdue.
    if (r.last_run_at === null) expect(r.overdue).toBe(true);
  }
});

test('anon cannot read or write cron_runs directly', async () => {
  const read = await anon.from('cron_runs').select('*');
  expect(read.error ?? (read.data?.length === 0 ? 'empty' : null)).toBeTruthy();
  const write = await anon.from('cron_runs').upsert({ job: 'payments', ok: false, error: 'e2e' });
  expect(write.error).not.toBeNull();
});

test('a cron call without the secret is refused and not recorded', async ({ request }) => {
  const before = ((await anon.rpc('cron_health')).data as Array<{ job: string; last_run_at: string | null }>)
    .find((r) => r.job === 'purge-id-photos')?.last_run_at ?? null;
  const res = await request.get('/api/cron/purge-id-photos', { headers: { authorization: 'Bearer wrong-e2e-secret' } });
  expect(res.status()).toBe(401);
  const res2 = await request.get('/api/cron/payments');
  expect(res2.status()).toBe(401);
  const after = ((await anon.rpc('cron_health')).data as Array<{ job: string; last_run_at: string | null }>)
    .find((r) => r.job === 'purge-id-photos')?.last_run_at ?? null;
  expect(after).toBe(before);
});

test('pages load without Sentry traffic when no DSN is set', async ({ page }) => {
  const sentryCalls: string[] = [];
  const errors: string[] = [];
  page.on('request', (r) => { if (/sentry\.io|ingest\.(us|de)\.sentry/.test(r.url())) sentryCalls.push(r.url()); });
  page.on('pageerror', (e) => errors.push(e.message));
  // CI is signed in (staff storage state), so use a staff page and the public widget.
  await page.goto('/en/staff/bookings');
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  await page.goto(`/en/widget/${DEMO_COMPANY_ID}`);
  await page.waitForLoadState('networkidle').catch(() => {});
  expect(sentryOptions.enabled).toBe(false); // previews/CI have no DSN
  expect(sentryCalls).toEqual([]);
  expect(errors).toEqual([]);
});

test('Sentry scrubber removes personal data', () => {
  const event = {
    user: { id: 'u1', email: 'guest@example.com', ip_address: '1.2.3.4' },
    server_name: 'host',
    request: {
      url: 'https://app.camperflow.io/en/guest/booking/0f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b?token=secret&email=a@b.sk',
      method: 'GET',
      cookies: { sb: 'session' },
      headers: { cookie: 'sb=session', 'x-forwarded-for': '1.2.3.4' },
      data: { email: 'guest@example.com' },
      query_string: 'token=secret',
    },
    message: 'Failed for guest@example.com',
    exception: { values: [{ type: 'Error', value: 'No booking for jana.novakova@mail.sk' }] },
    breadcrumbs: [
      { category: 'console', message: 'guest phone +421900000000' },
      { category: 'fetch', data: { url: '/api/guest?token=abc', body: '{"email":"x@y.sk"}' } },
      { category: 'navigation', data: { from: '/en/guest?code=AB12&token=t', to: '/en/staff' } },
    ],
  } as unknown as ErrorEvent;
  const out = scrubEvent(event)!;
  const text = JSON.stringify(out);
  for (const bad of ['guest@example.com', 'jana.novakova', '1.2.3.4', 'secret', 'session', 'token', '+421900000000', 'x@y.sk', '0f1e2d3c']) {
    expect(text, `still contains ${bad}`).not.toContain(bad);
  }
  expect(out.user).toBeUndefined();
  expect(out.request).toEqual({ url: 'https://app.camperflow.io/en/guest/booking/:id', method: 'GET' });
  expect(out.exception?.values?.[0].value).toBe('No booking for [email]');
  expect(cleanUrl('/a?b=1#c')).toBe('/a');
  expect(scrubBreadcrumb({ category: 'console', message: 'hi' })?.message).toBeUndefined();
  expect(sentryOptions.sendDefaultPii).toBe(false);
  expect(sentryOptions.tracesSampleRate).toBe(0);
});

// Next.js 16.5 needs a root layout for the redirect-only pages; they live in
// app/(redirects)/ now. The URLs must still redirect into a locale.
// Checked on the redirect response itself (a signed-in page load of / moves on to staff pages).
test('/ and /guest still redirect into a locale', async ({ page }) => {
  const root = await page.request.get('/', { maxRedirects: 0 });
  expect([301, 302, 303, 307, 308]).toContain(root.status());
  expect(root.headers()['location']).toMatch(/\/(en|sk|cs|pl|de)(\/|$|\?)/);
  const guest = await page.request.get('/guest', { maxRedirects: 0 });
  expect([301, 302, 303, 307, 308]).toContain(guest.status());
  expect(guest.headers()['location']).toMatch(/\/(en|sk|cs|pl|de)\/guest/);
});
