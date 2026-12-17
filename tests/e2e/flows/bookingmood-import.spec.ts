import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { buildImportPreview } from '../../../lib/bookings/import/buildImportPreview';
import { importedTotalOf, loadEarnings } from '../../../lib/finance/bookingTotal';

// Bookingmood import: Bookingmood stores money in cents (total 133000 = €1,330.00), so the import's
// total is read as cents for bookingmood_csv / bookingmood_json only; and imported history may come
// without a phone number. One throwaway imported booking in the demo company, deleted afterwards.

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const SOURCE_ID = `e2e-bm-${RUN}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
});

test.afterAll(async () => {
  if (db) await db.from('bookings').delete().eq('company_id', DEMO_COMPANY_ID).eq('source_booking_id', SOURCE_ID);
});

test('import totals: cents for Bookingmood only', () => {
  expect(importedTotalOf('bookingmood_csv', '133000')).toBe(1330);
  expect(importedTotalOf('bookingmood_json', 133050)).toBe(1330.5);
  expect(importedTotalOf('generic_csv', '512.40')).toBe(512.4);
  expect(importedTotalOf('ical', '700')).toBe(700);
  expect(importedTotalOf('bookingmood_csv', '')).toBeNull();
  expect(importedTotalOf('bookingmood_csv', 'n/a')).toBeNull();
  const csv = 'external_id,reference,status,product,start_date,end_date,total,currency,contacts\n'
    + `${SOURCE_ID},R-1,confirmed,Van,2031-05-10,2031-05-15,133000,EUR,"[{""name"":""E2E Guest""}]"\n`;
  expect(buildImportPreview(csv, 'bookingmood_csv')[0].normalized?.totalPrice).toBe(1330);
});

test("the return date is Bookingmood's end date (the check-out day), not a day earlier", () => {
  const csv = 'external_id,reference,status,product,start_date,end_date,total,currency,contacts\n'
    + `${SOURCE_ID}-d,R-d,confirmed,Van,2031-06-21,2031-06-28,100000,EUR,"[{""name"":""E2E Guest""}]"\n`;
  const n = buildImportPreview(csv, 'bookingmood_csv')[0].normalized;
  expect(n?.pickupAt.slice(0, 10)).toBe('2031-06-21');
  expect(n?.returnAt.slice(0, 10)).toBe('2031-06-28');
});

test('a Bookingmood booking without a phone imports, and its total shows in euros', async ({ page }) => {
  const { data: van } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1).single();
  const csv = 'external_id,reference,status,product,start_date,end_date,total,currency,contacts\n'
    + `${SOURCE_ID},R-${RUN},confirmed,Van,2031-05-10,2031-05-15,133000,EUR,"[{""name"":""E2E Guest ${RUN}""}]"\n`;
  const [row] = buildImportPreview(csv, 'bookingmood_csv');
  expect(row.normalized?.customerPhone ?? '').toBe('');
  const rows = [{ ...row, matchStatus: 'matched', matchedVehicleId: van!.id, actionType: 'create' }];

  await page.goto('/en/staff');
  const res = await page.request.post('/api/staff/bookings/import', { data: { rows } });
  const body = await res.json();
  expect(res.status(), JSON.stringify(body)).toBe(200);
  expect(body.errors ?? []).toEqual([]);

  const { data: b } = await db.from('bookings').select('id, customer_phone, source_type').eq('company_id', DEMO_COMPANY_ID).eq('source_booking_id', SOURCE_ID).single();
  expect(b).toMatchObject({ customer_phone: '', source_type: 'bookingmood_csv' });
  const e = await loadEarnings(db, DEMO_COMPANY_ID, '', '', b!.id);
  expect(e.rows[0]).toMatchObject({ amount: 1330, source: 'imported' });
});
