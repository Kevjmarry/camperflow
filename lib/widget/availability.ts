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
  ranges: { start: string; end: string; booking?: boolean }[], pickup: string, ret: string,
  changeover = true,
): boolean {
  // Without same-day changeover a booking's first and last day are both taken: no return on the
  // day the next guest picks up, no pickup on the day the last guest returns (Kevin 2026-12-28).
  return !ranges.some((r) => (r.booking && !changeover)
    ? pickup <= r.end && r.start <= ret
    : pickup < r.end && r.start < ret)
}

/** Same-day changeover (Kevin 2026-12-28): one guest can return and the next pick up on the same
 *  day only when the company's return time is earlier than its pickup time (e.g. 10:00 / 15:00).
 *  Times not set: the defaults bookings are made with (pickup 15:00, return 10:00). */
export function sameDayChangeover(pickupTime?: string | null, returnTime?: string | null): boolean {
  const hhmm = (v: string | null | undefined, d: string) => (/^\d{2}:\d{2}/.test(v ?? '') ? (v as string).slice(0, 5) : d)
  return hhmm(returnTime, '10:00') < hhmm(pickupTime, '15:00')
}

/** Milliseconds a time zone is ahead of UTC at a moment (e.g. +3_600_000 for Bratislava in winter). */
function zoneOffsetMs(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms))
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second')) - Math.floor(ms / 1000) * 1000
}

/** A block covers every day it touches, as the database counts it when a guest asks (116):
 *  its end moves to the next local midnight (a repair block until 12:00 takes that whole day).
 *  Ends already at local midnight stay as they are. (Kevin 2026-12-31) */
export function blockEndToDay(endIso: string, timeZone: string): string {
  const end = Date.parse(endIso)
  if (Number.isNaN(end)) return endIso
  let tz = timeZone || 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone: tz }) } catch { tz = 'UTC' }
  const lastDay = new Date(end - 1).toLocaleDateString('en-CA', { timeZone: tz })
  const nextDay = new Date(Date.parse(`${lastDay}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
  const guess = Date.parse(`${nextDay}T00:00:00Z`)
  let at = guess - zoneOffsetMs(guess, tz)
  at = guess - zoneOffsetMs(at, tz) // the offset can differ on a clock-change day
  return new Date(at).toISOString()
}
