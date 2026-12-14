import type { SupabaseClient } from '@supabase/supabase-js'
import { sourceLabel } from '../widget/attribution'
import { loadEarnings } from './bookingTotal'

// Requests & sources report (widget analytics step 4): widget requests sent in a period, by where
// they came from (158), by van, by month and by outcome, with what the confirmed ones are worth.
// Requests are counted by the company-local date they were sent; the value of a confirmed request
// is its booking's worth under the one total rule (bookingTotal.ts); cancelled bookings add nothing.

export type RequestOutcome = 'pending' | 'confirmed' | 'declined' | 'expired' | 'cancelled'
export const REQUEST_OUTCOMES: RequestOutcome[] = ['pending', 'confirmed', 'declined', 'expired', 'cancelled']

export interface RequestStatRow {
  id: string
  sentDate: string           // YYYY-MM-DD, company time zone
  vehicleId: string | null
  outcome: RequestOutcome
  channel: string | null     // sourceLabel channel; null = direct / unknown
  campaign: string | null
  value: number | null       // confirmed and the booking still counts; else null
}

export interface RequestStats {
  currency: string
  rows: RequestStatRow[]
  vehicles: { id: string; name: string }[]
  timeZone: string
}

const OUTCOMES = new Set<string>(REQUEST_OUTCOMES)

/** Requests sent in [fromDate, toDate) (company-local dates), scoped to the company, under RLS. */
export async function loadRequestStats(supabase: SupabaseClient, companyId: string, fromDate: string, toDate: string): Promise<RequestStats> {
  const from = new Date(Date.parse(`${fromDate}T00:00:00Z`) - 86_400_000).toISOString()
  const to = new Date(Date.parse(`${toDate}T00:00:00Z`) + 86_400_000).toISOString()
  const { data: raw, error } = await supabase.from('booking_requests')
    .select('id, status, vehicle_id, created_at, expires_at, attribution, booking_id')
    .eq('company_id', companyId).eq('is_test', false).gte('created_at', from).lt('created_at', to) // staff test requests (176) are not leads
    .order('created_at').limit(5000)
  if (error) throw error
  type Raw = { id: string; status: string; vehicle_id: string | null; created_at: string; expires_at: string | null; attribution: unknown; booking_id: string | null }
  const reqs = (raw ?? []) as Raw[]

  const bookingIds = Array.from(new Set(reqs.filter((r) => r.status === 'confirmed' && r.booking_id).map((r) => r.booking_id!)))
  // loadEarnings brings the time zone, currency and vans even when there is nothing to price.
  const worth = new Map<string, number | null>()
  let base = null as Awaited<ReturnType<typeof loadEarnings>> | null
  for (let i = 0; i < Math.max(1, bookingIds.length); i += 1000) {
    const e = await loadEarnings(supabase, companyId, '', '', bookingIds.slice(i, i + 1000))
    base = base ?? e
    for (const r of e.rows) worth.set(r.id, r.status === 'cancelled' ? null : r.amount)
  }
  const timeZone = base!.timeZone
  // expires_at is real time, so it is compared with the real clock (not the demo clock).
  const now = Date.now()
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone })

  const rows: RequestStatRow[] = reqs
    .map((r) => {
      const sentDate = day(r.created_at)
      let outcome = (OUTCOMES.has(r.status) ? r.status : 'pending') as RequestOutcome
      // A pending request past its answer time is shown as expired, as the inbox does.
      if (outcome === 'pending' && r.expires_at && Date.parse(r.expires_at) <= now) outcome = 'expired'
      const src = sourceLabel(r.attribution)
      const value = outcome === 'confirmed' && r.booking_id ? worth.get(r.booking_id) ?? null : null
      return { id: r.id, sentDate, vehicleId: r.vehicle_id, outcome, channel: src && src.channel !== '—' ? src.channel : null, campaign: src?.campaign ?? null, value }
    })
    .filter((r) => r.sentDate >= fromDate && r.sentDate < toDate)

  return { currency: base!.currency, rows, vehicles: base!.vehicles, timeZone }
}

export interface Bucket { key: string; requests: number; confirmed: number; value: number }

const bucket = (key: string): Bucket => ({ key, requests: 0, confirmed: 0, value: 0 })
const add = (b: Bucket, r: RequestStatRow) => {
  b.requests++
  if (r.outcome === 'confirmed') { b.confirmed++; b.value += r.value ?? 0 }
}

/** Pure: totals and breakdowns. Source key = channel + campaign; '' = direct / unknown. */
export function aggregateRequests(rows: RequestStatRow[]) {
  const total = bucket('total')
  const bySource = new Map<string, Bucket & { channel: string | null; campaign: string | null }>()
  const byVan = new Map<string, Bucket>()
  const byMonth = new Map<string, Bucket>()
  const byOutcome = Object.fromEntries(REQUEST_OUTCOMES.map((o) => [o, 0])) as Record<RequestOutcome, number>
  for (const r of rows) {
    add(total, r)
    byOutcome[r.outcome]++
    const sk = r.channel || r.campaign ? `${r.channel ?? ''}\u0001${r.campaign ?? ''}` : ''
    if (!bySource.has(sk)) bySource.set(sk, { ...bucket(sk), channel: r.channel, campaign: r.campaign })
    add(bySource.get(sk)!, r)
    const vk = r.vehicleId ?? ''
    if (!byVan.has(vk)) byVan.set(vk, bucket(vk))
    add(byVan.get(vk)!, r)
    const mk = r.sentDate.slice(0, 7)
    if (!byMonth.has(mk)) byMonth.set(mk, bucket(mk))
    add(byMonth.get(mk)!, r)
  }
  const rank = <T extends Bucket>(a: T, b: T) => b.value - a.value || b.confirmed - a.confirmed || b.requests - a.requests || a.key.localeCompare(b.key)
  return {
    total,
    rate: total.requests ? total.confirmed / total.requests : 0,
    bySource: Array.from(bySource.values()).sort(rank),
    byVan: Array.from(byVan.values()).sort(rank),
    byMonth,
    byOutcome,
  }
}
