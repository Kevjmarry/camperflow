// Account data lifecycle (migration 165; Terms "Data processing agreement", "Ending the service").
// Pure rules, tested in tests/e2e/flows/account-lifecycle.spec.ts:
//   * a Stripe subscription status → the company's subscription_status (the database allows only
//     none / trialing / active / past_due / cancelled), and when cancelled_at is set or cleared;
//   * the nightly cleanup decision for one company: skip, warn, wait or delete.

/** The two demo companies (Alpine and its e2e copy): never deleted, whatever their state. */
const DEMO_COMPANY_IDS = ['aa8c5a35-8c06-4dee-8c13-7b3523f549d2', 'e2eb0000-0000-4000-8000-00000000000b'] as const

export type CompanyStatus = 'none' | 'trialing' | 'active' | 'past_due' | 'cancelled'

/** Stripe's subscription status (and a paused collection) → the value the database accepts. */
export function companyStatusFromStripe(stripeStatus: string, paused = false): CompanyStatus {
  if (paused) return 'none'
  switch (stripeStatus) {
    case 'active': return 'active'
    case 'trialing': return 'trialing'
    case 'past_due': return 'past_due'
    // unpaid = Stripe gave up after all retries: not paying any more. 'cancelled' (not 'none') so the
    // add-ons switch off, the company is limited after its trial, and the cleanup keeps the data the
    // full 90 days from now (as 'none' it could be warned at once, 12 months after an old trial).
    case 'unpaid':
    case 'canceled':
    case 'cancelled':
    case 'incomplete_expired': return 'cancelled'
    default: return 'none' // incomplete, paused, anything new
  }
}

/**
 * The lifecycle columns to write with a new status: cancelled_at is set when the company becomes
 * cancelled (kept if it already was), cleared when it pays again; a deletion warning is forgotten
 * once the company pays.
 */
export function lifecycleUpdate(next: CompanyStatus, current: { cancelled_at: string | null }, now: Date): Record<string, string | null> {
  if (next === 'cancelled') return current.cancelled_at ? {} : { cancelled_at: now.toISOString() }
  if (next === 'active' || next === 'trialing' || next === 'past_due') return { cancelled_at: null, deletion_warning_sent_at: null }
  return {}
}

/**
 * Statuses a failed invoice may turn into past_due. A cancelled (or never-paying) company
 * stays as it is: Stripe events can arrive out of order, and past_due is never limited.
 */
export const PAST_DUE_FROM = ['active', 'trialing'] as const

export const CANCELLED_KEEP_DAYS = 90
export const TRIAL_KEEP_MONTHS = 12
export const WARN_DAYS_BEFORE = 30
/** Days of grace after the trial (migration 160): the company still has full use. */
export const GRACE_DAYS = 7

export interface CleanupCompany {
  id: string
  billing_exempt: boolean
  demo_frozen_date: string | null
  subscription_status: string
  cancelled_at: string | null
  trial_ends_at: string | null
  deletion_warning_sent_at: string | null
}

export type CleanupDecision =
  | { action: 'skip'; reason: 'exempt' | 'demo' | 'paying' | 'in_trial' | 'cancelled_no_date' | 'no_trial_date' | 'not_due' }
  | { action: 'warn'; reason: 'trial_ended'; deleteOn: string }
  | { action: 'wait'; reason: 'warned_recently' | 'cancelled_keep'; deleteOn: string }
  | { action: 'delete'; reason: 'cancelled_90_days' | 'trial_ended_12_months' }

const DAY = 86_400_000

/** Adds calendar months in UTC (31 Jan + 1 month = 3 Mar, like JavaScript dates). */
export function addMonths(iso: string, months: number): Date {
  const d = new Date(iso)
  d.setUTCMonth(d.getUTCMonth() + months)
  return d
}

export function cleanupDecision(c: CleanupCompany, now: Date): CleanupDecision {
  if (c.billing_exempt) return { action: 'skip', reason: 'exempt' }
  if (c.demo_frozen_date || (DEMO_COMPANY_IDS as readonly string[]).includes(c.id)) return { action: 'skip', reason: 'demo' }
  if (c.subscription_status === 'active' || c.subscription_status === 'trialing' || c.subscription_status === 'past_due') {
    return { action: 'skip', reason: 'paying' }
  }
  // Still in its trial or grace week (e.g. a trial extended after cancelling): full use, never touched.
  if (c.trial_ends_at && now.getTime() < Date.parse(c.trial_ends_at) + GRACE_DAYS * DAY) return { action: 'skip', reason: 'in_trial' }

  if (c.subscription_status === 'cancelled') {
    if (!c.cancelled_at) return { action: 'skip', reason: 'cancelled_no_date' }
    const due = new Date(Date.parse(c.cancelled_at) + CANCELLED_KEEP_DAYS * DAY)
    return now >= due ? { action: 'delete', reason: 'cancelled_90_days' } : { action: 'wait', reason: 'cancelled_keep', deleteOn: due.toISOString() }
  }

  // Never chose a plan: limited after the trial; warned 30 days before 12 months are up.
  if (!c.trial_ends_at) return { action: 'skip', reason: 'no_trial_date' }
  const deleteAt = addMonths(c.trial_ends_at, TRIAL_KEEP_MONTHS)
  const warnAt = new Date(deleteAt.getTime() - WARN_DAYS_BEFORE * DAY)
  if (now < warnAt) return { action: 'skip', reason: 'not_due' }
  if (!c.deletion_warning_sent_at) return { action: 'warn', reason: 'trial_ended', deleteOn: deleteAt.toISOString() }
  // Never sooner than 30 days after the warning actually went out.
  const earliest = new Date(Math.max(deleteAt.getTime(), Date.parse(c.deletion_warning_sent_at) + WARN_DAYS_BEFORE * DAY))
  return now >= earliest ? { action: 'delete', reason: 'trial_ended_12_months' } : { action: 'wait', reason: 'warned_recently', deleteOn: earliest.toISOString() }
}
