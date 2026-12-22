// Stripe prices for plans & add-ons (PR B). Prices are found by their Stripe lookup key, so the
// same code works in test and live mode (each mode has its own price ids):
//   plan_<plan>                                  e.g. plan_core
//   addon_<plan>_<online_booking|digital_contracts|complete>   e.g. addon_core_complete
// Yearly prices (2026-12-22) add "_yearly": plan_core_yearly, addon_core_complete_yearly.
// One subscription is all monthly or all yearly.
// Complete = both paid add-ons at the Complete price (one line). Pure; no Stripe calls here.

import { PAID_ADDONS, PLAN_KEYS, isBillingInterval, isPlanKey, type BillingInterval, type PaidAddon, type PlanKey } from './catalog'
import { PRICE_PLAN_MAP } from './plans'

export type AddonLine = PaidAddon | 'complete'

const suffix = (interval: BillingInterval) => (interval === 'year' ? '_yearly' : '')
export const planLookupKey = (plan: PlanKey, interval: BillingInterval = 'month') => `plan_${plan}${suffix(interval)}`
export const addonLookupKey = (plan: PlanKey, addon: AddonLine, interval: BillingInterval = 'month') => `addon_${plan}_${addon}${suffix(interval)}`

/** Every lookup key the Stripe account needs (4 plans + 12 add-on prices, monthly and yearly). */
export const ALL_LOOKUP_KEYS: string[] = (['month', 'year'] as const).flatMap((i) => PLAN_KEYS.flatMap((p) => [
  planLookupKey(p, i), addonLookupKey(p, 'online_booking', i), addonLookupKey(p, 'digital_contracts', i), addonLookupKey(p, 'complete', i),
]))

/** The lookup keys of a subscription for a plan and the chosen add-ons (both = Complete). */
export function lookupKeysFor(plan: PlanKey, addons: Partial<Record<PaidAddon, boolean>>, interval: BillingInterval = 'month'): string[] {
  const keys = [planLookupKey(plan, interval)]
  const ob = !!addons.online_booking
  const dc = !!addons.digital_contracts
  if (ob && dc) keys.push(addonLookupKey(plan, 'complete', interval))
  else if (ob) keys.push(addonLookupKey(plan, 'online_booking', interval))
  else if (dc) keys.push(addonLookupKey(plan, 'digital_contracts', interval))
  return keys
}

/** Reads `{ plan, addons, interval }` from a request body; null when the plan is not one of ours. Interval defaults to monthly. */
export function parseChoice(body: unknown): { plan: PlanKey; addons: Record<PaidAddon, boolean>; interval: BillingInterval } | null {
  const b = (body ?? {}) as { plan?: unknown; addons?: unknown; interval?: unknown }
  if (!isPlanKey(b.plan)) return null
  if (b.interval !== undefined && !isBillingInterval(b.interval)) return null
  const a = (b.addons ?? {}) as Record<string, unknown>
  return {
    plan: b.plan, addons: { online_booking: a.online_booking === true, digital_contracts: a.digital_contracts === true },
    interval: b.interval === 'year' ? 'year' : 'month',
  }
}

export interface SubscriptionAccess {
  plan: PlanKey | null
  addons: Record<PaidAddon, boolean>
  unknown: string[]   // prices we do not recognise (logged, ignored)
  /** 'year' when the plan price is a yearly one (lookup key ends in _yearly). */
  interval: BillingInterval
}

/** What a subscription's items give: the plan (by lookup key, or a legacy plan price id) and the paid add-ons. */
export function accessFromItems(items: { lookupKey: string | null; priceId: string | null }[]): SubscriptionAccess {
  const out: SubscriptionAccess = { plan: null, addons: { online_booking: false, digital_contracts: false }, unknown: [], interval: 'month' }
  for (const it of items) {
    const key = it.lookupKey ?? ''
    const plan = /^plan_([a-z]+?)(_yearly)?$/.exec(key)
    const addon = /^addon_([a-z]+)_(online_booking|digital_contracts|complete)(_yearly)?$/.exec(key)
    if (plan && isPlanKey(plan[1])) { out.plan = plan[1]; if (plan[2]) out.interval = 'year' }
    else if (addon && isPlanKey(addon[1])) {
      if (addon[2] === 'complete') { for (const a of PAID_ADDONS) out.addons[a] = true }
      else out.addons[addon[2] as PaidAddon] = true
    } else if (it.priceId && PRICE_PLAN_MAP[it.priceId] && isPlanKey(PRICE_PLAN_MAP[it.priceId].plan)) {
      out.plan = PRICE_PLAN_MAP[it.priceId].plan as PlanKey
    } else out.unknown.push(key || it.priceId || '?')
  }
  return out
}

/** Stripe statuses that mean "paying" (the app's billing_state_for treats these as active / past due). */
export const PAYING_STATUSES = ['active', 'trialing', 'past_due'] as const
export const isPaying = (status: string | null | undefined) => (PAYING_STATUSES as readonly string[]).includes(status ?? '')

/** Stripe needs a trial end at least 48 hours ahead; returns unix seconds or null (charge now). */
export function keepTrialUntil(trialEndsAt: string | null, now = Date.now()): number | null {
  if (!trialEndsAt) return null
  const t = Date.parse(trialEndsAt)
  return Number.isFinite(t) && t - now > 49 * 3_600_000 ? Math.floor(t / 1000) : null
}
