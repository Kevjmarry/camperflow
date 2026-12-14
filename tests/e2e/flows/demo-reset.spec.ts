import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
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

test('the demo price list follows the company rules (seasons, prices, fee, VIP, dogs)', async () => {
  const { quote } = await import('../../../lib/booking/pricing');
  const p = demoSnapshotPayload() as Record<string, Array<Record<string, unknown>>>;
  const ranges = p.rate_season_ranges.map((r) => ({ id: String(r.season_id), start_date: String(r.start_date), end_date: String(r.end_date),
    min_nights: (p.rate_seasons.find((s) => s.id === r.season_id)?.min_nights as number) ?? null }));
  const data = {
    unit: 'night' as const, currency: 'EUR', seasons: ranges,
    rates: p.vehicle_rates.map((r) => ({ vehicle_id: String(r.vehicle_id), season_id: (r.season_id as string) ?? null, price: Number(r.price), min_nights: (r.min_nights as number) ?? null })),
    charges: p.booking_charges as never, overrides: p.booking_charge_overrides as never, package_items: p.booking_package_items as never,
  };
  const vid = (name: string) => String(p.vehicles.find((v) => v.name === name)!.id);
  const total = (vehicle: string, from: string, to: string, more: Record<string, unknown> = {}) => {
    const q = quote(data, { vehicleId: vid(vehicle), pickupDate: from, returnDate: to, ...more });
    return q.ok ? q.total : q.reason;
  };
  // High season, fully integral: 7 × €210 + €50 preparation fee.
  expect(total('Carthago Chic C-Line I 4.9', '2027-07-01', '2027-07-08')).toBe(7 * 210 + 50);
  // Mid season van: 5 × €110 + €50; low season alcove 4 × €130 + €50.
  expect(total('Etrusco CV 600 DB', '2027-05-10', '2027-05-15')).toBe(5 * 110 + 50);
  expect(total('Rimor Seal 695', '2027-03-10', '2027-03-14')).toBe(4 * 130 + 50);
  // Minimum stays: 7 nights in high season, 4 in low season.
  expect(total('Sunlight T 68', '2027-07-01', '2027-07-05')).toBe('min_stay');
  expect(total('Rimor Seal 695', '2027-03-10', '2027-03-13')).toBe('min_stay');
  // VIP: €199 for up to 10 nights, then €5 a night for the devices (12 nights → +€10).
  const vip = String(p.booking_charges.find((c) => c.kind === 'package')!.id);
  expect(total('Carthago Chic C-Line I 4.9', '2027-07-01', '2027-07-13', { packageId: vip })).toBe(12 * 210 + 50 + 199 + 10);
  // Dogs: only the Laika offers the €30 pet option.
  const pets = String((p.extras.find((e) => (e.name_i18n as Record<string, string>).en === 'Travelling with a dog'))!.id);
  expect(total('Laika Ecovip 690', '2027-05-10', '2027-05-15', { extras: { [pets]: 1 } })).toBe(5 * 180 + 50 + 30); // Laika: fully integrated, mid season 180
  expect(total('Etrusco CV 600 DB', '2027-05-10', '2027-05-15', { extras: { [pets]: 1 } })).toBe(5 * 110 + 50);
});

/** Polish "E2E regulamin" T&Cs are made and removed by your-documents.spec; a stopped run can leave them current. */
async function removeStaleE2ETerms(db: SupabaseClient) {
  for (let i = 0; i < 10; i++) {
    const { data } = await db.from('legal_documents').select('id').eq('company_id', DEMO_COMPANY_ID)
      .eq('kind', 'terms').eq('locale', 'pl').eq('title', 'E2E regulamin').is('retired_at', null).order('version', { ascending: false }).limit(1);
    if (!data?.length) return;
    if ((await db.rpc('delete_legal_version', { p_id: data[0].id })).error) {
      // Cannot be deleted (e.g. a guest accepted it): stop using it instead, so it is no longer current.
      await db.rpc('retire_legal_version', { p_id: data[0].id });
      return;
    }
  }
}

test('the Alpine demo shows its sample T&C and contracts, never E2E test documents', async () => {
  test.skip(DEMO_COMPANY_ID !== ALPINE, 'the sample documents are for the Alpine demo company only');
  const db = (await demoStaffClient()).client;
  await removeStaleE2ETerms(db);
  const { data, error } = await db.from('legal_documents')
    .select('kind, variant, locale, title').eq('company_id', ALPINE).is('retired_at', null);
  expect(error).toBeNull();
  const current = data ?? [];
  // Published once by scripts/demo/publish-alpine-docs.mjs; tests that publish run in Demo B only.
  expect(current).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'terms', locale: 'en', title: 'General terms and conditions (sample)' }),
    expect.objectContaining({ kind: 'contract', variant: 'individual', locale: 'en', title: 'Camper van rental contract (sample)' }),
    expect.objectContaining({ kind: 'contract', variant: 'company', locale: 'en', title: 'Camper van rental contract (sample)' }),
  ]));
  // Old Czech E2E contract templates may linger until removed by SQL; the ones guests see must be the samples.
  // Polish "E2E regulamin" is your-documents.spec's own test version (guests here book in English); a stopped
  // run can leave one that guests accepted, which can then be neither deleted nor retired from a test.
  const isTestPolish = (d: { locale: string; title: string }) => d.locale === 'pl' && d.title === 'E2E regulamin';
  expect(current.filter((d) => /e2e/i.test(d.title) && (d.kind === 'terms' || d.locale === 'en') && !isTestPolish(d)),
    'no E2E test terms or English E2E contract is current in the Alpine demo').toEqual([]);
});

test('the demo restores two signed contracts (tablet and paper) whose files are in storage', async () => {
  test.skip(DEMO_COMPANY_ID !== ALPINE, 'the demo reset is for the Alpine demo company only');
  const db = (await demoStaffClient()).client;
  const p = demoSnapshotPayload() as Record<string, Record<string, unknown>[]>;
  expect(p.contracts.map((c) => c.status)).toEqual(['signed', 'signed']);
  const methods = new Set(p.contract_signatures.map((s) => s.method));
  expect([...methods].sort()).toEqual(['paper_scan', 'tablet']);
  expect(p.contract_paper_scans).toHaveLength(1);
  // Signed before the demo date (31 May 2026), on each pickup day.
  for (const c of p.contracts) expect(String(c.signed_at) < '2026-05-31').toBeTruthy();

  // The signed PDFs, signatures and the scan exist (signed links only work for existing files).
  const files = [
    ...p.contracts.map((c) => String(c.pdf_path)),
    ...p.contract_signatures.map((s) => s.image_path).filter(Boolean).map(String),
    ...p.contract_paper_scans.map((s) => String(s.path)),
  ];
  expect(files.length).toBeGreaterThanOrEqual(5);
  for (const f of files) {
    const { data, error } = await db.storage.from('booking-documents').createSignedUrl(f, 60);
    expect(error, f).toBeNull();
    expect((await fetch(data!.signedUrl, { method: 'HEAD' })).status, f).toBe(200);
  }
});

test('time slots in a demo snapshot are restored once (migration 148)', async () => {
  test.skip(DEMO_COMPANY_ID !== ALPINE, 'the demo reset is for the Alpine demo company only');
  const db = (await demoStaffClient()).client;
  const slot = { id: 'e2e14800-0000-4000-8000-000000000001', company_id: ALPINE, kind: 'pickup', weekday: 1, start_time: '12:00', capacity: 2, active: true };
  // Dry run: restored and rolled back. Listed twice, the same row was inserted twice (duplicate key).
  const { data, error } = await db.rpc('demo_restore', { p_snapshot: { booking_slots: [slot] }, p_dry_run: true });
  expect(error, error?.message).toBeNull();
  expect(data.counts.booking_slots).toBe(1);
});

test('the "Reset demo data" preview compares with what the reset restores (demo story included)', async ({ page }) => {
  test.skip(DEMO_COMPANY_ID !== ALPINE, 'the demo reset is for the Alpine demo company only');
  await demoStaffClient(); // aborts unless the user is in the demo company
  const payload = demoSnapshotPayload();
  // No confirmRestore: the preview only counts, it changes nothing.
  const res = await page.request.post('/api/staff/demo/reset', { data: {} });
  expect(res.ok()).toBe(true);
  const body = await res.json();
  expect(body.dryRun).toBe(true);
  for (const [table, c] of Object.entries(body.counts as Record<string, { snapshot: number }>)) {
    expect(c.snapshot, table).toBe((payload[table] ?? []).length);
  }
  // The story's closed winter days are part of what is restored, so they never show as extra.
  expect(body.counts.vehicle_blocks.snapshot).toBeGreaterThan(5);
});
