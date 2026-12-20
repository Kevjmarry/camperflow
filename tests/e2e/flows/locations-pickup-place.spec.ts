import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Locations with one place: the box names the "Pickup and return place" (company_settings.
// contract_pickup_place) when it is filled in, else the company address. Demo companies only;
// the pickup place is put back as it was.

const LOCALE = 'en';
const MARK = `E2E pickup place ${Date.now().toString(36)}`;

test.describe('Locations: one place uses the pickup and return place', () => {
  test.describe.configure({ mode: 'serial' });
  let db: SupabaseClient;
  let original: string | null = null;
  let address = '';

  test.beforeAll(async () => {
    db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
    const s = (await db.from('company_settings').select('contract_pickup_place').eq('id', DEMO_COMPANY_ID).single()).data;
    original = (s?.contract_pickup_place as string | null) ?? null;
    const c = (await db.from('companies').select('address').eq('id', DEMO_COMPANY_ID).single()).data;
    address = ((c?.address as string | null) ?? '').trim();
  });

  test.afterAll(async () => {
    await db.from('company_settings').update({ contract_pickup_place: original }).eq('id', DEMO_COMPANY_ID);
  });

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
  });

  const openSites = async (page: import('@playwright/test').Page) => {
    // A fresh load each time (going to the same URL with only a #hash would not reload the page).
    await page.goto(`/${LOCALE}/staff/company?t=${Date.now()}#locations`);
    const sec = page.getByTestId('locations-settings');
    await expect(sec).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    return sec;
  };

  test('the box shows the pickup and return place, else the company address', async ({ page }) => {
    const sites = (await db.from('company_locations').select('id').eq('company_id', DEMO_COMPANY_ID)).data ?? [];
    test.skip(sites.length > 0, 'the demo company has sites, so the one-place box is not shown');

    expect((await db.from('company_settings').update({ contract_pickup_place: MARK }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
    let sec = await openSites(page);
    await expect(sec.getByTestId('locations-single')).toContainText(MARK);
    // The pickup place field on the same page is what the box follows.
    await expect(page.getByTestId('pickup-place')).toHaveValue(MARK);

    expect((await db.from('company_settings').update({ contract_pickup_place: null }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
    sec = await openSites(page);
    const single = sec.getByTestId('locations-single');
    await expect(single).not.toContainText(MARK);
    if (address) await expect(single).toContainText(address);
  });
});
