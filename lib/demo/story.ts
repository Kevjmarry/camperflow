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
// The other five vans: AI-made stock pictures (no logos, blank plates), same upload script.
const VAN_PHOTO: Record<string, string> = {
  'Sunlight T 68': '72a6df17-9c4c-426e-a377-08825071d1b7/sunlight-t-68.jpg',
  'Carthago Chic C-Line I 4.9': '56d44ea9-1ead-47c7-ba59-a0e7becd2a1d/carthago-chic-c-line.jpg',
  'Rimor Seal 695': '89163a50-b5d3-40ae-85a2-bc52808a7afc/rimor-seal-695.jpg',
  'Giottiline 395': '904844f6-77ad-40a3-b47d-101641a10272/giottiline-395.jpg',
  'Etrusco CV 600 DB': '638c58e8-3656-492a-9cbd-b5ed425c6d35/etrusco-cv-600.jpg',
}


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
    if (VAN_PHOTO[v.name]) v.photo_url = `https://wcagbocahogggzxpkhnr.supabase.co/storage/v1/object/public/vehicle-photos/${VAN_PHOTO[v.name]}`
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
    max_quantity: 1, active: true, created_at: CREATED, contract_code: null, per_person: false, vat_rate: null, min_amount: null, max_amount: null, photo_path: null, ...more,
  })
  const vip = sid('charge:vip')
  const booking_charges: Row[] = [
    charge('prep', { kind: 'fee', calc: 'per_booking', amount: 50, sort_order: 0, contract_code: 'preparation',
      name_i18n: i18n('Preparation fee', 'Vorbereitungsgebühr', 'Poplatok za prípravu', 'Poplatek za přípravu', 'Opłata za przygotowanie') }),
    charge('vip', { kind: 'package', calc: 'per_booking', amount: 199, sort_order: 1, contract_code: 'vip',
      // Package photo uploaded by Cowork 2026-12-22 (Unsplash, Lorenzo Moreno).
      photo_path: `${ALPINE}/690d10f7-9937-4c3d-a5e4-2d1a464263d7-1797961674989.jpg`,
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
const TOMAS = 'b9a2560d-d84c-4c23-b8db-f0d1ea5e9459' // demo staff: cleaning + mechanical
const SOFIA = '623a9a83-7e32-4782-a6a7-bf2b7bc0add9' // demo staff: mechanical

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
  // Each line keeps its name, as the app saves it (lib/booking/bookingExtras.ts): an extra its
  // extra's name, a fee or package its price item's name. Without it the booking shows "(no name)".
  const lineName = (l: Row): Row => ({
    ...l,
    name_i18n: (l.kind === 'extra' || l.kind === 'extension'
      ? p.extras.find((e: Row) => e.id === l.catalog_extra_id)?.name_i18n
      : p.booking_charges.find((c: Row) => c.id === l.charge_id)?.name_i18n) ?? null,
  })
  const booking_extras: Row[] = [
    line(lukas, 'prep', 'fee', { charge_id: ch('prep'), calc: 'per_booking', unit_amount: 50, calculated_amount: 50 }),
    line(lukas, 'sup', 'extra', { charge_id: ch('sup'), catalog_extra_id: extra('Paddle Board'), quantity: 2, calc: 'per_unit', unit_amount: 15, calculated_amount: 150, sort_order: 1 }),
    line(lukas, 'coffee', 'extra', { charge_id: ch('coffee'), catalog_extra_id: extra('Coffee Machine'), calc: 'per_booking', unit_amount: 20, calculated_amount: 20, sort_order: 2 }),
    line(thomas, 'prep', 'fee', { charge_id: ch('prep'), calc: 'per_booking', unit_amount: 50, calculated_amount: 50 }),
    line(thomas, 'vip', 'package', { charge_id: ch('vip'), calc: 'per_booking', unit_amount: 199, calculated_amount: 199, sort_order: 1 }),
    line(daniel, 'prep', 'fee', { charge_id: ch('prep'), calc: 'per_booking', unit_amount: 50, calculated_amount: 50 }),
    line(daniel, 'bike', 'extra', { charge_id: ch('bike'), catalog_extra_id: extra('Bike rack (4 bikes)'), calc: 'per_booking', unit_amount: 25, calculated_amount: 25, sort_order: 1 }),
  ].map(lineName)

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
  // Lukas's own photos of the Carthago at pickup (guest page; files in guest-report-photos).
  guest_reports.push({
    id: sid('report:lukas-pickup'), company_id: ALPINE, booking_id: lukas.id, kind: 'pickup_photos', details: { note: null },
    photos: [`aa8c5a35-8c06-4dee-8c13-7b3523f549d2/${lukas.id}/pickup_photos/7c31ce64-0375-42bf-8084-0a2ed4222c05.jpg`, `aa8c5a35-8c06-4dee-8c13-7b3523f549d2/${lukas.id}/pickup_photos/7aeae7ee-52b5-4ebf-ab07-c160de9bf775.jpg`, `aa8c5a35-8c06-4dee-8c13-7b3523f549d2/${lukas.id}/pickup_photos/d8f4ad0e-7104-40f5-a466-90f0a9796923.jpg`],
    status: 'handled', staff_reply: null, handled_by: null, handled_at: null, created_at: at('2026-05-31T08:43:00+00:00'),
  })

  // Thomas shares 6 holiday photos for Alpine's website, with consent (files in guest-report-photos).
  const TRIP_CONSENT = 'I agree that Alpine Campers may use these photos on its website and social media, without my name. I can withdraw this at any time on this page.'
  const guest_trip_photos: Row[] = [
    '3f4ee554-d68c-47e7-ad60-dfadd43960f4',
    '41ae42dc-5232-4943-b67b-f2e942541f26',
    'a7074e62-a6b6-4f7d-abe9-11cc551feb46',
    '0d74b72a-5f45-4834-a61b-b7bd864ee629',
    'c9a3c9b1-7598-49ec-86f5-e80a39de3fbe',
    'b0037dfb-8af0-4948-bfc1-cf1777da3759',
  ].map((file, i) => ({
    id: sid(`trip-photo:thomas:${i}`), company_id: ALPINE, booking_id: thomas.id, path: `aa8c5a35-8c06-4dee-8c13-7b3523f549d2/${thomas.id}/trip_photo/${file}.jpg`,
    consent_text: TRIP_CONSENT, consent_locale: 'en', consented_at: at('2026-05-30T17:41:00+00:00'), withdrawn_at: null,
    created_at: at('2026-05-30T17:41:00+00:00'),
  }))
  const issues: Row[] = [...p.vehicle_issues, {
    id: sid('issue:awning-crank'), company_id: ALPINE, vehicle_id: vid('Sunlight T 68'), booking_id: thomas.id, checklist_instance_id: null,
    title: 'Awning crank stiff', description: 'Reported by the guest during the trip. Check and grease at the return.', severity: 'low', blocking: false,
    resolved: false, resolved_at: null, resolved_by: null, created_at: at('2026-05-29T09:12:00+00:00'),
    source_booking_id: thomas.id, source_checklist_instance_id: null, source_checklist_item_id: null,
  }]

  // Martin's feedback after his trip.
  const guest_feedback: Row[] = [{
    id: sid('feedback:martin'), booking_code: martin.booking_number /* keyed by booking number (demo audit) */, company_id: ALPINE, created_at: at('2026-05-30T19:30:00+00:00'),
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

  // A checklist the snapshot has as completed keeps that status only if all its items are ticked
  // (the database recounts on restore). Thomas's and Matteo's handovers had 5 of 13 ticked, so they
  // came back "in progress" and Operations showed them as missed handovers.
  // The newly ticked items take the earliest tick time already in their checklist: a later item with
  // an earlier time would move started_at after the checklist is completed, which the lock refuses (080).
  const completed = new Set(p.checklist_instances.filter((ci: Row) => ci.status === 'completed').map((ci: Row) => ci.id))
  const firstTick = new Map<string, string>()
  for (const it of p.checklist_instance_items as Row[]) {
    if (!it.checked || !it.checked_at) continue
    const prev = firstTick.get(it.instance_id)
    if (!prev || Date.parse(it.checked_at) < Date.parse(prev)) firstTick.set(it.instance_id, it.checked_at)
  }
  const startedAt = new Map(p.checklist_instances.map((ci: Row) => [ci.id, ci.started_at]))
  // They also go in last: ticked rows ahead of them keep the recount from completing a checklist
  // twice (the lock refused Thomas's handover when its newly ticked items came first).
  const toTick = (it: Row) => completed.has(it.instance_id) && !it.checked
  const checklist_instance_items = [
    ...p.checklist_instance_items.filter((it: Row) => !toTick(it)),
    ...p.checklist_instance_items.filter(toTick).map((it: Row) =>
      ({ ...it, checked: true, checked_at: firstTick.get(it.instance_id) ?? startedAt.get(it.instance_id) ?? it.created_at })),
  ]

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
    guest_trip_photos,
    checklist_instance_items,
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

// ── Part 3: demo showcase (approved 2026-12-19) ─────────────────────────────────────────
// Every newer feature switched on with believable data: payments and deposit, cancellation
// scale, gift vouchers, discounts, two sites with a one-way fee, instant booking on two vans,
// van weights (the Carthago needs C1), guest extras. Restored by "Reset demo" (migration 196).

export function applyStoryPart3(p: Record<string, any[]>): Record<string, any[]> {
  const vid = (name: string) => p.vehicles.find((v: Row) => v.name === name)!.id as string
  const bk = (suffix: string) => p.bookings.find((b: Row) => String(b.booking_number).endsWith(suffix))!
  const base = sid('site:zilina'), airport = sid('site:airport')

  // Two sites: the base in Žilina and Bratislava airport (two vans live there); €120 one way.
  const site = (id: string, name: string, address: string, map: string, sort: number): Row => ({
    id, company_id: ALPINE, name, address, map_link: map, pickup_time: null, return_time: null,
    sort_order: sort, active: true, created_at: CREATED, updated_at: CREATED,
  })
  const company_locations: Row[] = [
    site(base, 'Žilina base', 'Horská 12, 010 01 Žilina', 'https://maps.google.com/?q=Horsk%C3%A1+12+%C5%BDilina', 0),
    site(airport, 'Bratislava Airport', 'Ivanská cesta 1, 823 11 Bratislava', 'https://maps.google.com/?q=Letisko+Bratislava', 1),
  ]
  const fee = (from: string, to: string): Row => ({ company_id: ALPINE, from_location_id: from, to_location_id: to, fee: 120, updated_at: CREATED })
  const company_location_fees: Row[] = [fee(base, airport), fee(airport, base)]
  const atAirport = new Set([vid('Etrusco CV 600 DB'), vid('Sunlight T 68')])

  // Weights: vans and half-integrated up to 3.5 t (B licence); the Carthago is 4.25 t (needs C1).
  const WEIGHT: Record<string, number> = {
    'Etrusco CV 600 DB': 3500, 'Giottiline 395': 3300, 'Sunlight T 68': 3500,
    'Rimor Seal 695': 3500, 'Laika Ecovip 690': 3500, 'Carthago Chic C-Line I 4.9': 4250,
  }
  // Lukas drives the Carthago: both his drivers hold C1 (old German class 3), so the check passes.
  const lukasBooking = bk('RIYQ')
  const booking_drivers: Row[] = (p.booking_drivers ?? []).map((d: Row) => ({
    ...d, licence_categories: d.booking_id === lukasBooking.id ? ['B', 'C1'] : ['B'],
  }))
  const vehicles: Row[] = p.vehicles.map((v: Row) => ({
    ...v, max_weight_kg: WEIGHT[v.name] ?? v.max_weight_kg ?? null, home_location_id: atAirport.has(v.id) ? airport : base,
  }))

  // Discounts: a long-stay one, early booking, and a code from the newsletter.
  const discount = (key: string, more: Row): Row => ({
    id: sid(`discount:${key}`), company_id: ALPINE, min_nights: null, min_days_ahead: null, max_days_ahead: null,
    pickup_from: null, pickup_to: null, vehicle_ids: null, valid_from: null, valid_to: null, active: true,
    code: null, max_uses: null, created_at: CREATED, updated_at: CREATED, ...more,
  })
  const discounts: Row[] = [
    discount('long', { name: '2 weeks or more', kind: 'long_stay', value_type: 'percent', value: 10, min_nights: 14 }),
    discount('early', { name: 'Early booking', kind: 'early_booking', value_type: 'percent', value: 5, min_days_ahead: 120 }),
    discount('code', { name: 'Newsletter code', kind: 'code', value_type: 'amount', value: 50, code: 'ALPS50', max_uses: 100, valid_to: '2027-12-31' }),
  ]

  // A gift voucher sold at Christmas, paid by transfer, not used yet.
  const vouchers: Row[] = [{
    id: sid('voucher:christmas'), company_id: ALPINE, number: 'V-2026-0001', code: 'A7K2-M9QD', amount: 300, currency: 'EUR',
    status: 'active', buyer_name: 'Eva Horváthová', buyer_email: 'eva.horvathova@example.com', buyer_phone: null,
    recipient_name: 'Peter Horváth', message: 'Happy birthday! Let\'s go to the mountains this summer.', delivery: 'email',
    postal_address: null, vat_mode: 'multi', locale: 'sk', paid_at: '2026-04-10T09:15:00+00:00', paid_method: 'transfer',
    paid_by: KEVIN, issued_at: '2026-04-10T09:16:00+00:00', expires_at: '2027-04-10', emailed_at: '2026-04-10T09:16:00+00:00',
    sent_at: null, invoice_status: 'sent', invoice_sent_at: '2026-04-11T08:00:00+00:00', source: 'widget', note: null,
    created_by: null, created_at: '2026-04-08T19:40:00+00:00', cancelled_at: null,
  }]

  // Payments: Laura paid half, the balance is requested; deposits by transfer (Laura due, Lukas paid).
  const laura = bk('WVHD'), lukas = lukasBooking
  const pay = (key: string, b: Row, more: Row): Row => ({
    id: sid(`payment:${key}`), company_id: ALPINE, booking_id: b.id, method: 'transfer', currency: 'EUR', due_date: null,
    status: 'requested', paid_amount: 0, paid_at: null, paid_by: null, invoice_status: 'none', invoice_path: null,
    invoice_sent_at: null, refund_status: null, refunded_at: null, refunded_amount: null, emailed_at: null, note: null,
    created_by: KEVIN, cancelled_at: null, reminded_at: null, reminder_count: 0, stripe_session_id: null,
    stripe_payment_ref: null, voucher_id: null, ...more,
  })
  const booking_payments: Row[] = [
    pay('laura-first', laura, { number: 'PF-2026-0001', kind: 'first', amount: 475, due_date: '2026-03-05', status: 'paid', paid_amount: 475,
      paid_at: '2026-03-04T10:20:00+00:00', paid_by: KEVIN, invoice_status: 'sent', invoice_sent_at: '2026-03-04T11:00:00+00:00',
      emailed_at: '2026-03-02T13:50:00+00:00', created_at: '2026-03-02T13:48:00+00:00' }),
    pay('laura-balance', laura, { number: 'PF-2026-0002', kind: 'balance', amount: 475, due_date: '2026-06-05',
      emailed_at: '2026-05-06T08:00:00+00:00', created_at: '2026-05-06T08:00:00+00:00' }),
    pay('laura-deposit', laura, { number: 'PF-2026-0003', kind: 'deposit', amount: 1000, due_date: '2026-06-28',
      emailed_at: '2026-05-06T08:00:00+00:00', created_at: '2026-05-06T08:00:00+00:00' }),
    pay('lukas-deposit', lukas, { number: 'PF-2026-0004', kind: 'deposit', amount: 1000, due_date: '2026-05-24', status: 'paid',
      paid_amount: 1000, paid_at: '2026-05-22T07:45:00+00:00', paid_by: KEVIN, emailed_at: '2026-05-17T08:00:00+00:00',
      created_at: '2026-05-17T08:00:00+00:00' }),
  ]

  // Extras: photos (uploaded by Cowork, 2026-12-19; Starlink + Wifi Router 2026-12-22) and named units for the tracked equipment.
  const PHOTO: Record<string, string> = {
    'Coffee Machine': `${ALPINE}/353ad9cb-df8c-404c-9836-f4d7ef0ab784-1797678149936.jpg`,
    'Travelling with a dog': `${ALPINE}/370d830e-55c0-4201-a2f8-b2fc05487252-1797678154087.jpg`,
    'Paddle Board': `${ALPINE}/7ee7630c-1c24-4e58-b310-7be28b82523e-1797678138366.jpg`,
    'Starlink internet': `${ALPINE}/b90eb885-ee75-4ed5-a895-2111c19d522c-1797961712527.jpg`,
    'Wifi Router': `${ALPINE}/17f24ed0-b5b7-4cde-8a58-5876b402b9ee-1797961734358.jpg`,
  }
  const UNITS: Record<string, string[]> = {
    'Bike rack (4 bikes)': ['Bike rack 1', 'Bike rack 2'],
    'Paddle Board': ['Paddle Board 1', 'Paddle Board 2'],
    'Starlink internet': ['Starlink 1', 'Starlink 2'],
  }
  const extras: Row[] = p.extras.map((e: Row) => {
    const en = e.name_i18n?.en as string
    return { ...e, photo_path: PHOTO[en] ?? e.photo_path ?? null, item_type: UNITS[en] ? 'tracked' : e.item_type }
  })
  const extra_units: Row[] = extras.flatMap((e: Row) => (UNITS[e.name_i18n?.en] ?? []).map((label, i) => ({
    id: sid(`unit:${e.id}:${i}`), company_id: ALPINE, extra_id: e.id, label, serial: null, status: 'available',
    block_reason: null, sort_order: i, created_at: CREATED,
  })))

  const company_settings = p.company_settings.map((s: Row) => ({
    ...s,
    widget_request_email: 'info@alpine-campers.example',
    // Payments: 50% on booking, the rest 30 days before; €1,000 deposit by transfer, back within 7 working days.
    payments_enabled: true, payment_iban: 'SK24 1100 0000 0026 1234 5678', payment_bic: 'TATRSKBX',
    payment_account_name: 'Alpine Campers s.r.o.', payment_invoice_email: 'invoices@alpine-campers.example',
    deposit_method: 'transfer', deposit_amount: 1000, deposit_return_days: 7, deposit_return_working_days: true,
    cancellation_tiers: [{ days: 60, percent: 0 }, { days: 30, percent: 30 }, { days: 14, percent: 50 }, { days: 0, percent: 100 }],
    // Gift vouchers, sold in the widget too.
    vouchers_enabled: true, voucher_widget_enabled: true,
    voucher_terms: 'Valid for 12 months for any Alpine Campers rental. Not exchangeable for cash. Can be combined with other offers.',
    voucher_terms_i18n: { en: 'Valid for 12 months for any Alpine Campers rental. Not exchangeable for cash. Can be combined with other offers.' }, // written in English (demo audit)
    // Instant booking on the two campervans; the rest stay request-to-book.
    instant_booking_enabled: true, instant_booking_vehicle_ids: [vid('Etrusco CV 600 DB'), vid('Giottiline 395')],
    // Guest page extras and the pickup reminder e-mail.
    guest_addons_enabled: true, guest_trip_photos_enabled: true, guest_vehicle_photos_enabled: true,
    guest_park4night_enabled: true, pickup_reminder_email: true,
    contract_pickup_place: 'Alpine Campers, Horská 12, 010 01 Žilina', contract_return_time: '12:00:00',
  }))

  // Staff days off (177; restored since 207): Tomas has an approved day off on 2 June (it shows on
  // the schedule and job assignment); Sofia asks for the afternoon of 4 June, waiting for the manager.
  const staff_unavailability: Row[] = [
    { id: sid('timeoff:tomas:2026-06-02'), company_id: ALPINE, profile_id: TOMAS, start_date: '2026-06-02', end_date: '2026-06-02',
      part: 'full', start_time: null, end_time: null, note: 'Family wedding', status: 'approved',
      decided_by: KEVIN, decided_at: '2026-05-20T09:15:00+00:00', decline_reason: null, created_at: '2026-05-19T17:40:00+00:00' },
    { id: sid('timeoff:sofia:2026-06-04'), company_id: ALPINE, profile_id: SOFIA, start_date: '2026-06-04', end_date: '2026-06-04',
      part: 'afternoon', start_time: null, end_time: null, note: 'Dentist', status: 'pending',
      decided_by: null, decided_at: null, decline_reason: null, created_at: '2026-05-30T08:05:00+00:00' },
  ]

  return { ...p, vehicles, booking_drivers, extras, extra_units, company_locations, company_location_fees, discounts, vouchers, booking_payments, company_settings, staff_unavailability }
}

// ── Part 4: demo audit (Kevin 2026-12-27) ───────────────────────────────────────────────
// One clear example of every feature the demo did not show yet, and the story made consistent:
// pick-up and return at 12:00 like the company settings, every high-season trip at the 7-night
// minimum, checklists done before the demo moment (31 May 2026, 14:00 Bratislava), payments on
// the trips that are paid, made-up plates, no placeholder links.
const DEMO_NOW = '2026-05-31T12:00:00+00:00'
const STAFF_SNAPSHOT = '55fadb2e-9ddf-445b-ae96-ea7d7cffa500' // staff profile that ticked the snapshot checklists

/** 12:00 Bratislava (summer time) on the booking's own day. */
const noon = (iso: string, addDays = 0): string => {
  const d = new Date(`${String(iso).slice(0, 10)}T10:00:00+00:00`)
  d.setUTCDate(d.getUTCDate() + addDays)
  return d.toISOString().replace('.000Z', '+00:00')
}
const plus = (iso: string, minutes: number): string => new Date(Date.parse(iso) + minutes * 60_000).toISOString().replace('.000Z', '+00:00')

export function applyStoryPart4(p: Record<string, any[]>): Record<string, any[]> {
  const vid = (name: string) => p.vehicles.find((v: Row) => v.name === name)!.id as string
  const extraId = (en: string) => p.extras.find((e: Row) => e.name_i18n?.en === en)!.id as string

  // ── Bookings: 12:00 pick-up and return; 7 nights in high season; new columns on every row ──
  const LONGER = new Set(['WVHD', 'UYYQ', 'GSBC', '42FO']) // were 6 nights in high season
  const bookings: Row[] = p.bookings.map((b0: Row) => {
    const key = String(b0.booking_number).slice(-4)
    return {
      ...b0,
      pickup_at: noon(b0.pickup_at),
      return_at: noon(b0.return_at, LONGER.has(key) ? 1 : 0),
      agreed_price: key === 'XGRI' ? 1200 : null, // Daniel: all-in price agreed by phone
      discount_type: key === 'PCJ4' ? 'amount' : null, discount_value: key === 'PCJ4' ? 50 : null,
      discount_note: key === 'PCJ4' ? 'Newsletter code ALPS50' : null,
      // Stefan is friends & family: his booking is a special arrangement (starts at 0, deposit still asked).
      free_stay: key === 'BDDG', free_stay_deposit: key === 'BDDG',
    }
  })
  const bk = (suffix: string) => bookings.find((b) => String(b.booking_number).endsWith(suffix))!
  const thomas = bk('9KN6'), lukas = bk('RIYQ'), martin = bk('3LPV'), jan = bk('44UY'), laura = bk('WVHD')
  const sophie = bk('RPR6'), markus = bk('PCJ4'), andreas = bk('37KA'), hannah = bk('SDI0'), stefan = bk('BDDG')
  // Thomas has a second driver on his trip (his booking says so).
  thomas.staff_metadata = { ...(thomas.staff_metadata ?? {}), extra_driver: true }

  // ── Clients: a country for everyone, Stefan in Friends, family & staff, notes that fit ──
  const COUNTRY: [string, string][] = [['+421', 'Slovakia'], ['+420', 'Czechia'], ['+49', 'Germany'], ['+43', 'Austria'], ['+48', 'Poland'], ['+39', 'Italy'], ['+33', 'France']]
  const customers: Row[] = p.customers.map((c: Row) => {
    const out: Row = {
      ...c,
      country: c.country ?? COUNTRY.find(([pre]) => String(c.phone ?? '').startsWith(pre))?.[1] ?? null,
      friends_family_at: c.full_name === 'Stefan Bauer' ? '2026-03-20T10:00:00+00:00' : null,
      // No real company's review page on a client card.
      google_review_url: /g\.page\/r\/CRMj/.test(String(c.google_review_url ?? '')) ? 'https://alpine-campers.example/reviews' : c.google_review_url,
    }
    if (c.full_name === 'Jan Novotný') out.staff_notes = 'Returning guest. Travels with two kids; wants to try the Etrusco next time.'
    if (c.full_name === 'Stefan Bauer') out.staff_notes = 'Our workshop partner in Žilina. Friends & family rate, deposit as usual.'
    if (c.full_name === 'Claudia Weiss') out.do_not_contact_reason = 'Did not show up for her September 2025 rental and never answered our calls. Do not rent again.'
    return out
  })

  // ── Vans: tidy notes, made-up plates and VINs ──
  const VAN: Record<string, [string, string, string]> = {
    'Etrusco CV 600 DB': ['ZA-101DM', 'DEMO0ETRUSCO0001', 'Campervan, automatic, 4 seats / 4 beds. Our most booked van for couples and small families.'],
    'Giottiline 395': ['ZA-102DM', 'DEMO0GIOTTI00002', 'Compact campervan, manual, 4 seats / 4 beds. Easy to park in town; instant booking on.'],
    'Sunlight T 68': ['ZA-103DM', 'DEMO0SUNLIGHT003', 'Half-integrated motorhome, manual, 5 seats / 5 beds. Big rear lounge.'],
    'Rimor Seal 695': ['ZA-104DM', 'DEMO0RIMOR000004', 'Alcove motorhome, manual, 5 seats / 5 beds. The family favourite: bunk beds and a garage for bikes.'],
    'Laika Ecovip 690': ['ZA-105DM', 'DEMO0LAIKA000005', 'Fully integrated motorhome, 5 seats / 5 beds. The only van that takes dogs (with approval).'],
    'Carthago Chic C-Line I 4.9': ['ZA-106DM', 'DEMO0CARTHAGO006', 'Fully integrated luxury motorhome, automatic, 5 seats / 5 beds. 4.25 t: needs a C1 licence.'],
  }
  const vehicles: Row[] = p.vehicles.map((v: Row) => {
    const t = VAN[v.name]
    return t ? { ...v, registration_plate: t[0], registration: t[0], vin: t[1], notes: t[2] } : v
  })

  const vehicle_blocks: Row[] = p.vehicle_blocks.map((b: Row) => ({
    ...b,
    label: b.label === 'Personal USE' ? 'Owner holiday' : b.label === 'Gas, Habitual and General' ? 'Gas and habitation check' : b.label,
  }))

  // ── Extras: an "Included free" item in every rental ──
  const chairs = sid('extra:chairs')
  const extras: Row[] = [...p.extras, {
    ...p.extras[p.extras.length - 1], id: chairs, item_type: 'service', stock_quantity: null, needs_approval: false, on_checklist: true,
    photo_path: null, sort_order: p.extras.length, requires: [], excludes: [],
    name_i18n: i18n('Camping table and chairs', 'Campingtisch und Stühle', 'Kempingový stôl a stoličky', 'Kempinkový stůl a židle', 'Stół i krzesła kempingowe'),
    description_i18n: null,
  }]
  const booking_charges0: Row[] = [...p.booking_charges, {
    ...p.booking_charges[p.booking_charges.length - 1], id: sid('charge:chairs'), kind: 'extra', catalog_extra_id: chairs,
    calc: 'free', amount: 0, max_quantity: 1, sort_order: p.booking_charges.length, contract_code: null, photo_path: null,
  }]

  // ── Photo galleries (212): stock photos Kevin made for the demo, in the extra-photos bucket ──
  const pic = (name: string) => `${ALPINE}/demo-gallery-${name}.jpg`
  const shot = (name: string, caption: Row) => ({ path: pic(name), caption_i18n: caption })
  const GALLERY: Record<string, Row[]> = {
    'Paddle Board': [
      shot('paddle-1', i18n('Two boards with paddles, ready at the lake', 'Zwei Boards mit Paddeln, bereit am See', 'Dva paddleboardy s pádlami pri jazere', 'Dva paddleboardy s pádly u jezera', 'Dwie deski z wiosłami nad jeziorem')),
      shot('paddle-2', i18n('Calm alpine water, perfect for beginners', 'Ruhiges Bergwasser, ideal für Anfänger', 'Pokojná horská voda, ideálna pre začiatočníkov', 'Klidná horská voda, ideální pro začátečníky', 'Spokojna górska woda, idealna dla początkujących')),
    ],
    'Coffee Machine': [
      shot('coffee-1', i18n('Espresso in the van, capsules included', 'Espresso im Camper, Kapseln inklusive', 'Espresso v aute, kapsuly v cene', 'Espresso v autě, kapsle v ceně', 'Espresso w kamperze, kapsułki w cenie')),
      shot('coffee-2', i18n('Morning coffee with a view', 'Morgenkaffee mit Aussicht', 'Ranná káva s výhľadom', 'Ranní káva s výhledem', 'Poranna kawa z widokiem')),
    ],
    'Starlink internet': [
      shot('starlink-1', i18n('Set up in two minutes, works almost anywhere', 'In zwei Minuten aufgebaut, funktioniert fast überall', 'Pripravený za dve minúty, funguje takmer všade', 'Připravený za dvě minuty, funguje téměř všude', 'Gotowy w dwie minuty, działa prawie wszędzie')),
      shot('starlink-2', i18n('Fast enough for video calls', 'Schnell genug für Videoanrufe', 'Dosť rýchly na videohovory', 'Dost rychlý na videohovory', 'Wystarczająco szybki na wideorozmowy')),
    ],
    'Bike rack (4 bikes)': [
      shot('bikerack-2', i18n('Park the van, ride the valley', 'Camper parken, Tal erkunden', 'Zaparkujte a vyrazte do doliny', 'Zaparkujte a vyrazte do údolí', 'Zaparkuj i ruszaj w dolinę')),
    ],
    'Travelling with a dog': [
      shot('dog-1', i18n('Dogs welcome in the Laika', 'Hunde willkommen im Laika', 'Psy vítané v Laike', 'Psi vítáni v Laice', 'Psy mile widziane w Laice')),
      shot('dog-2', i18n('Bring the blanket, we do the cleaning', 'Decke mitbringen, wir reinigen', 'Deku si prineste, upraceme my', 'Deku si vezměte, uklidíme my', 'Weź koc, my posprzątamy')),
    ],
  }
  const COVER: Record<string, string> = { 'Bike rack (4 bikes)': pic('bikerack-1'), 'Camping table and chairs': pic('chairs-1') }
  const extrasWithGallery: Row[] = extras.map((e) => {
    const en = e.name_i18n?.en as string
    return { ...e, photo_path: COVER[en] ?? e.photo_path ?? null, gallery: GALLERY[en] ?? [] }
  })
  const VIP_GALLERY: Row[] = [
    shot('vip-1', i18n('Evenings by the lake, lights on', 'Abende am See, Licht an', 'Večery pri jazere', 'Večery u jezera', 'Wieczory nad jeziorem')),
    shot('vip-2', i18n('Films and Wi-Fi on rainy days', 'Filme und WLAN an Regentagen', 'Filmy a Wi-Fi v daždivých dňoch', 'Filmy a Wi-Fi v deštivých dnech', 'Filmy i Wi-Fi w deszczowe dni')),
    shot('vip-3', i18n('Slow mornings, fresh coffee', 'Entspannte Morgen, frischer Kaffee', 'Pomalé rána, čerstvá káva', 'Pomalá rána, čerstvá káva', 'Spokojne poranki, świeża kawa')),
  ]
  const booking_charges: Row[] = booking_charges0.map((c) => ({ ...c, gallery: c.kind === 'package' && c.contract_code === 'vip' ? VIP_GALLERY : [] }))

  // ── Gift vouchers: a second one, used on Sophie's trip ──
  const usedVoucher = sid('voucher:used')
  const vouchers: Row[] = [...p.vouchers, {
    ...p.vouchers[0], id: usedVoucher, number: 'V-2026-0002', code: 'R4TP-W8HN', amount: 200, buyer_name: 'Claire Laurent',
    buyer_email: 'claire.laurent@example.com', recipient_name: 'Sophie Laurent', message: 'For your first camper trip!',
    locale: 'en', paid_at: '2026-01-05T10:00:00+00:00', issued_at: '2026-01-05T10:01:00+00:00', expires_at: '2027-01-05',
    emailed_at: '2026-01-05T10:01:00+00:00', invoice_sent_at: '2026-01-06T08:00:00+00:00', created_at: '2026-01-04T18:22:00+00:00',
  }]

  // ── Payments on the trips that are paid ──
  const pay0 = p.booking_payments[0]
  let n = p.booking_payments.length
  const pay = (key: string, b: Row, more: Row): Row => {
    n += 1
    return {
      ...pay0, id: sid(`payment:${key}`), booking_id: b.id, number: `PF-2026-${String(n).padStart(4, '0')}`, method: 'transfer',
      status: 'paid', invoice_status: 'sent', refund_status: null, refunded_at: null, refunded_amount: null, note: null,
      reminded_at: null, reminder_count: 0, voucher_id: null, stripe_session_id: null, stripe_payment_ref: null, cancelled_at: null, ...more,
      paid_amount: more.paid_amount ?? (more.status === 'requested' ? 0 : more.amount),
    }
  }
  const paidOn = (amount: number, at: string, more: Row = {}): Row => ({
    amount, due_date: at.slice(0, 10), paid_at: at, paid_by: KEVIN, invoice_sent_at: plus(at, 60), emailed_at: plus(at, -2880), created_at: plus(at, -2880), ...more,
  })
  const booking_payments: Row[] = [
    // Laura: 7 nights × €170 + €50 = €1,240, half paid, the balance and deposit requested.
    ...p.booking_payments.map((x: Row) => x.booking_id !== laura.id ? x
      : x.kind === 'deposit' ? x : { ...x, amount: 620, paid_amount: x.status === 'paid' ? 620 : 0 }),
    // Lukas: €1,120 (5 nights × €180 + fee + 2 paddle boards + coffee machine), paid in two parts.
    pay('lukas-first', lukas, { kind: 'first', ...paidOn(560, '2026-03-05T09:10:00+00:00') }),
    pay('lukas-balance', lukas, { kind: 'balance', ...paidOn(560, '2026-04-30T16:20:00+00:00') }),
    // Thomas: €1,299 (7 nights × €150 + fee + VIP), deposit paid before pick-up.
    pay('thomas-first', thomas, { kind: 'first', ...paidOn(650, '2026-02-13T08:40:00+00:00') }),
    pay('thomas-balance', thomas, { kind: 'balance', ...paidOn(649, '2026-04-23T19:05:00+00:00') }),
    pay('thomas-deposit', thomas, { kind: 'deposit', invoice_status: 'none', invoice_sent_at: null, ...paidOn(1000, '2026-05-20T07:30:00+00:00', { invoice_sent_at: null }) }),
    // Martin: €1,400, deposit back minus €150 (partial refund, 191).
    pay('martin-first', martin, { kind: 'first', ...paidOn(700, '2026-02-05T12:00:00+00:00') }),
    pay('martin-balance', martin, { kind: 'balance', ...paidOn(700, '2026-04-20T10:15:00+00:00') }),
    pay('martin-deposit', martin, { kind: 'deposit', ...paidOn(1000, '2026-05-18T08:00:00+00:00', { invoice_sent_at: null }), invoice_status: 'none',
      refund_status: 'refunded', refunded_at: '2026-05-31T09:30:00+00:00', refunded_amount: 850,
      note: '€150 kept for the broken entry-step cover (photos in the return check).' }),
    // Jan: €1,130, deposit returned in full.
    pay('jan-first', jan, { kind: 'first', ...paidOn(565, '2026-01-20T18:00:00+00:00') }),
    pay('jan-balance', jan, { kind: 'balance', ...paidOn(565, '2026-04-14T09:00:00+00:00') }),
    pay('jan-deposit', jan, { kind: 'deposit', ...paidOn(1000, '2026-05-13T08:00:00+00:00', { invoice_sent_at: null }), invoice_status: 'none',
      refund_status: 'refunded', refunded_at: '2026-05-25T08:00:00+00:00', refunded_amount: 1000 }),
    // Sophie: €710, €200 of it with a gift voucher.
    pay('sophie-voucher', sophie, { kind: 'voucher', method: 'voucher', voucher_id: usedVoucher, invoice_status: 'none',
      note: 'V-2026-0002', ...paidOn(200, '2026-04-02T08:10:00+00:00', { invoice_sent_at: null }) }),
    pay('sophie-first', sophie, { kind: 'first', ...paidOn(155, '2026-04-03T11:00:00+00:00') }),
    pay('sophie-balance', sophie, { kind: 'balance', ...paidOn(355, '2026-05-12T09:30:00+00:00') }),
    // Markus booked 17 days ahead with the newsletter code: €950 − €50, paid in full.
    pay('markus-full', markus, { kind: 'full', ...paidOn(900, '2026-05-21T10:00:00+00:00') }),
    // Hannah booked instantly online and paid in full by card.
    pay('hannah-full', hannah, { kind: 'full', method: 'card', ...paidOn(930, '2026-03-12T09:20:00+00:00') }),
    // Andreas cancelled 37 days before: 30% of €710 kept, the rest refunded.
    pay('andreas-first', andreas, { kind: 'first', ...paidOn(355, '2026-04-01T08:00:00+00:00'),
      refund_status: 'refunded', refunded_at: '2026-05-06T09:00:00+00:00', refunded_amount: 142,
      note: 'Cancelled on 5 May, 37 days before pick-up: cancellation fee 30% (€213) kept, €142 refunded.' }),
    // Stefan (special arrangement): only the deposit.
    pay('stefan-deposit', stefan, { kind: 'deposit', status: 'requested', invoice_status: 'none', amount: 1000, due_date: '2026-06-06',
      paid_at: null, paid_by: null, invoice_sent_at: null, emailed_at: '2026-05-25T08:00:00+00:00', created_at: '2026-05-25T08:00:00+00:00' }),
  ]

  // ── Requests: instant booking, where requests come from, a dog waiting for approval ──
  const EXTRA_COLS = { attribution: null, discount_name: null, instant: false, instant_total: null, instant_amount: null, instant_paid_at: null }
  const booking_requests: Row[] = [
    ...p.booking_requests.map((r: Row) => {
      const base = { ...r, ...EXTRA_COLS }
      if (r.guest_name === 'Anna Kowalska') return { ...base, attribution: { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'summer-2027', gclid: 'demo-gclid-anna' } }
      if (r.guest_name === laura.customer_name) {
        return { ...base, return_date: '2026-07-12', estimated_total: 7 * 170 + 50, final_price: 7 * 170 + 50, attribution: { utm_source: 'newsletter', utm_medium: 'email', utm_campaign: 'march' } }
      }
      if (r.rebook_booking_id) return { ...base, message: 'We loved the Laika! This time we would like to try the Etrusco, a week in May. Thank you for the returning-guest offer!' }
      return base
    }),
    { ...p.booking_requests[0], ...EXTRA_COLS, id: sid('request:hannah'), vehicle_id: hannah.vehicle_id, pickup_date: '2026-06-01', return_date: '2026-06-09',
      guest_name: hannah.customer_name, guest_email: hannah.customer_email, guest_phone: hannah.customer_phone, locale: 'de', adults: 2, children: 1,
      message: null, extras: {}, status: 'confirmed', booking_id: hannah.id, estimated_total: 930, final_price: 930,
      instant: true, instant_total: 930, instant_amount: 930, instant_paid_at: '2026-03-12T09:20:00+00:00',
      decided_at: '2026-03-12T09:20:00+00:00', created_at: '2026-03-12T09:14:00+00:00', updated_at: '2026-03-12T09:20:00+00:00' },
    { ...p.booking_requests[0], ...EXTRA_COLS, id: sid('request:max'), vehicle_id: vid('Laika Ecovip 690'), pickup_date: '2027-06-05', return_date: '2027-06-12',
      guest_name: 'Maximilian Huber', guest_email: 'max.huber@example.com', guest_phone: '+43 664 123 4567', locale: 'de', adults: 2, children: 0,
      message: 'Can we bring our labrador Bella? She is calm and used to travelling in a motorhome.',
      extras: { [extraId('Travelling with a dog')]: 1 }, estimated_total: 7 * 180 + 50 + 30,
      attribution: { utm_source: 'facebook', utm_medium: 'social', fbclid: 'demo-fbclid-max' },
      created_at: '2026-05-31T09:12:00+00:00', updated_at: '2026-05-31T09:12:00+00:00' },
  ]

  // ── Offers: the autumn offer went out with a picture ──
  const customer_offer_sends: Row[] = p.customer_offer_sends.map((o: Row) => ({ ...o, image_url: LAIKA_PHOTO_URL }))

  // ── Checklists: everything done happened before the demo moment ──
  const B = new Map(bookings.map((b) => [b.id, b]))
  const anchor = (ci: Row): string | null => {
    const b = B.get(ci.booking_id)
    if (!b) return null
    if (ci.checklist_type === 'handover' || ci.checklist_type === 'pickup') return plus(b.pickup_at, -20)
    if (ci.checklist_type === 'return') return plus(b.return_at, 5)
    if (ci.checklist_type === 'cleaning') return plus(b.return_at, 120)
    if (ci.checklist_type === 'mechanical') return plus(b.return_at, 180)
    return null
  }
  const onRent = new Set(bookings.filter((b) => b.status === 'on_rent').map((b) => b.id))
  const reopen = new Set<string>() // turnaround jobs of vans still on rent: not done yet
  const retime = new Map<string, string>()
  // Finished trips have every checklist done (demo audit 2026-12-28: Martin's and Jan's returns were
  // still "in progress"). Their items are ticked below and go in last, like part 2's (the 080 lock).
  const doneTrips = new Set(bookings.filter((b) => b.status === 'completed').map((b) => b.id))
  const finish = new Set<string>()
  const checklist_instances: Row[] = p.checklist_instances.map((ci0: Row) => {
    const ci = { ...ci0 }
    if (!ci.booking_id) return ci
    if (doneTrips.has(ci.booking_id) && ci.status !== 'completed') {
      const a = anchor(ci)
      if (a) {
        finish.add(ci.id)
        retime.set(ci.id, a)
        return { ...ci, status: 'completed', started_at: a, completed_at: plus(a, 15), started_by: ci.started_by ?? STAFF_SNAPSHOT,
          completed_by: ci.completed_by ?? STAFF_SNAPSHOT, created_at: Date.parse(ci.created_at) > Date.parse(a) ? plus(a, -4320) : ci.created_at }
      }
    }
    if (onRent.has(ci.booking_id) && (ci.checklist_type === 'cleaning' || ci.checklist_type === 'mechanical')) {
      reopen.add(ci.id)
      return { ...ci, status: 'pending', started_at: null, completed_at: null, started_by: null, completed_by: null }
    }
    if (ci.status === 'completed') {
      const a = anchor(ci)
      if (a) {
        retime.set(ci.id, a)
        return { ...ci, started_at: a, completed_at: plus(a, 15), created_at: Date.parse(ci.created_at) > Date.parse(a) ? plus(a, -4320) : ci.created_at }
      }
    }
    if (ci.started_at && Date.parse(ci.started_at) > Date.parse(DEMO_NOW)) return { ...ci, started_at: null, started_by: null }
    return ci
  })
  // Thomas is back: his return check is under way (started 12:05, a third ticked).
  const thomasReturn = checklist_instances.find((ci) => ci.booking_id === thomas.id && ci.checklist_type === 'return')
  const returnStart = plus(thomas.return_at, 5)
  if (thomasReturn) Object.assign(thomasReturn, { started_at: returnStart, started_by: STAFF_SNAPSHOT })
  const thomasItems = new Set(p.checklist_instance_items.filter((it: Row) => it.instance_id === thomasReturn?.id).slice(0, 6).map((it: Row) => it.id))
  const idx = new Map<string, number>()
  const ordered = [...p.checklist_instance_items.filter((it: Row) => !finish.has(it.instance_id)), ...p.checklist_instance_items.filter((it: Row) => finish.has(it.instance_id))]
  const checklist_instance_items: Row[] = ordered.map((it0: Row) => {
    const it = { ...it0 }
    if (reopen.has(it.instance_id)) return { ...it, checked: false, checked_at: null, checked_by: null }
    const a = retime.get(it.instance_id)
    if (a && finish.has(it.instance_id) && !it.checked) Object.assign(it, { checked: true, checked_by: STAFF_SNAPSHOT })
    if (a && it.checked) {
      const i = idx.get(it.instance_id) ?? 0
      idx.set(it.instance_id, i + 1)
      const at = plus(a, Math.min(i, 14))
      return { ...it, checked_at: at, created_at: Date.parse(it.created_at) > Date.parse(at) ? plus(a, -4320) : it.created_at }
    }
    if (thomasItems.has(it.id)) {
      const i = idx.get(it.instance_id) ?? 0
      idx.set(it.instance_id, i + 1)
      return { ...it, checked: true, checked_at: plus(returnStart, 2 + i * 3), checked_by: STAFF_SNAPSHOT }
    }
    return it
  })

  // ── Thomas is back: his return photos on the guest page (uploaded through the guest photo ticket,
  //    files in guest-report-photos) and the equipment check under way (VIP package parts) ──
  const RETURN_PHOTOS = ['37908f41-f142-44bc-a701-9d698731bd07', '057a538f-57f2-410f-a3a6-5eb05b5c9409', '04b999e8-21e0-4ad3-893c-f0a2a8e04593']
  const guest_reports: Row[] = [...p.guest_reports, {
    ...p.guest_reports[p.guest_reports.length - 1], id: sid('report:thomas-return'), booking_id: thomas.id, kind: 'return_photos',
    details: { note: 'Back at the base, tank full. Thank you, we had a great week!' },
    photos: RETURN_PHOTOS.map((f) => `${ALPINE}/${thomas.id}/return_photos/${f}.jpg`),
    status: 'handled', staff_reply: null, handled_by: null, handled_at: null, created_at: plus(thomas.return_at, 2),
  }]
  const MAREK = '21b26578-b4a3-42aa-9449-c302186faf4a' // demo manager's staff profile
  const starlinkUnit = (p.extra_units as Row[]).find((u) => u.extra_id === extraId('Starlink internet') && u.sort_order === 0)
  const period = `[${String(thomas.pickup_at).replace('T', ' ')},${String(thomas.return_at).replace('T', ' ')})`
  const hold = (key: string, en: string, unit: Row | undefined): Row => ({
    id: sid(`hold:thomas:${key}`), company_id: ALPINE, extra_id: extraId(en), booking_id: thomas.id, request_id: null,
    unit_id: unit?.id ?? null, quantity: 1, source: 'package', period, override_reason: null, override_by: null, created_at: thomas.created_at,
  })
  const equipment_holds: Row[] = [hold('starlink', 'Starlink internet', starlinkUnit), hold('wifi', 'Wifi Router', undefined), hold('coffee', 'Coffee Machine', undefined)]
  const check = (h: Row, stage: 'handover' | 'return', at: string): Row => ({
    id: sid(`eqcheck:${h.id}:${stage}`), company_id: ALPINE, booking_id: thomas.id, stage, item_key: `hold:${h.id}`, extra_id: h.extra_id,
    unit_id: h.unit_id, status: 'ok', missing_quantity: null, note: null, auto_blocked: false, checked_by: MAREK, checked_at: at,
  })
  const booking_equipment_checks: Row[] = [
    ...equipment_holds.map((h) => check(h, 'handover', plus(thomas.pickup_at, -10))),
    // Back today: Starlink and the coffee machine checked, the router still to check.
    check(equipment_holds[0], 'return', plus(thomas.return_at, 12)),
    check(equipment_holds[2], 'return', plus(thomas.return_at, 14)),
  ]

  // ── Thomas's second driver ──
  const booking_drivers: Row[] = [...p.booking_drivers, {
    ...p.booking_drivers[0], id: sid(`driver:${thomas.id}:2`), booking_id: thomas.id, position: 2, full_name: 'Julia Wagner',
    date_of_birth: '1979-04-17', licence_issued_on: '1997-08-01', licence_number: 'J0417WAG79', licence_categories: ['B'],
    override_reason: null, override_by: null, override_at: null, created_at: thomas.created_at, updated_at: thomas.created_at,
  }]

  // ── Company settings: all six vans in the widget, source tracking on, no placeholder links ──
  const company_settings = p.company_settings.map((s: Row) => {
    const content: Row = {}
    for (const [lang, c] of Object.entries((s.guest_content_i18n ?? {}) as Row)) content[lang] = { ...(c as Row), help_videos: null }
    return {
      ...s,
      widget_vehicle_ids: Array.from(new Set([...(s.widget_vehicle_ids ?? []), ...vehicles.map((v) => v.id)])),
      attribution_enabled: true,
      // Guest links open in English (the demo is shown in English; demo audit 2026-12-28).
      default_guest_language: 'en',
      guest_content_i18n: content,
      // A neutral review page: the snapshot pointed at a real company's Google reviews.
      google_review_url: 'https://alpine-campers.example/reviews',
      review_request_whatsapp_template: typeof s.review_request_whatsapp_template === 'string'
        ? s.review_request_whatsapp_template.replace('Viktória Marry', 'Váš tím Alpine Campers') : s.review_request_whatsapp_template,
    }
  })

  return {
    ...p, bookings, customers, vehicles, vehicle_blocks, extras: extrasWithGallery, booking_charges, vouchers, booking_payments,
    booking_requests, customer_offer_sends, checklist_instances, checklist_instance_items, booking_drivers, company_settings,
    guest_reports, equipment_holds, booking_equipment_checks,
  }
}
