// Guest portal PR 4 (migration 122): pickup and return time slots, from get_guest_slots(code, token).

export interface GuestSlot { time: string; capacity: number; free: number; too_late: boolean }
export interface GuestSlotDay {
  date: string          // YYYY-MM-DD (company time zone)
  time: string          // HH:MM, the booking's current time
  locked: boolean       // can't be changed any more (deadline, cancelled, picked up)
  chosen_at: string | null
  slots: GuestSlot[]
}
export interface GuestSlots {
  enabled: true
  deadline_hours: number
  phone: string | null
  pickup: GuestSlotDay
  return: GuestSlotDay
}
export type GuestSlotsResult = GuestSlots | { enabled: false } | null

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const // ISO: 1 = Monday … 7 = Sunday

/**
 * Item 4: slot start times from "from–to, each handover takes N minutes". The last slot starts so
 * that it ends by `to` (from = to gives that one time). Times are HH:MM; returns [] for bad input. Max 48 slots a day.
 */
export function generateSlotTimes(from: string, to: string, minutes: number): string[] {
  const re = /^([01][0-9]|2[0-3]):[0-5][0-9]$/
  if (!re.test(from) || !re.test(to) || !Number.isInteger(minutes) || minutes < 10 || minutes > 720) return []
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5))
  const out: string[] = []
  for (let m = toMin(from); m + minutes <= toMin(to) && out.length < 48; m += minutes) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`)
  }
  if (out.length === 0 && from === to) out.push(from) // one fixed time, e.g. pickups only at 15:00
  return out
}
