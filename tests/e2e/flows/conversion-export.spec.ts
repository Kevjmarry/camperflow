import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import type { EarningRow } from '../../../lib/finance/bookingTotal';
import { bookingsCsv, csvCell, googleAdsCsv, localDateTime } from '../../../lib/finance/conversionExport';

// Widget analytics step 3: exports of confirmed bookings from Reports. Google Ads click
// conversions (one click id per row, last 90 days) and a confirmed-bookings file, never with guest
// names, e-mails or phones. One E2E request (Resend test inbox) is sent with a Google click id and
// confirmed straight in the database (no e-mail); the request and its booking are deleted after.
// Settings are put back exactly as they were. Demo companies only.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Export-${RUN}`;
const GCLID = `E2E-Gclid_${Date.now().toString(36)}`;
const DAY = 86_400_000;
// 2096 (other request specs use 2097 and 2098), shifted per run.
const BASE = Date.UTC(2096, 0, 1) + (Math.floor(Date.now() / 1024) % 300) * DAY;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

let db: SupabaseClient;
let original: Record<string, unknown> | null = null;
let requestId = '';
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
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Export-%');
  // Confirming links or creates the guest's client record (156): remove the one this run made.
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).eq('email', `delivered+export-${RUN}@resend.dev`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

// ── Pure builders ────────────────────────────────────────────────────────────

const NOW = '2027-03-01T12:00:00.000Z';
function row(over: Partial<EarningRow> & { attribution?: Record<string, string> | null; decidedAt?: string | null; createdAt?: string }): EarningRow {
  const { attribution = null, decidedAt = '2027-02-20T09:30:00.000Z', createdAt = '2027-02-19T08:00:00.000Z', ...rest } = over;
  return {
    id: 'b', bookingNumber: 'BK-1', vehicleId: 'v1', pickupDate: '2027-06-01', returnDate: '2027-06-08', nights: 7,
    amount: 1260.5, source: 'confirmed', withoutAgreed: { amount: 1260.5, source: 'confirmed' }, earned: false,
    request: { id: 'r', attribution, decidedAt, createdAt }, ...rest,
  };
}

test('Google Ads file: TimeZone line, one Google click id per row, last 90 days only', () => {
  const rows = [
    row({ bookingNumber: 'A', attribution: { gclid: 'G-1', utm_campaign: 'summer' } }),
    row({ bookingNumber: 'B', attribution: { fbclid: 'F-1' } }),                       // not a Google click
    row({ bookingNumber: 'C', attribution: { gclid: 'G-old' }, createdAt: '2026-10-01T00:00:00.000Z' }), // > 90 days
    row({ bookingNumber: 'D', attribution: { gclid: 'G-2' }, decidedAt: null }),        // not confirmed
    row({ bookingNumber: 'E', attribution: null }),
  ];
  const csv = googleAdsCsv(rows, { conversionName: 'Confirmed booking', timeZone: 'Europe/Bratislava', currency: 'EUR', now: NOW });
  expect(csv.split('\r\n')).toEqual([
    'Parameters:TimeZone=Europe/Bratislava',
    'Google Click ID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency',
    'G-1,Confirmed booking,2027-02-20 10:30:00,1260.50,EUR',
    '',
  ]);
  // A GBRAID row adds the GBRAID and WBRAID columns; each row still has exactly one id.
  const braid = googleAdsCsv([row({ attribution: { gclid: 'G-1' } }), row({ attribution: { gbraid: 'GB-1' } })],
    { conversionName: '=x', timeZone: 'UTC', currency: 'EUR', now: NOW }).split('\r\n');
  expect(braid[1]).toBe('Google Click ID,GBRAID,WBRAID,Conversion Name,Conversion Time,Conversion Value,Conversion Currency');
  expect(braid[2]).toBe("G-1,,,'=x,2027-02-20 09:30:00,1260.50,EUR");
  expect(braid[3]).toBe(",GB-1,,'=x,2027-02-20 09:30:00,1260.50,EUR");
});

test('cells: quotes, commas and spreadsheet formulas are made safe; times use the company zone', () => {
  expect(csvCell('a,b')).toBe('"a,b"');
  expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  expect(csvCell('=SUM(A1)', { text: true })).toBe("'=SUM(A1)");
  expect(csvCell('-abc')).toBe('-abc'); // click ids are never changed
  expect(localDateTime('2027-07-01T22:15:00.000Z', 'Europe/Bratislava')).toBe('2027-07-02 00:15:00');
});

test('confirmed-bookings file: value and source, no guest personal data columns', () => {
  const csv = bookingsCsv([row({ attribution: { gclid: 'G-1', utm_source: 'google', utm_campaign: 'summer' } })],
    { vehicles: [{ id: 'v1', name: 'Van One' }], currency: 'EUR', timeZone: 'UTC' }).split('\r\n');
  expect(csv[0]).toBe('booking_number,confirmed_at,pickup_date,return_date,van,nights,value,currency,value_source,channel,utm_source,utm_medium,utm_campaign,click_id_type,click_id');
  expect(csv[1]).toBe('BK-1,2027-02-20 09:30:00,2027-06-01,2027-06-08,Van One,7,1260.50,EUR,confirmed,Google Ads,google,,summer,gclid,G-1');
});

// ── End to end: a request with a Google click id, confirmed, exported ───────

async function download(page: Page, testId: string): Promise<string> {
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId(testId).click()]);
  return readFile((await file.path())!, 'utf-8');
}

test('a confirmed request from a Google ad click lands in the Google Ads file; the bookings file has no guest names', async ({ page }) => {
  // Send a request with a click id through the widget API, then confirm it (no e-mail from the database).
  const { data: v } = await db.from('company_settings').select('widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  const ids = ((v?.widget_vehicle_ids ?? []) as string[]);
  if (ids.length) q = q.in('id', ids);
  const vehicleId = (await q).data?.[0]?.id as string;
  const res = await page.request.post('/api/widget/request', {
    data: {
      companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: iso(BASE), returnDate: iso(BASE + 4 * DAY),
      name: GUEST, email: `delivered+export-${RUN}@resend.dev`, phone: '+421900123456', message: '', locale: LOCALE,
      extras: {}, packageId: null, adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000,
      termsDocumentId: await demoTermsId(db), rebookCode: null, attribution: { gclid: GCLID, utm_source: 'google', utm_campaign: 'e2e' },
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  requestId = ((await res.json()) as { requestId: string }).requestId;
  const confirmed = await db.rpc('confirm_booking_request', { p_request_id: requestId, p_price: 777, p_note: null });
  expect(confirmed.error).toBeNull();
  const { data: req } = await db.from('booking_requests').select('booking_id, attribution').eq('id', requestId).eq('company_id', DEMO_COMPANY_ID).single();
  bookingId = req!.booking_id as string;
  expect(bookingId).toBeTruthy();
  expect(req!.attribution).toMatchObject({ gclid: GCLID });

  // Usability PR 5: the Google Ads file lives with the widget settings (Add-ons), not on Reports.
  await page.goto(`/${LOCALE}/staff/addons#google-ads-export`);
  const ads = page.getByTestId('ads-export');
  await expect(ads).toBeVisible({ timeout: 60_000 });
  await ads.getByTestId('ads-conversion-name').fill('Camper booking');

  const google = await download(page, 'ads-export-google');
  const lines = google.split('\r\n');
  expect(lines[0]).toMatch(/^Parameters:TimeZone=.+/);
  expect(lines[1]).toContain('Google Click ID,');
  const mine = lines.find((l) => l.includes(GCLID));
  expect(mine, 'the confirmed booking with a Google click id').toBeTruthy();
  expect(mine).toContain(',Camper booking,');
  expect(mine).toContain(',777.00,');
  expect(google).not.toContain(GUEST);
  expect(google).not.toContain('resend.dev');
  await expect(ads.getByTestId('ads-export-msg')).toBeVisible();

  // Reports keeps the bookings file and points to the moved Google Ads file.
  await page.goto(`/${LOCALE}/staff/reports`);
  await expect(page.getByTestId('earnings-report')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  const box = page.getByTestId('reports-export');
  await expect(box).toBeVisible();
  await expect(box.getByTestId('reports-export-google')).toHaveCount(0);
  await expect(box.getByTestId('reports-google-moved').locator('a')).toHaveAttribute('href', `/${LOCALE}/staff/addons#google-ads-export`);

  // The bookings file for the booking's year: the booking is there with its source, no guest data.
  await page.getByTestId('reports-period').selectOption('custom');
  await page.getByTestId('reports-from').fill(iso(BASE - DAY));
  await page.getByTestId('reports-to').fill(iso(BASE + DAY));
  await expect(page.getByTestId('reports-month-table-toggle')).toBeVisible();
  await expect(page.getByTestId('earnings-report')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  const bookings = await download(page, 'reports-export-bookings');
  expect(bookings.replace(/^﻿/, '').split('\r\n')[0]).toBe('booking_number,confirmed_at,pickup_date,return_date,van,nights,value,currency,value_source,channel,utm_source,utm_medium,utm_campaign,click_id_type,click_id');
  const line = bookings.split('\r\n').find((l) => l.includes(GCLID));
  expect(line, 'booking row with its source').toContain(',Google Ads,google,,e2e,gclid,');
  expect(line).toContain(',777.00,EUR,confirmed,');
  expect(bookings).not.toContain(GUEST);
  expect(bookings).not.toContain('resend.dev');
});
