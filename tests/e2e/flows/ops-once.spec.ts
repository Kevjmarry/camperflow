import { test, expect } from '@playwright/test';
import { withRequestOnce, requestOnce } from '../../../lib/server/requestOnce';

// Speed (Kevin 2026-12-25, Cowork re-check): Operations' data route runs 8 loaders at once; they now
// share one sign-in check, company, date and time zone per call instead of asking 8 times.
// Read-only.

const LOCALE = 'en';

test('requestOnce: one run per key inside a wrapped call, a fresh run outside or in another call', async () => {
  let runs = 0;
  const look = () => requestOnce('k', async () => { runs++; return runs; });
  const [a, b, c] = await withRequestOnce(() => Promise.all([look(), look(), look()]));
  expect([a, b, c]).toEqual([1, 1, 1]);
  expect(runs).toBe(1);
  await withRequestOnce(() => look()); // a new request asks again
  expect(runs).toBe(2);
  await look(); // not wrapped: just runs
  await look();
  expect(runs).toBe(4);
  // Different keys stay separate.
  let other = 0;
  await withRequestOnce(() => Promise.all([requestOnce('x', async () => ++other), requestOnce('y', async () => ++other)]));
  expect(other).toBe(2);
});

test('Operations data: same answer shape as before, and its time is logged', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/operations`); // signed-in session cookies for the requests below
  const times: number[] = [];
  let body: Record<string, unknown> = {};
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    const res = await page.request.get('/api/staff/ops-snapshot');
    times.push(Date.now() - t0);
    expect(res.status(), await res.text()).toBe(200);
    body = await res.json();
  }
  for (const k of ['pickups', 'upcomingPickups', 'upcomingReturns', 'invoiceReminders', 'completed', 'blockedVehicles', 'onRentNow', 'timelineData']) {
    expect(body, k).toHaveProperty(k);
  }
  const tl = body.timelineData as { companyId: string; vehicles: unknown[] };
  expect(tl.companyId).toMatch(/^[0-9a-f-]{36}$/); // the company was found once and shared
  expect(Array.isArray(tl.vehicles)).toBe(true);
  console.log(`[ops-snapshot ms] ${test.info().project.name}: ${times.join(', ')}`);
});
