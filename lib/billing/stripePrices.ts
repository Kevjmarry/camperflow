// Stripe prices for plans & add-ons (PR B). Prices are found by their Stripe lookup key, so the
// same code works in test and live mode (each mode has its own price ids):
//   plan_<plan>                                  e.g. plan_core
//   addon_<plan>_<online_booking|digital_contracts|complete>   e.g. addon_core_complete
// Complete = both paid add-ons at the Complete price (one line). Pure; no Stripe calls here.

import { PAID_ADDONS, PLAN_KEYS, isPlanKey, type PaidAddon, type PlanKey } from './catalog'
import { PRICE_PLAN_MAP } from './plans'

export type AddonLine = PaidAddon | 'complete'

export const planLookupKey = (plan: PlanKey) => `plan_${plan}`
export const addonLookupKey = (plan: PlanKey, addon: AddonLine) => `addon_${plan}_${addon}`

/** Every lookup key the Stripe account needs (4 plans + 12 add-on prices). */
export const ALL_LOOKUP_KEYS: string[] = PLAN_KEYS.flatMap((p) => [
  planLookupKey(p), addonLookupKey(p, 'online_booking'), addonLookupKey(p, 'digital_contracts'), addonLookupKey(p, 'complete'),
])

/** The lookup keys of a subscription for a plan and the chosen add-ons (both = Complete). */
export function lookupKeysFor(plan: PlanKey, addons: Partial<Record<PaidAddon, boolean>>): string[] {
  const keys = [planLookupKey(plan)]
  const ob = !!addons.online_booking
  const dc = !!addons.digital_contracts
  if (ob && dc) keys.push(addonLookupKey(plan, 'complete'))
  else if (ob) keys.push(addonLookupKey(plan, 'online_booking'))
  else if (dc) keys.push(addonLookupKey(plan, 'digital_contracts'))
  return keys
}

/** Reads `{ plan, addons }` from a request body; null when the plan is not one of ours. */
export function parseChoice(body: unknown): { plan: PlanKey; addons: Record<PaidAddon, boolean> } | null {
  const b = (body ?? {}) as { plan?: unknown; addons?: unknown }
  if (!isPlanKey(b.plan)) return null
  const a = (b.addons ?? {}) as Record<string, unknown>
  return { plan: b.plan, addons: { online_booking: a.online_booking === true, digital_contracts: a.digital_contracts === true } }
}

export interface SubscriptionAccess {
  plan: PlanKey | null
  addons: Record<PaidAddon, boolean>
  unknown: string[]   // prices we do not recognise (logged, ignored)
}

/** What a subscription's items give: the plan (by lookup key, or a legacy plan price id) and the paid add-ons. */
export function accessFromItems(items: { lookupKey: string | null; priceId: string | null }[]): SubscriptionAccess {
  const out: SubscriptionAccess = { plan: null, addons: { online_booking: false, digital_contracts: false }, unknown: [] }
  for (const it of items) {
    const key = it.lookupKey ?? ''
    const plan = /^plan_([a-z]+)$/.exec(key)
    const addon = /^addon_([a-z]+)_(online_booking|digital_contracts|complete)$/.exec(key)
    if (plan && isPlanKey(plan[1])) out.plan = plan[1]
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
