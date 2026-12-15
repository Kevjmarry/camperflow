// Instant booking with a deposit (migration 189): one rule for the widget and the request API.
// The widget uses it to show "Book now" and the deposit; the API uses it again with its own price
// (never the browser's) before it asks Stripe for the payment. The database checks the switch,
// the van and the days ahead once more (start_instant_request).

export type InstantConfig = {
  vehicle_ids: string[] | null
  deposit_type: 'percent' | 'fixed' | 'full'
  deposit_value: number
  min_days: number
  currency: string
  /** The company's date (YYYY-MM-DD), for "at least N days ahead". */
  today: string
}

const DAY_MS = 86_400_000

export function toInstantConfig(raw: unknown): InstantConfig | null {
  const r = raw as Record<string, unknown> | null
  if (!r || typeof r !== 'object' || typeof r.today !== 'string') return null
  const type = r.deposit_type === 'fixed' || r.deposit_type === 'full' ? r.deposit_type : 'percent'
  return {
    vehicle_ids: Array.isArray(r.vehicle_ids) ? (r.vehicle_ids as string[]) : null,
    deposit_type: type,
    deposit_value: Number(r.deposit_value) || 0,
    min_days: Number(r.min_days) || 0,
    currency: typeof r.currency === 'string' ? r.currency : 'EUR',
    today: r.today,
  }
}

/** This van and pickup date are booked instantly (not a request). */
export function instantApplies(cfg: InstantConfig | null | undefined, vehicleId: string, pickupDate: string): boolean {
  if (!cfg || !vehicleId || !/^\d{4}-\d{2}-\d{2}$/.test(pickupDate)) return false
  if (cfg.vehicle_ids && !cfg.vehicle_ids.includes(vehicleId)) return false
  const days = Math.round((Date.parse(`${pickupDate}T00:00:00Z`) - Date.parse(`${cfg.today}T00:00:00Z`)) / DAY_MS)
  return days >= cfg.min_days
}

/** The deposit paid when booking: percent of the total, a fixed amount (never above the total) or all of it. */
export function depositFor(cfg: InstantConfig, total: number): number {
  if (!(total > 0)) return 0
  const raw = cfg.deposit_type === 'full' ? total
    : cfg.deposit_type === 'fixed' ? Math.min(cfg.deposit_value, total)
    : total * Math.min(Math.max(cfg.deposit_value, 0), 100) / 100
  return Math.round(raw * 100) / 100
}
