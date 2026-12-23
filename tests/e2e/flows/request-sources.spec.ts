import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { aggregateRequests, type RequestStatRow } from '../../../lib/finance/requestStats';

// Widget analytics step 4: Reports → "Requests & sources". Widget requests counted by the date they
// were sent, by source, outcome, van and month, with the worth of the confirmed ones. Two E2E
// requests (Resend test inbox) are sent today: one from a tagged campaign that is confirmed in the
// database (no e-mail), one without a source that stays waiting. Both and the booking are deleted
// after; settings are put back exactly as they were. Demo companies only.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Sources-${RUN}`;
const SOURCE = `e2e-src-${RUN}`;
const DAY = 86_400_000;
// 2095 (other request specs use 2096–2098), shifted per run.
const BASE = Date.UTC(2095, 0, 1) + (Math.floor(Date.now() / 1024) % 300) * DAY;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

let db: SupabaseClient;
let original: Record<string, unknown> | null = null;
let bookingId = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, attribution_enabled')
    .eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { ...s };
  expect((await db.from('company_settings').update({
    widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: 'delivered@resend.dev', attribution_enabled: true,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (bookingId) await db.from('bookings').delete().eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Sources-%');
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+sources-${RUN}%@resend.dev`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

// ── Pure aggregation ─────────────────────────────────────────────────────────

function r(over: Partial<RequestStatRow>): RequestStatRow {
  return { id: 'x', sentDate: '2027-03-05', vehicleId: 'v1', outcome: 'pending', channel: null, campaign: null, value: null, ...over };
}

test('aggregation: totals, rate, sources ranked by value, direct / unknown kept apart', () => {
  const a = aggregateRequests([
    r({ outcome: 'confirmed', channel: 'Google Ads', campaign: 'summer', value: 900 }),
    r({ channel: 'Google Ads', campaign: 'summer', outcome: 'declined' }),
    r({ outcome: 'confirmed', channel: 'newsletter', value: 1200, vehicleId: 'v2', sentDate: '2027-04-01' }),
    r({ outcome: 'confirmed', value: null }),      // booking cancelled later: confirmed, worth 0
    r({ outcome: 'expired', vehicleId: null }),
  ]);
  expect(a.total).toEqual({ key: 'total', requests: 5, confirmed: 3, value: 2100 });
  expect(a.rate).toBeCloseTo(0.6);
  expect(a.bySource.map((s) => [s.channel, s.campaign, s.requests, s.confirmed, s.value])).toEqual([
    ['newsletter', null, 1, 1, 1200],
    ['Google Ads', 'summer', 2, 1, 900],
    [null, null, 2, 1, 0],
  ]);
  expect(a.byOutcome).toEqual({ pending: 0, confirmed: 3, declined: 1, expired: 1, cancelled: 0 });
  expect(a.byVan.map((v) => [v.key, v.requests])).toEqual([['v2', 1], ['v1', 3], ['', 1]]);
  expect(Array.from(a.byMonth.keys()).sort()).toEqual(['2027-03', '2027-04']);
});

// ── End to end ───────────────────────────────────────────────────────────────

test('Requests & sources: a confirmed campaign request and a direct one show up with their worth', async ({ page }) => {
  const { data: v } = await db.from('company_settings').select('widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  const ids = ((v?.widget_vehicle_ids ?? []) as string[]);
  if (ids.length) q = q.in('id', ids);
  const vehicleId = (await q).data?.[0]?.id as string;
  const termsDocumentId = await demoTermsId(db);

  const send = async (n: number, start: number, attribution: Record<string, string> | null) => {
    const res = await page.request.post('/api/widget/request', {
      data: {
        companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: iso(start), returnDate: iso(start + 3 * DAY),
        name: `${GUEST}-${n}`, email: `delivered+sources-${RUN}-${n}@resend.dev`, phone: '+421900123456', message: '', locale: LOCALE,
        extras: {}, packageId: null, adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000,
        termsDocumentId, rebookCode: null, attribution,
      },
    });
    expect(res.status(), await res.text()).toBe(200);
    return ((await res.json()) as { requestId: string }).requestId;
  };
  const tagged = await send(1, BASE, { utm_source: SOURCE, utm_medium: 'email', utm_campaign: 'spring' });
  await send(2, BASE + 10 * DAY, null);
  expect((await db.rpc('confirm_booking_request', { p_request_id: tagged, p_price: 555, p_note: null })).error).toBeNull();
  const { data: req } = await db.from('booking_requests').select('booking_id').eq('id', tagged).eq('company_id', DEMO_COMPANY_ID).single();
  bookingId = req!.booking_id as string;
  expect(bookingId).toBeTruthy();

  await page.goto(`/${LOCALE}/staff/reports`);
  await expect(page.getByTestId('earnings-report')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  // Earnings stays the first tab; the period (sent today ± a day) is shared by both tabs.
  await expect(page.getByTestId('reports-tab-earnings')).toHaveAttribute('aria-selected', 'true');
  const today = Date.now();
  await page.getByTestId('reports-period').selectOption('custom');
  await page.getByTestId('reports-from').fill(iso(today - DAY));
  await page.getByTestId('reports-to').fill(iso(today + DAY));
  await page.getByTestId('reports-tab-requests').click();
  await expect(page.getByTestId('reports-tab-requests')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('reports-months')).toHaveCount(0);

  const report = page.getByTestId('requests-report');
  await expect(report).toBeVisible({ timeout: 60_000 });
  const requests = Number(await report.getByTestId('requests-tile-requests').locator('strong').innerText());
  expect(requests).toBeGreaterThanOrEqual(2);

  // The campaign row: 1 request, 1 confirmed, worth the confirmed price.
  const row = report.getByTestId(/^requests-source-\d+$/).filter({ hasText: SOURCE });
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute('data-requests', '1');
  await expect(row).toHaveAttribute('data-confirmed', '1');
  await expect(row).toHaveAttribute('data-value', '555.00');
  await expect(row).toContainText('spring');
  await expect(report.getByTestId('requests-source-table')).toContainText(SOURCE);

  // The request without a source counts as direct / unknown; the waiting one is in the outcomes.
  const direct = report.getByTestId('requests-source-direct');
  await expect(direct).toBeVisible();
  expect(Number(await direct.getAttribute('data-requests'))).toBeGreaterThanOrEqual(1);
  expect(Number(await report.getByTestId('requests-outcome-pending').getAttribute('data-count'))).toBeGreaterThanOrEqual(1);
  expect(Number(await report.getByTestId('requests-outcome-confirmed').getAttribute('data-count'))).toBeGreaterThanOrEqual(1);
  await expect(report.getByTestId('requests-van-table')).toBeVisible();
  await expect(report.getByTestId('requests-month-table')).toBeVisible();
  // Guest names never show in the report.
  await expect(report).not.toContainText(GUEST);

  // Back to Earnings: the earnings view returns with the same period.
  await page.getByTestId('reports-tab-earnings').click();
  await expect(page.getByTestId('reports-months')).toBeVisible();
  await expect(page.getByTestId('requests-report')).toHaveCount(0);
});
