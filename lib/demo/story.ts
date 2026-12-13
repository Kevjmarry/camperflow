/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'crypto'
import { storyBaseExtras, storyCustomers } from './alpine-story-data'
import { storyContracts, storyContractSignatures, storyContractEvents, storyContractPaperScans } from './alpine-contracts-data'

// The Alpine demo story (approved 2026-12-09): the June snapshot plus what shows every feature
// at its best. Demo day is Sunday 31 May 2026 (company_settings.demo_frozen_date).
// Part 1: price list (Kevin's seasons and prices), vans, compliance, issues, clients.

export const ALPINE = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2'
const CREATED = '2026-03-01T09:00:00+00:00'

/** A stable UUID per name, so every reset gives the same ids. */
export function sid(name: string): string {
  const h = createHash('sha256').update(`alpine-demo:${name}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

type Row = Record<string, any>
const i18n = (en: string, de: string, sk: string, cs: string, pl: string) => ({ en, de, sk, cs, pl })

// ── Vehicle types and prices (per night: low / mid / high) ─────────────────────────────
type Kind = 'van' | 'half' | 'alcove' | 'integral'
const PRICES: Record<Kind, [number, number, number]> = {
  van: [100, 110, 120], half: [130, 150, 170], alcove: [130, 150, 170], integral: [155, 180, 210],
}
const SEATS: Record<Kind, number> = { van: 4, half: 5, alcove: 5, integral: 5 }
const KIND_BY_NAME: Record<string, Kind> = {
  'Etrusco CV 600 DB': 'van',
  'Giottiline 395': 'van',
  'Sunlight T 68': 'half',
  'Rimor Seal 695': 'alcove',
  'Hobby Excellent 560': 'integral',
  'Laika Ecovip 690': 'integral',
  'Carthago Chic C-Line I 4.9': 'integral',
}
// Kevin's Laika photo (number plate blurred), uploaded by scripts/demo/upload-sample-photos.mjs.
const LAIKA_PHOTO_URL = 'https://wcagbocahogggzxpkhnr.supabase.co/storage/v1/object/public/vehicle-photos/0c8ce1c8-7aa7-4a99-9a3b-bdac7aef8c38/laika-ecovip-690.jpg'


// ── Seasons: one rate season each, repeated every year as date ranges (migration 141) ──
const SEASONS = [
  { key: 'low', name: 'Low season', min: 4, ranges: (y: number) => [[`${y}-03-01`, `${y}-04-30`], [`${y}-10-01`, `${y}-10-31`]] },
  { key: 'mid', name: 'Mid season', min: 5, ranges: (y: number) => [[`${y}-05-01`, `${y}-06-20`], [`${y}-09-01`, `${y}-09-30`]] },
  { key: 'high', name: 'High season', min: 7, ranges: (y: number) => [[`${y}-06-21`, `${y}-08-31`]] },
] as const
const YEARS = [2026, 2027, 2028]

/** Nov–Feb closed: local (Bratislava) midnight to midnight, like the season calendar saves them. */
function closedBlocks(vehicleIds: string[]): Row[] {
  const rows: Row[] = []
  for (const vid of vehicleIds) {
    for (const y of [2026, 2027]) {
      rows.push({
        id: sid(`closed:${vid}:${y}`), company_id: ALPINE, vehicle_id: vid, source_type: 'manual',
        source_booking_id: `manual_${sid(`closed:${vid}:${y}`)}`, source_reference: null, label: 'Closed', block_type: 'unavailable',
        start_at: `${y}-10-31T23:00:00+00:00`, end_at: `${y + 1}-02-28T23:00:00+00:00`,
        source_metadata: null, imported_at: null, import_last_seen_at: null, updated_at: CREATED, sync_locked: false,
      })
    }
  }
  return rows
}

export function applyStoryPart1(p: Record<string, any[]>): Record<string, any[]> {
  const vehicles: Row[] = p.vehicles.map((v: Row) => ({ ...v }))
  const idOf = (name: string) => vehicles.find((v) => v.name === name)!.id as string
  const kindOf = (v: Row) => KIND_BY_NAME[v.name] as Kind

  // Vans: types, seats, the Laika (was the Hobby caravan), believable odometers.
  for (const v of vehicles) {
    const kind = kindOf(v)
    v.seats = SEATS[kind]
    v.berths = SEATS[kind]
    v.vehicle_category = kind === 'van' ? 'campervan' : 'motorhome'
    v.has_gps = true
    v.status = v.status === 'on_rent' ? 'on_rent' : 'ready'
    if (v.name === 'Hobby Excellent 560') {
      Object.assign(v, {
        name: 'Laika Ecovip 690', make: 'Laika', model: 'Ecovip 690', year: 2022, latest_odometer: 61300,
        notes: 'Fully integrated motorhome, 5 seats / 5 beds. The only van that takes dogs (with approval).',
        photo_url: LAIKA_PHOTO_URL, length_m: 6.99, width_m: 2.35, height_m: 2.95,
      })
    }
  }
  const ids = {
    etrusco: idOf('Etrusco CV 600 DB'), giottiline: idOf('Giottiline 395'), sunlight: idOf('Sunlight T 68'),
    rimor: idOf('Rimor Seal 695'), laika: idOf('Laika Ecovip 690'), carthago: idOf('Carthago Chic C-Line I 4.9'),
  }

  // Seasons, their date ranges and the price per vehicle.
  const rate_seasons: Row[] = []
  const rate_season_ranges: Row[] = []
  for (const s of SEASONS) {
    const all = YEARS.flatMap((y) => s.ranges(y))
    const seasonId = sid(`season:${s.key}`)
    rate_seasons.push({ id: seasonId, company_id: ALPINE, name: s.name, start_date: all[0][0], end_date: all[0][1], min_nights: s.min, created_at: CREATED })
    all.forEach(([a, b]) => rate_season_ranges.push({ id: sid(`range:${s.key}:${a}`), company_id: ALPINE, season_id: seasonId, start_date: a, end_date: b, created_at: CREATED }))
  }
  const vehicle_rates: Row[] = []
  for (const v of vehicles) {
    const [low, mid, high] = PRICES[kindOf(v)]
    vehicle_rates.push({ id: sid(`rate:${v.id}:base`), company_id: ALPINE, vehicle_id: v.id, season_id: null, price: low, min_nights: 4, created_at: CREATED })
    // Minimum stay lives on each van's season row (item 25); the season's own value is no longer used.
    ;([['low', low], ['mid', mid], ['high', high]] as const).forEach(([k, price]) =>
      vehicle_rates.push({ id: sid(`rate:${v.id}:${k}`), company_id: ALPINE, vehicle_id: v.id, season_id: sid(`season:${k}`), price,
        min_nights: SEASONS.find((s) => s.key === k)?.min ?? null, created_at: CREATED }))
  }

  // Extras: the three existing ones plus bike rack, Starlink and pets (approval, Laika only).
  const base = storyBaseExtras.map((e: Row) => ({ ...e }))
  const extraId = (en: string) => base.find((e: Row) => e.name_i18n?.en === en)!.id as string
  const sup = extraId('Paddle Board'), coffee = extraId('Coffee Machine'), wifi = extraId('Wifi Router')
  const bike = sid('extra:bike-rack'), starlink = sid('extra:starlink'), pets = sid('extra:pets')
  const extraRow = (id: string, name: Row, item_type: string, sort: number, more: Row = {}): Row => ({
    id, company_id: ALPINE, category_id: null, name: '', name_i18n: name, description_i18n: null, item_type,
    components: [], selectable_by: 'both', required: false, default_selected: false, on_checklist: true, active: true,
    sort_order: sort, created_at: CREATED, stock_quantity: null, turnaround_minutes: 0, package_reserved: 0,
    standalone_window_days: null, package_window_days: null, photo_path: null, requires: [], excludes: [], needs_approval: false, ...more,
  })
  const extras: Row[] = [
    ...base.map((e: Row, i: number) => ({ ...e, sort_order: i, stock_quantity: e.name_i18n?.en === 'Paddle Board' ? 2 : e.stock_quantity })),
    extraRow(bike, i18n('Bike rack (4 bikes)', 'Fahrradträger (4 Räder)', 'Nosič bicyklov (4 bicykle)', 'Nosič kol (4 kola)', 'Bagażnik rowerowy (4 rowery)'), 'counted', 3, { stock_quantity: 3 }),
    extraRow(starlink, i18n('Starlink internet', 'Starlink-Internet', 'Starlink internet', 'Starlink internet', 'Internet Starlink'), 'tracked', 4, { stock_quantity: 2 }),
    extraRow(pets, i18n('Travelling with a dog', 'Reisen mit Hund', 'Cestovanie so psom', 'Cestování se psem', 'Podróż z psem'), 'service', 5, {
      on_checklist: false, needs_approval: true,
      description_i18n: i18n('Dogs only, in the Laika. Includes the €30 cleaning fee.', 'Nur Hunde, nur im Laika. Inklusive 30 € Reinigung.', 'Len psy, len v Laike. Vrátane čistenia 30 €.', 'Pouze psi, pouze v Laice. Včetně úklidu 30 €.', 'Tylko psy, tylko w Laice. Zawiera 30 € za sprzątanie.'),
    }),
  ]

  // Price list: preparation fee, extras, VIP package (10 nights included, €5 per extra night).
  const charge = (key: string, more: Row): Row => ({
    id: sid(`charge:${key}`), company_id: ALPINE, catalog_extra_id: null, name_i18n: null, description_i18n: null,
    max_quantity: 1, active: true, created_at: CREATED, contract_code: null, per_person: false, vat_rate: null, min_amount: null, max_amount: null, ...more,
  })
  const vip = sid('charge:vip')
  const booking_charges: Row[] = [
    charge('prep', { kind: 'fee', calc: 'per_booking', amount: 50, sort_order: 0, contract_code: 'preparation',
      name_i18n: i18n('Preparation fee', 'Vorbereitungsgebühr', 'Poplatok za prípravu', 'Poplatek za přípravu', 'Opłata za przygotowanie') }),
    charge('vip', { kind: 'package', calc: 'per_booking', amount: 199, sort_order: 1, contract_code: 'vip',
      name_i18n: i18n('VIP Experience', 'VIP-Erlebnis', 'VIP zážitok', 'VIP zážitek', 'Pakiet VIP'),
      description_i18n: i18n('Starlink, Wi-Fi router, coffee machine and a paddle board for up to 10 nights; €5 per extra night for the devices.',
        'Starlink, WLAN-Router, Kaffeemaschine und SUP bis 10 Nächte; 5 € je weitere Nacht für die Geräte.',
        'Starlink, Wi-Fi router, kávovar a paddleboard až na 10 nocí; 5 € za každú ďalšiu noc za zariadenia.',
        'Starlink, Wi-Fi router, kávovar a paddleboard až na 10 nocí; 5 € za každou další noc za zařízení.',
        'Starlink, router Wi-Fi, ekspres i deska SUP do 10 nocy; 5 € za każdą kolejną noc za urządzenia.') }),
    charge('sup', { kind: 'extra', catalog_extra_id: sup, calc: 'per_unit', amount: 15, max_quantity: 2, sort_order: 2 }),
    charge('coffee', { kind: 'extra', catalog_extra_id: coffee, calc: 'per_booking', amount: 20, sort_order: 3 }),
    charge('wifi', { kind: 'extra', catalog_extra_id: wifi, calc: 'per_unit', amount: 5, sort_order: 4 }),
    charge('bike', { kind: 'extra', catalog_extra_id: bike, calc: 'per_booking', amount: 25, sort_order: 5 }),
    charge('starlink', { kind: 'extra', catalog_extra_id: starlink, calc: 'per_unit', amount: 12, sort_order: 6, contract_code: 'starlink' }),
    charge('pets', { kind: 'extra', catalog_extra_id: pets, calc: 'per_booking', amount: 30, sort_order: 7 }),
  ]
  const pkgItem = (extra: string, more: Row = {}): Row => ({
    id: sid(`pkg:${extra}`), company_id: ALPINE, package_id: vip, catalog_extra_id: extra, quantity: 1, created_at: CREATED,
    included_units: null, extension_amount: null, per_person: false, optional: false, ...more,
  })
  const booking_package_items: Row[] = [
    pkgItem(starlink, { included_units: 10, extension_amount: 5 }),
    pkgItem(wifi),
    pkgItem(coffee),
    pkgItem(sup, { optional: true }),
  ]
  // Dogs only in the Laika: the pets extra is switched off for every other van.
  const booking_charge_overrides: Row[] = vehicles.filter((v) => v.id !== ids.laika).map((v) => ({
    id: sid(`override:pets:${v.id}`), company_id: ALPINE, charge_id: sid('charge:pets'), vehicle_id: v.id, disabled: true, amount: null, created_at: CREATED,
  }))
  // Pick-up and return at 12:00: company_settings pickup_time / dropoff_time (no slot picker in the demo).

  // Compliance: four things to look at on the demo day; everything else comfortably in date.
  const today = '2026-05-31'
  const keep = new Set<string>()
  const vehicle_compliance = p.vehicle_compliance.map((c0: Row) => {
    const c = { ...c0 }
    const t = c.compliance_type_id as string
    const v = c.vehicle_id as string
    if (v === ids.laika && t.startsWith('c7968ed5')) { c.expiry_date = '2026-05-30'; keep.add('laika-insurance') }       // expired yesterday
    else if (v === ids.giottiline && t.startsWith('8ef6d9a7')) { c.expiry_date = today; keep.add('giotti-vignette') }   // vignette ends today
    else if (v === ids.sunlight && t.startsWith('366f9ff3')) {                                                          // engine service by km
      c.expiry_date = '2026-11-15'; c.service_due_odometer_km = 80000; c.warning_km_before_override = 6000; keep.add('sunlight-km')
    } else if (v === ids.etrusco && t.startsWith('7526ad35')) { c.expiry_date = '2026-06-09'; keep.add('etrusco-gas') }  // gas in 9 days
    else {
      if (c.expiry_date && c.expiry_date < '2026-09-15') c.expiry_date = '2026-10-' + String(10 + (parseInt(c.id.slice(0, 2), 16) % 18)).padStart(2, '0')
      if (c.service_due_odometer_km != null) {
        const odo = vehicles.find((x) => x.id === v)?.latest_odometer ?? 0
        if (c.service_due_odometer_km - odo < 15000) c.service_due_odometer_km = Math.ceil((odo + 20000) / 1000) * 1000
      }
    }
    return c
  })

  // Vehicle issues: real titles; three open (one blocks the Laika), the rest fixed.
  const ISSUE_TEXT: Record<string, [string, string, string, boolean, boolean]> = {
    'Interior cleaning not finished': ['Fridge not cooling', 'Fridge stopped cooling on gas. Thermocouple replaced, tested 24 h.', 'medium', false, true],
    'Rear light needs inspection': ['Rear light out', 'Left rear light does not work. Van cannot go out until it is replaced.', 'high', true, false],
    'Awning issue': ['Toilet cassette seal replaced', 'Cassette was leaking at the seal. New seal fitted.', 'medium', false, true],
    'Cassette toilet not emptied': ['Windscreen chip repaired', 'Stone chip on the passenger side, resin repair done.', 'low', false, true],
    'Exterior condition checked': ['Side door hinge adjusted', 'Habitation door was hard to close. Hinge adjusted and greased.', 'medium', false, true],
    'Interior checked for damage': ['Scratch on rear bumper', 'Light scratch on the rear bumper, left side. Cosmetic, no repair needed before next trip.', 'low', false, false],
    'Awning, bike rack, and bumper checked': ['Awning fabric torn', 'Small tear near the left arm. Repair booked 1–4 June (maintenance block).', 'medium', false, false],
    'Interior condition checked': ['Water pump replaced', 'Pump was noisy and lost pressure. Replaced with a new Shurflo pump.', 'medium', false, true],
  }
  const vehicle_issues = p.vehicle_issues.map((i0: Row) => {
    const i = { ...i0 }
    const t = ISSUE_TEXT[i.title as string]
    if (t) {
      const [title, description, severity, blocking, resolved] = t
      Object.assign(i, { title, description, severity, blocking, resolved })
      if (resolved) { i.resolved_at = i.resolved_at ?? '2026-05-28T15:00:00+00:00' } else { i.resolved_at = null; i.resolved_by = null }
    }
    return i
  })

  return {
    ...p,
    vehicles,
    customers: storyCustomers,
    extras,
    booking_charges,
    booking_package_items,
    booking_charge_overrides,
    rate_seasons,
    rate_season_ranges,
    vehicle_rates,
    vehicle_blocks: [...p.vehicle_blocks, ...closedBlocks(vehicles.map((v) => v.id))],
    vehicle_compliance,
    vehicle_issues,
    company_settings: p.company_settings.map((s0: Row) => {
      // extras_catalog is kept in step with the extras table by a trigger (migration 112).
      const s = { ...s0 }
      delete s.extras_catalog
      return {
        ...s,
        pickup_time: '12:00', dropoff_time: '12:00', contract_pickup_time: '12:00',
        final_payment_reminders_enabled: true, final_payment_due_days: 30, final_payment_urgent_days: 30,
        mileage_km_per_day: 300, mileage_extra_km_price: 0.35,
        booking_price_unit: 'night', booking_currency: 'EUR', guest_arrival_form_enabled: true,
      }
    }),
  }
}

// ── Part 2: bookings, requests and what guests sent ────────────────────────────────────
const KEVIN = '726d509c-7d9f-4322-9771-8e85fb67fecf' // staff profile of the demo manager

/** When each booking was made (pay-in-full and reminders depend on it). */
const CREATED_AT: Record<string, string> = {
  '44UY': '2026-01-18T19:02:00+00:00', '3LPV': '2026-02-03T08:41:00+00:00', '9KN6': '2026-02-11T20:15:00+00:00',
  'EZVH': '2026-02-27T12:30:00+00:00', 'RIYQ': '2026-03-04T17:55:00+00:00', 'SDI0': '2026-03-12T09:20:00+00:00',
  'E17N': '2026-03-19T14:05:00+00:00', 'PCJ4': '2026-05-20T16:40:00+00:00', 'BDDG': '2026-03-25T10:10:00+00:00',
  '37KA': '2026-03-30T18:45:00+00:00', 'RPR6': '2026-04-02T07:58:00+00:00', 'XGRI': '2026-04-08T21:12:00+00:00',
  'BO4S': '2026-04-14T11:36:00+00:00', '42FO': '2026-05-26T15:00:00+00:00', 'GSBC': '2026-05-29T10:22:00+00:00',
  'WVHD': '2026-03-02T13:47:00+00:00', 'UYYQ': '2026-04-21T16:09:00+00:00',
}

export function applyStoryPart2(p: Record<string, any[]>): Record<string, any[]> {
  const bookings: Row[] = p.bookings.map((b0: Row) => {
    const b = { ...b0 }
    const key = String(b.booking_number).slice(-4)
    if (CREATED_AT[key]) b.created_at = CREATED_AT[key]
    return b
  })
  const bk = (suffix: string) => bookings.find((b) => String(b.booking_number).endsWith(suffix))!
  const lukas = bk('RIYQ'), thomas = bk('9KN6'), matteo = bk('EZVH'), petra = bk('E17N')
  const jan = bk('44UY'), martin = bk('3LPV'), laura = bk('WVHD'), daniel = bk('XGRI')
  const vid = (name: string) => p.vehicles.find((v: Row) => v.name === name)!.id as string
  const extra = (en: string) => p.extras.find((e: Row) => e.name_i18n?.en === en)!.id as string
  const ch = (key: string) => sid(`charge:${key}`)
  const at = (iso: string) => iso

  // Online check-in: renter forms and drivers (one young driver allowed by a manager).
  const renter = (b: Row, more: Row): Row => ({
    booking_id: b.id, company_id: ALPINE, renter_type: 'individual', full_name: b.customer_name, phone: b.customer_phone,
    email: b.customer_email, company_name: null, company_ico: null, company_dic: null, company_ic_dph: null, represented_by: null,
    verified_at: null, verified_by: null, created_at: b.created_at, updated_at: b.created_at, ...more,
  })
  const booking_renters: Row[] = [
    renter(lukas, { street: 'Lindenstraße 14', postal_code: '80331', city: 'München', country: 'Germany', date_of_birth: '1984-03-12', id_document_number: 'C01X00T47', submitted_at: at('2026-05-28T19:10:00+00:00') }),
    renter(thomas, { street: 'Kaiserstraße 8', postal_code: '60311', city: 'Frankfurt am Main', country: 'Germany', date_of_birth: '1976-09-02', id_document_number: 'L22K91M04', submitted_at: at('2026-05-20T08:30:00+00:00'), verified_at: at('2026-05-24T07:55:00+00:00'), verified_by: KEVIN }),
    renter(petra, { street: 'Obchodná 21', postal_code: '81106', city: 'Bratislava', country: 'Slovakia', date_of_birth: '1990-11-23', id_document_number: 'EA123456', submitted_at: at('2026-05-29T21:40:00+00:00') }),
  ]
  const driver = (b: Row, position: number, more: Row): Row => ({
    id: sid(`driver:${b.id}:${position}`), booking_id: b.id, company_id: ALPINE, position, licence_number: null,
    created_at: b.created_at, updated_at: b.created_at, override_reason: null, override_by: null, override_at: null, ...more,
  })
  const booking_drivers: Row[] = [
    driver(lukas, 1, { full_name: 'Lukas Steiner', date_of_birth: '1984-03-12', licence_issued_on: '2003-06-20', licence_number: 'B072384511' }),
    driver(lukas, 2, { full_name: 'Anna Steiner', date_of_birth: '1987-07-30', licence_issued_on: '2006-04-11', licence_number: 'B093310278' }),
    driver(petra, 1, { full_name: 'Petra Novak', date_of_birth: '1990-11-23', licence_issued_on: '2009-01-15', licence_number: 'SK4471902' }),
    driver(petra, 2, { full_name: 'Jakub Novak', date_of_birth: '2005-02-10', licence_issued_on: '2023-03-02', licence_number: 'SK8820417',
      override_reason: 'Under 23: insurer approved him as second driver with the young-driver premium.', override_by: KEVIN, override_at: at('2026-05-30T10:05:00+00:00') }),
  ]
  const booking_arrival_details: Row[] = [
    { booking_id: lukas.id, company_id: ALPINE, arrival_time: '11:30', transport: 'car', transport_ref: null, needs_parking: true,
      note: 'We will leave our car with you for the week. Two kids, so we may need ten extra minutes!', updated_at: at('2026-05-29T18:00:00+00:00') },
  ]

  // Price lines on bookings: Lukas (extras), Thomas (VIP package), Daniel (bike rack).
  const line = (b: Row, key: string, kind: string, more: Row): Row => ({
    id: sid(`line:${b.id}:${key}`), company_id: ALPINE, booking_id: b.id, kind, quantity: 1, included_quantity: 0, extra_units: null, persons: null,
    vat_rate: null, override_amount: null, override_reason: null, override_by: null, override_at: null, sort_order: 0,
    created_at: b.created_at, created_by: null, updated_at: b.created_at, catalog_extra_id: null, name_i18n: null, ...more,
  })
  const booking_extras: Row[] = [
    line(lukas, 'prep', 'fee', { charge_id: ch('prep'), calc: 'per_booking', unit_amount: 50, calculated_amount: 50 }),
    line(lukas, 'sup', 'extra', { charge_id: ch('sup'), catalog_extra_id: extra('Paddle Board'), quantity: 2, calc: 'per_unit', unit_amount: 15, calculated_amount: 150, sort_order: 1 }),
    line(lukas, 'coffee', 'extra', { charge_id: ch('coffee'), catalog_extra_id: extra('Coffee Machine'), calc: 'per_booking', unit_amount: 20, calculated_amount: 20, sort_order: 2 }),
    line(thomas, 'prep', 'fee', { charge_id: ch('prep'), calc: 'per_booking', unit_amount: 50, calculated_amount: 50 }),
    line(thomas, 'vip', 'package', { charge_id: ch('vip'), calc: 'per_booking', unit_amount: 199, calculated_amount: 199, sort_order: 1 }),
    line(daniel, 'prep', 'fee', { charge_id: ch('prep'), calc: 'per_booking', unit_amount: 50, calculated_amount: 50 }),
    line(daniel, 'bike', 'extra', { charge_id: ch('bike'), catalog_extra_id: extra('Bike rack (4 bikes)'), calc: 'per_booking', unit_amount: 25, calculated_amount: 25, sort_order: 1 }),
  ]

  // Matteo asks for the bike rack during his trip (waiting for staff).
  const booking_addon_requests: Row[] = [{
    id: sid('addon:matteo'), company_id: ALPINE, booking_id: matteo.id, status: 'pending', extras: { [extra('Bike rack (4 bikes)')]: 1 },
    package_id: null, estimate: 25, currency: 'EUR', guest_note: 'Could we add the bike rack for the last day? We can pick it up Monday morning.',
    decline_reason: null, decided_by: null, decided_at: null, created_at: at('2026-05-30T18:20:00+00:00'), updated_at: at('2026-05-30T18:20:00+00:00'),
  }]

  // Thomas reports a stiff awning crank from the road; staff answered.
  const guest_reports: Row[] = [{
    id: sid('report:thomas'), company_id: ALPINE, booking_id: thomas.id, kind: 'problem',
    details: { description: 'The awning crank is very stiff, we could only open the awning halfway.', urgency: 'can_drive' },
    photos: [], status: 'handled', staff_reply: 'Thanks Thomas! Please don’t force it, we will check it when you return today. Enjoy your last day.',
    handled_by: null, handled_at: at('2026-05-29T09:12:00+00:00'), created_at: at('2026-05-29T08:47:00+00:00'),
  }]
  const issues: Row[] = [...p.vehicle_issues, {
    id: sid('issue:awning-crank'), company_id: ALPINE, vehicle_id: vid('Sunlight T 68'), booking_id: thomas.id, checklist_instance_id: null,
    title: 'Awning crank stiff', description: 'Reported by the guest during the trip. Check and grease at the return.', severity: 'low', blocking: false,
    resolved: false, resolved_at: null, resolved_by: null, created_at: at('2026-05-29T09:12:00+00:00'),
    source_booking_id: thomas.id, source_checklist_instance_id: null, source_checklist_item_id: null,
  }]

  // Martin's feedback after his trip.
  const guest_feedback: Row[] = [{
    id: sid('feedback:martin'), booking_code: martin.booking_code, company_id: ALPINE, created_at: at('2026-05-30T19:30:00+00:00'),
    message: 'Fantastic trip through the Dolomites! The Rimor was spotless and the handover took 20 minutes. We will be back next summer.',
  }]

  // Requests inbox: a new one from the website, a returning guest, and one already confirmed.
  const request = (key: string, more: Row): Row => ({
    id: sid(`request:${key}`), company_id: ALPINE, status: 'pending', guest_phone: null, message: null, locale: 'en', extras: {},
    package_id: null, estimated_total: null, currency: 'EUR', source: 'https://alpine-campers.example/book', notified_at: null,
    expires_at: '2030-01-01T00:00:00+00:00', decided_at: null, decided_by: null, booking_id: null, final_price: null, staff_note: null,
    adults: 2, children: 0, package_skip: [], rebook_booking_id: null, discount_percent: null, discount_amount: null, ...more,
  })
  const booking_requests: Row[] = [
    request('anna', {
      vehicle_id: vid('Rimor Seal 695'), pickup_date: '2027-07-04', return_date: '2027-07-14', guest_name: 'Anna Kowalska',
      guest_email: 'anna.kowalska@example.com', guest_phone: '+48 601 234 567', locale: 'pl', adults: 2, children: 2,
      message: 'Hello! We are a family of four and would love the alcove van for our first motorhome trip. Is a child seat possible?',
      extras: { [extra('Paddle Board')]: 1 }, estimated_total: 10 * 170 + 50 + 150, created_at: at('2026-05-30T20:14:00+00:00'), updated_at: at('2026-05-30T20:14:00+00:00'),
    }),
    request('jan', {
      vehicle_id: vid('Etrusco CV 600 DB'), pickup_date: '2027-05-08', return_date: '2027-05-15', guest_name: 'Jan Novotný',
      guest_email: jan.customer_email, guest_phone: jan.customer_phone, locale: 'cs', adults: 2, children: 2,
      message: 'Same as last time, please, just a week earlier. Thank you for the returning-guest offer!',
      rebook_booking_id: jan.id, discount_percent: 15, discount_amount: 115.5, estimated_total: 7 * 110 + 50 - 115.5,
      created_at: at('2026-05-31T07:02:00+00:00'), updated_at: at('2026-05-31T07:02:00+00:00'),
    }),
    request('laura', {
      vehicle_id: laura.vehicle_id, pickup_date: '2026-07-05', return_date: '2026-07-11', guest_name: laura.customer_name,
      guest_email: laura.customer_email, guest_phone: laura.customer_phone, status: 'confirmed', booking_id: laura.id,
      estimated_total: 6 * 150 + 50, final_price: 6 * 150 + 50, decided_at: at('2026-03-02T13:47:00+00:00'), decided_by: null,
      created_at: at('2026-03-01T21:05:00+00:00'), updated_at: at('2026-03-02T13:47:00+00:00'),
    }),
  ]

  const customer_offer_sends: Row[] = [{
    id: sid('offer:autumn'), company_id: ALPINE, subject: 'Early-autumn deal: 10% off September trips',
    body: 'Hi {first_name},\n\nSeptember is the best month in the Alps: quiet roads, warm days and free campsites. Book a September trip before 30 June and get 10% off the rental.\n\nSee you on the road,\nAlpine Campers',
    recipient_count: 12, created_at: at('2026-04-15T08:00:00+00:00'),
  }]

  return {
    ...p,
    bookings,
    booking_renters,
    booking_drivers,
    booking_arrival_details,
    booking_extras,
    booking_extras_log: [],
    booking_addon_requests,
    guest_reports,
    vehicle_issues: issues,
    guest_feedback,
    booking_requests,
    customer_offer_sends,
    // Signed contracts (scripts/demo/sign-demo-contracts.ts): Thomas on the tablet, Matteo on paper.
    contracts: storyContracts,
    contract_signatures: storyContractSignatures,
    contract_events: storyContractEvents,
    contract_paper_scans: storyContractPaperScans,
    company_settings: p.company_settings.map((s: Row) => ({
      ...s, driver_min_age: 23, driver_min_licence_years: 2, rebook_discount_enabled: true, rebook_discount_percent: 15, rebook_discount_months: 12,
    })),
  }
}
