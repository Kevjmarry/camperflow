import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Guest pages put the company's theme (incl. its name) into an inline script. A name containing
// "</script>" must not break out of it (bug audit). The demo company's name is changed for a few
// seconds and put back; the test booking is deleted afterwards.

const LOCALE = 'en';
const MARK = 'cf-xss-probe';

let db: SupabaseClient;
let tb: TestBooking | null = null;
let token = '';
let originalName: string | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  tb = await createTestBooking(db);
  const { data } = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  token = data!.guest_access_token as string;
});

test.afterAll(async () => {
  if (originalName !== null) await db.from('companies').update({ name: originalName }).eq('id', DEMO_COMPANY_ID);
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('a company name with </script> stays text on the guest pages', async ({ page }) => {
  const { data: company } = await db.from('companies').select('name').eq('id', DEMO_COMPANY_ID).single();
  const name = company!.name as string;
  const probe = `${name}</script><img id="${MARK}" src="x">`;
  const upd = await db.from('companies').update({ name: probe }).eq('id', DEMO_COMPANY_ID).select('name');
  test.skip(!!upd.error || !(upd.data ?? []).length, 'staff cannot rename the demo company here');
  originalName = name;

  try {
    await page.goto(`/${LOCALE}/guest?code=${encodeURIComponent(tb!.bookingNumber)}&token=${token}`);
    await expect(page.getByText(tb!.bookingNumber).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator(`#${MARK}`)).toHaveCount(0);

    await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb!.bookingNumber)}?token=${token}`);
    await page.waitForLoadState('domcontentloaded');
    await expect(page.locator(`#${MARK}`)).toHaveCount(0);
  } finally {
    await db.from('companies').update({ name }).eq('id', DEMO_COMPANY_ID);
    originalName = null;
  }
});
