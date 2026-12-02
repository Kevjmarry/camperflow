import { test as teardown, expect, request as playwrightRequest } from '@playwright/test';
import fs from 'fs';
import { demoStaffClient, STAFF_SESSION_FILE } from './demo-guard';

// Restores the Alpine demo company from its snapshot after the checklist suite,
// removing the E2E-… bookings/checklists the run created.
//
// Runs automatically after every run of the checklist projects.
// Opt out (e.g. to inspect the test data) with:  E2E_SKIP_DEMO_RESET=1

teardown('reset demo company to snapshot', async ({ baseURL }) => {
  // Checked first, so the opt-out works even when setup never produced a session.
  teardown.skip(process.env.E2E_SKIP_DEMO_RESET === '1', 'E2E_SKIP_DEMO_RESET=1 — leaving test data in place');
  teardown.skip(!fs.existsSync(STAFF_SESSION_FILE), 'No staff session (setup failed) — nothing to reset');

  await demoStaffClient(); // aborts unless the e2e user is in the demo company

  // The endpoint itself also refuses any company other than Alpine (403).
  const api = await playwrightRequest.newContext({ baseURL, storageState: STAFF_SESSION_FILE });
  try {
    const res = await api.post('/api/staff/demo/reset', { data: { confirmRestore: true }, timeout: 120_000 });
    const body = await res.text();
    expect(res.ok(), `demo reset failed: ${res.status()} ${body}`).toBe(true);
    console.log(`[e2e] demo company reset to snapshot: ${body.slice(0, 200)}`);
  } finally {
    await api.dispose();
  }
});
