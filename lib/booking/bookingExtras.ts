import type { SupabaseClient } from '@supabase/supabase-js'
import { quote, round2, type I18n, type PricingData, type Quote } from '@/lib/booking/pricing'
import { loadPricingData } from '@/lib/booking/loadPricing'

// Extras phase 3 (migration 114): a booking's priced lines (package, package extensions, extras,
// fees), saved as a snapshot. Prices come from the shared calculator (lib/booking/pricing.ts) at
// the moment a line is added or its inputs change; lines whose inputs stay the same keep their
// saved price, so later price-list changes never alter a booking. Runs under the staff member's
// session (RLS); every query is scoped to the company.

export type LineKind = 'package' | 'extension' | 'extra' | 'fee'

export interface BookingExtraLine {
  kind: LineKind
  charge_id: string | null
  catalog_extra_id: string | null
  name_i18n: I18n | null
  quantity: number
  included_quantity: number
  extra_units: number | null
  persons: number | null
  calc: string | null
  unit_amount: number | null
  vat_rate: number | null
  calculated_amount: number
  sort_order: number
  stay_units?: number | null // 237: nights/days the line was priced for (NULL = saved before 237)
}

export interface SavedLine extends BookingExtraLine {
  id: string
  override_amount: number | null
  override_reason: string | null
  override_at: string | null
  amount: number
}

export interface Selection {
  vehicleId: string
  pickupDate: string
  returnDate: string
  extras: Record<string, number>   // catalogue id → wanted quantity (including what a package covers)
  packageId: string | null
  adults: number | null
  children: number | null
  packageSkip: string[]
}

/** The quote for a selection. If the rental itself can't be priced (no rate, minimum stay), the
 *  extras are still priced: the rental counts as 0 (only %-of-rental fees depend on it). */
export function selectionQuote(pricing: PricingData, s: Selection): Extract<Quote, { ok: true }> | null {
  const input = { ...s }
  const q = quote(pricing, input)
  if (q.ok) return q
  if (q.reason === 'invalid_dates') return null
  const relaxed: PricingData = {
    ...pricing,
    seasons: [],
    rates: [{ vehicle_id: s.vehicleId, season_id: null, price: 0, min_nights: 1 }],
  }
  const r = quote(relaxed, input)
  return r.ok ? r : null
}

/** Turns a quote into booking lines (the rental itself is not a line: it is the booking price). */
export function linesFromQuote(q: Extract<Quote, { ok: true }>, pricing: PricingData, catalogNames: Record<string, I18n | null>, s: Selection): BookingExtraLine[] {
  const persons = Math.max(1, (s.adults ?? 0) + (s.children ?? 0))
  const out: BookingExtraLine[] = []
  q.lines.forEach((l, i) => {
    if (l.kind === 'rental' || l.kind === 'discount' || l.kind === 'one_way') return // the returning-guest discount lowers the booking price, not an extra; the one-way fee (194) is kept on the booking
    const charge = l.chargeId ? pricing.charges.find((c) => c.id === l.chargeId) : undefined
    const item = l.kind === 'extension' ? pricing.package_items.find((p) => p.package_id === l.chargeId && p.catalog_extra_id === l.catalogExtraId) : undefined
    const perPerson = l.kind === 'extension' ? !!item?.per_person : !!charge?.per_person
    out.push({
      kind: l.kind,
      charge_id: l.chargeId ?? null,
      catalog_extra_id: l.catalogExtraId ?? null,
      name_i18n: l.kind === 'extra' || l.kind === 'extension' ? (catalogNames[l.catalogExtraId ?? ''] ?? null) : (charge?.name_i18n ?? l.name ?? null),
      quantity: l.quantity,
      included_quantity: l.included ?? 0,
      extra_units: l.extraUnits ?? null,
      persons: perPerson ? persons : null,
      calc: l.kind === 'extension' ? 'per_unit' : (charge?.calc ?? null),
      unit_amount: l.kind === 'extension' ? (item?.extension_amount ?? null) : (charge ? Number(charge.amount) : null),
      vat_rate: charge?.vat_rate ?? null,
      calculated_amount: round2(l.amount),
      stay_units: q.units,
      sort_order: i,
    })
  })
  return out
}

export const lineKey = (l: Pick<BookingExtraLine, 'kind' | 'charge_id' | 'catalog_extra_id'>) =>
  `${l.kind}|${l.charge_id ?? ''}|${l.catalog_extra_id ?? ''}`

/** Same inputs = keep the saved price. Inputs: quantity, what the package covers, extension
 *  nights/days and passengers counted. */
const sameInputs = (a: BookingExtraLine, b: BookingExtraLine) =>
  a.quantity === b.quantity && a.included_quantity === b.included_quantity &&
  (a.extra_units ?? null) === (b.extra_units ?? null) && (a.persons ?? null) === (b.persons ?? null) &&
  // 237: a longer or shorter stay re-prices per-night / per-day / %-of-rental lines (lines saved
  // before 237 have no stay length and keep their price until then).
  (a.stay_units == null || b.stay_units == null || a.stay_units === b.stay_units)

export function diffLines(existing: SavedLine[], next: BookingExtraLine[]) {
  const byKey = new Map(existing.map((l) => [lineKey(l), l]))
  const insert: BookingExtraLine[] = []
  const update: { id: string; patch: Partial<BookingExtraLine> }[] = []
  const seen = new Set<string>()
  for (const n of next) {
    const key = lineKey(n)
    seen.add(key)
    const old = byKey.get(key)
    if (!old) { insert.push(n); continue }
    if (!sameInputs(old, n)) {
      update.push({ id: old.id, patch: {
        quantity: n.quantity, included_quantity: n.included_quantity, extra_units: n.extra_units, persons: n.persons,
        calc: n.calc, unit_amount: n.unit_amount, vat_rate: n.vat_rate, calculated_amount: n.calculated_amount, sort_order: n.sort_order,
        stay_units: n.stay_units ?? null,
      } })
    }
  }
  const remove = existing.filter((l) => !seen.has(lineKey(l))).map((l) => l.id)
  return { insert, update, remove }
}

/** The selection a booking's saved lines represent (for editing). */
export function selectionFromLines(lines: SavedLine[]): Pick<Selection, 'extras' | 'packageId'> {
  const extras: Record<string, number> = {}
  for (const l of lines) if (l.kind === 'extra' && l.catalog_extra_id) extras[l.catalog_extra_id] = l.quantity + l.included_quantity
  return { extras, packageId: lines.find((l) => l.kind === 'package')?.charge_id ?? null }
}

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))

export async function loadLines(supabase: SupabaseClient, companyId: string, bookingId: string): Promise<SavedLine[]> {
  const { data } = await supabase.from('booking_extras')
    .select('id, kind, charge_id, catalog_extra_id, name_i18n, quantity, included_quantity, extra_units, persons, calc, unit_amount, vat_rate, calculated_amount, override_amount, override_reason, override_at, amount, sort_order, stay_units')
    .eq('booking_id', bookingId).eq('company_id', companyId).order('sort_order').order('created_at')
  return ((data ?? []) as Record<string, unknown>[]).map((r) => ({
    ...(r as unknown as SavedLine),
    unit_amount: num(r.unit_amount), vat_rate: num(r.vat_rate), calculated_amount: Number(r.calculated_amount),
    override_amount: num(r.override_amount), amount: Number(r.amount),
  }))
}

/** Why an extra's equipment couldn't be reserved (migration 116). */
export interface Unavailable { extra_id: string; reason: 'no_stock' | 'reserved_for_packages' | 'window' }

export type ApplyResult =
  | { ok: true }
  | { ok: false; error: 'not_found' | 'no_vehicle' | 'invalid_dates' | 'no_prices' | 'too_many_guests' | 'invalid_input' | 'save_failed' | 'not_allowed' | 'reason_required' }
  | { ok: false; error: 'equipment_unavailable'; unavailable: Unavailable[] }

/** Prices a selection and saves the differences against the booking's current lines. */
export async function applySelection(
  supabase: SupabaseClient, companyId: string, bookingId: string,
  input: Omit<Selection, 'vehicleId' | 'pickupDate' | 'returnDate'> & { overrideReason?: string | null },
): Promise<ApplyResult> {
  const adults = input.adults == null ? null : Math.floor(input.adults)
  const children = input.children == null ? null : Math.floor(input.children)
  if ((adults != null && !(adults >= 1 && adults <= 99)) || (children != null && !(children >= 0 && children <= 99)) || (children != null && adults == null)) {
    return { ok: false, error: 'invalid_input' }
  }
  const extras: Record<string, number> = {}
  for (const [k, v] of Object.entries(input.extras ?? {})) {
    const n = Math.floor(Number(v))
    if (typeof k !== 'string' || k.length > 100 || !Number.isFinite(n) || n < 0 || n > 999) return { ok: false, error: 'invalid_input' }
    if (n > 0) extras[k] = n
  }
  const packageSkip = (input.packageSkip ?? []).filter((x) => typeof x === 'string' && x.length <= 100).slice(0, 30)

  const { data: booking } = await supabase.from('bookings').select('id, vehicle_id, pickup_at, return_at')
    .eq('id', bookingId).eq('company_id', companyId).maybeSingle()
  if (!booking) return { ok: false, error: 'not_found' }
  if (!booking.vehicle_id || !booking.pickup_at || !booking.return_at) return { ok: false, error: 'no_vehicle' }

  const [{ data: settings }, { data: vehicle }, pricing, { data: catalog }] = await Promise.all([
    supabase.from('company_settings').select('company_timezone').eq('id', companyId).maybeSingle(),
    supabase.from('vehicles').select('seats').eq('id', booking.vehicle_id).eq('company_id', companyId).maybeSingle(),
    loadPricingData(supabase, companyId),
    supabase.from('extras').select('id, name, name_i18n').eq('company_id', companyId),
  ])
  if (!pricing) return { ok: false, error: 'no_prices' }
  if (adults != null && vehicle?.seats != null && adults + (children ?? 0) > vehicle.seats) return { ok: false, error: 'too_many_guests' }
  if (input.packageId && !pricing.charges.some((c) => c.id === input.packageId && c.kind === 'package')) return { ok: false, error: 'invalid_input' }

  let tz = (settings?.company_timezone as string) || 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone: tz }) } catch { tz = 'UTC' }
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz })
  const sel: Selection = {
    vehicleId: booking.vehicle_id, pickupDate: day(booking.pickup_at), returnDate: day(booking.return_at),
    extras, packageId: input.packageId ?? null, adults, children: adults == null ? null : (children ?? 0),
    packageSkip: input.packageId ? packageSkip : [],
  }
  const q = selectionQuote(pricing, sel)
  if (!q) return { ok: false, error: 'invalid_dates' }
  const names: Record<string, I18n | null> = {}
  for (const x of catalog ?? []) {
    const n = (x.name_i18n ?? {}) as I18n
    names[x.id as string] = Object.keys(n).length ? n : (x.name ? { en: x.name as string } : null)
  }
  const next = linesFromQuote(q, pricing, names, sel)

  // Equipment first (migration 116): if any of it isn't free, nothing is saved. Managers or staff
  // with the price permission may override the package quota and counted stock with a reason.
  const eq = await supabase.rpc('reserve_booking_equipment', {
    p_booking_id: bookingId, p_extras: sel.extras, p_package_id: sel.packageId, p_package_skip: sel.packageSkip,
    p_adults: sel.adults, p_children: sel.children, p_override_reason: input.overrideReason?.trim() || null,
  })
  if (eq.error) return { ok: false, error: 'save_failed' }
  const er = eq.data as { ok: boolean; error?: string; unavailable?: Unavailable[] }
  if (!er.ok) {
    if (er.error === 'not_allowed' || er.error === 'reason_required' || er.error === 'invalid_input' || er.error === 'not_found') return { ok: false, error: er.error }
    if (er.error === 'invalid_dates') return { ok: false, error: 'invalid_dates' }
    return { ok: false, error: 'equipment_unavailable', unavailable: er.unavailable ?? [] }
  }

  const upd = await supabase.from('bookings')
    .update({ adults: sel.adults, children: sel.children, package_skip: sel.packageSkip })
    .eq('id', bookingId).eq('company_id', companyId)
  if (upd.error) return { ok: false, error: 'save_failed' }

  const existing = await loadLines(supabase, companyId, bookingId)
  const { insert, update, remove } = diffLines(existing, next)
  if (remove.length) {
    const r = await supabase.from('booking_extras').delete().eq('company_id', companyId).in('id', remove)
    if (r.error) return { ok: false, error: 'save_failed' }
  }
  for (const u of update) {
    const r = await supabase.from('booking_extras').update(u.patch).eq('id', u.id).eq('company_id', companyId)
    if (r.error) return { ok: false, error: 'save_failed' }
  }
  if (insert.length) {
    const r = await supabase.from('booking_extras').insert(insert.map((l) => ({ ...l, company_id: companyId, booking_id: bookingId })))
    if (r.error) return { ok: false, error: 'save_failed' }
  }
  return { ok: true }
}

/** 237 / 238: the booking's current selection priced and reserved again for the booking as it is
 *  now (after a date / van change, an un-cancel or an import). Company-scoped. A booking with no
 *  lines has nothing to re-price. */
export async function repriceBooking(supabase: SupabaseClient, companyId: string, bookingId: string): Promise<ApplyResult> {
  const lines = await loadLines(supabase, companyId, bookingId)
  if (lines.length === 0) return { ok: true }
  const { data: bk } = await supabase.from('bookings').select('adults, children, package_skip')
    .eq('id', bookingId).eq('company_id', companyId).maybeSingle()
  const current = selectionFromLines(lines)
  return applySelection(supabase, companyId, bookingId, {
    adults: (bk?.adults as number | null) ?? null, children: (bk?.children as number | null) ?? null,
    packageId: current.packageId, extras: current.extras,
    packageSkip: Array.isArray(bk?.package_skip) ? (bk!.package_skip as unknown[]).filter((x): x is string => typeof x === 'string') : [],
    overrideReason: null,
  })
}
