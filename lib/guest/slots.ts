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
