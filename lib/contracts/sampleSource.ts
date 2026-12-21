import type { SupabaseClient } from '@supabase/supabase-js'
import { sampleContractSource, type ContractSource } from './fields'
import { hasPrice, quote, type PricingData } from '@/lib/booking/pricing'
import { loadPricingData } from '@/lib/booking/loadPricing'

const SAMPLE_NIGHTS = 12
const DAY = 86_400_000
type Kind = 'fee' | 'extra' | 'package'
type ChargeRow = { kind: string; name_i18n: Record<string, string> | null; catalog_extra_id: string | null; calc: string; amount: number | string }

/** Price of one item in the 12-night sample (percent items are left out by the caller). */
export function sampleAmount(calc: string, amount: number): number {
  if (calc === 'free') return 0
  if (calc === 'per_unit') return amount * SAMPLE_NIGHTS
  if (calc === 'per_week') return amount * Math.ceil(SAMPLE_NIGHTS / 7)
  return amount
}

/** The company's own items for the sample when none has a contract code: its first fee, first
 *  extra and first package (price-list order), named in the preview language. Extras whose catalog
 *  item is switched off (`inactive`) are skipped, as the widget hides them. */
export function sampleItems(charges: ChargeRow[], extraNames: Map<string, Record<string, string> | null>, locale: string, inactive: Set<string> = new Set()) {
  const name = (c: ChargeRow) => {
    const pickName = (n: Record<string, string> | null | undefined) => (n ? n[locale] || n.en || Object.values(n).find(Boolean) || '' : '')
    return pickName(c.name_i18n) || pickName(c.catalog_extra_id ? extraNames.get(c.catalog_extra_id) : null)
  }
  const out: { kind: Kind; name: string; amount: number }[] = []
  for (const kind of ['fee', 'extra', 'package'] as const) {
    const c = charges.find((r) => r.kind === kind && r.calc !== 'percent' && !(r.catalog_extra_id && inactive.has(r.catalog_extra_id)) && name(r))
    if (c) out.push({ kind, name: name(c), amount: sampleAmount(c.calc, Number(c.amount)) })
  }
  return out
}

/** First pickup day, from `from` on, when some van has a price on every night of the sample stay
 *  and no closed or blocked period; null if none within a year. */
export function firstOpenPickup(data: PricingData, vehicleIds: string[], blocks: { vehicle_id: string; start_at: string; end_at: string }[], from: Date): Date | null {
  const start = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())
  for (let d = 0; d < 366; d++) {
    const t = start + d * DAY
    if (openVanOn(data, vehicleIds, blocks, new Date(t))) return new Date(t + 10 * 3_600_000)
  }
  return null
}

/** The first van with a price on every night of the sample stay from this day and no closed or
 *  blocked period in it, or null. */
export function openVanOn(data: PricingData, vehicleIds: string[], blocks: { vehicle_id: string; start_at: string; end_at: string }[], day: Date): string | null {
  const t = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate())
  const days = Array.from({ length: SAMPLE_NIGHTS }, (_, i) => new Date(t + i * DAY).toISOString().slice(0, 10))
  return vehicleIds.find((v) => days.every((x) => hasPrice(data, v, x))
    && !blocks.some((b) => b.vehicle_id === v && Date.parse(b.start_at) < t + (SAMPLE_NIGHTS + 1) * DAY && Date.parse(b.end_at) > t)) ?? null
}

/** The rental line of the sample stay at the company's own prices for this van, or null. */
/** A vehicles row as the contract prints it (as the booking contract does). */
export function vehicleFromRow(v: Record<string, unknown>): ContractSource['vehicle'] {
  return {
    name: (v.name as string) ?? null,
    make: (v.make as string) ?? null,
    model: (v.model as string) ?? null,
    year: (v.year as number) ?? null,
    plate: ((v.registration ?? v.plate) as string) ?? null,
    vin: (v.vin as string) ?? null,
    max_weight_kg: (v.max_weight_kg as number) ?? null,
    seats: (v.seats as number) ?? null,
    berths: (v.berths as number) ?? null,
    child_berths: (v.child_berths as number) ?? null,
    has_gps: typeof v.has_gps === 'boolean' ? v.has_gps : null,
  }
}

export function sampleRental(data: PricingData, vehicleId: string, pickup: Date): { qty: number; amount: number } | null {
  const from = pickup.toISOString().slice(0, 10)
  const to = new Date(Date.parse(from) + SAMPLE_NIGHTS * DAY).toISOString().slice(0, 10)
  const q = quote(data, { vehicleId, pickupDate: from, returnDate: to })
  const r = q.ok ? q.lines.find((l) => l.kind === 'rental') : undefined
  return r ? { qty: q.ok ? q.units : SAMPLE_NIGHTS, amount: r.amount } : null
}

// A made-up booking for previewing a contract template, filled with the company's own contract
// defaults (pickup place and times) and extra codes, so {{extra.CODE…}} show filled in.
// Used by the template preview and the lawyer review pack. Reads with the caller's session,
// scoped by company id.
export async function companySampleSource(supabase: SupabaseClient, companyId: string, locale: string): Promise<ContractSource> {
  const { data: settings } = await supabase
    .from('company_settings')
    .select('company_timezone, contract_pickup_place, pickup_time, dropoff_time, booking_price_unit')
    .eq('id', companyId)
    .maybeSingle()
  let timeZone = settings?.company_timezone || 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone }) } catch { timeZone = 'UTC' }

  const { data: charges } = await supabase
    .from('booking_charges').select('contract_code, kind, name_i18n, catalog_extra_id, calc, amount')
    .eq('company_id', companyId).not('contract_code', 'is', null)
  const own = (charges ?? []).map((c) => ({
    code: c.contract_code as string,
    kind: c.kind as 'fee' | 'extra' | 'package',
    name: (c.name_i18n as Record<string, string> | null)?.[locale] || (c.name_i18n as Record<string, string> | null)?.en || c.catalog_extra_id || c.contract_code,
    amount: c.calc === 'percent' ? 0 : Number(c.amount) * (c.calc === 'per_unit' ? 12 : 1),
  }))
  // No coded charges: the company's own fee, extra and package; the pickup is the first day,
  // two weeks out or later, that a van is open for the whole sample stay.
  let items: ReturnType<typeof sampleItems> = []
  if (!own.length) {
    const [all, extras] = await Promise.all([
      supabase.from('booking_charges').select('kind, name_i18n, catalog_extra_id, calc, amount')
        .eq('company_id', companyId).eq('active', true).order('sort_order'),
      supabase.from('extras').select('id, name_i18n, active').eq('company_id', companyId),
    ])
    items = sampleItems((all.data ?? []) as ChargeRow[],
      new Map((extras.data ?? []).map((e) => [e.id as string, e.name_i18n as Record<string, string> | null])), locale,
      new Set((extras.data ?? []).filter((e) => e.active === false).map((e) => e.id as string)))
  }
  let pickup: Date | undefined
  let rental: { qty: number; amount: number } | null = null
  let pricedVan: ContractSource['vehicle'] = null
  const [pricing, vans, blocks] = await Promise.all([
    loadPricingData(supabase, companyId),
    supabase.from('vehicles').select('id').eq('company_id', companyId).eq('lifecycle_status', 'active'),
    supabase.from('vehicle_blocks').select('vehicle_id, start_at, end_at').eq('company_id', companyId).gt('end_at', new Date().toISOString()),
  ])
  if (pricing && pricing.rates.length && vans.data?.length) {
    pickup = firstOpenPickup(pricing, vans.data.map((v) => v.id as string),
      (blocks.data ?? []) as { vehicle_id: string; start_at: string; end_at: string }[], new Date(Date.now() + 14 * DAY)) ?? undefined
    // The rental at the company's own prices, for a van that is open on those dates.
    const van = pickup ? openVanOn(pricing, vans.data.map((v) => v.id as string),
      (blocks.data ?? []) as { vehicle_id: string; start_at: string; end_at: string }[], pickup) : null
    if (van && pickup) {
      rental = sampleRental(pricing, van, pickup)
      // Show the van that was priced, so the vehicle and the rental price match.
      const { data: row } = await supabase.from('vehicles').select('*').eq('id', van).eq('company_id', companyId).maybeSingle()
      pricedVan = row ? vehicleFromRow(row as Record<string, unknown>) : null
    }
  }
  const src = sampleContractSource(locale, timeZone, { charges: own, items, pickup })
  if (pricedVan) src.vehicle = pricedVan
  if (rental) {
    src.lines = src.lines.map((l) => (l.kind === 'rental' ? { ...l, qty: rental!.qty, amount: rental!.amount } : l))
    src.total = null // the lines add up
  }
  // The preview shows the company's own details (Company page) where it has them.
  const { data: company } = await supabase
    .from('companies').select('name, address, email, registration_id, vat_id').eq('id', companyId).maybeSingle()
  if (company) {
    const keep = (v: string | null | undefined, fallback: string | null | undefined) => (v && v.trim() ? v : fallback ?? null)
    src.company = {
      name: keep(company.name, src.company?.name), address: keep(company.address, src.company?.address),
      email: keep(company.email, src.company?.email), registration_id: keep(company.registration_id, src.company?.registration_id),
      vat_id: keep(company.vat_id, src.company?.vat_id),
    }
  }
  if (settings?.contract_pickup_place) src.defaults.pickupPlace = settings.contract_pickup_place
  src.priceUnit = settings?.booking_price_unit === 'day' ? 'day' : 'night'
  // A real contract prints the booking's own times; the sample uses the company's default times.
  if (settings?.pickup_time) src.defaults.pickupTime = settings.pickup_time
  if (settings?.dropoff_time) src.defaults.returnTime = settings.dropoff_time
  return src
}
