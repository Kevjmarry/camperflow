// Yearly renewal reminder (migration 210, 2026-12-22): Stripe's own renewal e-mail is set to
// 7 days for everyone; the nightly account-cleanup job e-mails yearly customers 30 days ahead.
// Pure rule, so it can be tested with any dates.

export const RENEWAL_REMINDER_DAYS = 30
const DAY = 86_400_000

export interface RenewalCompany {
  billing_exempt: boolean
  subscription_status: string | null
  billing_interval: string | null
  current_period_end: string | null
  renewal_reminder_sent_for: string | null
}

/** True when a paying yearly plan renews in 29–31 days and no reminder went out for this period. */
export function renewalReminderDue(c: RenewalCompany, now: Date): boolean {
  if (c.billing_exempt || c.subscription_status !== 'active' || c.billing_interval !== 'year' || !c.current_period_end) return false
  const end = Date.parse(c.current_period_end)
  if (!Number.isFinite(end)) return false
  const left = end - now.getTime()
  if (left < (RENEWAL_REMINDER_DAYS - 1) * DAY || left > (RENEWAL_REMINDER_DAYS + 1) * DAY) return false
  return !c.renewal_reminder_sent_for || Date.parse(c.renewal_reminder_sent_for) !== end
}

/** The subscription's current period end (Stripe moved it from the subscription to its items). */
export function periodEndOf(sub: { items?: { data?: unknown[] } } & Record<string, unknown>): string | null {
  const top = sub['current_period_end']
  const item = (sub.items?.data?.[0] ?? {}) as Record<string, unknown>
  const v = typeof top === 'number' ? top : typeof item['current_period_end'] === 'number' ? (item['current_period_end'] as number) : null
  return v == null ? null : new Date(v * 1000).toISOString()
}
