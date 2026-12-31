import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// Vehicle condition page (was "Checklists"; Kevin #6 redesign): one card per vehicle with its open
// problems, only the checklists due now (future empty ones hidden), the latest finished check and
// the history per booking. Makes a booking picked up today (its handover is due now) and one far in
// the future (hidden), and deletes both afterwards. Alpine demo companies only.

const LOCALE = 'en';

// Usability plan 2026-12-31: "To do now" comes first; the per-van cards fold under "All vans".
async function openAllVans(page: Page) {
  const all = page.getByTestId('condition-all-vans');
  await expect(all).toBeAttached({ timeout: 60_000 });
  if ((await all.getAttribute('open')) === null) await page.getByTestId('condition-all-vans-toggle').click();
  await expect(all).toHaveAttribute('open', '');
}

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let tb: TestBooking;
let future: TestBooking | null = null;
let vehicleId = '';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data: now, error } = await db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID });
  expect(error).toBeNull();
  const t = new Date(now as string).getTime();
  tb = await createTestBooking(db, { pickupAt: new Date(t + 2 * 3_600_000), returnAt: new Date(t + 4 * 86_400_000) });
  future = await createTestBooking(db); // far-future dates: its checklists are not due yet
  const b = await db.from('bookings').select('vehicle_id').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  vehicleId = b.data?.vehicle_id as string;
});

test.afterAll(async () => {
  if (future) await db.from('bookings').delete().eq('id', future.bookingId).eq('company_id', DEMO_COMPANY_ID);
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('open problems are counted like the database, and a vehicle card lists its checklists to do', async ({ page }) => {
  // Expected count: open flags on this company's checklists (booking checklists and, since
  // 2026-12-08, vehicle checklists such as pre-season).
  const flags = await db.from('issue_flags').select('checklist_instance_id').eq('company_id', DEMO_COMPANY_ID).eq('status', 'open');
  const ids = [...new Set((flags.data ?? []).map((f) => f.checklist_instance_id as string | null).filter((x): x is string => !!x))];
  const inst = ids.length
    ? await db.from('checklist_instances').select('id').eq('company_id', DEMO_COMPANY_ID).in('id', ids)
    : { data: [] as { id: string }[] };
  const known = new Set((inst.data ?? []).map((i) => i.id));
  const flagged = (flags.data ?? []).filter((f) => known.has(f.checklist_instance_id as string));
  // Demo audit 2026-12-28: open vehicle issues count too, unless the same checklist flag is already listed.
  const flaggedChecklists = new Set(flagged.map((f) => f.checklist_instance_id as string));
  const vi = await db.from('vehicle_issues').select('checklist_instance_id, source_checklist_instance_id').eq('company_id', DEMO_COMPANY_ID).eq('resolved', false);
  const extra = (vi.data ?? []).filter((i) => { const ci = (i.checklist_instance_id ?? i.source_checklist_instance_id) as string | null; return !(ci && flaggedChecklists.has(ci)); }).length;
  const expected = flagged.length + extra;

  await page.goto(`/${LOCALE}/staff/checklists`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Vehicle condition', { timeout: 60_000 });
  await expect(page.getByTestId('condition-summary')).toHaveAttribute('data-issues', String(expected));
  await expect(page.getByTestId('condition-templates')).toBeVisible();

  test.skip(!vehicleId, 'the test booking has no vehicle');
  // The handover due now is in the "To do now" list, with the van's name.
  const nowRow = page.getByTestId(`condition-now-check-${tb.handoverId}`);
  await expect(nowRow).toBeVisible();
  await expect(nowRow).toContainText(tb.bookingNumber);
  await expect(page.getByTestId(`condition-now-check-${future!.handoverId}`)).toHaveCount(0);
  await openAllVans(page);
  const card = page.getByTestId(`condition-vehicle-${vehicleId}`);
  await expect(card).toBeVisible();
  await expect(card.getByTestId(`condition-check-${tb.handoverId}`)).toBeVisible();
  await expect(card.getByTestId(`condition-check-${tb.handoverId}`)).toContainText(tb.bookingNumber);
  // Future, not-started checklists are not listed (only counted).
  await expect(page.getByTestId(`condition-check-${future!.handoverId}`)).toHaveCount(0);
  await expect(page.getByTestId(`condition-check-${future!.returnId}`)).toHaveCount(0);
  await expect(page.locator('[data-testid="condition-upcoming"]').first()).toBeVisible();

  // A checklist opens from the card.
  await card.getByTestId(`condition-check-${tb.handoverId}`).click();
  await expect(page).toHaveURL(new RegExp(`/staff/checklists/${tb.handoverId}`), { timeout: 60_000 });
});

test('the menu calls the page "Condition"', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/checklists`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(`a[href="/${LOCALE}/staff/checklists"]`).filter({ hasText: 'Condition' }).first()).toBeAttached();
});

test('each vehicle card shows its season checklists with the same status as the database', async ({ page }) => {
  const { data: vehicles } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  const { data: templates } = await db.from('checklist_templates').select('id, type')
    .eq('company_id', DEMO_COMPANY_ID).eq('scope', 'vehicle').eq('active', true);
  const vid = vehicles?.[0]?.id as string | undefined;
  test.skip(!vid || !templates?.length, 'no vehicle or no active vehicle checklist templates');
  const { data: inst } = await db.from('checklist_instances').select('id, template_id, status')
    .eq('company_id', DEMO_COMPANY_ID).eq('vehicle_id', vid!).is('booking_id', null);

  await page.goto(`/${LOCALE}/staff/checklists`);
  await openAllVans(page);
  const block = page.getByTestId(`condition-season-${vid}`);
  await expect(block).toBeVisible({ timeout: 60_000 });
  let todo = 0;
  for (const tpl of templates!) {
    const i = (inst ?? []).find((x) => x.template_id === tpl.id);
    const status = !i || i.status === 'pending' ? 'not_started' : i.status;
    const row = block.getByTestId(`condition-season-row-${vid}:${tpl.id}`);
    await expect(row).toHaveAttribute('data-status', status);
    // A started checklist opens directly; one never started opens the vehicle page.
    await expect(row).toHaveAttribute('href', i ? new RegExp(`/staff/checklists/${i.id}`) : new RegExp(`/staff/vehicles/${vid}$`));
    if (status !== 'completed') todo++;
  }
  if (todo > 0) await expect(page.getByTestId('condition-season-summary')).toBeVisible();
});

test('finished checklists show as the latest check (with who did it) and older bookings fold into history', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/checklists`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await openAllVans(page);
  // Every card that has finished checklists shows one "Latest check" block; history stays folded.
  const latest = page.getByTestId('condition-latest');
  const n = await latest.count();
  test.skip(n === 0, 'no finished checklists in this demo company');
  await expect(latest.first()).toBeVisible();
  const history = page.getByTestId('condition-history').first();
  if (await history.count()) {
    await expect(history).not.toHaveAttribute('open', '');
    await history.locator('summary').click();
    await expect(history.locator('[data-testid^="condition-history-"]').first()).toBeVisible();
  }
});
