/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'crypto'
import { storyBaseExtras, storyCustomers } from './alpine-story-data'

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
  'Hobby Excellent 560': 'alcove',
  'Laika Ecovip 690': 'alcove',
  'Carthago Chic C-Line I 4.9': 'integral',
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
    if (v.name === 'Hobby Excellent 560') {
      Object.assign(v, {
        name: 'Laika Ecovip 690', make: 'Laika', model: 'Ecovip 690', year: 2022, latest_odometer: 61300,
        notes: 'Alcove motorhome, 5 seats / 5 beds. The only van that takes dogs (with approval).',
        photo_url: null, length_m: 6.99, width_m: 2.35, height_m: 3.15,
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
    ;([['low', low], ['mid', mid], ['high', high]] as const).forEach(([k, price]) =>
      vehicle_rates.push({ id: sid(`rate:${v.id}:${k}`), company_id: ALPINE, vehicle_id: v.id, season_id: sid(`season:${k}`), price, min_nights: null, created_at: CREATED }))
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
