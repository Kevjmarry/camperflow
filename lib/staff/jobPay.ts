// Cleaning pay (migration 240, Kevin 2026-12-31): report periods and the list_job_pay answer.
// A job counts on its company-local completion day; a payout belongs to a period when its own
// period lies inside it. CamperFlow records payouts, it never moves money.

export type PayPeriodKind = 'week' | 'month' | 'season' | 'custom'
export const PAY_PERIODS: PayPeriodKind[] = ['week', 'month', 'season', 'custom']

export type JobPayRow = {
  profile_id: string; name: string | null; is_trainee: boolean; active: boolean
  per_cleaning: number | null; per_mechanical: number | null
  cleanings: number; mechanical: number; owed: number; paid: number; left: number; balance: number; mine: boolean
}
export type JobPayJob = {
  claim_id: string; job_type: 'cleaning' | 'mechanical'; booking_id: string | null; booking_number: string | null
  vehicle_name: string | null; counted_at: string; is_trainee: boolean; amount: number; rate_missing: boolean
}
export type JobPayAnswer = {
  rows: JobPayRow[]; jobs: JobPayJob[]; detail_profile: string | null; can_manage: boolean; currency: string | null
}

const iso = (d: Date) => d.toISOString().slice(0, 10)
const day = (s: string) => new Date(`${s}T00:00:00Z`)

/**
 * The period around a company day (yyyy-mm-dd). Week = Monday to Sunday; month = calendar month;
 * season = 1 April to 31 October of that year (CamperFlow has no company season dates).
 */
export function payPeriod(kind: Exclude<PayPeriodKind, 'custom'>, anchor: string): { from: string; to: string } {
  const d = day(anchor)
  if (kind === 'week') {
    const dow = (d.getUTCDay() + 6) % 7 // Monday = 0
    const from = new Date(d.getTime() - dow * 86_400_000)
    return { from: iso(from), to: iso(new Date(from.getTime() + 6 * 86_400_000)) }
  }
  if (kind === 'month') {
    const from = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1))
    const to = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))
    return { from: iso(from), to: iso(to) }
  }
  const y = d.getUTCFullYear()
  return { from: `${y}-04-01`, to: `${y}-10-31` }
}

/** The same kind of period, `step` periods earlier (−1) or later (+1). */
export function shiftPayPeriod(kind: Exclude<PayPeriodKind, 'custom'>, from: string, step: number): { from: string; to: string } {
  const d = day(from)
  if (kind === 'week') return payPeriod('week', iso(new Date(d.getTime() + step * 7 * 86_400_000)))
  if (kind === 'month') return payPeriod('month', iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + step, 1))))
  return payPeriod('season', `${d.getUTCFullYear() + step}-06-01`)
}

export function payMoney(n: number, currency: string | null | undefined, lang: string): string {
  try { return new Intl.NumberFormat(lang, { style: 'currency', currency: currency || 'EUR' }).format(n) }
  catch { return `${n.toFixed(2)} ${currency ?? ''}`.trim() }
}

/** A rate typed by a manager: empty = no rate; otherwise a number ≥ 0 with at most 2 decimals. */
export function parseRate(s: string): number | null | 'bad' {
  const v = s.trim().replace(',', '.')
  if (!v) return null
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(v)) return 'bad'
  return Number(v)
}
