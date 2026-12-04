// Digital contracts (migration 107): the values a contract template can use, and how they are
// filled from a booking. Staff check (and may change) every value before signing; the values are
// then frozen with the signed PDF (contracts.field_values).

export const CONTRACT_FIELDS = [
  'booking.number',
  'renter.full_name', 'renter.address', 'renter.date_of_birth', 'renter.id_document_number',
  'renter.phone', 'renter.email',
  'renter.company_name', 'renter.company_ico', 'renter.company_dic', 'renter.company_ic_dph',
  'renter.represented_by', 'renter.signer_name_function',
  'driver1.name', 'driver1.licence', 'driver2.name', 'driver2.licence',
  'vehicle.make_model', 'vehicle.year', 'vehicle.plate', 'vehicle.vin',
  'vehicle.max_weight_kg', 'vehicle.seats', 'vehicle.berths',
  'rental.start_date', 'rental.end_date', 'rental.pickup_time', 'rental.return_time',
  'rental.pickup_place', 'rental.return_place', 'rental.days',
  'travel.countries',
  'price.rental', 'price.preparation', 'price.extras', 'price.total', 'vip.price',
  'surcharge.nights_over_10', 'surcharge.total', 'starlink.data_limit',
  'terms.version', 'terms.effective_date',
  'sign.place', 'sign.date', 'staff.name_function',
] as const

export const CONTRACT_BOXES = [
  'travel.allowed', 'travel.refused', 'travel.slovakia_only',
  'vip.yes', 'vip.no', 'surcharge.projector', 'surcharge.starlink',
  'price.paid', 'price.unpaid', 'deposit.received', 'deposit.not_received',
  'gps.yes', 'gps.no',
] as const

export type ContractField = (typeof CONTRACT_FIELDS)[number]
export type ContractBox = (typeof CONTRACT_BOXES)[number]
export type ContractValues = Record<string, string | boolean>

/** Groups for the template editor's field list (first part of the key). */
export const FIELD_GROUPS = ['booking', 'renter', 'driver1', 'driver2', 'vehicle', 'rental', 'travel', 'price', 'vip', 'surcharge', 'starlink', 'deposit', 'gps', 'terms', 'sign', 'staff'] as const

export interface ContractSource {
  locale: string
  timeZone: string
  bookingNumber: string
  pickupAt: string | null // ISO
  returnAt: string | null
  customer: { name: string | null; email: string | null; phone: string | null }
  renter: {
    renter_type: 'individual' | 'company'
    full_name?: string | null; street?: string | null; postal_code?: string | null; city?: string | null; country?: string | null
    date_of_birth?: string | null; id_document_number?: string | null; phone?: string | null; email?: string | null
    company_name?: string | null; company_ico?: string | null; company_dic?: string | null; company_ic_dph?: string | null
    represented_by?: string | null
  } | null
  drivers: { full_name: string; licence_number: string | null }[]
  vehicle: {
    name?: string | null; make?: string | null; model?: string | null; year?: number | null; plate?: string | null; vin?: string | null
    max_weight_kg?: number | null; seats?: number | null; berths?: number | null
    has_gps?: boolean | null; starlink_data_limit?: string | null
  } | null
  defaults: { pickupPlace: string | null; pickupTime: string | null; returnTime: string | null } // times HH:MM[:SS]
  prices: { rental: number | null; preparation: number | null; extras: number | null; vip: number | null; total: number | null }
  extrasByRole: { vip: boolean; projector: boolean; starlink: boolean }
  /** Price per night beyond 10 nights for each device chosen with the VIP package (the amount of the
   *  extra marked "projector" / "starlink" on the Pricing page), e.g. 5. */
  surchargePerNight: { projector: number | null; starlink: number | null }
  terms: { title: string; publishedAt: string } | null
  staffName: string | null
  today: Date
}

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())

function date(iso: string | null | Date, locale: string, timeZone: string): string {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleDateString(locale, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone })
  } catch {
    return typeof iso === 'string' ? iso.slice(0, 10) : ''
  }
}

function time(iso: string | null, locale: string, timeZone: string): string {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone })
  } catch {
    return ''
  }
}

function money(n: number | null, locale: string): string {
  if (n === null || !Number.isFinite(n)) return ''
  return n.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

/** Nights between pickup and return dates, in the company's time zone. */
function nights(pickupAt: string | null, returnAt: string | null, timeZone: string): number | null {
  if (!pickupAt || !returnAt) return null
  const d = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone }) // YYYY-MM-DD
  const n = Math.round((Date.parse(d(returnAt)) - Date.parse(d(pickupAt))) / 86_400_000)
  return Number.isFinite(n) ? Math.max(n, 0) : null
}

/** Fills every known field and box from the booking. Anything unknown stays empty for staff. */
export function buildContractValues(src: ContractSource): ContractValues {
  const { locale, timeZone } = src
  const r = src.renter
  const v = src.vehicle
  const [d1, d2] = src.drivers
  const address = [s(r?.street), [s(r?.postal_code), s(r?.city)].filter(Boolean).join(' '), s(r?.country)].filter(Boolean).join(', ')
  const n = nights(src.pickupAt, src.returnAt, timeZone)
  // Projector and Starlink come with the VIP package; beyond 10 nights each chosen one costs a
  // surcharge per extra night (Epic VZP 3.12).
  const roles = src.extrasByRole
  // Lines that don't apply (no VIP package, no second driver) show a dash instead of a blank.
  const NA = '—'
  const devices = (['projector', 'starlink'] as const).filter((d) => roles.vip && roles[d])
  const over10 = roles.vip && n !== null ? Math.max(n - 10, 0) : null
  const rates = devices.map((d) => src.surchargePerNight[d])
  const surcharge = over10 !== null && rates.every((r) => r !== null) ? over10 * rates.reduce<number>((a, r) => a + (r ?? 0), 0) : null
  const hhmm = (t: string | null) => (t ? t.slice(0, 5) : '')
  const makeModel = [s(v?.make), s(v?.model)].filter(Boolean).join(' ') || s(v?.name)

  const out: ContractValues = {
    'booking.number': s(src.bookingNumber),
    'renter.full_name': s(r?.full_name) || s(src.customer.name),
    'renter.address': address,
    'renter.date_of_birth': r?.date_of_birth ? date(`${r.date_of_birth}T12:00:00Z`, locale, 'UTC') : '',
    'renter.id_document_number': s(r?.id_document_number),
    'renter.phone': s(r?.phone) || s(src.customer.phone),
    'renter.email': s(r?.email) || s(src.customer.email),
    'renter.company_name': s(r?.company_name),
    'renter.company_ico': s(r?.company_ico),
    'renter.company_dic': s(r?.company_dic),
    'renter.company_ic_dph': s(r?.company_ic_dph),
    'renter.represented_by': s(r?.represented_by),
    'renter.signer_name_function': s(r?.represented_by),
    'driver1.name': s(d1?.full_name),
    'driver1.licence': s(d1?.licence_number),
    'driver2.name': d2 ? s(d2.full_name) : NA,
    'driver2.licence': d2 ? s(d2.licence_number) : NA,
    'vehicle.make_model': makeModel,
    'vehicle.year': s(v?.year),
    'vehicle.plate': s(v?.plate),
    'vehicle.vin': s(v?.vin),
    'vehicle.max_weight_kg': s(v?.max_weight_kg),
    'vehicle.seats': s(v?.seats),
    'vehicle.berths': s(v?.berths),
    'rental.start_date': date(src.pickupAt, locale, timeZone),
    'rental.end_date': date(src.returnAt, locale, timeZone),
    'rental.pickup_time': hhmm(src.defaults.pickupTime) || time(src.pickupAt, locale, timeZone),
    'rental.return_time': hhmm(src.defaults.returnTime) || time(src.returnAt, locale, timeZone),
    'rental.pickup_place': s(src.defaults.pickupPlace),
    'rental.return_place': s(src.defaults.pickupPlace),
    'rental.days': n === null ? '' : String(n),
    'travel.countries': '',
    'price.rental': money(src.prices.rental, locale),
    'price.preparation': money(src.prices.preparation, locale),
    'price.extras': money(src.prices.extras, locale),
    'price.total': money(src.prices.total, locale),
    'vip.price': roles.vip ? money(src.prices.vip, locale) : NA,
    'surcharge.nights_over_10': !roles.vip ? NA : over10 === null ? '' : String(over10),
    'surcharge.total': !roles.vip ? NA : surcharge === null ? '' : money(surcharge, locale),
    'starlink.data_limit': !roles.vip ? NA : roles.starlink ? s(v?.starlink_data_limit) : NA,
    'terms.version': s(src.terms?.title),
    'terms.effective_date': src.terms ? date(src.terms.publishedAt, locale, timeZone) : '',
    'sign.place': s(src.defaults.pickupPlace),
    'sign.date': date(src.today, locale, timeZone),
    'staff.name_function': s(src.staffName),
    // Boxes: ticked only when the booking says so; staff tick the rest at handover.
    'travel.allowed': false,
    'travel.refused': false,
    'travel.slovakia_only': false,
    'vip.yes': src.extrasByRole.vip,
    'vip.no': !src.extrasByRole.vip,
    'surcharge.projector': roles.vip && roles.projector,
    'surcharge.starlink': roles.vip && roles.starlink,
    'price.paid': false,
    'price.unpaid': false,
    'deposit.received': false,
    'deposit.not_received': false,
    'gps.yes': v?.has_gps === true,
    'gps.no': v?.has_gps === false,
  }
  return out
}

export interface SampleOptions {
  vip?: boolean
  secondDriver?: boolean
  /** Pickup day (handover and signing happen that day); default: two weeks from today. */
  pickup?: Date
}

/** Made-up booking for the template preview: 12 nights, by default with the VIP package,
 *  Starlink beyond 10 nights and two drivers. Prices add up: rental 1 440 + preparation 50 +
 *  extras 60 (+ VIP 150 + Starlink 2 nights × 5) = 1 550 (1 710 with VIP). */
export function sampleContractSource(locale: string, timeZone: string, opts: SampleOptions = {}): ContractSource {
  const vip = opts.vip ?? true
  const pickup = opts.pickup ?? new Date(Date.now() + 14 * 86_400_000)
  const ret = new Date(pickup.getTime() + 12 * 86_400_000)
  const drivers = [{ full_name: 'Ján Vzorový', licence_number: 'SK123456' }]
  if (opts.secondDriver ?? true) drivers.push({ full_name: 'Jana Vzorová', licence_number: 'SK654321' })
  return {
    locale, timeZone,
    bookingNumber: 'BK-20270101-AB12',
    pickupAt: pickup.toISOString(),
    returnAt: ret.toISOString(),
    customer: { name: 'Ján Vzorový', email: 'jan.vzorovy@example.com', phone: '+421 900 000 000' },
    renter: {
      renter_type: 'individual', full_name: 'Ján Vzorový', street: 'Hlavná 1', postal_code: '811 01', city: 'Bratislava',
      country: 'Slovensko', date_of_birth: '1985-06-15', id_document_number: 'EA000000', phone: '+421 900 000 000',
      email: 'jan.vzorovy@example.com', company_name: 'Vzorová firma s.r.o.', company_ico: '12 345 678',
      company_dic: '2020000000', company_ic_dph: 'SK2020000000', represented_by: 'Ján Vzorový, konateľ',
    },
    drivers,
    vehicle: { make: 'Fiat', model: 'Ducato', year: 2024, plate: 'PU000XX', vin: 'ZFA25000000000000', max_weight_kg: 3500, seats: 4, berths: 4, has_gps: true, starlink_data_limit: '50 GB (vzor)' },
    defaults: { pickupPlace: 'Lednické Rovne', pickupTime: '12:00', returnTime: '12:00' },
    prices: { rental: 1440, preparation: 50, extras: 60, vip: vip ? 150 : null, total: vip ? 1710 : 1550 },
    extrasByRole: { vip, projector: false, starlink: vip },
    surchargePerNight: { projector: 5, starlink: 5 },
    terms: { title: '2026-12-04.1', publishedAt: '2026-12-04T12:00:00Z' },
    staffName: 'Peter Vzorový, technik',
    today: pickup,
  }
}

/** What staff fill in at a completed handover (for the preview): destination, travel decision,
 *  payment and deposit. */
export const SAMPLE_HANDOVER_ENTRIES: ContractValues = {
  'travel.countries': 'Rakúsko, Maďarsko',
  'travel.allowed': true,
  'price.paid': true,
  'deposit.received': true,
}
