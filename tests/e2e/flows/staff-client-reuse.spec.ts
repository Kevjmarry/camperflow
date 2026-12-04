import { test, expect } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// The e2e staff login is signed in once per worker and reused by every spec, so the
// suite doesn't write a new auth session to the hosted DB for each spec file.

test('demoStaffClient reuses one verified demo-company sign-in', async () => {
  const first = await demoStaffClient();
  const second = await demoStaffClient();

  // Same client object and same session: no second password sign-in.
  expect(second.client).toBe(first.client);
  expect(second.userId).toBe(first.userId);
  const s1 = (await first.client.auth.getSession()).data.session;
  const s2 = (await second.client.auth.getSession()).data.session;
  expect(s1?.access_token).toBeTruthy();
  expect(s2?.access_token).toBe(s1?.access_token);
  // Token still has life left (reuse stops 5 min before expiry).
  expect((s1?.expires_at ?? 0) * 1000 - Date.now()).toBeGreaterThan(5 * 60_000);

  // The reused login still works and is still scoped to the demo company.
  const { data, error } = await second.client
    .from('staff_profiles')
    .select('company_id')
    .eq('auth_user_id', second.userId)
    .single();
  expect(error).toBeNull();
  expect(data?.company_id).toBe(DEMO_COMPANY_ID);
});
