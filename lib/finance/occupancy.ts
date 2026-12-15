// Occupancy report (Reports page): how full each van was in a period.
// A booking occupies the nights from its pickup day up to (not including) its return day, in the
// company's time zone. A van is available every night of the period, except after it was sold or
// archived (retired_at). Pure functions; the component loads the rows under RLS.

export interface OccVehicle { id: string; name: string; retiredAt: string | null }
export interface OccBooking { vehicleId: string | null; pickupDay: string; returnDay: string }

export interface OccVanRow { id: string; name: string; nights: number; available: number; pct: number; bookings: number; avgNights: number }
export interface OccMonthRow { month: string; nights: number; available: number; pct: number }
export interface OccReport { nights: number; available: number; pct: number; bookings: number; vans: OccVanRow[]; months: OccMonthRow[] }

const DAY = 86_400_000
const toMs = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const pct = (n: number, a: number) => (a > 0 ? Math.round((n / a) * 1000) / 10 : 0)

/** Every night of [from, to] inclusive, as YYYY-MM-DD. */
export function nightsOf(from: string, to: string): string[] {
  const out: string[] = []
  for (let t = toMs(from), end = toMs(to); t <= end && out.length < 3700; t += DAY) out.push(toDay(t))
  return out
}

export function buildOccupancy(vehicles: OccVehicle[], bookings: OccBooking[], from: string, to: string): OccReport {
  const nights = nightsOf(from, to)
  const byVan = new Map<string, { booked: Set<string>; bookings: number; length: number }>()
  for (const v of vehicles) byVan.set(v.id, { booked: new Set(), bookings: 0, length: 0 })

  for (const b of bookings) {
    const van = b.vehicleId ? byVan.get(b.vehicleId) : undefined
    if (!van || !b.pickupDay || !b.returnDay) continue
    const start = toMs(b.pickupDay)
    // A same-day rental still takes the van for that night.
    const end = Math.max(toMs(b.returnDay), start + DAY)
    let counted = false
    for (let t = start; t < end; t += DAY) {
      const d = toDay(t)
      if (d < from || d > to) continue
      van.booked.add(d)
      counted = true
    }
    if (counted) { van.bookings += 1; van.length += Math.round((end - start) / DAY) }
  }

  const availableOn = (v: OccVehicle, d: string) => !v.retiredAt || d < v.retiredAt
  const months = new Map<string, { nights: number; available: number }>()
  for (const d of nights) if (!months.has(d.slice(0, 7))) months.set(d.slice(0, 7), { nights: 0, available: 0 })

  const vans: OccVanRow[] = vehicles.map((v) => {
    const s = byVan.get(v.id)!
    let available = 0
    let booked = 0
    for (const d of nights) {
      const open = availableOn(v, d)
      const m = months.get(d.slice(0, 7))!
      if (open) { available += 1; m.available += 1 }
      if (s.booked.has(d)) { booked += 1; m.nights += 1 }
    }
    return { id: v.id, name: v.name, nights: booked, available, pct: pct(booked, available), bookings: s.bookings, avgNights: s.bookings ? Math.round((s.length / s.bookings) * 10) / 10 : 0 }
  })
    // A retired van with nothing in the period says nothing: leave it out.
    .filter((r) => r.available > 0 || r.nights > 0)
    .sort((a, b) => b.pct - a.pct || b.nights - a.nights || a.name.localeCompare(b.name))

  const totalNights = vans.reduce((a, r) => a + r.nights, 0)
  const totalAvail = vans.reduce((a, r) => a + r.available, 0)
  return {
    nights: totalNights,
    available: totalAvail,
    pct: pct(totalNights, totalAvail),
    bookings: vans.reduce((a, r) => a + r.bookings, 0),
    vans,
    months: [...months.entries()].map(([month, m]) => ({ month, nights: m.nights, available: m.available, pct: pct(m.nights, m.available) })),
  }
}
