// Plans & add-ons price list (decided 2026-12-11, launch prices, EUR per month, excl. VAT).
// The one place the app reads prices from; the marketing site keeps the same numbers.
// Stripe price ids live in plans.ts (plans) and, from PR B, next to the add-ons there.

export const PLAN_KEYS = ['starter', 'core', 'growth', 'pro'] as const
export type PlanKey = (typeof PLAN_KEYS)[number]

export const PAID_ADDONS = ['online_booking', 'digital_contracts'] as const
export type PaidAddon = (typeof PAID_ADDONS)[number]

export const PLAN_CATALOG: Record<PlanKey, { price: number; vehicles: number; staff: number }> = {
  starter: { price: 29, vehicles: 3, staff: 3 },
  core: { price: 49, vehicles: 5, staff: 5 },
  growth: { price: 79, vehicles: 15, staff: 15 },
  pro: { price: 119, vehicles: 30, staff: 30 },
}

/** Add-on prices follow the plan size; Complete = both, 20% off. */
export const ADDON_PRICES: Record<PaidAddon | 'complete', Record<PlanKey, number>> = {
  online_booking: { starter: 15, core: 25, growth: 39, pro: 59 },
  digital_contracts: { starter: 10, core: 19, growth: 29, pro: 45 },
  complete: { starter: 20, core: 35, growth: 54, pro: 83 },
}

export const TRIAL_DAYS = 30
export const GRACE_DAYS = 7

export const isPlanKey = (v: unknown): v is PlanKey => typeof v === 'string' && (PLAN_KEYS as readonly string[]).includes(v)

/** Monthly total for a plan and the chosen add-ons (both = the Complete price). */
export function monthlyTotal(plan: PlanKey, addons: Partial<Record<PaidAddon, boolean>>): { plan: number; addons: number; total: number; complete: boolean } {
  const base = PLAN_CATALOG[plan].price
  const ob = !!addons.online_booking
  const dc = !!addons.digital_contracts
  const complete = ob && dc
  const extra = complete ? ADDON_PRICES.complete[plan] : (ob ? ADDON_PRICES.online_booking[plan] : 0) + (dc ? ADDON_PRICES.digital_contracts[plan] : 0)
  return { plan: base, addons: extra, total: base + extra, complete }
}

/** Smallest plan that fits a fleet (vans and staff); null when it is bigger than Pro. */
export function smallestPlanFor(vehicles: number, staff: number): PlanKey | null {
  return PLAN_KEYS.find((k) => PLAN_CATALOG[k].vehicles >= vehicles && PLAN_CATALOG[k].staff >= staff) ?? null
}

export type BillingState = 'active' | 'past_due' | 'trial' | 'grace' | 'limited'
export interface BillingStatus {
  state: BillingState
  subscription_status: string
  plan: string | null
  trial_ends_at: string | null
  grace_ends_at: string | null
  exempt: boolean
  included_vehicles: number
  included_staff: number
}

/** Whole days left until an ISO time (0 when past), counted up. */
export function daysLeft(iso: string | null, now = Date.now()): number {
  if (!iso) return 0
  return Math.max(0, Math.ceil((Date.parse(iso) - now) / 86_400_000))
}
