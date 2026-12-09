import { test, expect } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoSnapshotPayload } from '../../../lib/demo/snapshotPayload';

// Migration 146: "Reset demo data" restores the Alpine demo in one transaction (demo_restore),
// as the signed-in manager, without the service-role key. The dry run restores everything and
// rolls it back, so it proves the snapshot still fits today's database without changing the demo.

const ALPINE = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';

test('the demo snapshot restores cleanly (dry run, rolled back)', async () => {
  test.skip(DEMO_COMPANY_ID !== ALPINE, 'the demo reset is for the Alpine demo company only');
  const db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const payload = demoSnapshotPayload();
  const before = await db.from('bookings').select('id', { count: 'exact', head: true }).eq('company_id', ALPINE);

  const { data, error } = await db.rpc('demo_restore', { p_snapshot: payload, p_dry_run: true });
  expect(error).toBeNull();
  expect(data.dry_run).toBe(true);
  for (const [table, rows] of Object.entries(payload)) {
    if (table === 'company_settings') continue;
    expect(data.counts[table], table).toBe(rows.length);
  }
  // Rolled back: the demo is as it was.
  const after = await db.from('bookings').select('id', { count: 'exact', head: true }).eq('company_id', ALPINE);
  expect(after.count).toBe(before.count);
});

test('the reset refuses unknown tables and rows of another company', async () => {
  test.skip(DEMO_COMPANY_ID !== ALPINE, 'the demo reset is for the Alpine demo company only');
  const db = (await demoStaffClient()).client;
  const unknown = await db.rpc('demo_restore', { p_snapshot: { staff_profiles: [] }, p_dry_run: true });
  expect(unknown.error?.message).toContain('unknown table');
  const other = await db.rpc('demo_restore', {
    p_snapshot: { vehicle_blocks: [{ id: crypto.randomUUID(), company_id: 'e2eb0000-0000-4000-8000-00000000000b' }] },
    p_dry_run: true,
  });
  expect(other.error?.message).toContain('another company');
});

test('only the Alpine demo company can run the reset; anonymous callers never', async () => {
  const db = (await demoStaffClient()).client;
  if (DEMO_COMPANY_ID !== ALPINE) {
    const res = await db.rpc('demo_restore', { p_snapshot: {}, p_dry_run: true });
    expect(res.error?.code).toBe('42501');
  }
  const { createClient } = await import('@supabase/supabase-js');
  const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } });
  const res = await anon.rpc('demo_restore', { p_snapshot: {}, p_dry_run: true });
  expect(res.error).not.toBeNull();
});
