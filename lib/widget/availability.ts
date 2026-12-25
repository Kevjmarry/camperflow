// Widget booking window and unpriced dates (migration 176, EpicVans spec 2026-12-13).
// Days after the window and days a van has no price for are shown as "unavailable": they are
// handed to the calendar and timeline as extra blocks, like a closed date.

import { hasPrice, type PricingData } from '../booking/pricing'

const DAY = 86_400_000
const parse = (d: string) => Date.parse(`${d}T00:00:00Z`)
const iso = (t: number) => new Date(t).toISOString().slice(0, 10)

/** Last date guests can pick up on: `months` calendar months after today (company date). */
export function lastBookableDate(today: string, months: number): string {
  const [y, m, d] = today.split('-').map(Number)
  const target = new Date(Date.UTC(y, m - 1 + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  return iso(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d, lastDay)))
}

export interface DayBlock { vehicleId: string; startAt: string; endAt: string }

/** Blocks (midday times, like held requests) for unpriced days and for days after the window. */
export function windowBlocks(vehicleIds: string[], today: string, lastDate: string, pricing: PricingData | null, tailDays = 62): DayBlock[] {
  const out: DayBlock[] = []
  const end = parse(lastDate)
  for (const vehicleId of vehicleIds) {
    if (pricing) {
      let runStart: number | null = null
      for (let t = parse(today); t <= end + DAY; t += DAY) {
        const priced = t <= end && hasPrice(pricing, vehicleId, iso(t))
        if (!priced && t <= end && runStart === null) runStart = t
        if ((priced || t > end) && runStart !== null) {
          out.push({ vehicleId, startAt: `${iso(runStart)}T12:00:00Z`, endAt: `${iso(t)}T12:00:00Z` })
          runStart = null
        }
      }
    }
    // After the window: closed.
    out.push({ vehicleId, startAt: `${iso(end + DAY)}T12:00:00Z`, endAt: `${iso(end + tailDays * DAY)}T12:00:00Z` })
  }
  return out
}

/** Window/unpriced blocks minus the van's closed-season days, so closed days still show "Closed"
 *  when they have no price either (closed winter season usually has none; Kevin 2026-12-25). */
export function withoutClosed(blocks: DayBlock[], closed: DayBlock[]): DayBlock[] {
  const out: DayBlock[] = []
  for (const b of blocks) {
    let pieces: [number, number][] = [[Date.parse(b.startAt), Date.parse(b.endAt)]]
    for (const c of closed) {
      if (c.vehicleId !== b.vehicleId) continue
      const cs = Date.parse(c.startAt), ce = Date.parse(c.endAt)
      pieces = pieces.flatMap(([s, e]): [number, number][] => (ce <= s || cs >= e) ? [[s, e]]
        : ([[s, Math.min(e, cs)], [Math.max(s, ce), e]] as [number, number][]).filter(([a, z]) => z > a))
    }
    for (const [s, e] of pieces) out.push({ vehicleId: b.vehicleId, startAt: new Date(s).toISOString(), endAt: new Date(e).toISOString() })
  }
  return out
}

/** Are all nights of this stay free of bookings and blocks? (local dates, end exclusive) */
export function stayIsFree(
  ranges: { start: string; end: string }[], pickup: string, ret: string,
): boolean {
  return !ranges.some((r) => pickup < r.end && r.start < ret)
}
