import { test, expect, type Page } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Speed test (Kevin 2026-12-24: "the app is quite laggy"): times the main staff pages and the
// booking widget on phone and computer, from opening the page to its main content, and counts the
// database and login calls each page makes. Read-only: it only opens pages of the demo company.
// The times are written to the test log and attached as page-speed.json, to compare before and
// after a speed change. It fails only when a page takes longer than 45 s (something is broken).

const LOCALE = 'en';
const LIMIT_MS = 45_000;

type Row = { page: string; ms: number; dbCalls: number; authCalls: number };
const rows: Row[] = [];
let bookingId = '';
let checklistId = '';
let customerId = '';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const { client: db } = await demoStaffClient(); // aborts unless the user is in the demo company
  const { data: inst } = await db.from('checklist_instances').select('id, booking_id')
    .eq('company_id', DEMO_COMPANY_ID).not('booking_id', 'is', null).order('created_at', { ascending: false }).limit(1);
  checklistId = (inst?.[0]?.id as string) ?? '';
  bookingId = (inst?.[0]?.booking_id as string) ?? '';
  if (!bookingId) {
    const { data: b } = await db.from('bookings').select('id').eq('company_id', DEMO_COMPANY_ID).order('pickup_at', { ascending: false }).limit(1);
    bookingId = (b?.[0]?.id as string) ?? '';
  }
  const { data: c } = await db.from('customers').select('id').eq('company_id', DEMO_COMPANY_ID).not('email', 'is', null).limit(1);
  customerId = (c?.[0]?.id as string) ?? '';
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try { localStorage.setItem('camperflow:install-dismissed', '1'); localStorage.setItem('cf:helper-e2e', '1'); } catch { /* storage blocked */ }
  });
});

// eslint-disable-next-line no-empty-pattern -- Playwright needs the fixtures object first
test.afterAll(async ({}, testInfo) => {
  if (!rows.length) return;
  const name = testInfo.project.name;
  console.log(`\nPage speed (${name}):\n${rows.map((r) => `  ${r.page.padEnd(28)} ${String(r.ms).padStart(6)} ms  db ${r.dbCalls}  login ${r.authCalls}`).join('\n')}\n`);
  await testInfo.attach('page-speed.json', { body: JSON.stringify({ project: name, rows }, null, 2), contentType: 'application/json' });
});

/** Opens a page (or runs a step) and waits for its main content; records time and call counts. */
async function timed(page: Page, label: string, open: () => Promise<unknown>, loaded: string) {
  let dbCalls = 0, authCalls = 0;
  const onRequest = (r: { url: () => string }) => {
    const u = r.url();
    if (u.includes('/auth/v1/user')) authCalls++;
    else if (u.includes('/rest/v1/')) dbCalls++;
  };
  page.on('request', onRequest);
  const start = Date.now();
  await open();
  await expect(page.locator(loaded).first()).toBeVisible({ timeout: LIMIT_MS });
  const ms = Date.now() - start;
  page.off('request', onRequest);
  rows.push({ page: label, ms, dbCalls, authCalls });
  expect(ms, `${label} took ${ms} ms`).toBeLessThan(LIMIT_MS);
}

const go = (page: Page, path: string) => () => page.goto(`/${LOCALE}${path}`, { waitUntil: 'commit' });

test('staff pages: time to main content', async ({ page }) => {
  test.setTimeout(15 * 60_000);
  await timed(page, 'Operations', go(page, '/staff/operations'), '[data-testid="ops-today"], [data-testid="timeline-row"], [data-testid="next-up-view-switch"]');
  await timed(page, 'Bookings', go(page, '/staff/bookings'), '[data-testid="timeline-row"]');
  if (bookingId) await timed(page, 'Booking page', go(page, `/staff/bookings/${bookingId}`), '[data-testid="booking-actions"]');
  await timed(page, 'Checklists', go(page, '/staff/checklists'), '[data-testid="condition-summary"]');
  if (checklistId) await timed(page, 'Checklist', go(page, `/staff/checklists/${checklistId}`), '[data-testid^="checklist-item-"]');
  await timed(page, 'Customers', go(page, '/staff/customers'), '[data-testid="customers-filters"]');
  if (customerId) await timed(page, 'Client profile', go(page, `/staff/customers/${customerId}`), 'h1');
  await timed(page, 'Reports', go(page, '/staff/reports'), '[data-testid="earnings-report"][data-state="ready"]');
  await timed(page, 'Vans', go(page, '/staff/vehicles'), '[data-testid^="vehicle-row-"]');
  await timed(page, 'Requests', go(page, '/staff/requests'), '[data-testid^="request-card-"], [data-testid="requests-empty"]');
});

test('menu taps: time from tap to the next page', async ({ page }) => {
  test.setTimeout(10 * 60_000);
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.locator('[data-testid="ops-today"], [data-testid="timeline-row"], [data-testid="next-up-view-switch"]').first()).toBeVisible({ timeout: LIMIT_MS });
  // The visible menu link (top menu on computers, bottom bar on phones).
  const tap = (key: string) => async () => {
    const link = page.locator(`a[href="/${LOCALE}/staff/${key}"]:visible`).first();
    if (await link.count()) await link.click();
    else await page.goto(`/${LOCALE}/staff/${key}`, { waitUntil: 'commit' }); // phone: the item sits under "More"
    // Bookings and Operations share a marker, so wait for the address too before the next tap.
    await page.waitForURL(new RegExp(`/staff/${key}(?:[?#]|$)`), { timeout: LIMIT_MS });
  };
  await timed(page, 'Tap: Bookings', tap('bookings'), '[data-testid="timeline-row"]');
  await timed(page, 'Tap: Customers', tap('customers'), '[data-testid="customers-filters"]');
  await timed(page, 'Tap: Operations', tap('operations'), '[data-testid="ops-today"], [data-testid="timeline-row"], [data-testid="next-up-view-switch"]');
});

test('booking widget: time to the calendar', async ({ page }) => {
  test.setTimeout(5 * 60_000);
  await timed(page, 'Widget', go(page, `/widget/${DEMO_COMPANY_ID}`), '[data-testid="widget-calendar"], [data-testid="timeline-month"]');
  await timed(page, 'Widget (search)', go(page, `/widget/${DEMO_COMPANY_ID}?mode=search`), '[data-testid="widget-root"]');
});

test('the widget page carries only the widget\'s texts and no app-only parts (S2)', async ({ page }) => {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await expect(page.locator('[data-testid="widget-calendar"], [data-testid="timeline-month"]').first()).toBeVisible({ timeout: LIMIT_MS });
  const html = await page.content();
  // Staff texts (e.g. the Customers page's namespace) are not sent to a guest's browser any more.
  expect(html).not.toContain('staffCustomers');
  expect(html).not.toContain('staffAvailability');
  // No offline worker is registered inside another company's website frame.
  const workers = await page.evaluate(async () => ('serviceWorker' in navigator ? (await navigator.serviceWorker.getRegistrations()).length : 0));
  expect(workers).toBe(0);
  // Staff pages still get every text.
  await page.goto(`/${LOCALE}/staff/customers`);
  await expect(page.getByTestId('customers-filters')).toBeVisible({ timeout: LIMIT_MS });
});
