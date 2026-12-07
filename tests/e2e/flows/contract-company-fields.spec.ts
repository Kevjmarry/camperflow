import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Contracts can print the rental company's own details (bug audit B5): {{company.name}},
// {{company.address}}, {{company.email}}, {{company.registration_id}}, {{company.vat_id}}, filled
// from the Company page. Demo companies only; the throwaway booking (and its draft contract) is
// deleted afterwards. Nothing is published.

const LOCALE = 'en';
const BODY = [
  '# E2E COMPANY FIELDS',
  'Pronajímatel: {{company.name}}, {{company.address}}, IČO {{company.registration_id}}, DIČ {{company.vat_id}}, {{company.email}}',
  'Rezervace {{booking.number}}',
  '| Podpis: {{signature:staff}} | Podpis: {{signature:renter}} |',
].join('\n');

let db: SupabaseClient;
let tb: TestBooking | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test.afterAll(async () => {
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('templates may use the company fields; the preview renders them', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  const res = await page.request.post('/api/staff/legal/contracts/preview', { data: { locale: 'cs', body: BODY } });
  expect(res.status(), await res.text().catch(() => '')).toBe(200);
  expect(res.headers()['content-type']).toContain('application/pdf');
});

test("a booking's contract is filled with the company's own details", async ({ page }) => {
  const { data: company } = await db.from('companies')
    .select('name, address, email, registration_id, vat_id').eq('id', DEMO_COMPANY_ID).single();
  tb = await createTestBooking(db);

  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const res = await page.request.post(`/api/staff/bookings/${tb.bookingId}/contract`, { data: { locale: 'cs' } });
  const body = await res.json().catch(() => ({}));
  test.skip(res.status() === 409 && ['no_template', 'driver_not_eligible'].includes(body.error), `contract not available: ${body.error}`);
  test.skip(res.status() === 403, 'digital contracts are not switched on for this demo company');
  expect(res.status(), JSON.stringify(body)).toBe(200);

  const v = body.values as Record<string, string>;
  const t = (x: string | null | undefined) => (x ?? '').trim();
  expect(v['company.name']).toBe(t(company!.name));
  expect(v['company.address']).toBe(t(company!.address));
  expect(v['company.email']).toBe(t(company!.email));
  expect(v['company.registration_id']).toBe(t(company!.registration_id));
  expect(v['company.vat_id']).toBe(t(company!.vat_id));
});
