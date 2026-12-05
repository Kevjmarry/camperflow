import { quote, round2, type I18n, type PricingData } from '@/lib/booking/pricing'
import type { RequestOptionExtra, RequestOptionPackage } from '@/lib/booking/requestOptions'

// Guest portal PR 3 (migration 121): guests ask for extras before pickup. Data from
// get_guest_addon_options(code, token); the estimate uses the shared calculator
// (lib/booking/pricing.ts). Staff approval prices it again with the same calculator.

export interface AddonLine {
  kind: 'package' | 'extension' | 'extra' | 'fee'
  charge_id: string | null
  catalog_extra_id: string | null
  name_i18n: I18n | null
  quantity: number
  included_quantity: number
  amount: number
}

export interface AddonRequest {
  id: string
  status: 'pending' | 'approved' | 'declined' | 'cancelled'
  extras: Record<string, number>
  package_id: string | null
  estimate: number | null
  currency: string | null
  guest_note: string | null
  decline_reason: string | null
  created_at: string
  decided_at: string | null
}

export interface AddonOptions {
  enabled: true
  locked: boolean
  vehicle_id: string
  pickup_date: string
  return_date: string
  adults: number | null
  children: number | null
  package_skip: string[]
  lines: AddonLine[]
  extras: (RequestOptionExtra & { item_type?: string })[]
  packages: Omit<RequestOptionPackage, 'disabled_for'>[]
  rule_names: Record<string, { name: string | null; name_i18n: I18n | null }>
  pricing: PricingData
  request: AddonRequest | null
}

export type AddonOptionsResult = AddonOptions | { enabled: false } | null

export interface AddonSelection { extras: Record<string, number>; packageId: string | null }

/** What is booked now: extras (including what the package covers) and the package. */
export function bookedSelection(o: Pick<AddonOptions, 'lines'>): AddonSelection {
  const extras: Record<string, number> = {}
  for (const l of o.lines) if (l.kind === 'extra' && l.catalog_extra_id) extras[l.catalog_extra_id] = l.quantity + l.included_quantity
  return { extras, packageId: o.lines.find((l) => l.kind === 'package')?.charge_id ?? null }
}

/** Price of the extras, packages and fees for a selection (the rental is left out). When the
 *  rental itself can't be priced (no rate, minimum stay) it counts as 0, like the staff editor. */
export function extrasPrice(o: AddonOptions, s: AddonSelection): number | null {
  const input = {
    vehicleId: o.vehicle_id, pickupDate: o.pickup_date, returnDate: o.return_date,
    extras: s.extras, packageId: s.packageId, adults: o.adults, children: o.adults == null ? null : (o.children ?? 0),
    packageSkip: s.packageId ? o.package_skip : [],
  }
  let q = quote(o.pricing, input)
  if (!q.ok && q.reason !== 'invalid_dates') {
    q = quote({ ...o.pricing, seasons: [], rates: [{ vehicle_id: o.vehicle_id, season_id: null, price: 0, min_nights: 1 }] }, input)
  }
  return q.ok ? round2(q.total - q.rental) : null
}

/** Estimated extra cost of the wanted selection compared with what is booked (never below 0). */
export function addonEstimate(o: AddonOptions, wanted: AddonSelection): number | null {
  const now = extrasPrice(o, bookedSelection(o))
  const next = extrasPrice(o, wanted)
  return now == null || next == null ? null : Math.max(0, round2(next - now))
}

/** Only the additions: extras whose wanted quantity is above what is booked. */
export function additions(booked: Record<string, number>, wanted: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [id, n] of Object.entries(wanted)) if (n > (booked[id] ?? 0)) out[id] = n
  return out
}
