// Digital contracts (migrations 107/108): the values a contract template can use, and how they are
// filled from a booking. Company-neutral: standard fields every rental contract has, the company's
// own extras by code (Pricing page), and ask.* questions staff answer at handover. Staff check
// (and may change) every value before signing; the values are then frozen with the signed PDF.

import { EXTRAS_TABLE, EQUIPMENT_TABLE } from './template'
import { cancellationLines, cancellationRentalOnly, type CancellationTier } from '../booking/cancellation'

export const CONTRACT_FIELDS = [
  'company.name', 'company.address', 'company.email', 'company.registration_id', 'company.vat_id',
  'booking.number',
  'renter.full_name', 'renter.address', 'renter.date_of_birth', 'renter.id_document_number',
  'renter.phone', 'renter.email',
  'renter.company_name', 'renter.company_ico', 'renter.company_dic', 'renter.company_ic_dph',
  'renter.represented_by', 'renter.signer',
  'driver1.name', 'driver1.licence', 'driver2.name', 'driver2.licence',
  // Migration 200: up to 5 drivers, and all of them as one list.
  'driver3.name', 'driver3.licence', 'driver4.name', 'driver4.licence', 'driver5.name', 'driver5.licence', 'drivers.all',
  'vehicle.make_model', 'vehicle.year', 'vehicle.plate', 'vehicle.vin',
  'vehicle.max_weight_kg', 'vehicle.seats', 'vehicle.berths',
  'rental.start_date', 'rental.end_date', 'rental.pickup_time', 'rental.return_time',
  'rental.pickup_place', 'rental.return_place', 'rental.days',
  'price.rental', 'price.fees', 'price.extras', 'price.packages', 'price.total',
  'terms.version', 'terms.effective_date', 'terms.cancellation',
  'sign.place', 'sign.date', 'staff.name',
] as const

export const CONTRACT_BOXES = ['vehicle.gps', 'renter.is_company'] as const

export type ContractValues = Record<string, string | boolean>

/** Groups for the template editor's field list (first part of the key). */
export const FIELD_GROUPS = ['company', 'booking', 'renter', 'driver1', 'driver2', 'driver3', 'driver4', 'driver5', 'drivers', 'vehicle', 'rental', 'price', 'terms', 'sign', 'staff'] as const

/** One priced line of the booking (rental, fee, extra, package, or the manual discount of migration 174). */
export interface ContractLine {
  kind: 'rental' | 'fee' | 'extra' | 'package' | 'discount' | 'one_way'
  code: string | null // the company's contract code for this charge, if any
  name: string
  qty: number
  amount: number
}

export interface ContractSource {
  locale: string
  timeZone: string
  /** The rental company itself (Company page): name, address, email, registration and VAT ids. */
  company?: { name?: string | null; address?: string | null; email?: string | null; registration_id?: string | null; vat_id?: string | null } | null
  bookingNumber: string
  /** The company's price unit (Pricing). 'day': the pickup and return days both count, so
   *  {{rental.days}} is nights + 1 (Mon to Wed = 3 days). Default 'night'. */
  priceUnit?: 'night' | 'day'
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
    max_weight_kg?: number | null; seats?: number | null; berths?: number | null; child_berths?: number | null; has_gps?: boolean | null
  } | null
  defaults: { pickupPlace: string | null; returnPlace?: string | null; pickupTime: string | null; returnTime: string | null } // times HH:MM[:SS]; returnPlace (194) = return site, else pickupPlace
  /** What was booked, priced. Empty when the booking has no price breakdown. */
  lines: ContractLine[]
  /** Equipment going with the booking (extras phase 5): name, reserved unit and serial, parts. */
  equipment?: { name: string; qty: number; unit: string | null; serial: string | null; parts: string[] }[]
  /** The agreed total (e.g. the confirmed price); the sum of the lines when null. */
  total: number | null
  /** All contract codes the company uses, so codes that weren't booked show as "no". */
  companyCodes: string[]
  /** Migration 202: codes that could be booked for this van and these dates (extra.CODE.available).
   *  Not given (previews): every code counts as available. */
  availableCodes?: string[]
  terms: { title: string; publishedAt: string } | null
  /** Migration 193/199: the company's cancellation scale ([{ days, percent } | { days, amount }]). */
  cancellation?: CancellationTier[] | null
  /** The company's booking currency, for fixed cancellation amounts (199). Default EUR. */
  currency?: string | null
  staffName: string | null
  today: Date
}

/** Shown for lines that don't apply (e.g. an extra that wasn't booked, no second driver). */
export const NOT_APPLICABLE = '—'

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim())

const CHILD_WORD: Record<string, string> = { en: 'child', sk: 'dieťa', cs: 'dítě', de: 'Kind', pl: 'dziecko' }

// Cancellation scale words (migration 193), e.g. "60+ days before pickup: free; 30–59 days: 30 %".
// Migration 199: a fixed amount per row, and "% of the rental price" when fees and packages are refunded in full.
const CANCEL_WORDS: Record<string, { before: string; days: string; free: string; rental: string; refunded: string }> = {
  en: { before: 'days before pickup', days: 'days', free: 'free', rental: 'of the rental price', refunded: 'Fees and packages are refunded in full.' },
  sk: { before: 'dní pred prevzatím', days: 'dní', free: 'bezplatne', rental: 'z ceny prenájmu', refunded: 'Poplatky a balíčky sa vracajú v plnej výške.' },
  cs: { before: 'dní před převzetím', days: 'dní', free: 'zdarma', rental: 'z ceny pronájmu', refunded: 'Poplatky a balíčky se vracejí v plné výši.' },
  de: { before: 'Tage vor Abholung', days: 'Tage', free: 'kostenlos', rental: 'des Mietpreises', refunded: 'Gebühren und Pakete werden vollständig erstattet.' },
  pl: { before: 'dni przed odbiorem', days: 'dni', free: 'bezpłatnie', rental: 'ceny wynajmu', refunded: 'Opłaty i pakiety są zwracane w całości.' },
}
function cancellationText(raw: unknown, locale: string, currency?: string | null): string {
  const w = CANCEL_WORDS[locale.slice(0, 2)] ?? CANCEL_WORDS.en
  const cur = currency || 'EUR'
  const amount = (n: number) => {
    try { return new Intl.NumberFormat(locale, { style: 'currency', currency: cur }).format(n) } catch { return `${money(n, locale)} ${cur}` }
  }
  const what = (p: number, row: CancellationTier) =>
    row.amount != null ? amount(row.amount) : p === 0 ? w.free : row.rental_only ? `${p} % ${w.rental}` : `${p} %`
  const text = cancellationLines(raw, {
    from: (days, p, row) => `${days}+ ${w.before}: ${what(p, row)}`,
    range: (from, to, p, row) => `${from}–${to} ${w.days}: ${what(p, row)}`,
  }).join('; ')
  return text && cancellationRentalOnly(raw) ? `${text}. ${w.refunded}` : text
}

function date(iso: string | null | Date, locale: string, timeZone: string): string {
  if (!iso) return ''
  try {
    // English contracts print day first (19/12/2026), not the US month-first order.
    const loc = locale === 'en' || locale.startsWith('en-') ? 'en-GB' : locale
    return new Date(iso).toLocaleDateString(loc, { day: '2-digit', month: '2-digit', year: 'numeric', timeZone })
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

export function money(n: number | null, locale: string): string {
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

/** Fills the standard fields and the company's extras from the booking. ask.* values are left to
 *  staff (and the template's defaults). */
export function buildContractValues(src: ContractSource): ContractValues {
  const { locale, timeZone } = src
  const r = src.renter
  const v = src.vehicle
  const [d1, d2] = src.drivers
  const address = [s(r?.street), [s(r?.postal_code), s(r?.city)].filter(Boolean).join(' '), s(r?.country)].filter(Boolean).join(', ')
  const nightCount = nights(src.pickupAt, src.returnAt, timeZone)
  const n = nightCount !== null && src.priceUnit === 'day' ? nightCount + 1 : nightCount
  const hhmm = (t: string | null) => (t ? t.slice(0, 5) : '')
  const makeModel = [s(v?.make), s(v?.model)].filter(Boolean).join(' ') || s(v?.name)
  const sum = (kind: ContractLine['kind']) => {
    const ls = src.lines.filter((l) => l.kind === kind)
    return ls.length ? ls.reduce((a, l) => a + l.amount, 0) : null
  }
  const linesTotal = src.lines.length ? src.lines.reduce((a, l) => a + l.amount, 0) : null

  const out: ContractValues = {
    'company.name': s(src.company?.name),
    'company.address': s(src.company?.address),
    'company.email': s(src.company?.email),
    'company.registration_id': s(src.company?.registration_id),
    'company.vat_id': s(src.company?.vat_id),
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
    'renter.signer': s(r?.represented_by) || s(r?.full_name) || s(src.customer.name),
    'renter.is_company': r?.renter_type === 'company',
    'driver1.name': s(d1?.full_name),
    'driver1.licence': s(d1?.licence_number),
    'driver2.name': d2 ? s(d2.full_name) : NOT_APPLICABLE,
    'driver2.licence': d2 ? s(d2.licence_number) : NOT_APPLICABLE,
    ...Object.fromEntries([3, 4, 5].flatMap((n) => {
      const d = src.drivers[n - 1]
      return [[`driver${n}.name`, d ? s(d.full_name) : NOT_APPLICABLE], [`driver${n}.licence`, d ? s(d.licence_number) : NOT_APPLICABLE]]
    })),
    // A table row per driver (alone on a line in the template): "1." · name · licence.
    'drivers.all': src.drivers.length
      ? src.drivers.map((d, i) => [`${i + 1}.`, s(d.full_name), s(d.licence_number)].join('\t')).join('\n')
      : NOT_APPLICABLE,
    'vehicle.make_model': makeModel,
    'vehicle.year': s(v?.year),
    'vehicle.plate': s(v?.plate),
    'vehicle.vin': s(v?.vin),
    'vehicle.max_weight_kg': s(v?.max_weight_kg),
    'vehicle.seats': s(v?.seats),
    // "4 + 1 child" when some berths are for a child (migration 169).
    'vehicle.berths': v?.berths != null && v?.child_berths ? `${v.berths - v.child_berths} + ${v.child_berths} ${CHILD_WORD[src.locale.slice(0, 2)] ?? 'child'}` : s(v?.berths),
    'rental.start_date': date(src.pickupAt, locale, timeZone),
    'rental.end_date': date(src.returnAt, locale, timeZone),
    'rental.pickup_time': hhmm(src.defaults.pickupTime) || time(src.pickupAt, locale, timeZone),
    'rental.return_time': hhmm(src.defaults.returnTime) || time(src.returnAt, locale, timeZone),
    'rental.pickup_place': s(src.defaults.pickupPlace),
    'rental.return_place': s(src.defaults.returnPlace || src.defaults.pickupPlace),
    'rental.days': n === null ? '' : String(n),
    'price.rental': money(sum('rental'), locale),
    'price.fees': money(sum('fee'), locale),
    'price.extras': money(sum('extra'), locale),
    'price.packages': money(sum('package'), locale),
    'price.total': money(src.total ?? linesTotal, locale),
    'terms.version': s(src.terms?.title),
    'terms.effective_date': src.terms ? date(src.terms.publishedAt, locale, timeZone) : '',
    'terms.cancellation': cancellationText(src.cancellation, src.locale, src.currency),
    'sign.place': s(src.defaults.pickupPlace),
    'sign.date': date(src.today, locale, timeZone),
    'staff.name': s(src.staffName),
    [EXTRAS_TABLE]: src.lines.filter((l) => l.kind !== 'rental')
      .map((l) => [l.name, String(l.qty), money(l.amount, locale)].join('\t')).join('\n'),
    [EQUIPMENT_TABLE]: (src.equipment ?? [])
      .map((e) => [
        e.qty > 1 ? `${e.name} × ${e.qty}` : e.name,
        [e.unit, e.serial].filter(Boolean).join(' · ') || NOT_APPLICABLE,
        e.parts.join(', ') || NOT_APPLICABLE,
      ].join('\t')).join('\n'),
  }
  if (typeof v?.has_gps === 'boolean') out['vehicle.gps'] = v.has_gps

  // The company's extras by code: booked → yes with price and quantity; not booked → no and "—".
  const booked = new Map<string, { qty: number; amount: number; name: string }>()
  for (const l of src.lines) {
    if (!l.code) continue
    const b = booked.get(l.code) ?? { qty: 0, amount: 0, name: l.name }
    booked.set(l.code, { qty: b.qty + l.qty, amount: b.amount + l.amount, name: b.name })
  }
  for (const code of new Set([...src.companyCodes, ...booked.keys()])) {
    const b = booked.get(code)
    out[`extra.${code}`] = !!b
    out[`extra.${code}.price`] = b ? money(b.amount, locale) : NOT_APPLICABLE
    out[`extra.${code}.qty`] = b ? String(b.qty) : NOT_APPLICABLE
    out[`extra.${code}.name`] = b ? b.name : NOT_APPLICABLE
    out[`extra.${code}.available`] = src.availableCodes ? src.availableCodes.includes(code) : true
  }
  return out
}

export interface SampleOptions {
  /** Book the sample's package (code "vip") with a device extra (code "starlink"). */
  package?: boolean
  secondDriver?: boolean
  /** Pickup day (handover and signing happen that day); default: two weeks from today. */
  pickup?: Date
  /** The company's own coded charges: when given, the sample books each of them at its price. */
  charges?: { code: string; kind: 'fee' | 'extra' | 'package'; name: string; amount: number }[]
  /** The company's own items without a contract code: booked instead of the generic sample items. */
  items?: { kind: 'fee' | 'extra' | 'package'; name: string; amount: number }[]
}

/** The generic sample items, named in the preview language (English when not listed). */
const SAMPLE_NAMES: Record<'preparation' | 'bike' | 'vip', Record<string, string>> = {
  preparation: { en: 'Preparation fee', sk: 'Poplatok za prípravu vozidla', cs: 'Poplatek za přípravu vozidla', pl: 'Opłata za przygotowanie pojazdu', de: 'Vorbereitungsgebühr' },
  bike: { en: 'Bike rack', sk: 'Nosič bicyklov', cs: 'Nosič kol', pl: 'Bagażnik rowerowy', de: 'Fahrradträger' },
  vip: { en: 'VIP package', sk: 'VIP balík', cs: 'VIP balíček', pl: 'Pakiet VIP', de: 'VIP-Paket' },
}
const sampleName = (k: keyof typeof SAMPLE_NAMES, locale: string) => SAMPLE_NAMES[k][locale] ?? SAMPLE_NAMES[k].en

/** Made-up booking for the template preview: 12 nights, a fee, an extra and (by default) a
 *  package with a device that comes with it. Lines: 1 440 + 50 + 60 (+ 150) = 1 550 (1 700); with
 *  the package the agreed total is 1 710, i.e. it includes a 10 surcharge agreed on top. */
export function sampleContractSource(locale: string, timeZone: string, opts: SampleOptions = {}): ContractSource {
  const withPackage = opts.package ?? true
  const own = opts.charges?.length ? opts.charges : null
  const items = !own && opts.items?.length ? opts.items : null
  const pickup = opts.pickup ?? new Date(Date.now() + 14 * 86_400_000)
  const ret = new Date(pickup.getTime() + 12 * 86_400_000)
  const drivers = [{ full_name: 'Ján Vzorový', licence_number: 'SK123456' }]
  if (opts.secondDriver ?? true) {
    drivers.push({ full_name: 'Jana Vzorová', licence_number: 'SK654321' })
    drivers.push({ full_name: 'Mária Vzorová', licence_number: 'SK777777' }) // a 3rd, so driver3 and {{drivers.all}} show
  }
  const lines: ContractLine[] = [{ kind: 'rental', code: null, name: 'Rental', qty: 12, amount: 1440 }]
  if (own) {
    for (const c of own) lines.push({ kind: c.kind, code: c.code, name: c.name, qty: 1, amount: c.amount })
  } else if (items) {
    for (const c of items) lines.push({ kind: c.kind, code: null, name: c.name, qty: 1, amount: c.amount })
  } else {
    lines.push({ kind: 'fee', code: 'preparation', name: sampleName('preparation', locale), qty: 1, amount: 50 })
    lines.push({ kind: 'extra', code: null, name: sampleName('bike', locale), qty: 1, amount: 60 })
    if (withPackage) {
      lines.push({ kind: 'package', code: 'vip', name: sampleName('vip', locale), qty: 1, amount: 150 })
      lines.push({ kind: 'extra', code: 'starlink', name: 'Starlink', qty: 1, amount: 0 })
    }
  }
  return {
    locale, timeZone,
    company: { name: 'Vzor Camper s.r.o.', address: 'Hlavná 10, 811 01 Bratislava', email: 'info@example.com', registration_id: '87 654 321', vat_id: 'SK2120000000' },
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
    vehicle: { make: 'Fiat', model: 'Ducato', year: 2024, plate: 'PU000XX', vin: 'ZFA25000000000000', max_weight_kg: 3500, seats: 4, berths: 4, has_gps: true },
    defaults: { pickupPlace: 'Lednické Rovne', pickupTime: '12:00', returnTime: '12:00' },
    lines,
    equipment: withPackage && !items ? [{ name: 'Starlink Mini', qty: 1, unit: '#1', serial: 'SN 0000-0001', parts: ['Dish', 'Router', 'Cable'] }] : [],
    total: !own && !items && withPackage ? 1710 : null,
    companyCodes: own ? own.map((c) => c.code) : items ? [] : ['vip', 'starlink', 'preparation', 'projector'],
    terms: { title: '2026-12-04.1', publishedAt: '2026-12-04T12:00:00Z' },
    staffName: 'Peter Vzorový',
    today: pickup,
  }
}
