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

/**
 * What a subscription's items give: the plan (by lookup key, or a legacy plan price id) and the paid add-ons.
 * An add-on priced for another plan size than the plan line (e.g. left behind by a plan switch) gives
 * nothing: it is listed as unknown, so a wrong-size price never turns an add-on on.
 */
export function accessFromItems(items: { lookupKey: string | null; priceId: string | null }[]): SubscriptionAccess {
  const out: SubscriptionAccess = { plan: null, addons: { online_booking: false, digital_contracts: false }, unknown: [], interval: 'month' }
  const addonLines: { key: string; plan: PlanKey; addon: string }[] = []
  for (const it of items) {
    const key = it.lookupKey ?? ''
    const plan = /^plan_([a-z]+?)(_yearly)?$/.exec(key)
    const addon = /^addon_([a-z]+)_(online_booking|digital_contracts|complete)(_yearly)?$/.exec(key)
    if (plan && isPlanKey(plan[1])) { out.plan = plan[1]; if (plan[2]) out.interval = 'year' }
    else if (addon && isPlanKey(addon[1])) addonLines.push({ key, plan: addon[1], addon: addon[2] })
    else if (it.priceId && PRICE_PLAN_MAP[it.priceId] && isPlanKey(PRICE_PLAN_MAP[it.priceId].plan)) {
      out.plan = PRICE_PLAN_MAP[it.priceId].plan as PlanKey
    } else out.unknown.push(key || it.priceId || '?')
  }
  for (const a of addonLines) {
    if (a.plan !== out.plan) { out.unknown.push(a.key); continue }
    if (a.addon === 'complete') { for (const k of PAID_ADDONS) out.addons[k] = true }
    else out.addons[a.addon as PaidAddon] = true
  }
  return out
}

/**
 * How to turn a subscription's lines into the wanted prices (plan change). Stripe's pending updates
 * (payment_behavior pending_if_incomplete) accept a new price or quantity on a line, or a new line,
 * but not removing a line, so: a line whose price is no longer wanted gets a wanted price (plan line
 * to the new plan price, add-on line to the new add-on price), extra wanted prices become new lines,
 * and lines left over are removed afterwards in a separate call (removing only ever lowers the price).
 */
export function planItemChanges(have: { id: string; price: string; lookupKey: string | null }[], wanted: string[]):
  { swaps: { id: string; price: string }[]; adds: string[]; removes: string[] } {
  const isPlan = (k: string | null) => (k ?? '').startsWith('plan_')
  const old = have.filter((h) => !wanted.includes(h.price)).sort((a, b) => Number(isPlan(b.lookupKey)) - Number(isPlan(a.lookupKey)))
  const fresh = wanted.filter((p) => !have.some((h) => h.price === p))
  const n = Math.min(old.length, fresh.length)
  return {
    swaps: old.slice(0, n).map((h, i) => ({ id: h.id, price: fresh[i] })),
    adds: fresh.slice(n),
    removes: old.slice(n).map((h) => h.id),
  }
}

/**
 * What the subscription costs per period: all lines added up (plan + add-on), not only the first.
 * Currency and interval come from the lines; null amount when any line has no fixed price.
 */
export function subscriptionAmount(lines: { unitAmount: number | null; quantity: number | null; currency: string | null; interval: string | null }[]):
  { amount: number | null; currency: string | null; interval: string | null } {
  if (lines.length === 0 || lines.some((l) => l.unitAmount === null)) return { amount: null, currency: lines[0]?.currency ?? null, interval: lines[0]?.interval ?? null }
  return {
    amount: lines.reduce((sum, l) => sum + (l.unitAmount ?? 0) * (l.quantity ?? 1), 0),
    currency: lines[0].currency,
    interval: lines[0].interval,
  }
}

/** Stripe statuses that mean "paying" (the app's billing_state_for treats these as active / past due). */
export const PAYING_STATUSES = ['active', 'trialing', 'past_due'] as const
export const isPaying = (status: string | null | undefined) => (PAYING_STATUSES as readonly string[]).includes(status ?? '')

/**
 * Stripe statuses of a subscription that is over (or that Stripe gave up collecting): another
 * subscription of the same customer may take its place on the company.
 */
export const REPLACEABLE_STRIPE_STATUSES = ['canceled', 'incomplete_expired', 'unpaid'] as const

/**
 * Webhook guard: may an event for subscription `incomingId` change the company? Yes when the company
 * has no subscription stored, when it is the stored one, or when the stored one is over (its Stripe
 * status is canceled / incomplete_expired / unpaid, or Stripe no longer has it: null). A late event
 * from an old subscription, or a second subscription while the stored one still runs, is ignored.
 */
export function shouldApplySubscription(storedId: string | null, storedStripeStatus: string | null, incomingId: string): boolean {
  if (!storedId || storedId === incomingId) return true
  return storedStripeStatus === null || (REPLACEABLE_STRIPE_STATUSES as readonly string[]).includes(storedStripeStatus)
}

/** Stripe statuses of a subscription that still runs (a new checkout must not start a second one). */
export const isLiveStripeSubscription = (status: string) => status === 'active' || status === 'trialing' || status === 'past_due'

/** Stripe needs a trial end at least 48 hours ahead; returns unix seconds or null (charge now). */
export function keepTrialUntil(trialEndsAt: string | null, now = Date.now()): number | null {
  if (!trialEndsAt) return null
  const t = Date.parse(trialEndsAt)
  return Number.isFinite(t) && t - now > 49 * 3_600_000 ? Math.floor(t / 1000) : null
}
