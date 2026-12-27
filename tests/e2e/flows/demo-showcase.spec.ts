import { test, expect } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID, requireEnv } from '../fixtures/demo-guard';
import { demoSnapshotPayload } from '../../../lib/demo/snapshotPayload';

// Demo showcase (2026-12-19): "Reset demo" brings back every newer feature with believable data,
// so the Alpine demo is ready for screenshots: payments and deposit, cancellation scale, a sold
// gift voucher, discounts, two sites with a one-way fee, instant booking on two vans, van weights
// (C1 for the Carthago) and the guest page extras. Migration 196 restores the new tables.
// Read-only: payload checks and a dry run that is rolled back. Alpine demo company only.

const ALPINE = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';
const LOCALE = 'en';
type Rows = Record<string, Record<string, unknown>[]>;

test('the demo story switches on and fills every showcase feature', () => {
  const p = demoSnapshotPayload() as Rows;
  const s = p.company_settings[0];
  // No real company's address anywhere in the demo's e-mail settings.
  expect(String(s.widget_request_email)).toMatch(/@alpine-campers\.example$/);
  expect(String(s.payment_invoice_email)).toMatch(/@alpine-campers\.example$/);
  expect(s).toMatchObject({
    payments_enabled: true, deposit_method: 'transfer', deposit_amount: 1000, deposit_return_days: 7,
    vouchers_enabled: true, voucher_widget_enabled: true, instant_booking_enabled: true,
    guest_addons_enabled: true, guest_trip_photos_enabled: true, guest_vehicle_photos_enabled: true,
    guest_park4night_enabled: true, pickup_reminder_email: true, contract_return_time: '12:00:00',
  });
  expect(String(s.payment_iban).replace(/\s/g, '')).toMatch(/^SK\d{22}$/);
  expect((s.cancellation_tiers as unknown[]).length).toBeGreaterThanOrEqual(3);
  expect(s.contract_pickup_place).toBeTruthy();

  // Instant booking on two of the restored vans.
  const vanIds = new Set(p.vehicles.map((v) => v.id));
  const instant = s.instant_booking_vehicle_ids as string[];
  expect(instant).toHaveLength(2);
  for (const id of instant) expect(vanIds.has(id)).toBe(true);

  // Every van has a weight and a home site; one needs C1, and its booked drivers hold C1.
  const siteIds = new Set(p.company_locations.map((l) => l.id));
  expect(p.company_locations).toHaveLength(2);
  expect(p.company_location_fees).toHaveLength(2);
  for (const v of p.vehicles) {
    expect(Number(v.max_weight_kg), String(v.name)).toBeGreaterThan(0);
    expect(siteIds.has(v.home_location_id as string), String(v.name)).toBe(true);
  }
  const heavy = p.vehicles.filter((v) => Number(v.max_weight_kg) > 3500);
  expect(heavy).toHaveLength(1);
  const heavyBookings = new Set(p.bookings.filter((b) => b.vehicle_id === heavy[0].id).map((b) => b.id));
  for (const d of p.booking_drivers.filter((x) => heavyBookings.has(x.booking_id))) {
    expect(d.licence_categories as string[], String(d.full_name)).toContain('C1');
  }

  // Discounts (one by code), a sold voucher, payments with a received and an open one.
  expect(p.discounts.map((d) => d.kind).sort()).toEqual(['code', 'early_booking', 'long_stay']);
  expect(p.vouchers).toHaveLength(2); // one sold at Christmas, one used on Sophie's trip (part 4)
  expect(p.vouchers[0]).toMatchObject({ status: 'active', paid_method: 'transfer' });
  const statuses = p.booking_payments.map((x) => x.status);
  expect(statuses).toContain('paid');
  expect(statuses).toContain('requested');
  expect(p.booking_payments.map((x) => x.kind)).toEqual(expect.arrayContaining(['first', 'balance', 'deposit']));
  const bookingIds = new Set(p.bookings.map((b) => b.id));
  for (const pay of p.booking_payments) expect(bookingIds.has(pay.booking_id), String(pay.number)).toBe(true);

  // Extras: photos on three, and every tracked extra has named units (else it shows as unavailable).
  expect(p.extras.filter((e) => e.photo_path).length).toBeGreaterThanOrEqual(5);
  // VIP package (2026-12-22): its own photo plus photos on its Starlink and Wi-Fi parts, all in Alpine's folder.
  const vip = p.booking_charges.find((c) => c.kind === 'package' && c.contract_code === 'vip')!;
  expect(String(vip.photo_path)).toMatch(new RegExp(`^${ALPINE}/.+\\.jpg$`));
  const vipParts = p.booking_package_items.filter((i) => i.package_id === vip.id).map((i) => i.catalog_extra_id);
  for (const en of ['Starlink internet', 'Wifi Router']) {
    const x = p.extras.find((e) => (e.name_i18n as { en?: string })?.en === en)!;
    expect(vipParts, en).toContain(x.id);
    expect(String(x.photo_path), en).toMatch(new RegExp(`^${ALPINE}/.+\\.jpg$`));
  }
  for (const e of p.extras.filter((x) => x.item_type === 'tracked')) {
    expect(p.extra_units.filter((u) => u.extra_id === e.id).length, String((e.name_i18n as { en?: string })?.en)).toBeGreaterThanOrEqual(1);
  }

  // Rows of one table share the same columns: a missing column would go in as NULL, not its default.
  for (const [table, rows] of Object.entries(p)) {
    if (rows.length < 2) continue;
    const keys = JSON.stringify(Object.keys(rows[0]).sort());
    for (const r of rows) expect(JSON.stringify(Object.keys(r).sort()), table).toBe(keys);
  }
});

test('a dry-run reset restores the showcase tables (rolled back)', async () => {
  test.skip(DEMO_COMPANY_ID !== ALPINE, 'the demo reset is for the Alpine demo company only');
  const db = (await demoStaffClient()).client;
  const p = demoSnapshotPayload() as Rows;
  const { data, error } = await db.rpc('demo_restore', { p_snapshot: p, p_dry_run: true });
  expect(error, error?.message).toBeNull();
  for (const t of ['company_locations', 'company_location_fees', 'discounts', 'vouchers', 'booking_payments', 'staff_unavailability']) {
    expect(data.counts[t], t).toBe(p[t].length);
  }
});

test('the demo company has its logo and company numbers (set once, not part of the reset)', async () => {
  test.skip(DEMO_COMPANY_ID !== ALPINE, 'the Alpine demo company only');
  const db = (await demoStaffClient()).client;
  const { data, error } = await db.from('companies').select('logo_url, registration_id, vat_id, email').eq('id', ALPINE).single();
  expect(error).toBeNull();
  expect(data!.logo_url).toBeTruthy();
  expect(data!.registration_id).toBeTruthy();
  expect(data!.vat_id).toBeTruthy();
  expect((await fetch(String(data!.logo_url), { method: 'HEAD' })).status).toBe(200);
});

test('the demo has staff days off: one approved, one waiting for the manager (207)', () => {
  const p = demoSnapshotPayload() as Rows;
  const days = p.staff_unavailability ?? [];
  expect(days.map((d) => d.status).sort()).toEqual(['approved', 'pending']);
  for (const d of days) {
    expect(d.company_id).toBe(ALPINE);
    expect(String(d.start_date) >= '2026-05-31', 'after the demo clock day').toBe(true);
  }
  const approved = days.find((d) => d.status === 'approved')!;
  expect(approved.decided_by).toBeTruthy();
  expect(approved.part).toBe('full');
});

// ── Demo audit (Kevin 2026-12-27): every feature shown once, the story consistent ─────────────
const DEMO_NOW = Date.parse('2026-05-31T12:00:00+00:00');
const nights = (b: Record<string, unknown>) => Math.round((Date.parse(String(b.return_at)) - Date.parse(String(b.pickup_at))) / 86_400_000);
const bySuffix = (p: Rows, s: string) => p.bookings.find((b) => String(b.booking_number).endsWith(s))!;

test('demo audit: 12:00 pick-up and return, 7 nights in high season, nothing done after the demo moment', () => {
  const p = demoSnapshotPayload() as Rows;
  for (const b of p.bookings) {
    // 12:00 in Bratislava (summer time), like the company settings and the contract.
    expect(String(b.pickup_at), String(b.booking_number)).toMatch(/T10:00:00\+00:00$/);
    expect(String(b.return_at), String(b.booking_number)).toMatch(/T10:00:00\+00:00$/);
    const start = String(b.pickup_at).slice(5, 10);
    if (start >= '06-21' && start <= '08-31') expect(nights(b), String(b.booking_number)).toBeGreaterThanOrEqual(7);
  }
  for (const ci of p.checklist_instances) {
    for (const k of ['started_at', 'completed_at']) {
      if (ci[k]) expect(Date.parse(String(ci[k])), `${ci.checklist_type} ${k}`).toBeLessThanOrEqual(DEMO_NOW);
    }
  }
  for (const it of p.checklist_instance_items) {
    if (it.checked_at) expect(Date.parse(String(it.checked_at))).toBeLessThanOrEqual(DEMO_NOW);
  }
  // Vans still on rent have no finished cleaning or workshop check yet.
  const onRent = new Set(p.bookings.filter((b) => b.status === 'on_rent').map((b) => b.id));
  for (const ci of p.checklist_instances.filter((c) => onRent.has(c.booking_id) && ['cleaning', 'mechanical'].includes(String(c.checklist_type)))) {
    expect(ci.status).not.toBe('completed');
  }
  // Thomas is back: his return check is under way.
  const thomas = bySuffix(p, '9KN6');
  const ret = p.checklist_instances.find((c) => c.booking_id === thomas.id && c.checklist_type === 'return')!;
  expect(ret.started_at).toBeTruthy();
  expect(p.checklist_instance_items.filter((i) => i.instance_id === ret.id && i.checked).length).toBeGreaterThan(0);
});

test('demo audit: payments, refunds, a used voucher, a discount code, instant booking, special arrangement', () => {
  const p = demoSnapshotPayload() as Rows;
  const paysOf = (s: string) => p.booking_payments.filter((x) => x.booking_id === bySuffix(p, s).id);
  // Paid trips have their payments; numbers are unique.
  for (const s of ['RIYQ', '9KN6', '3LPV', '44UY', 'RPR6', 'PCJ4', 'SDI0']) {
    expect(paysOf(s).some((x) => x.status === 'paid' && x.kind !== 'deposit'), s).toBe(true);
  }
  expect(new Set(p.booking_payments.map((x) => x.number)).size).toBe(p.booking_payments.length);
  // Laura: 7 nights × €170 + €50 = €1,240, half paid.
  expect(paysOf('WVHD').filter((x) => x.kind !== 'deposit').reduce((n, x) => n + Number(x.amount), 0)).toBe(1240);
  // Martin: deposit back minus €150; Andreas: cancellation fee kept.
  expect(paysOf('3LPV').find((x) => x.kind === 'deposit')).toMatchObject({ refund_status: 'refunded', refunded_amount: 850 });
  expect(String(paysOf('37KA')[0].note)).toContain('30%');
  // Sophie paid €200 with the second voucher.
  const used = p.vouchers.find((v) => v.number === 'V-2026-0002')!;
  expect(paysOf('RPR6').find((x) => x.kind === 'voucher')).toMatchObject({ voucher_id: used.id, amount: 200, method: 'voucher' });
  // Markus: newsletter code; Daniel: agreed price; Stefan: friends & family, special arrangement.
  expect(bySuffix(p, 'PCJ4')).toMatchObject({ discount_type: 'amount', discount_value: 50 });
  expect(bySuffix(p, 'XGRI').agreed_price).toBe(1200);
  const stefan = bySuffix(p, 'BDDG');
  expect(stefan).toMatchObject({ free_stay: true, free_stay_deposit: true });
  expect(p.customers.find((c) => c.id === stefan.customer_id || c.full_name === 'Stefan Bauer')!.friends_family_at).toBeTruthy();
  // Requests: an instant booking, sources on three, a dog waiting for approval.
  expect(p.booking_requests.find((r) => r.instant === true)).toMatchObject({ status: 'confirmed', booking_id: bySuffix(p, 'SDI0').id });
  expect(p.booking_requests.filter((r) => r.attribution).length).toBeGreaterThanOrEqual(3);
  const dog = p.extras.find((e) => (e.name_i18n as { en?: string })?.en === 'Travelling with a dog')!;
  expect(p.booking_requests.find((r) => r.status === 'pending' && (r.extras as Record<string, number>)[String(dog.id)])).toBeTruthy();
  expect(p.company_settings[0].attribution_enabled).toBe(true);
  // An "Included free" item and an offer with a picture.
  expect(p.booking_charges.some((c) => c.kind === 'extra' && c.calc === 'free')).toBe(true);
  expect(String(p.customer_offer_sends[0].image_url)).toMatch(/^https:\/\//);
});

test('demo audit: made-up plates, every van in the widget, no placeholder links or real names', () => {
  const p = demoSnapshotPayload() as Rows;
  const s = p.company_settings[0];
  for (const v of p.vehicles) {
    expect(String(v.registration_plate), String(v.name)).toMatch(/DM$/);
    expect(String(v.vin), String(v.name)).toMatch(/^DEMO/);
    expect(String(v.notes), String(v.name)).not.toMatch(/demo vehicle|currently|tomorrow/i);
    expect(s.widget_vehicle_ids as string[], String(v.name)).toContain(v.id);
  }
  const all = JSON.stringify(p);
  expect(all).not.toContain('watch?v=demo-');
  expect(all).not.toContain('Viktória');
  expect(all).not.toContain('Personal USE');
  expect(all).not.toContain('g.page/r/CRMj'); // a real company's review page
  expect(all).not.toContain('John Doe'); // the demo manager has a believable name, on the contracts too
  expect(String(s.google_review_url)).toMatch(/alpine-campers\.example/);
  expect(p.customers.every((c) => c.country)).toBe(true);
});

test('demo audit: Reports open on the company\'s today (the demo day in the demo)', async ({ page }) => {
  const db = (await demoStaffClient()).client;
  const [{ data: now }, { data: s }] = await Promise.all([
    db.rpc('get_company_now', { p_company_id: DEMO_COMPANY_ID }),
    db.from('company_settings').select('company_timezone').eq('id', DEMO_COMPANY_ID).single(),
  ]);
  const today = new Date(String(now)).toLocaleDateString('en-CA', { timeZone: String(s?.company_timezone || 'UTC') });
  await page.goto(`/${LOCALE}/staff/reports`);
  await expect(page.getByTestId('earnings-report')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });
  await expect(page.getByTestId('reports-period')).toHaveValue(today.slice(0, 4));
  await expect(page.getByTestId('occ-from')).toHaveValue(`${today.slice(0, 4)}-01-01`, { timeout: 30_000 });
  const tools = page.getByTestId('payments-tools');
  if (await tools.count()) await expect(tools.getByTestId('payments-export-month')).toHaveValue(today.slice(0, 7));
});

test('demo audit: photo galleries on the extras and the VIP package, every photo in storage', async ({ request }) => {
  const p = demoSnapshotPayload() as Rows;
  const en = (r: Record<string, unknown>) => (r.name_i18n as { en?: string } | null)?.en;
  const galleries = [
    ...p.extras.filter((e) => (e.gallery as unknown[]).length).map((e) => [en(e), e.gallery] as const),
    ...p.booking_charges.filter((c) => (c.gallery as unknown[]).length).map((c) => [en(c), c.gallery] as const),
  ];
  expect(galleries.map(([n]) => n)).toEqual(expect.arrayContaining(['Paddle Board', 'Coffee Machine', 'Starlink internet', 'Travelling with a dog', 'VIP Experience']));
  // Every row carries the column (else it would go in as NULL), and every caption is in all five languages.
  for (const r of [...p.extras, ...p.booking_charges]) expect(Array.isArray(r.gallery)).toBe(true);
  const paths = new Set<string>();
  for (const [name, g] of galleries) {
    for (const shot of g as { path: string; caption_i18n: Record<string, string> }[]) {
      expect(shot.path, String(name)).toMatch(new RegExp(`^${ALPINE}/demo-gallery-.+\\.jpg$`));
      expect(Object.keys(shot.caption_i18n).sort(), String(name)).toEqual(['cs', 'de', 'en', 'pl', 'sk']);
      paths.add(shot.path);
    }
  }
  for (const e of p.extras) if (e.photo_path) paths.add(String(e.photo_path));
  const base = requireEnv('NEXT_PUBLIC_SUPABASE_URL').replace(/\/$/, '');
  for (const path of paths) {
    const res = await request.head(`${base}/storage/v1/object/public/extra-photos/${path}`);
    expect(res.status(), path).toBe(200);
  }
});

test('demo audit: Thomas is back today: return photos from the guest page and the equipment check under way', () => {
  const p = demoSnapshotPayload() as Rows;
  const thomas = p.bookings.find((b) => b.id === '1fd6155e-f621-4e73-a642-381a2d4da734')!;
  const report = p.guest_reports.find((r) => r.booking_id === thomas.id && r.kind === 'return_photos')!;
  expect(report).toBeTruthy();
  expect(report.photos as string[]).toHaveLength(3);
  for (const path of report.photos as string[]) expect(path).toMatch(new RegExp(`^${ALPINE}/${thomas.id}/return_photos/[0-9a-f-]+\\.jpg$`));
  // Every guest report row carries the same columns (jsonb_populate_recordset would insert a missing one as NULL).
  const keys = Object.keys(p.guest_reports[0]).sort();
  for (const r of p.guest_reports) expect(Object.keys(r).sort()).toEqual(keys);
  // The VIP package parts are held for his trip, all checked out at handover; two of three checked back in.
  const holds = p.equipment_holds.filter((h) => h.booking_id === thomas.id);
  expect(holds).toHaveLength(3);
  for (const h of holds) expect(p.extras.some((e) => e.id === h.extra_id)).toBe(true);
  const checks = p.booking_equipment_checks.filter((c) => c.booking_id === thomas.id);
  expect(checks.filter((c) => c.stage === 'handover')).toHaveLength(3);
  expect(checks.filter((c) => c.stage === 'return')).toHaveLength(2);
  for (const c of checks) expect(holds.map((h) => `hold:${h.id}`)).toContain(c.item_key);
});
