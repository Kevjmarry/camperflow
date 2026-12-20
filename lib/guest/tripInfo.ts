import type { CancellationTier } from '@/lib/booking/cancellation'

// Guest portal PR 2 (migration 120): trip info from get_guest_trip_info(code, token).
// access 'owner' = the main guest link; 'group' = the read-only co-driver link (no arrival
// details, no contact details, can't make links).

export type Transport = 'car' | 'taxi' | 'train' | 'plane' | 'other'
export const TRANSPORTS: Transport[] = ['car', 'taxi', 'train', 'plane', 'other']

export interface ArrivalDetails {
  arrival_time: string | null
  transport: Transport | null
  transport_ref: string | null
  needs_parking: boolean
  note: string | null
  updated_at?: string
}

export interface TripInfo {
  access: 'owner' | 'group'
  mileage: {
    km_per_day: number | null
    extra_km_price: number | null
    currency: string
    days: number | null
    handover_km: number | null
    /** Migration 192: the booking's own allowance (seasons, van rows, unlimited-km extra). */
    included_km?: number | null
    unlimited?: boolean | null
  }
  /** Migration 193/199: the company's cancellation scale ([{ days, percent } | { days, amount }]). */
  cancellation?: CancellationTier[] | null
  /** Migration 194: the booking's pickup and return sites (null when the booking has none). */
  locations?: {
    pickup: { name: string; address: string | null; map_link: string | null } | null
    return: { name: string; address: string | null; map_link: string | null } | null
    one_way_fee: number | null
  } | null
  arrival_enabled: boolean
  arrival: ArrivalDetails | null
  arrival_locked: boolean
  group_token: string | null
}

/** Included km for the whole trip, or null when the company sets no daily allowance. */
export function includedKm(m: TripInfo['mileage']): number | null {
  if (m.unlimited) return null
  if (m.included_km != null) return m.included_km
  return m.km_per_day && m.days ? m.km_per_day * m.days : null
}

/** The mileage card shows only when the company set an allowance or an extra-km price. */
export function hasMileage(m: TripInfo['mileage'] | undefined): boolean {
  return !!m && (m.km_per_day != null || m.extra_km_price != null)
}

/** The company's insurance summary for the guest's language (empty = no card). */
export function insuranceSummary(
  raw: { guest_content_i18n?: Record<string, Record<string, unknown> | undefined> | null } | null,
  locale: string,
): string {
  const v = raw?.guest_content_i18n?.[locale.toUpperCase()]?.insurance_summary
  return typeof v === 'string' ? v.trim() : ''
}
