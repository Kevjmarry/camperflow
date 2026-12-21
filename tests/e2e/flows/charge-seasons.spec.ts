import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { chargeBookable, chargeFitsStay, quote, type PricingData } from '../../../lib/booking/pricing';
import { applyConditions, checkTemplate, classifyKey } from '../../../lib/contracts/template';
import { buildContractValues, sampleContractSource, CONTRACT_BOXES, CONTRACT_FIELDS } from '../../../lib/contracts/fields';

// Migration 202: a fee / extra / package can be limited to seasons (by the pickup day, like the
// minimum stay), and contract templates get {{if:KEY}}…{{else}}…{{end}} with extra.CODE.available.
// Epic: "Starlink unlimited data" €50 only outside the high season; the contract line says
// "unlimited" in high season or with the option, else "100 GB".
// Demo companies only; the DB checks create one charge named "E2E-SEASON-…" and delete it.

const HIGH = 'season-high';
const LOW = 'season-low';
const data: PricingData = {
  unit: 'day', currency: 'EUR',
  seasons: [
    { id: HIGH, start_date: '2027-06-21', end_date: '2027-08-31', min_nights: null },
    { id: LOW, start_date: '2027-01-01', end_date: '2027-06-20', min_nights: null },
  ],
  rates: [{ vehicle_id: 'V', season_id: null, price: 100, min_nights: null }],
  charges: [{
    id: 'U', kind: 'extra', catalog_extra_id: 'unl', name_i18n: { en: 'Starlink unlimited' }, description_i18n: null,
    calc: 'per_booking', amount: 50, max_quantity: 1, active: true, season_ids: [LOW],
  }],
  overrides: [], package_items: [],
} as PricingData;

test('season condition: bookable only when the pickup day is in a chosen season', () => {
  const when = (pickupDate: string) => ({ seasons: data.seasons, pickupDate });
  expect(chargeFitsStay(data.charges[0], 7, when('2027-03-01'))).toBe(true);   // low season
  expect(chargeFitsStay(data.charges[0], 7, when('2027-07-01'))).toBe(false);  // high season
  expect(chargeFitsStay(data.charges[0], 7, when('2027-06-18'))).toBe(true);   // pickup day decides, even into July
  expect(chargeFitsStay(data.charges[0], 7, when('2028-03-01'))).toBe(false);  // no season at all
  expect(chargeFitsStay({ ...data.charges[0], season_ids: [] }, 7, when('2027-07-01'))).toBe(true); // empty = all year
  expect(chargeFitsStay(data.charges[0], 7)).toBe(true); // callers without dates: stay length only

  const march = quote(data, { vehicleId: 'V', pickupDate: '2027-03-01', returnDate: '2027-03-14', extras: { unl: 1 } });
  const july = quote(data, { vehicleId: 'V', pickupDate: '2027-07-01', returnDate: '2027-07-14', extras: { unl: 1 } });
  expect(march.ok && july.ok).toBe(true);
  if (march.ok && july.ok) {
    expect(march.lines.some((l) => l.kind === 'extra' && l.amount === 50)).toBe(true);
    expect(july.lines.some((l) => l.kind === 'extra')).toBe(false);
    expect(march.total - july.total).toBe(50);
  }
  expect(chargeBookable(data, data.charges[0], 'V', '2027-03-01', '2027-03-14')).toBe(true);
  expect(chargeBookable(data, data.charges[0], 'V', '2027-07-01', '2027-07-14')).toBe(false);
  expect(chargeBookable({ ...data, overrides: [{ charge_id: 'U', vehicle_id: 'V', disabled: true, amount: null }] }, data.charges[0], 'V', '2027-03-01', '2027-03-14')).toBe(false);
});

test('contract if/else: the Starlink line picks its wording; nesting, negation, checks', () => {
  const line = '{{if:extra.vip}}{{if:extra.starlink_unlimited}}bez limitu{{else}}{{if:extra.starlink_unlimited.available}}100 GB{{else}}bez limitu{{end}}{{end}}{{else}}—{{end}}';
  const v = (vip: boolean, opt: boolean, avail: boolean) => ({ 'extra.vip': vip, 'extra.starlink_unlimited': opt, 'extra.starlink_unlimited.available': avail });
  expect(applyConditions(line, v(true, false, true))).toBe('100 GB');      // March, no option
  expect(applyConditions(line, v(true, true, true))).toBe('bez limitu');   // March, €50 option
  expect(applyConditions(line, v(true, false, false))).toBe('bez limitu'); // July: option not offered
  expect(applyConditions(line, v(false, false, true))).toBe('—');          // no VIP
  expect(applyConditions('A {{if:!renter.is_company}}private{{end}} B', { 'renter.is_company': false })).toBe('A private B');
  expect(applyConditions('x{{if:k}}\nline 2\n{{end}}y', { k: true })).toBe('x\nline 2\ny'); // spans lines

  expect(classifyKey('extra.starlink_unlimited.available', [])).toEqual({ kind: 'extra', code: 'starlink_unlimited', part: 'available' });
  const ok = `# T\n${'x'.repeat(120)}\n${line}\n{{signature:renter}} {{signature:staff}}`;
  expect(checkTemplate(ok, { fields: CONTRACT_FIELDS, boxes: CONTRACT_BOXES, codes: ['vip', 'starlink_unlimited'] })).toEqual([]);
  const bad = checkTemplate(`# T\n${'x'.repeat(120)}\n{{if:extra.vip}}a{{else}}b{{else}}c\n{{signature:renter}} {{signature:staff}}`, { fields: CONTRACT_FIELDS, boxes: CONTRACT_BOXES, codes: ['vip'] });
  expect(bad.map((p) => p.code)).toContain('unbalanced_if');
  const unknown = checkTemplate(`# T\n${'x'.repeat(120)}\n{{if:nope.key}}a{{end}} {{extra.vip.available}}\n{{signature:renter}} {{signature:staff}}`, { fields: CONTRACT_FIELDS, boxes: CONTRACT_BOXES, codes: ['vip'] });
  expect(unknown.map((p) => p.code)).toEqual(expect.arrayContaining(['unknown_box', 'unknown_field']));

  // Values: a real contract passes the codes that could be booked; previews count all as available.
  const src = sampleContractSource('sk', 'UTC', { charges: [{ code: 'vip', kind: 'package', name: 'VIP', amount: 199 }] });
  src.companyCodes = ['vip', 'starlink_unlimited'];
  expect(buildContractValues(src)['extra.starlink_unlimited.available']).toBe(true);
  expect(buildContractValues({ ...src, availableCodes: ['vip'] })['extra.starlink_unlimited.available']).toBe(false);
});

test.describe('database: season ids', () => {
  let db: SupabaseClient;
  const made: string[] = [];
  test.beforeAll(async () => { ({ client: db } = await demoStaffClient()); });
  test.afterAll(async () => {
    if (db && made.length) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', made);
  });

  test('seasons of another company are refused; own seasons are kept; the price list sends them', async () => {
    const name = { en: `E2E-SEASON-${Date.now().toString(36)}` };
    const foreign = await db.from('booking_charges').insert({
      company_id: DEMO_COMPANY_ID, kind: 'fee', name_i18n: name, calc: 'per_booking', amount: 1, active: false,
      season_ids: ['00000000-0000-4000-8000-000000000202'],
    }).select('id');
    expect(foreign.error).not.toBeNull();

    const c = await db.from('booking_charges').insert({
      company_id: DEMO_COMPANY_ID, kind: 'fee', name_i18n: name, calc: 'per_booking', amount: 1, active: false,
    }).select('id, season_ids').single();
    expect(c.error).toBeNull();
    made.push(c.data!.id);
    expect(c.data!.season_ids).toEqual([]); // every existing charge: all year

    const own = (await db.from('rate_seasons').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1)).data ?? [];
    if (own.length) {
      const u = await db.from('booking_charges').update({ season_ids: [own[0].id] }).eq('id', c.data!.id).eq('company_id', DEMO_COMPANY_ID).select('season_ids').single();
      expect(u.error).toBeNull();
      expect(u.data!.season_ids).toEqual([own[0].id]);
    }

    const { data: priced } = await db.rpc('get_widget_pricing', { p_company_id: DEMO_COMPANY_ID });
    const charges = ((priced as { charges?: Record<string, unknown>[] } | null)?.charges ?? []);
    if (charges.length) expect(Object.keys(charges[0])).toContain('season_ids');
  });
});
