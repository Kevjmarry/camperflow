import type { SupabaseClient } from '@supabase/supabase-js'
import { quote, round2, discountValue, type PricingData, type QuoteInput } from '../booking/pricing'
import { loadPricingData } from '../booking/loadPricing'

// One rule for "what is this booking worth" (finance reports, migration 157), shared with the
// contract: the agreed price staff entered → the price confirmed on the guest's request → the
// rental plus the extras saved on the booking → the total from an import file → today's price
// list. Never the guest's own estimate (a caller can send any number there).

/** Window event: something on the booking page changed its total (e.g. sites with a one-way fee); price cards reload. */
export const BOOKING_TOTAL_CHANGED = 'cf-booking-total'

export type TotalSource = 'agreed' | 'confirmed' | 'lines' | 'imported' | 'calculated' | 'none'

export interface TotalParts {
  agreedPrice?: unknown       // bookings.agreed_price
  confirmedPrice?: unknown    // staff_metadata.booking_request.final_price
  savedLinesTotal?: number | null // sum of booking_extras.amount; null = no saved lines
  rental?: number | null      // the calculator's rental line
  calculated?: number | null  // the calculator's total (request extras and package included)
  importedTotal?: unknown     // total from an import file; used only when above 0
  /** Manual booking discount (migration 174): off the rental, only where the total is worked out here (lines / calculated). */
  manualDiscount?: { type: unknown; value: unknown } | null
  /** One-way fee (194/195): added where the total is worked out here (lines / calculated); an agreed
   *  price is the full amount, and a confirmed request already includes it. */
  oneWayFee?: unknown
  /** [238] The request's own discount (code, returning guest; the calculator's discount line, as a
   *  positive amount): off the rental in the lines total too, as it is in a confirmed or calculated one. */
  requestDiscount?: number | null
}

/** Money the manual booking discount takes off this rental (0 when none or not valid). */
export function manualDiscountAmount(d: TotalParts['manualDiscount'], rental: number | null | undefined): number {
  if (!d || rental == null || !(rental > 0)) return 0
  const v = Number(d.value)
  if (!(v > 0) || (d.type !== 'percent' && d.type !== 'amount')) return 0
  return discountValue(d.type, v, rental)
}

const money = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? round2(n) : null
}

// Bookingmood exports store money in cents (total 133000 = €1,330.00). The raw import row is kept
// as it came (source_metadata.raw); the cents are turned into the currency here, where it is read.
const CENTS_SOURCES = ['bookingmood_csv', 'bookingmood_json']

/** The import file's total in the booking currency; null when there is none. */
export function importedTotalOf(sourceType: unknown, raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n)) return null
  return typeof sourceType === 'string' && CENTS_SOURCES.includes(sourceType) ? Math.round(n) / 100 : n
}

/** `discount` is set (above 0) only when the manual booking discount (174) counted in the amount. */
export function bookingTotal(p: TotalParts): { amount: number | null; source: TotalSource; discount?: number } {
  const agreed = money(p.agreedPrice)
  if (agreed != null) return { amount: agreed, source: 'agreed' }
  const confirmed = money(p.confirmedPrice)
  if (confirmed != null) return { amount: confirmed, source: 'confirmed' }
  const rental = money(p.rental)
  // The manual discount (174) counts only here, where the rental is known.
  const discount = manualDiscountAmount(p.manualDiscount, rental)
  const d = discount > 0 ? { discount } : {}
  const oneWay = money(p.oneWayFee) ?? 0
  const reqDiscount = Math.max(0, Math.min(money(p.requestDiscount) ?? 0, Math.max(0, (rental ?? 0) - discount)))
  if (p.savedLinesTotal != null && rental != null) return { amount: round2(rental + p.savedLinesTotal - discount - reqDiscount + oneWay), source: 'lines', ...d }
  const imported = money(p.importedTotal)
  if (imported != null && imported > 0) return { amount: imported, source: 'imported' }
  const calculated = money(p.calculated)
  if (calculated != null) return { amount: round2(Math.max(0, calculated - discount) + oneWay), source: 'calculated', ...d }
  return { amount: null, source: 'none' }
}

/** The widget request's own answers that change its price (guests, package parts left out, its
 *  saved discount). Read with REQUEST_QUOTE_COLUMNS; the contract and loadEarnings both pass them to
 *  quote(), so per-person extras and the request's discount come out the same everywhere. */
export const REQUEST_QUOTE_COLUMNS = 'adults, children, package_skip, discount_id, discount_name, discount_percent, discount_amount'

export type RequestQuoteRow = {
  adults?: number | null; children?: number | null; package_skip?: string[] | null
  discount_id?: string | null; discount_name?: string | null; discount_percent?: unknown; discount_amount?: unknown
} | null | undefined

export function requestQuoteInput(r: RequestQuoteRow): Pick<QuoteInput, 'adults' | 'children' | 'packageSkip' | 'discountPercent' | 'discountAmount'> {
  if (!r) return {}
  return {
    adults: r.adults ?? null,
    children: r.children ?? null,
    packageSkip: r.package_skip ?? [],
    discountPercent: r.discount_percent != null ? Number(r.discount_percent) : null,
    // A fixed-amount company discount (172) keeps its amount; a % one is in discount_percent (as on the Requests card).
    discountAmount: r.discount_id && r.discount_percent == null && r.discount_amount != null ? Number(r.discount_amount) : null,
  }
}

/** Statuses that count as earnings: confirmed, on the road, completed (not draft, not cancelled). */
export const EARNING_STATUSES = ['confirmed', 'on_rent', 'completed'] as const

export interface EarningRow {
  id: string
  bookingNumber: string
  /** Booking status (draft, confirmed, on_rent, completed, cancelled…). */
  status?: string
  vehicleId: string | null
  pickupDate: string   // YYYY-MM-DD in the company time zone
  returnDate: string
  nights: number
  amount: number | null
  source: TotalSource
  /** What the booking would be worth without an agreed price (shown next to the agreed price field). */
  withoutAgreed: { amount: number | null; source: TotalSource; discount?: number }
  /** Manual booking discount as saved (migration 174); counted only in lines / calculated totals. */
  manualDiscount?: { type: 'percent' | 'amount'; value: number; note: string | null } | null
  earned: boolean      // trip ended before the company's "now" (demo clock aware)
  /** The widget request the booking was confirmed from (source, 158; confirmation time). */
  request: { id: string; attribution: Record<string, string> | null; decidedAt: string | null; createdAt: string } | null
}

export interface Earnings {
  currency: string
  rows: EarningRow[]
  vehicles: { id: string; name: string }[]
  today: string        // company date, YYYY-MM-DD
  timeZone: string     // company time zone (IANA)
  now: string          // company "now" (demo clock aware), ISO
}

type BookingRow = {
  id: string; booking_number: string | null; status?: string | null; vehicle_id: string | null; pickup_at: string | null; return_at: string | null
  agreed_price: unknown; import_total: unknown; source_type?: string | null; request: Record<string, unknown> | null
  discount_type?: string | null; discount_value?: unknown; discount_note?: string | null
  one_way_fee?: unknown
}

const validTz = (tz: unknown) => {
  const z = typeof tz === 'string' && tz ? tz : 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone: z }); return z } catch { return 'UTC' }
}

/**
 * Bookings picked up in [fromDate, toDate) with their worth, under the staff user's RLS and
 * scoped to the company. Dates are company-local YYYY-MM-DD. With `only` (one id or a list), just
 * those bookings, any status and date: the booking page's agreed price card, the conversions export.
 */
export async function loadEarnings(supabase: SupabaseClient, companyId: string, fromDate: string, toDate: string, only?: string | string[]): Promise<Earnings> {
  const bookingIds = only === undefined ? null : (Array.isArray(only) ? only : [only]).slice(0, 1000)
  const [{ data: settings }, pricing, { data: vehicles }] = await Promise.all([
    supabase.from('company_settings').select('company_timezone, demo_frozen_date, booking_currency').eq('id', companyId).maybeSingle(),
    loadPricingData(supabase, companyId),
    supabase.from('vehicles').select('id, name').eq('company_id', companyId).order('name'),
  ])
  const timeZone = validTz(settings?.company_timezone)
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone })
  const now = settings?.demo_frozen_date ? new Date(settings.demo_frozen_date as string) : new Date()

  // A day of slack each side for time zones; rows are then cut on the company-local pickup date.
  // Only for a period: with `only`, the dates are empty and not used.
  const slack = (d: string, days: number) => new Date(Date.parse(`${d}T00:00:00Z`) + days * 86_400_000).toISOString()
  let query = supabase.from('bookings')
    .select('id, booking_number, status, vehicle_id, pickup_at, return_at, agreed_price, discount_type, discount_value, discount_note, one_way_fee, source_type, import_total:source_metadata->raw->>total, request:staff_metadata->booking_request')
    .eq('company_id', companyId)
  query = bookingIds
    ? query.in('id', bookingIds.length ? bookingIds : ['00000000-0000-0000-0000-000000000000'])
    : query.in('status', EARNING_STATUSES as unknown as string[]).gte('pickup_at', slack(fromDate, -1)).lt('pickup_at', slack(toDate, 1)).order('pickup_at')
  const { data: raw } = await query
  const bookings = ((raw ?? []) as unknown as BookingRow[])
    .filter((b) => b.pickup_at && b.return_at && (bookingIds || (day(b.pickup_at) >= fromDate && day(b.pickup_at) < toDate)))

  // Saved extras lines (migration 114), summed per booking.
  const linesTotal = new Map<string, number>()
  for (let i = 0; i < bookings.length; i += 100) {
    const ids = bookings.slice(i, i + 100).map((b) => b.id)
    const { data } = await supabase.from('booking_extras').select('booking_id, amount').eq('company_id', companyId).in('booking_id', ids)
    for (const l of (data ?? []) as { booking_id: string; amount: unknown }[]) {
      linesTotal.set(l.booking_id, round2((linesTotal.get(l.booking_id) ?? 0) + Number(l.amount ?? 0)))
    }
  }

  // The widget requests these bookings were confirmed from: source (158) and confirmation time.
  const requests = new Map<string, NonNullable<EarningRow['request']>>()
  const guests = new Map<string, RequestQuoteRow>()
  const requestIds = Array.from(new Set(bookings.map((b) => b.request?.request_id).filter((x): x is string => typeof x === 'string')))
  for (let i = 0; i < requestIds.length; i += 100) {
    const { data } = await supabase.from('booking_requests').select(`id, attribution, decided_at, created_at, ${REQUEST_QUOTE_COLUMNS}`)
      .eq('company_id', companyId).in('id', requestIds.slice(i, i + 100))
    for (const r of (data ?? []) as unknown as ({ id: string; attribution: Record<string, string> | null; decided_at: string | null; created_at: string } & NonNullable<RequestQuoteRow>)[]) {
      requests.set(r.id, { id: r.id, attribution: r.attribution ?? null, decidedAt: r.decided_at, createdAt: r.created_at })
      guests.set(r.id, r)
    }
  }

  const rows: EarningRow[] = bookings.map((b) => {
    const pickupDate = day(b.pickup_at!)
    const returnDate = day(b.return_at!)
    const req = b.request ?? null
    const saved = linesTotal.has(b.id) ? linesTotal.get(b.id)! : null
    let rental: number | null = null
    let calculated: number | null = null
    let reqDiscount: number | null = null
    if (pricing && b.vehicle_id) {
      const q = quote(pricing as PricingData, {
        vehicleId: b.vehicle_id, pickupDate, returnDate,
        extras: saved != null ? {} : ((req?.extras ?? {}) as Record<string, number>),
        packageId: saved != null ? null : ((req?.package_id as string | null) ?? null),
        ...requestQuoteInput(typeof req?.request_id === 'string' ? guests.get(req.request_id) : null),
      })
      if (q.ok) {
        rental = q.lines.find((l) => l.kind === 'rental')?.amount ?? null
        calculated = q.total
        reqDiscount = -(q.lines.filter((l) => l.kind === 'discount').reduce((a, l) => a + l.amount, 0))
      }
    }
    const manual = (b.discount_type === 'percent' || b.discount_type === 'amount') && Number(b.discount_value) > 0
      ? { type: b.discount_type as 'percent' | 'amount', value: Number(b.discount_value), note: b.discount_note ?? null } : null
    const parts: TotalParts = { confirmedPrice: req?.final_price, savedLinesTotal: saved, rental, calculated, importedTotal: importedTotalOf(b.source_type, b.import_total), manualDiscount: manual, oneWayFee: b.one_way_fee, requestDiscount: reqDiscount }
    const t = bookingTotal({ ...parts, agreedPrice: b.agreed_price })
    const nights = Math.max(0, Math.round((Date.parse(`${returnDate}T00:00:00Z`) - Date.parse(`${pickupDate}T00:00:00Z`)) / 86_400_000))
    return {
      id: b.id, bookingNumber: b.booking_number ?? '', status: b.status ?? undefined, vehicleId: b.vehicle_id, pickupDate, returnDate, nights,
      amount: t.amount, source: t.source, withoutAgreed: bookingTotal(parts), manualDiscount: manual, earned: new Date(b.return_at!).getTime() <= now.getTime(),
      request: typeof req?.request_id === 'string' ? requests.get(req.request_id) ?? null : null,
    }
  })

  return {
    currency: pricing?.currency ?? (settings?.booking_currency as string | undefined) ?? 'EUR',
    rows,
    vehicles: ((vehicles ?? []) as { id: string; name: string }[]),
    today: day(now.toISOString()),
    timeZone,
    now: now.toISOString(),
  }
}
